/**
 * apps/api/test/integration/job-reaper.test.ts — decision E2, the stale-lease reaper.
 *
 * THE GAP THIS CLOSES. `claim` commits immediately, so nothing holds a database lock while a
 * handler runs. That is deliberate (a provider round trip must never sit inside a lock) and it
 * has one consequence: if the process dies mid-job, NOTHING puts the row back. It stays
 * `running` forever, and for `send_broadcast` the broadcast stays `sending` forever with the
 * owner watching a number that has stopped moving. Round 5 called it a live-bring-up blocker.
 *
 * HOW "the worker died" IS SIMULATED, and why it is honest rather than staged. The worker is
 * driven for real — real claim, real handler, real sends — and only the LAST step, the one that
 * marks the job finished, is prevented from happening. That is precisely what a SIGKILL between
 * the handler returning and `complete()` committing looks like from the database's side: work
 * done, job still `running`, lease never released. No row is hand-written into a crashed shape.
 *
 * The broadcast case is the one that matters. When the reclaimed job runs, it runs the SAME
 * handler over the SAME broadcast from the top — so every per-recipient idempotency guard has to
 * hold across the reclaim, or two people get the message twice.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { enqueueMail } from '../../src/domain/mail/send.ts';
import type { JobRecord, Queue } from '../../src/jobs/queue.ts';
import {
  broadcastById, broadcastRecipients, composeBroadcast, configureSender, outboundSends,
  subscribeAndConfirm,
} from '../helpers/broadcast.ts';

const START = '2026-09-08T09:00:00.000Z';
/** Short enough to be readable in a test, long enough that nothing expires by accident. */
const STALE_AFTER_MS = 60_000;

type JobRow = {
  id: string; kind: string; state: string; attempts: number;
  lockedBy: string | null; lastError: string | null;
};

const jobsIn = (t: TestApp, kind?: string): Promise<JobRow[]> =>
  t.db.withSystem(async (tx) => (await tx.query<{
    id: string; kind: string; state: string; attempts: number;
    locked_by: string | null; last_error: string | null;
  }>(
    `SELECT id, kind, state::text AS state, attempts, locked_by, last_error
       FROM jobs WHERE ($1::text IS NULL OR kind = $1::text) ORDER BY id`, [kind ?? null])).rows
    .map((r) => ({
      id: r.id, kind: r.kind, state: r.state, attempts: r.attempts,
      lockedBy: r.locked_by, lastError: r.last_error,
    })));

/**
 * Run one worker tick with the "job finished" write suppressed — the process dying between the
 * handler returning and the queue being told. Everything before that point really happens.
 */
async function tickThenDie(t: TestApp): Promise<void> {
  const queue = t.app.queue as Queue & { complete: Queue['complete']; fail: Queue['fail'] };
  const realComplete = queue.complete;
  const realFail = queue.fail;
  queue.complete = async () => true;
  queue.fail = async () => true;
  try { await t.app.worker.tick(); }
  finally { queue.complete = realComplete; queue.fail = realFail; }
}

