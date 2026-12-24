/**
 * The provider's limit: what a tester saw stop silently. Fake provider, manual clock, real database.
 */
import type { Db } from '../../src/db/pool.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { broadcastById, broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { RateLimitedError } from '../../src/lib/errors.ts';
import { rescueStalled } from '../../src/domain/jobs/rescue.ts';
import { createWorker } from '../../src/jobs/worker.ts';
import { sendBroadcastHandler } from '../../src/jobs/handlers/sendBroadcast.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { estimateSend, sendingCapacity, type Capacity } from '../../src/domain/delivery/capacity.ts';
import type { OutboundMessage } from '../../src/ports/types.ts';

const START = '2026-09-08T09:00:00.000Z';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Setup = { t: TestApp; clock: ManualClock; shop: TestTenant; refuse: { on: boolean; retryAfterMs: number; calls: number }; accepted: () => OutboundMessage[] };

/** `limit` is the provider's daily budget; `refuse` makes the provider say 429 whatever we counted. */
async function setup(label: string, readers: number, limit = 1_000_000): Promise<Setup> {
  const clock = manualClock(START);
  const base = baseScenario('default');
  const t = await createTestApp({ label, clock, scenario: { ...base, outbound: { ...base.outbound, dailyBudget: 1_000_000 } } });
  const shop = await createTenant(t.db, 'shop');
  await configureSender(t.db, shop.id);
  for (let i = 1; i <= readers; i++) await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `r${i}`);
  await t.db.withSystem((tx) => tx.query(`DELETE FROM outbound_handoffs`));
  if (limit < 1_000_000) await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = $2 WHERE id = $1`, [shop.id, limit]));
  const refuse = { on: false, retryAfterMs: 60_000, calls: 0 };
  const real = t.outbound.send.bind(t.outbound);
  t.outbound.send = async (msg) => {
    if (refuse.on) { refuse.calls++; throw new RateLimitedError('fake-outbound', refuse.retryAfterMs); }
    return real(msg);
  };
  const skip = t.outbound.sent.length;
  return { t, clock, shop, refuse, accepted: () => t.outbound.sent.slice(skip) };
}

const jobsByState = (t: TestApp, kind: string) => t.db.withSystem(async (tx) => (await tx.query<{ state: string; attempts: number; deferrals: number }>(
  `SELECT state::text AS state, attempts, deferrals FROM jobs WHERE kind = $1 ORDER BY id`, [kind])).rows);

const mailingsTo = (messages: OutboundMessage[], subject: string) => messages.filter((m) => m.subject.includes(subject)).map((m) => m.to);

async function testMail(s: Setup): Promise<void> {
  // What "send me a test" hands the provider: one more message out of the same daily limit.
  await s.t.app.ports.outboundMail.send({ to: s.shop.ownerEmail, fromName: 'a', fromAddress: 'a@mg.swenlly.test', replyTo: 'a@mg.swenlly.test',
    subject: 'בדיקה', textBody: 'x', meter: { tenantId: s.shop.id, mailing: false } });
}

const waitLeft = async (t: { db: Db }, shopId: string, id: string, now: number): Promise<number> =>
  (await t.db.withTenant(shopId, (tx) => tx.query<{ w: Date }>('SELECT waiting_until AS w FROM broadcasts WHERE id = $1', [id]))).rows[0]!.w.getTime() - now;

describe('a limit of 10 a day, two test mails, a mailing to 22', () => {
  let s: Setup;
  before(async () => { assert.ok(clusterIsUp()); s = await setup('limit22', 22, 10); });
  after(async () => { await s?.t.drop(); });

  it('counts the test mails, sends 8, and finishes on the third day with nobody failed', async () => {
    await testMail(s); await testMail(s);
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'עדכון' });
    await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'עדכון').length, 8, 'the two tests took two of the ten');
    await s.clock.advance(DAY); await s.t.app.worker.drain();
    await s.clock.advance(DAY); await s.t.app.worker.drain();
    const to = mailingsTo(s.accepted(), 'עדכון');
    assert.equal(to.length, 22);
    assert.equal(new Set(to).size, 22, 'nobody twice');
    assert.equal((await broadcastById(s.t.db, s.shop.id, broadcast.id))?.status, 'sent');
    assert.ok((await jobsByState(s.t, 'send_broadcast')).every((j) => j.state === 'done'));
  });
});

describe('the provider answers 429 although our count has room', () => {
  let s: Setup;
  before(async () => { s = await setup('limit429', 3); });
  after(async () => { await s?.t.drop(); });

  it('marks nobody failed, burns no attempt, waits longer each time, and delivers when allowed', async () => {
    s.refuse.on = true;
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'ממתין' });
    await s.t.app.worker.drain();
    const waits: number[] = [];
    for (let i = 0; i < 12; i++) {
      const b = await broadcastById(s.t.db, s.shop.id, broadcast.id);
      assert.equal(b!.nextWindowAt, null, 'a guess is not shown as the time of the next batch');
      waits.push(await waitLeft(s.t, s.shop.id, broadcast.id, s.clock.epochMs()));
      await s.clock.advance(waits.at(-1)!); await s.t.app.worker.drain();
    }
    assert.equal(waits[0], 60_000, 'first the provider\'s own word');
    assert.ok(waits[3]! > waits[1]!, 'then longer');
    assert.ok(waits.every((w) => w <= HOUR), 'never more than an hour without a retry-after that says so');
    assert.equal(s.refuse.calls, 13, 'one refusal per try: no loop');
    let rows = await broadcastRecipients(s.t.db, s.shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => [r.status, r.sendAttempts]), Array(3).fill(['queued', 0]));
    assert.ok((await jobsByState(s.t, 'send_broadcast')).every((j) => j.state !== 'dead'));
    assert.equal((await auditRows(s.t.db, s.shop.id)).filter((r) => r.action === 'broadcast.waiting_limit').length, 1);

    s.refuse.on = false;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    rows = await broadcastRecipients(s.t.db, s.shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => r.status), Array(3).fill('sent'));
  });

  it('honours a long retry-after', async () => {
    s.refuse.on = true; s.refuse.retryAfterMs = 5 * HOUR;
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'ארוך' });
    await s.t.app.worker.drain();
    assert.equal(await waitLeft(s.t, s.shop.id, broadcast.id, s.clock.epochMs()), 5 * HOUR);
    s.refuse.on = false;
    await s.clock.advance(5 * HOUR); await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'ארוך').length, 3);
  });
});

describe('a sign-up while the limit is used up', () => {
  let s: Setup;
  before(async () => { s = await setup('limitconfirm', 0); });
  after(async () => { await s?.t.drop(); });

  it('keeps the confirmation waiting for days, keeps the person, then sends it', async () => {
    s.refuse.on = true;
    await deliverInbound(s.t, { to: s.shop.address('+subscribe'), from: 'new@reader.example', body: 'הצטרפות', messageId: '<n1>' });
    await s.t.app.worker.drain();
    for (let h = 0; h < 9 * 24; h += 1) { await s.clock.advance(HOUR); await s.t.app.worker.drain(); }
    const [job] = await jobsByState(s.t, 'send_mail');
    assert.equal(job!.state, 'queued', 'not dead after nine days of refusals');
    assert.equal(job!.attempts, 0);
    const pending = () => s.t.db.withTenant(s.shop.id, async (tx) => (await tx.query<{ e: Date }>(
      `SELECT pending_expires_at AS e FROM subscribers WHERE email = 'new@reader.example'`)).rows[0]);
    assert.ok((await pending())!.e.getTime() > s.clock.epochMs() + 6 * DAY, 'the deadline does not run while we are late');
    s.refuse.on = false;
    await s.clock.advance(DAY); await s.t.app.worker.drain();
    assert.equal(s.t.outbound.to('new@reader.example').length, 1);
  });

  it('does not send a waiting confirmation to someone who stopped meanwhile', async () => {
    s.refuse.on = true;
    await deliverInbound(s.t, { to: s.shop.address('+subscribe'), from: 'gone@reader.example', body: 'הצטרפות', messageId: '<g1>' });
    await s.t.app.worker.drain();
    await s.t.db.withTenant(s.shop.id, (tx) => tx.query(`UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = $1 WHERE email = 'gone@reader.example'`, [s.clock.now()]));
    s.refuse.on = false;
    await s.clock.advance(DAY); await s.t.app.worker.drain();
    assert.equal(s.t.outbound.to('gone@reader.example').length, 0);
  });

  it('drops a reset code that expired while waiting, with a record and no code left behind', async () => {
    s.refuse.on = true;
    await s.t.app.queue.enqueueStandalone({ kind: 'send_dashboard_mail', payload: { templateId: 'password_reset_code', to: 'o@shop.example', code: '123456', at: s.clock.now().toISOString() } });
    await s.t.app.worker.drain();
    s.refuse.on = false;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    assert.equal(s.t.outbound.to('o@shop.example').length, 0);
    const left = await s.t.db.withSystem(async (tx) => ({
      codes: (await tx.query(`SELECT 1 FROM jobs WHERE payload ? 'code'`)).rowCount,
      record: (await tx.query(`SELECT 1 FROM audit_log WHERE action = 'mail.expired_dropped'`)).rowCount,
    }));
    assert.deepEqual(left, { codes: 0, record: 1 });
  });
});

describe('the reserve: a mailing leaves room for people signing up', () => {
  let s: Setup;
  before(async () => { s = await setup('limitreserve', 25, 20); });
  after(async () => { await s?.t.drop(); });

  it('sends 19 of a limit of 20, and the confirmation goes the same day', async () => {
    await composeBroadcast(s.t, s.shop.id, { subject: 'גדול' });
    await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'גדול').length, 19);
    await deliverInbound(s.t, { to: s.shop.address('+subscribe'), from: 'late@reader.example', body: 'הצטרפות', messageId: '<l1>' });
    await s.t.app.worker.drain();
    assert.equal(s.t.outbound.to('late@reader.example').length, 1);
    assert.equal(s.accepted().length, 20);
  });

  it('two workers on one window never pass the limit or mail twice', async () => {
    await s.clock.advance(DAY);
    const second = createWorker({
      queue: s.t.app.queue, clock: s.clock, logger: silentLogger(), workerId: 'w2', batchSize: 5, idleMs: 10, staleAfterMs: HOUR,
      handlers: { send_broadcast: sendBroadcastHandler({
        db: s.t.db, queue: s.t.app.queue, clock: s.clock, logger: silentLogger(), outboundMail: s.t.app.ports.outboundMail, compose: s.t.app.compose,
        lanes: s.t.app.lanes, blobStore: s.t.app.ports.blobStore, alertWindowSeconds: 3600, restPause: false,
        pace: { windowStartHour: 8, configDailyCap: 300, sendBatch: 2, staleSendingMinutes: 15, maxSendAttempts: 3, reservePercent: 5 },
      }) },
    });
    await Promise.all([s.t.app.worker.drain(), second.drain()]);
    const to = mailingsTo(s.accepted(), 'גדול');
    assert.equal(new Set(to).size, to.length);
    assert.equal(to.length, 25);
  });
});

describe('the safety net', () => {
  let s: Setup;
  before(async () => { s = await setup('limitrescue', 4); });
  after(async () => { await s?.t.drop(); });

  const rescue = () => rescueStalled(s.t.db, s.t.app.queue, s.clock.now(), { alertWindowSeconds: 3600, onError: (_t, err) => { throw err; } });

  it('restarts a mailing whose job died, once however many workers look, and mails nobody twice', async () => {
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'תקוע' });
    // The job is gone: a crash that spent its attempts, or a bug.
    await s.t.db.withSystem((tx) => tx.query(`UPDATE jobs SET state = 'dead', completed_at = $1 WHERE kind = 'send_broadcast'`, [s.clock.now()]));
    await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'תקוע').length, 0, 'without the net it stays stuck');

    const found = await Promise.all([rescue(), rescue(), rescue()]);
    assert.equal(found.reduce((a, b) => a + b, 0), 1);
    await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'תקוע').length, 4);
    assert.equal((await broadcastById(s.t.db, s.shop.id, broadcast.id))?.status, 'sent');
    assert.equal((await auditRows(s.t.db, s.shop.id)).filter((r) => r.action === 'broadcast.rescued').length, 1);
    const alerts = await s.t.db.withSystem((tx) => tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload ->> 'class' = 'broadcast.stalled'`));
    assert.equal(alerts.rowCount, 1);
    assert.equal(await rescue(), 0, 'a finished mailing is left alone');
  });

  it('a worker that crashes holding the job: the net stands back, the reaper returns it, then the net takes what the reaper buries', async () => {
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'קריסה' });
    const [held] = await s.t.app.queue.claim(1, 'crashed');
    assert.equal(held!.kind, 'send_broadcast');
    assert.equal(await rescue(), 0, 'a running job is live');
    await s.t.db.withSystem((tx) => tx.query(`UPDATE jobs SET attempts = max_attempts WHERE id = $1`, [held!.id]));
    await s.clock.advance(HOUR);
    assert.equal((await s.t.app.queue.reapStale(HOUR / 2)).dead, 1);
    assert.equal(await rescue(), 1);
    await s.t.app.worker.drain();
    assert.equal(mailingsTo(s.accepted(), 'קריסה').length, 4);
  });

  it('a job that keeps dying is restarted less and less often', async () => {
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'רעיל' });
    const kill = () => s.t.db.withSystem((tx) => tx.query(`UPDATE jobs SET state = 'dead', completed_at = $1 WHERE kind = 'send_broadcast' AND state = 'queued'`, [s.clock.now()]));
    let restarts = 0;
    for (let minute = 0; minute < 60; minute++) { await kill(); restarts += await rescue(); await s.clock.advance(60_000); }
    assert.equal(restarts, 4, 'at 0, 5, 15 and 35 minutes');
  });
});

