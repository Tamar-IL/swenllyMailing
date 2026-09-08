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
 * ticking inside the same window computes the identical key and `jobs_idempotency`'s unique
 * `(kind, idempotency_key)` index — not an in-process flag — is what collapses concurrent
 * schedulers into one row. The last test below proves that directly.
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

    // Backdate the deadline, exactly as AC-S5 does — this is the ONLY hand-written SQL in this
    // file; enqueueing the purge job itself is never done here.
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE subscribers SET pending_expires_at = now() - interval '1 day' WHERE email = 'stale@example.com'::citext`));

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
