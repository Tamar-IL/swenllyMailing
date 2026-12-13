/**
 * apps/api/test/integration/jobs-retention.test.ts — the `jobs` table's own retention
 * (`docs/progress.md`, fix-round-4 handoff: "jobs table has no retention").
 *
 * Three things are proven here, deliberately kept apart:
 *
 *   1. `purge_jobs` is SCHEDULED the same way the other four retention kinds are — the worker's
 *      window-keyed scheduler, nothing test-side enqueues it (mirrors
 *      `purge-scheduler.test.ts`'s own proof for the original four).
 *   2. The SQL function's `window-*` safety horizon (migration 0122) is correct in BOTH
 *      directions: a plain aged row purges; a `window-*` row purges once ordinary AND reduces to
 *      "purge once past TTL" when the interval never changed; and — the case migration 0100
 *      exists to protect — a `window-*` row survives past its raw TTL when reinterpreted under a
 *      LARGER `purge_interval_ms`, because that is exactly the scenario in which the scheduler's
 *      own arithmetic could otherwise revisit the same window number a second time.
 *   3. ONE CLOCK (fix round 5, CLAUDE.md §3, `docs/lessons.md` 2026-09-10): the sweep's cutoff is
 *      the SAME injected clock that stamped `completed_at`, not SQL `now()` — see
 *      `0140_one_clock_retention_sweeps.sql` and `domain/jobs/retention.ts`'s header for the full
 *      defect this closes (a just-completed job purged in the same tick because a manual-clock
 *      test's rows looked months old to the real wall clock).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { purgeExpiredJobs } from '../../src/domain/jobs/retention.ts';

describe('purge_jobs: scheduled the same way as the other retention kinds', () => {
  let t: TestApp;
  let clock: ManualClock;
  const PURGE_INTERVAL_MS = 60_000;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'jobsretsched', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
  });
  after(async () => { await t?.drop(); });

  it('the FIRST tick schedules purge_jobs exactly once, and it runs to done', async () => {
    await t.app.worker.tick();
    await t.app.worker.drain();
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ state: string }>(
      `SELECT state::text AS state FROM jobs WHERE kind = 'purge_jobs'`)).rows);
    assert.equal(rows.length, 1, `expected exactly one purge_jobs row after the first tick, saw ${rows.length}`);
    assert.equal(rows[0]?.state, 'done');
  });

  it('a tick inside the SAME window enqueues no second purge_jobs run', async () => {
    await t.app.worker.tick();
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE kind = 'purge_jobs'`)).rows);
    assert.equal(rows[0]?.n, '1');
  });
});

describe('purge_jobs measures elapsed time on the INJECTED clock, not SQL now() (One clock, CLAUDE.md §3)', () => {
  let t: TestApp;
  let clock: ManualClock;
  const PURGE_INTERVAL_MS = 60_000;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // Deliberately far behind the real wall clock SQL now() reads — the exact shape of the
    // defect this closes (docs/lessons.md, 2026-09-10): under the OLD bug, ANY row completed on
    // this clock looks years old to a sweep reading SQL now(), regardless of what today's real
    // date happens to be when this test runs. JOBS_TTL_DAYS defaults to 30; the gap between
    // 2020-01-01 and "whenever this suite runs" is guaranteed to exceed that by construction.
    clock = manualClock('2020-01-01T00:00:00.000Z');
    t = await createTestApp({ label: 'jobsretclock', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
  });
  after(async () => { await t?.drop(); });

  it('advancing the manual clock by ONE HOUR purges nothing, even though SQL now() is years ahead', async () => {
    await t.app.queue.enqueueStandalone({ kind: 'send_dashboard_mail', payload: {} });
    const [job] = await t.app.queue.claim(1, 'w1');
    assert.ok(job, 'expected a claimable job');
    assert.ok(await t.app.queue.complete(job!), 'expected the job to complete on the manual clock');

    // The reaper-alert case's own shape (S-3.operator-alerts.test.ts): a job completes, then the
    // clock moves forward a SMALL amount, then the worker's very next tick runs the scheduler —
    // which, on its first call ever, enqueues (and, via drain, runs) every purge kind for the
    // CURRENT window, `purge_jobs` included.
    await clock.advance(60 * 60_000); // one hour
    await t.app.worker.tick();
    await t.app.worker.drain();

    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM jobs WHERE id = $1`, [job!.id])).rows);
    assert.equal(rows.length, 1,
      'a job completed one clock-hour ago must survive a 30-day-TTL sweep — deleting it here is ' +
      'exactly the SQL now()/injected-clock mismatch this migration fixes');
  });
});

describe('purge_expired_jobs: the SQL semantics, exercised directly', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'jobsretsql' });
  });
  after(async () => { await t?.drop(); });

  /** Insert a synthetic terminal job row with a specific completed_at and idempotency key, so
   *  the test controls exactly what the SQL function sees rather than waiting for real jobs to
   *  age. `kind` is a throwaway distinguishing label per test, never a real handler. */
  const insertTerminalJob = (
    kind: string, ageDays: number, idempotencyKey: string | null, state: 'done' | 'dead' = 'done',
  ): Promise<string> =>
    t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO jobs (kind, state, idempotency_key, completed_at, run_after)
       VALUES ($1, $2, $3, now() - ($4 || ' days')::interval, now())
       RETURNING id`,
      [kind, state, idempotencyKey, ageDays])).rows[0]!.id);

  const stillExists = async (id: string): Promise<boolean> => {
    const r = await t.db.withSystem((tx) => tx.query(`SELECT 1 FROM jobs WHERE id = $1`, [id]));
    return (r.rowCount ?? 0) > 0;
  };

  it('a plain terminal job (no idempotency key) purges once past the TTL', async () => {
    const fresh = await insertTerminalJob('jr_plain', 1, null);
    const stale = await insertTerminalJob('jr_plain', 31, null);
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, 3_600_000));
    assert.equal(await stillExists(fresh), true, 'a job 1 day old must survive a 30-day TTL');
    assert.equal(await stillExists(stale), false, 'a job 31 days old must be purged by a 30-day TTL');
  });

  it('a queued/running job is NEVER purged regardless of age (only done/dead are terminal)', async () => {
    const running = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO jobs (kind, state, run_after) VALUES ('jr_running', 'running', now() - interval '365 days') RETURNING id`,
    )).rows[0]!.id);
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, 3_600_000));
    assert.equal(await stillExists(running), true, 'a non-terminal job must never be swept by retention');
  });

  it('a window-* row, interval UNCHANGED, reduces to the plain age rule', async () => {
    const intervalMs = 3_600_000; // 1 hour, matching PURGE_INTERVAL_MS's default
    // A window index whose IMPLIED time under this same interval is ~40 days ago.
    const oldWindow = Math.floor((Date.now() - 40 * 86_400_000) / intervalMs);
    const recentWindow = Math.floor((Date.now() - 1 * 86_400_000) / intervalMs);
    const old = await insertTerminalJob('jr_window_same', 40, `window-${oldWindow}`);
    const recent = await insertTerminalJob('jr_window_same', 1, `window-${recentWindow}`);
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, intervalMs));
    assert.equal(await stillExists(old), false, 'unchanged interval: a 40-day-old window row must purge past a 30-day TTL');
    assert.equal(await stillExists(recent), true, 'unchanged interval: a 1-day-old window row must survive a 30-day TTL');
  });

  it('BOTH WAYS — the boundary migration 0100 exists to protect: an interval INCREASE must extend protection, and an unchanged interval must not', async () => {
    // This window number was computed under a SMALL interval (1 minute) long enough ago that its
    // completed_at is already 40 days past — ordinarily well past a 30-day TTL.
    const smallIntervalMs = 60_000;
    const windowIndex = Math.floor((Date.now() - 40 * 86_400_000) / smallIntervalMs);
    const row = await insertTerminalJob('jr_window_grow_a', 40, `window-${windowIndex}`);

    // THE PROTECTED DIRECTION FIRST, while `row` is the only thing this window number names.
    // `purge_expired_jobs` has no `kind` filter — it is a blanket sweep of the whole table — so
    // this order matters: reinterpreting under a MUCH LARGER interval must NOT delete it, even
    // though `completed_at` alone is 40 days past a 30-day TTL. `windowIndex * largeInterval`
    // lands far more recently than `windowIndex * smallInterval` did, which is the whole point:
    // the row looks "too recent to purge" because the scheduler, using the NEW interval, could
    // still recompute this exact window number well into the future.
    const largeIntervalMs = smallIntervalMs * 100_000; // ~69 days per window
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, largeIntervalMs));
    assert.equal(await stillExists(row), true,
      'reinterpreted under a MUCH LARGER interval, the same window row must be PROTECTED past its raw completed_at TTL — ' +
      'deleting it here is exactly the "re-opens the window" bug migration 0100 was written to prevent');

    // THE CONTROL, on a SEPARATE row sharing the identical window number (a different `kind` —
    // `jobs_idempotency_window_forever` is unique per (kind, idempotency_key), exactly as the
    // real scheduler shares one window index across several kinds each tick): reinterpreted
    // under the SAME (small) interval it was "created" under, the implied time agrees with
    // `completed_at` — both say "40 days old" — so ordinary TTL logic purges it. This is what
    // proves the FIRST assertion was really about interval reinterpretation, not a bug that
    // protects every window-* row unconditionally.
    const control = await insertTerminalJob('jr_window_grow_b', 40, `window-${windowIndex}`);
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, smallIntervalMs));
    assert.equal(await stillExists(control), false,
      'reinterpreted under the interval it was created with, a 40-day-old window row must purge normally');

    // And `row` itself — untouched by the control's purge call above, since ITS window number
    // reinterpreted under `smallIntervalMs` also reads as 40 days old — confirms the SAME thing
    // the control does, on the original row: nothing here protects a window-* row forever,
    // only until its number can no longer collide.
    assert.equal(await stillExists(row), false,
      'the original row, reinterpreted under the SAME small interval it was created with, must ALSO purge now — ' +
      'proving the earlier survival was about the interval used, not a blanket exemption');
  });

  it('a malformed window-like key (not `window-<digits>`) is governed by plain age, not the window horizon', async () => {
    const malformed = await insertTerminalJob('jr_malformed', 40, 'window-not-a-number');
    await t.db.withSystem((tx) => purgeExpiredJobs(tx, 30, 3_600_000));
    assert.equal(await stillExists(malformed), false, 'a key that only LOOKS like a window key must not get special protection');
  });
});
