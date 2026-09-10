/**
 * apps/api/test/integration/purge-scheduler.test.ts — C-2 (critic, `docs/review/25-critic.md`).
 *
 * Before this file: the only call sites of the four purge kinds anywhere in the tree were tests
 * enqueueing them by hand (`AC-S5.pending-ttl-purge.test.ts`, `foundation.test.ts`,
 * `RT-08.webhook-triple-body-binding.test.ts`). Nothing in production ever scheduled them, so
 * AC-S5 and §9's short-retention invariant were implemented and never RAN. This file drives the
 * worker exactly the way `main.ts` does — `tick()`, on the injected clock, with NO test-side
 * enqueue anywhere below — and proves the scheduler itself is what makes an expired row disappear.
 *
 * `jobs/worker.ts`'s file header explains the mechanism: the idempotency key is derived from the
 * WINDOW INDEX (`floor(now / PURGE_INTERVAL_MS)`), not a fixed string, so every worker process
 * ticking inside the same window computes the identical key and a unique `(kind, idempotency_key)`
 * index — not an in-process flag — is what collapses concurrent schedulers into one row. The
 * "the idempotency key…" test below proves that directly.
 *
 * Migration 0100 (orchestrator-diagnosed, see `docs/lessons.md`): that index used to be ONLY
 * `jobs_idempotency` (0004), which is partial — `WHERE state IN ('queued','running')` — so a
 * window's key was free to reuse the moment its first purge job reached `done`, and the quarter-
 * window check (`purgeCheckEveryMs`) re-enqueued the SAME window up to ~5x before it rolled over.
 * "within one window, a job completing does not re-open its window" below reproduces that
 * exactly and is the regression test for the fix (`jobs_idempotency_window_forever`, no state
 * predicate at all).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { JobKind } from '../../src/jobs/queue.ts';

const START = '2026-09-08T09:00:00.000Z';
const PURGE_KINDS: JobKind[] = [
  'purge_pending_subscribers', 'purge_raw_inbound', 'purge_webhook_nonces', 'purge_outbound_sends',
];
/** Short enough that two windows fit in a readable test; the production default is one hour. */
const PURGE_INTERVAL_MS = 60_000;

const purgeJobRows = (t: TestApp): Promise<{ kind: string; state: string; idempotencyKey: string | null }[]> =>
  t.db.withSystem(async (tx) => (await tx.query<{
    kind: string; state: string; idempotency_key: string | null;
  }>(
    `SELECT kind::text AS kind, state::text AS state, idempotency_key
       FROM jobs WHERE kind::text = ANY($1::text[]) ORDER BY kind, idempotency_key`,
    [PURGE_KINDS])).rows.map((r) => ({ kind: r.kind, state: r.state, idempotencyKey: r.idempotency_key })));