describe('E2: a job whose worker died is reclaimed, not wedged forever', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({
      label: 'reaper',
      clock,
      // Two recipients per run, so one run leaves real work behind and the reclaim has something
      // to get wrong.
      env: { JOB_STALE_AFTER_MS: String(STALE_AFTER_MS), BROADCAST_SEND_BATCH: '2' },
    });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 5; i++) await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `r${i}`);
  });
  after(async () => { await t?.drop(); });

  it('leaves a live lease alone — an in-flight job is not somebody else\'s to take', async () => {
    await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, {
      templateId: 'confirm_clarification', to: 'live@shop.example', tenantId: shop.id,
      replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {},
    }));
    const [claimed] = await t.app.queue.claim(1, 'worker-still-alive');
    assert.ok(claimed, 'the job must be claimable');

    await clock.advance(STALE_AFTER_MS - 1_000);
    assert.deepEqual(await t.app.queue.reapStale(STALE_AFTER_MS), { requeued: 0, dead: 0 },
      'a lease that has not expired is not stale, whatever the sweep would like to believe');

    // And it still belongs to the worker that took it, so that worker can still finish it.
    assert.equal(await t.app.queue.complete(claimed!), true);
    assert.equal((await jobsIn(t, 'send_mail')).find((j) => j.id === claimed!.id)?.state, 'done');
  });

  it('returns an expired lease to `queued` with attempts preserved, and the job then runs', async () => {
    await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, {
      templateId: 'confirm_clarification', to: 'reclaimed@shop.example', tenantId: shop.id,
      replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {},
    }));
    const [dying] = await t.app.queue.claim(1, 'worker-about-to-die');
    assert.ok(dying);
    assert.equal(dying!.attempts, 1, 'the claim itself is attempt 1');
    assert.equal(t.outbound.to('reclaimed@shop.example').length, 0, 'the dead worker never sent it');

    await clock.advance(STALE_AFTER_MS + 1_000);
    assert.deepEqual(await t.app.queue.reapStale(STALE_AFTER_MS), { requeued: 1, dead: 0 });

    const after = (await jobsIn(t, 'send_mail')).find((j) => j.id === dying!.id)!;
    assert.equal(after.state, 'queued');
    assert.equal(after.attempts, 1,
      'the reclaim is not itself an attempt — the next claim increments, so the budget still shrinks by one per run');
    assert.equal(after.lockedBy, null, 'the lease is released, which is what fences the old holder off');
    assert.match(after.lastError ?? '', /StaleLease/);

    // The reclaim re-queues with the same backoff a failure would get, so a job that kills its
    // worker every time cannot hot-loop.
    await clock.advance(5_000);
    await t.app.worker.drain();
    assert.equal(t.outbound.to('reclaimed@shop.example').length, 1, 'the message finally reached the recipient');
  });

  it('fences the dead worker off: a zombie that comes back cannot close a job it no longer holds', async () => {
    await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, {
      templateId: 'confirm_clarification', to: 'zombie@shop.example', tenantId: shop.id,
      replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {},
    }));
    const [zombie] = await t.app.queue.claim(1, 'worker-presumed-dead');
    assert.ok(zombie);

    await clock.advance(STALE_AFTER_MS + 1_000);
    await t.app.queue.reapStale(STALE_AFTER_MS);

    // The "dead" worker was only slow. Its writes must land on nothing.
    assert.equal(await t.app.queue.complete(zombie!), false, 'complete() must be fenced off');
    assert.equal(await t.app.queue.fail(zombie!, new Error('too late'), null), false, 'fail() must be fenced off');

    const row = (await jobsIn(t, 'send_mail')).find((j) => j.id === zombie!.id)!;
    assert.equal(row.state, 'queued', 'the job still belongs to whoever claims it next');
  });

  it('respects max_attempts: a stale job with nothing left in the budget is retired, not reclaimed', async () => {
    const id = await t.db.withSystem((tx) => t.app.queue.enqueue(tx, {
      kind: 'send_mail', tenantId: shop.id, maxAttempts: 1,
      payload: {
        templateId: 'confirm_clarification', to: 'lastchance@shop.example', tenantId: shop.id,
        replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {},
      },
    }));
    assert.ok(id);
    const claimed = (await t.app.queue.claim(10, 'worker-final-breath')).find((j) => j.id === id);
    assert.ok(claimed, 'the one-attempt job must have been claimed');

    await clock.advance(STALE_AFTER_MS + 1_000);
    assert.deepEqual(await t.app.queue.reapStale(STALE_AFTER_MS), { requeued: 0, dead: 1 },
      'attempts spent means dead and visible, not reclaimed forever');

    const row = (await jobsIn(t, 'send_mail')).find((j) => j.id === id)!;
    assert.equal(row.state, 'dead');
    assert.match(row.lastError ?? '', /StaleLease/);

    await clock.advance(5_000);
    await t.app.worker.drain();
    assert.equal(t.outbound.to('lastchance@shop.example').length, 0, 'a dead job is not silently retried');
  });

  it('a wedged send_broadcast is reclaimed and completes — with NO duplicate sends', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור שנתקע' });

    // One real run: claims the job, sends this run's batch, re-enqueues its continuation — and
    // then the process dies before it can mark the job done.
    await tickThenDie(t);

    const wedged = (await jobsIn(t, 'send_broadcast')).filter((j) => j.state === 'running');
    assert.equal(wedged.length, 1, 'exactly one job is left holding a lease it will never release');
    const partial = await broadcastRecipients(t.db, shop.id, broadcast.id);
    const sentBeforeCrash = partial.filter((r) => r.status === 'sent').map((r) => r.email).sort();
    assert.equal(sentBeforeCrash.length, 2, 'the dead run really did send its batch — this is partial progress, not a clean slate');
    assert.equal((await broadcastById(t.db, shop.id, broadcast.id))!.status, 'sending');

    // Without the reaper this is where it stays. Prove that first.
    await t.app.worker.drain();
    assert.equal((await jobsIn(t, 'send_broadcast')).filter((j) => j.state === 'running').length, 1,
      'draining does not help: nothing can claim a job that is already `running`');

    // The sweep, then the queue as usual.
    await clock.advance(STALE_AFTER_MS + 1_000);
    const swept = await t.app.queue.reapStale(STALE_AFTER_MS);
    assert.equal(swept.requeued, 1);

    await clock.advance(5_000);
    await t.app.worker.drain();

    const done = await broadcastById(t.db, shop.id, broadcast.id);
    assert.equal(done?.status, 'sent', 'the broadcast must finish rather than wedge in `sending`');

    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.equal(rows.filter((r) => r.status === 'sent').length, 5);

    // The point of the whole exercise: the reclaimed run re-ran the same handler over the same
    // broadcast, and the two people the dead run had already served were not served again.
    const log = (await outboundSends(t.db, shop.id)).filter((r) => r.broadcastId === broadcast.id);
    assert.equal(log.length, 5, 'one send-log row per recipient, across the reclaim');
    assert.deepEqual([...new Set(log.map((r) => r.email))].sort(), log.map((r) => r.email).sort(),
      'no address may appear twice in the send log');
    for (const email of sentBeforeCrash) {
      const row = rows.find((r) => r.email === email)!;
      assert.equal(row.sendAttempts, 1, `${email} was attempted exactly once despite the reclaim`);
    }
    const wire = t.outbound.sent.filter((m) => m.subject.includes('דיוור שנתקע'));
    assert.equal(wire.length, 5, 'the provider saw five messages, not seven');
  });

  it('the worker sweeps on its own tick — the reaper is not a job that could itself get stuck', async () => {
    await t.db.withSystem((tx) => enqueueMail(tx, t.app.queue, {
      templateId: 'confirm_clarification', to: 'selfheal@shop.example', tenantId: shop.id,
      replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {},
    }));
    const [dying] = await t.app.queue.claim(1, 'worker-gone-for-good');
    assert.ok(dying);

    // Nobody calls reapStale here. The clock moves past the lease and the loop does the rest.
    await clock.advance(STALE_AFTER_MS + 2_000);
    await t.app.worker.drain();
    await clock.advance(5_000);
    await t.app.worker.drain();

    assert.equal(t.outbound.to('selfheal@shop.example').length, 1);
    const row = (await jobsIn(t, 'send_mail')).find((j: JobRow) => j.id === (dying as JobRecord).id)!;
    assert.equal(row.state, 'done');
  });
});
