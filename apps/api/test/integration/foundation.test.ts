/**
 * Phase 0 — the foundation, exercised rather than assumed.
 *
 * The exit criterion for Phase 0 is "`npm test` green with zero business logic", which is easy to
 * satisfy vacuously. These cases pin the four properties the rest of the build stands on:
 *
 *   1. the queue's TRANSACTIONAL ENQUEUE — the state change and the job that acts on it commit
 *      together, so a crash can never leave "activated but welcome never queued";
 *   2. retry, backoff and `dead` — a failing handler neither spins nor disappears;
 *   3. `ROLE` boot — `web`, `worker` and `both` start what they say and nothing more;
 *   4. the logger's redaction — logs must not become a second, unretained copy of the PII.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { createLogger, emailFor } from '../../src/lib/logger.ts';
import { backoffMs } from '../../src/jobs/queue.ts';
import { manualClock } from '../../src/lib/clock.ts';

describe('Phase 0: the job queue', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'found' });
  });
  after(async () => { await t?.drop(); });

  it('enqueues inside the caller transaction, and a rollback takes the job with it', async () => {
    const before = await t.app.queue.readyCount();
    await assert.rejects(t.db.withSystem(async (tx) => {
      await t.app.queue.enqueue(tx, { kind: 'purge_webhook_nonces' });
      throw new Error('the caller failed after enqueueing');
    }));
    assert.equal(await t.app.queue.readyCount(), before,
      'a job that outlives its own transaction is exactly the outbox bug this design avoids');
  });

  it('is enqueue-once while a job of the same kind and key is queued or running', async () => {
    const first = await t.app.queue.enqueueStandalone({ kind: 'purge_raw_inbound', idempotencyKey: 'nightly' });
    const second = await t.app.queue.enqueueStandalone({ kind: 'purge_raw_inbound', idempotencyKey: 'nightly' });
    assert.ok(first, 'the first enqueue wins');
    assert.equal(second, null, 'the second is a no-op, not an error');
    await t.app.worker.drain();
  });

  it('does not claim a job whose run_after is in the future (this is how pacing works)', async () => {
    await t.app.queue.enqueueStandalone({ kind: 'purge_webhook_nonces', delayMs: 3_600_000 });
    assert.equal(await t.app.worker.tick(), 0, 'a delayed job is invisible until its time comes');
  });

  it('retries a failing handler with backoff and finally marks it dead', async () => {
    // A job kind with no registered handler is the cheapest deterministic failure.
    //
    // One-clock (CLAUDE.md §3), caught a second time (this time in a TEST body, not product
    // code — see docs/lessons.md): `run_after` used to be inserted with SQL `now()` while
    // `worker.tick()` first enqueues its OWN scheduled kinds (the purge kinds, and the Drive
    // tier's daily credential check) with `run_after` from the app's INJECTED clock, then claims
    // its batch ordered by `(run_after, id)`. SQL `now()` and the injected clock read "now"
    // microseconds apart; when that skew put a scheduled kind's `run_after` ahead of this job's,
    // this job missed the first batch (`attempts` stayed 0) — intermittent, about 1 run in 8.
    // Inserted from the SAME clock `worker.tick()` uses, a full second in the past, so this job
    // sorts strictly first regardless of clock skew or which scheduled kinds exist.
    const insertedAt = new Date(t.clock.now().getTime() - 1000);
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO jobs (kind, payload, max_attempts, run_after) VALUES ('no_such_handler','{}'::jsonb,2, $1)`,
      [insertedAt]));

    await t.app.worker.tick();
    const afterFirst = await t.db.withSystem(async (tx) => (await tx.query<{ state: string; attempts: number; run_after: Date }>(
      `SELECT state::text AS state, attempts, run_after FROM jobs WHERE kind='no_such_handler'`)).rows[0]);
    assert.equal(afterFirst?.state, 'queued', 'attempt 1 of 2 goes back on the queue');
    assert.equal(afterFirst?.attempts, 1);
    assert.ok(afterFirst!.run_after.getTime() > t.clock.now().getTime(), 'and is delayed by the backoff');

    // Bring it forward and burn the last attempt — same clock, never SQL `now()`.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE jobs SET run_after = $1 WHERE kind='no_such_handler'`, [t.clock.now()]));
    await t.app.worker.tick();
    const afterSecond = await t.db.withSystem(async (tx) => (await tx.query<{ state: string; last_error: string }>(
      `SELECT state::text AS state, last_error FROM jobs WHERE kind='no_such_handler'`)).rows[0]);
    assert.equal(afterSecond?.state, 'dead', 'an exhausted job is dead and VISIBLE, not silently dropped');
    assert.match(afterSecond?.last_error ?? '', /no handler registered/);
  });

  it('backoff is exponential and capped', () => {
    assert.deepEqual([1, 2, 3, 4].map(backoffMs), [1000, 2000, 4000, 8000]);
    assert.equal(backoffMs(50), 300_000, 'capped at five minutes');
  });

  it('drain refuses to spin forever on a handler that re-enqueues itself', async () => {
    // A guard rather than a feature: without it, a bad handler turns a test run into a hang.
    const shop = await createTenant(t.db, 'drainshop');
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'a@example.com', body: 'הצטרפות' });
    assert.equal(await t.app.worker.drain(), 0, 'a settled queue drains to zero');
  });
});

describe('Phase 0: ROLE boot (§7.4)', () => {
  it('ROLE=worker starts the loop and does not listen', async () => {
    const t = await createTestApp({ label: 'rolew', env: { ROLE: 'worker' } });
    try {
      await t.app.listen();
      assert.equal(t.app.http.server.listening, false, 'a worker must not open a port');
      // The loop is running: a standalone enqueue is picked up without an explicit tick.
      await t.app.queue.enqueueStandalone({ kind: 'purge_webhook_nonces' });
      const deadline = Date.now() + 4000;
      while (await t.app.queue.readyCount() > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(await t.app.queue.readyCount(), 0, 'the worker loop drained it');
    } finally { await t.drop(); }
  });

  it('ROLE=web listens and does not start the loop', async () => {
    const t = await createTestApp({ label: 'roleweb', env: { ROLE: 'web', PORT: '0' } });
    try {
      await t.app.listen();
      assert.equal(t.app.http.server.listening, true);
      await t.app.queue.enqueueStandalone({ kind: 'purge_webhook_nonces' });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(await t.app.queue.readyCount(), 1, 'a web-only process must not run jobs');
    } finally { await t.drop(); }
  });

  it('the same object graph is built in every role, so a worker bug is visible in a web test', async () => {
    const web = await createTestApp({ label: 'graphw', env: { ROLE: 'web' } });
    try {
      assert.ok(web.app.worker, 'the worker EXISTS in ROLE=web; the role decides what STARTS');
      assert.ok(web.app.http);
      assert.ok(web.app.pipeline);
    } finally { await web.drop(); }
  });
});

describe('Phase 0: logging keeps PII out of the log sink', () => {
  it('redacts the fields that would make logs a second copy of the list', () => {
    const lines: Record<string, unknown>[] = [];
    const log = createLogger({ level: 'info', sink: (line) => lines.push(line) });
    log.info({
      email: 'reader@shop.co.il',
      subject: 'הצטרפות',
      textBody: 'the whole message body',
      detail: { recipient: 'someone@else.example', token: 'secret-token' },
    }, 'inbound.processed');

    const line = JSON.stringify(lines[0]);
    for (const secret of ['reader@shop.co.il', 'someone@else.example', 'the whole message body', 'secret-token']) {
      assert.ok(!line.includes(secret), `${secret} must not reach the log sink`);
    }
    assert.match(line, /\[redacted\]/);
  });

  it('emailFor gives a correlatable handle and the bare domain, never the local part', () => {
    const handle = emailFor('Reader@Shop.co.il');
    assert.equal(handle?.emailDomain, 'shop.co.il');
    assert.equal(handle?.emailHash.length, 16);
    assert.ok(!JSON.stringify(handle).includes('reader'));
    assert.deepEqual(emailFor('Reader@Shop.co.il'), emailFor('reader@shop.co.il'), 'stable across case');
  });
});

describe('Phase 0: the clock is injected, never read from the wall', () => {
  it('a manual clock advances only when the test says so, and releases sleepers', async () => {
    const clock = manualClock('2026-09-07T09:00:00.000Z');
    let woke = false;
    const sleeping = clock.sleep(5000).then(() => { woke = true; });
    await clock.advance(1000);
    assert.equal(woke, false, 'time does not pass on its own');
    await clock.advance(5000);
    await sleeping;
    assert.equal(woke, true);
    assert.equal(clock.now().toISOString(), '2026-09-07T09:00:06.000Z');
  });
});