describe('what the owner is told before sending', () => {
  const capacity = (over: Partial<Capacity>): Capacity => ({ held: 0, dailyLimit: 300, reserved: 15, usedToday: 0, roomToday: 285, perDay: 285, waitingMail: 0, committed: 0, windowEndsAt: new Date('2026-09-09T05:00:00.000Z'), ...over });
  const at = new Date(START);

  it('5,001 people at 300 a day is eighteen days, and says when it ends', () => {
    const e = estimateSend(capacity({}), 5001, at);
    assert.equal(e.days, 18);
    assert.equal(e.finishAt!.toISOString(), '2026-09-25T05:00:00.000Z');
  });
  it('counts people of other mailings first, a used-up day, and a zero limit', () => {
    assert.equal(estimateSend(capacity({ committed: 285 }), 10, at).today, 0);
    assert.equal(estimateSend(capacity({ roomToday: 0 }), 10, at).days, 1);
    assert.equal(estimateSend(capacity({}), 285, at).finishAt!.getTime(), at.getTime());
    assert.equal(estimateSend(capacity({ roomToday: 0, perDay: 0 }), 10, at).days, null);
  });
  it('sendingCapacity counts what was handed over', async () => {
    const s = await setup('limitcap', 1, 10);
    try {
      await testMail(s);
      const c = await sendingCapacity({ db: s.t.db, outboundMail: s.t.app.ports.outboundMail, billingEnabled: false, windowStartHour: 8, configDailyCap: 300, reservePercent: 5 }, s.shop.id, s.clock.now());
      assert.deepEqual([c.dailyLimit, c.usedToday, c.roomToday, c.perDay], [10, 1, 9, 9]);
    } finally { await s.t.drop(); }
  });
});