describe('C-2: the worker schedules the retention purges — nothing else does', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({ label: 'purgesched', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a never-confirmed sign-up ages past its TTL with NOTHING purging it yet', async () => {
    // `deliverInbound` drains the queue itself, which is this test's FIRST tick — the scheduler
    // fires once here (nothing to reschedule until a full PURGE_INTERVAL_MS has passed), and finds
    // nothing expired yet, since `pending_expires_at` is seven days out by default.
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'stale@example.com', body: 'הצטרפות', messageId: '<w0>' });
    assert.deepEqual((await subscribers(t.db, shop.id)).map((r) => r.email), ['stale@example.com']);

    // Backdate the deadline — this is the ONLY hand-written SQL in this file; enqueueing the
    // purge job itself is never done here. One clock (CLAUDE.md §3, fix round 5): backdated
    // against the SAME injected clock the scheduled sweep now reads (`0140_one_clock_retention_
    // sweeps.sql`), not SQL now() — this manual clock starts well behind the real wall clock, so
    // a `now() - interval` backdate here would not actually be expired relative to `clock.now()`.
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE subscribers SET pending_expires_at = $1 WHERE email = 'stale@example.com'::citext`,
      [new Date(clock.epochMs() - 86_400_000)]));

    const rows = await purgeJobRows(t);
    assert.equal(rows.length, PURGE_KINDS.length, 'the first tick schedules exactly one of each kind');
    assert.ok(rows.every((r) => r.state === 'done'), `expected every purge job done, got ${JSON.stringify(rows)}`);
  });

  it('advancing exactly one PURGE_INTERVAL_MS crosses into the next window and re-schedules', async () => {
    await clock.advance(PURGE_INTERVAL_MS);
    await t.app.worker.tick();

    // S-7: /healthz reports this for a worker-carrying role — prove it actually moves.
    assert.equal(t.app.worker.lastTickAt(), clock.epochMs(), 'lastTickAt must reflect the tick that just ran');

    // No test-side enqueue anywhere above — the row is gone because the SCHEDULER ran the job,
    // which is the entire point C-2 exists to prove.
    assert.deepEqual(await subscribers(t.db, shop.id), [], 'the expired PENDING row must be gone after the scheduled tick');

    const rows = await purgeJobRows(t);
    for (const kind of PURGE_KINDS) {
      const forKind = rows.filter((r) => r.kind === kind);
      assert.equal(forKind.length, 2, `${kind} should have run exactly once per window (2 windows so far), saw ${forKind.length}`);
      assert.ok(forKind.every((r) => r.state === 'done'), `${kind}: not every run reached done: ${JSON.stringify(forKind)}`);
      assert.equal(new Set(forKind.map((r) => r.idempotencyKey)).size, 2, `${kind}: the two runs must carry two DIFFERENT window keys`);
    }
  });

  it('ticking again inside the SAME window enqueues nothing further', async () => {
    await t.app.worker.tick();
    await t.app.worker.tick();
    const rows = await purgeJobRows(t);
    for (const kind of PURGE_KINDS) {
      assert.equal(rows.filter((r) => r.kind === kind).length, 2,
        `${kind}: extra ticks inside the same window must not add a third run`);
    }
  });

  it('the idempotency key — not the in-process throttle — is what stops two workers enqueueing twice', async () => {
    // Simulates two worker PROCESSES computing the SAME window key at the SAME moment, on a
    // window neither has touched yet (a fresh one, so no earlier `done` row from this test file's
    // own ticks above can confuse the result — `jobs_idempotency` only blocks while queued/running,
    // which is exactly the race window two real workers would hit). The uniqueness lives in
    // `jobs_idempotency (kind, idempotency_key) WHERE state IN (queued,running)` (migration 0004),
    // so this holds even with no in-process throttle involved at all.
    await clock.advance(PURGE_INTERVAL_MS);
    const windowIndex = Math.floor(clock.epochMs() / PURGE_INTERVAL_MS);
    const key = `window-${windowIndex}`;
    const first = await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers', idempotencyKey: key });
    const second = await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers', idempotencyKey: key });
    assert.ok(first !== null, 'the first enqueue for a not-yet-touched window must succeed');
    assert.equal(second, null,
      'a second, concurrent enqueue for the SAME (kind, window) must be a no-op — the DB index enforces the "once" in "once per window"');
  });
});

describe('C-2 regression (migration 0100): a job reaching `done` must not re-open its window', () => {
  let t: TestApp;
  let clock: ManualClock;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({ label: 'purgewinfix', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
  });
  after(async () => { await t?.drop(); });

  it('tick -> drain (jobs complete) -> +interval/4 -> tick: each kind still ran exactly once', async () => {
    // First tick: schedules the current window AND (batch size 10 > 4 purge kinds, run_after is
    // "now" with no delay) claims and runs every one of them to `done` in the same pass — exactly
    // what the FIRST test in the describe above already relies on. Nothing here should need a
    // second `drain()` call, but make the intent explicit rather than depend on that being true.
    await t.app.worker.tick();
    await t.app.worker.drain();

    const afterFirstTick = await purgeJobRows(t);
    for (const kind of PURGE_KINDS) {
      const forKind = afterFirstTick.filter((r) => r.kind === kind);
      assert.equal(forKind.length, 1, `${kind}: expected exactly one row after the first tick, saw ${forKind.length}`);
      assert.equal(forKind[0]?.state, 'done', `${kind}: the job from the first tick must have completed`);
    }

    // Still inside the SAME window (interval/4 + 1 < interval): this is the exact quarter-window
    // re-check that used to find the window's key free again because the ONLY job that had ever
    // claimed it was now `done`, and `jobs_idempotency` stops covering a key the moment its row
    // leaves `queued`/`running`. `jobs_idempotency_window_forever` (migration 0100) has no such
    // gap — the key stays claimed for this `kind` regardless of the row's state.
    await clock.advance(Math.floor(PURGE_INTERVAL_MS / 4) + 1);
    await t.app.worker.tick();
    await t.app.worker.drain();

    const afterSecondCheck = await purgeJobRows(t);
    for (const kind of PURGE_KINDS) {
      const forKind = afterSecondCheck.filter((r) => r.kind === kind);
      assert.equal(forKind.length, 1,
        `${kind}: a quarter-window check after completion must NOT re-enqueue the same window — saw ${forKind.length} row(s)`);
      assert.equal(forKind[0]?.state, 'done');
    }
  });
});

describe('C-2 regression: two workers racing a genuinely fresh window enqueue exactly once', () => {
  let t: TestApp;
  let clock: ManualClock;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({ label: 'purgewinrace', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
  });
  after(async () => { await t?.drop(); });

  it('Promise.all — not sequential awaits — on the SAME (kind, window) key yields one survivor', async () => {
    // Unlike the "the idempotency key…" test above (sequential: `await first; await second`),
    // this fires both inserts with no ordering between them, so it is the DB's unique index —
    // not JS event-loop ordering — that has to resolve the race. A window this test file has
    // never touched, so there is no earlier `done` row to confuse a false pass.
    const windowIndex = Math.floor(clock.epochMs() / PURGE_INTERVAL_MS);
    const key = `window-${windowIndex}`;
    const kind: JobKind = 'purge_raw_inbound';

    const [a, b] = await Promise.all([
      t.app.queue.enqueueStandalone({ kind, idempotencyKey: key }),
      t.app.queue.enqueueStandalone({ kind, idempotencyKey: key }),
    ]);
    const survivors = [a, b].filter((id) => id !== null);
    assert.equal(survivors.length, 1, `exactly one of the two concurrent enqueues must survive, got ${JSON.stringify([a, b])}`);

    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE kind = $1 AND idempotency_key = $2`, [kind, key])).rows);
    assert.equal(rows[0]?.n, '1', 'exactly one job row must exist for this (kind, window) pair');

    // And the property survives completion too — drain it, then race a THIRD enqueue for the
    // identical key against the now-`done` row. This is the part `jobs_idempotency` alone could
    // never have guaranteed (it stops covering the row once it leaves queued/running).
    await t.app.worker.drain();
    const third = await t.app.queue.enqueueStandalone({ kind, idempotencyKey: key });
    assert.equal(third, null, 'a completed window job must still refuse a re-enqueue of the same (kind, window)');
  });
});
