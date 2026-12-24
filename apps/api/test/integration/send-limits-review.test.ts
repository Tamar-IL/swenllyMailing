/**
 * The limit, again: what a review of the first fix found (second chains, two workers passing the cap, a lost lease,
 * holds, a rolling quota, a provider outage, an import that stopped). Fake provider, manual clock, real database.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api, signIn } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { importOwner, mapEmailColumn, readyBody, type BatchView } from '../helpers/imports.ts';
import { broadcastById, broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { PermanentError, RateLimitedError, TransientError } from '../../src/lib/errors.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';
import { createWorker } from '../../src/jobs/worker.ts';
import { sendBroadcastHandler } from '../../src/jobs/handlers/sendBroadcast.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { reserveRoom, sendingCapacity, type SendingDeps } from '../../src/domain/delivery/capacity.ts';
import { createBrevoOutbound } from '../../src/adapters/brevo/outbound.ts';
import { createSesOutbound } from '../../src/adapters/ses/outbound.ts';
import type { OutboundMessage } from '../../src/ports/types.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });

/** `fail` decides, per message, what the provider answers instead of accepting. */
async function setup(label: string, readers: number, opts: { limit?: number; start?: string; env?: Record<string, string> } = {}) {
  const clock = manualClock(opts.start ?? '2026-09-08T09:00:00.000Z');
  const base = baseScenario('default');
  const t = await createTestApp({ label, clock, env: { WORKER_BATCH_SIZE: '1', ...opts.env }, scenario: { ...base, outbound: { ...base.outbound, dailyBudget: 1_000_000 } } });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  await configureSender(t.db, shop.id);
  for (let i = 1; i <= readers; i++) await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `r${i}`);
  await t.db.withSystem((tx) => tx.query(`DELETE FROM outbound_handoffs`));
  if (opts.limit) await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = $2 WHERE id = $1`, [shop.id, opts.limit]));
  const ctl: { fail: (m: OutboundMessage) => Error | null | Promise<Error | null>; calls: string[] } = { fail: () => null, calls: [] };
  const accepted: OutboundMessage[] = [];
  const real = t.outbound.send.bind(t.outbound);
  t.outbound.send = async (msg) => {
    ctl.calls.push(msg.to);
    const err = await ctl.fail(msg);
    if (err) throw err;
    accepted.push(msg);
    return real(msg);
  };
  const to = (subject: string) => accepted.filter((m) => m.subject.includes(subject)).map((m) => m.to);
  const worker = (workerId: string, staleAfterMs = 10 * 60_000) => createWorker({
    queue: t.app.queue, clock, logger: silentLogger(), workerId, batchSize: 1, idleMs: 10, staleAfterMs,
    handlers: { send_broadcast: sendBroadcastHandler({ db: t.db, queue: t.app.queue, clock, logger: silentLogger(), outboundMail: t.app.ports.outboundMail,
      compose: t.app.compose, lanes: t.app.lanes, blobStore: t.app.ports.blobStore, alertWindowSeconds: 3600, restPause: false,
      pace: { windowStartHour: 8, configDailyCap: 300, sendBatch: 50, staleSendingMinutes: 15, maxSendAttempts: 3, reservePercent: 5 } }) },
  });
  const sending: SendingDeps = { db: t.db, outboundMail: t.app.ports.outboundMail, billingEnabled: false, windowStartHour: 8, configDailyCap: 300, reservePercent: 5 };
  const waitingJobs = () => t.db.withSystem(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'send_broadcast' AND state = 'queued'`)).rows[0]!.n);
  const stalledAlerts = () => t.db.withSystem(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'send_operator_alert' AND payload ->> 'class' = 'broadcast.stalled'`)).rows[0]!.n);
  return { t, clock, shop, ctl, accepted, to, worker, sending, waitingJobs, stalledAlerts };
}

describe('an automation message under a lasting 429', () => {
  it('asks the provider once an hour and keeps one waiting job, however often the sweep runs', async () => {
    const s = await setup('rv-auto', 0, { start: '2026-11-10T09:00:00.000Z' });
    const owner = await signIn(s.t, s.shop);
    const a = (await api<{ automation: { id: string } }>(s.t, owner, 'POST', '/api/automations', { name: 'x', trigger: { kind: 'subscribed' } })).body.automation;
    await api(s.t, owner, 'POST', `/api/automations/${a.id}/steps`, { kind: 'message', subject: 'AUTOSTEP', delayMinutes: 0, bodyText: 'hello there' });
    const v = (await api<{ automation: { reviewDigest: string } }>(s.t, owner, 'GET', `/api/automations/${a.id}`)).body.automation;
    await api(s.t, owner, 'POST', `/api/automations/${a.id}/activate`, { reviewDigest: v.reviewDigest, acknowledgeWarnings: true });
    await s.clock.advance(60_000);
    let refuse = true;
    let asked = 0;
    s.ctl.fail = (m) => { if (!m.subject.includes('AUTOSTEP')) return null; asked++; return refuse ? new RateLimitedError('fake-outbound', HOUR) : null; };
    for (let i = 1; i <= 3; i++) await subscribeAndConfirm(s.t, s.shop, `r${i}@reader.example`);
    for (let step = 1; step <= 240; step++) {
      await sweepAutomations(s.t.db, s.t.app.queue, s.clock.now(), { billingEnabled: false, restPause: false, onError: (_i, e) => { throw e; } });
      await s.t.app.worker.drain(1000);
      // Uneven steps, so that two equal keys cannot hide a second chain.
      await s.clock.advance(60_000 + ((step * 7919) % 97));
      assert.ok(await s.waitingJobs() <= 1, `one waiting job at minute ${step}`);
    }
    assert.ok(asked <= 5, `about one call an hour over four hours, saw ${asked}`);
    const made = await s.t.db.withSystem(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'send_broadcast'`)).rows[0]!.n);
    assert.ok(made <= 12, `the sweep adds no job of its own while one waits, saw ${made} jobs`);
    refuse = false;
    await s.clock.advance(HOUR); await s.t.app.worker.drain(1000);
    assert.deepEqual([s.to('AUTOSTEP').length, new Set(s.to('AUTOSTEP')).size], [3, 3]);
  });
});

describe('two workers, two mailings, one limit', () => {
  it('never hand over more than the day allows, and still finish', async () => {
    const s = await setup('rv-two', 25, { limit: 20 });
    s.ctl.fail = async () => { await new Promise((r) => setTimeout(r, 15)); return null; };
    await composeBroadcast(s.t, s.shop.id, { subject: 'AAA' });
    await composeBroadcast(s.t, s.shop.id, { subject: 'BBB' });
    const a = s.worker('a'); const b = s.worker('b');
    await Promise.all([a.drain(), b.drain()]);
    assert.equal(s.accepted.length, 19, 'twenty, less the one kept for confirmations');
    for (let day = 0; day < 4; day++) { await s.clock.advance(DAY); await Promise.all([a.drain(), b.drain()]); }
    assert.deepEqual([s.to('AAA').length, new Set(s.to('AAA')).size, s.to('BBB').length, new Set(s.to('BBB')).size], [25, 25, 25, 25]);
  });

  it('a hold whose worker died gives the room back after the stale window', async () => {
    const s = await setup('rv-hold', 0, { limit: 20 });
    const first = await reserveRoom(s.sending, s.shop.id, s.clock.now(), 50, 15 * 60_000);
    assert.equal(first.n, 19);
    assert.equal((await reserveRoom(s.sending, s.shop.id, s.clock.now(), 50, 15 * 60_000)).n, 0, 'taken');
    await s.clock.advance(16 * 60_000);
    assert.equal((await sendingCapacity(s.sending, s.shop.id, s.clock.now())).roomToday, 19, 'the screen sees the room back too');
    assert.equal((await reserveRoom(s.sending, s.shop.id, s.clock.now(), 50, 15 * 60_000)).n, 19);
  });
});

describe('a worker that is slow, not dead, and loses its lease', () => {
  it('the second worker takes the job and nobody is mailed twice', async () => {
    const s = await setup('rv-lease', 6, { limit: 100 });
    let release!: () => void; let started!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inFlight = new Promise<void>((r) => { started = r; });
    let first = true;
    s.ctl.fail = async () => { if (first) { first = false; started(); await gate; } return null; };
    await composeBroadcast(s.t, s.shop.id, { subject: 'איטי' });
    const a = s.worker('slow'); const b = s.worker('second');
    const running = a.drain();
    await inFlight;
    await s.clock.advance(11 * 60_000);      // past the lease, inside the 15-minute stale window of a claimed person
    await b.drain(); await s.clock.advance(5000); await b.drain();
    release(); await running;
    for (let i = 0; i < 3; i++) { await s.clock.advance(20 * 60_000); await b.drain(); }
    assert.deepEqual([s.to('איטי').length, new Set(s.to('איטי')).size], [6, 6]);
  });
});

describe('pause and cancel while waiting', () => {
  it('a job that arrives during the wait (a resume, the safety net) does not ask the provider early', async () => {
    const s = await setup('rv-early', 2);
    s.ctl.fail = () => new RateLimitedError('fake-outbound', HOUR);
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'מוקדם' });
    await s.t.app.worker.drain();
    await s.t.app.queue.enqueueStandalone({ kind: 'send_broadcast', tenantId: s.shop.id, payload: { broadcastId: broadcast.id }, idempotencyKey: 'early' });
    await s.t.app.worker.drain();
    assert.equal(s.ctl.calls.length, 1);
    assert.equal(await s.waitingJobs(), 1);
  });

  it('a cancelled mailing never asks the provider again', async () => {
    const s = await setup('rv-cancel', 3);
    s.ctl.fail = () => new RateLimitedError('fake-outbound', HOUR);
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'ביטול' });
    await s.t.app.worker.drain();
    const owner = await signIn(s.t, s.shop);
    const res = await api(s.t, owner, 'POST', `/api/broadcasts/${broadcast.id}/cancel`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    s.ctl.fail = () => null;
    await s.clock.advance(2 * HOUR); await s.t.app.worker.drain();
    assert.equal(s.ctl.calls.filter((c) => c.startsWith('reader')).length, 1, 'the one refused call, before the cancel');
    assert.equal((await broadcastById(s.t.db, s.shop.id, broadcast.id))?.status, 'cancelled');
    assert.equal(await s.waitingJobs(), 0);
  });

  it('a paused account waits, and carries on when resumed without a false alert', async () => {
    const s = await setup('rv-pause', 3);
    s.ctl.fail = () => new RateLimitedError('fake-outbound', HOUR);
    await composeBroadcast(s.t, s.shop.id, { subject: 'עצירה' });
    await s.t.app.worker.drain();
    await s.t.db.withSystem((tx) => tx.query(`UPDATE tenants SET outbound_paused_at = $2, outbound_paused_reason = 'test' WHERE id = $1`, [s.shop.id, s.clock.now()]));
    for (let i = 0; i < 30; i++) { await s.clock.advance(HOUR); await s.t.app.worker.drain(); }
    assert.equal(s.ctl.calls.length, 1, 'no call while paused');
    await s.t.db.withSystem((tx) => tx.query(`UPDATE tenants SET outbound_paused_at = NULL, outbound_paused_reason = NULL WHERE id = $1`, [s.shop.id]));
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    assert.equal(await s.stalledAlerts(), 0, 'thirty hours paused are not a day of refusals');
    s.ctl.fail = () => null;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    assert.equal(s.to('עצירה').length, 3);
  });
});

describe('Shabbat on top of a wait', () => {
  it('asks nothing during Shabbat, raises no false alert, and sends afterwards', async () => {
    const s = await setup('rv-shabbat', 3, { start: '2026-11-13T09:00:00.000Z', env: { BROADCAST_REST_PAUSE: 'true' } });
    s.ctl.fail = () => new RateLimitedError('fake-outbound', HOUR);
    await composeBroadcast(s.t, s.shop.id, { subject: 'שבת' });
    await s.t.app.worker.drain();
    const askedAt: number[] = [];
    for (let i = 0; i < 40; i++) {
      await s.clock.advance(HOUR);
      const n = s.ctl.calls.length;
      await s.t.app.worker.drain();
      if (s.ctl.calls.length > n) askedAt.push(s.clock.epochMs());
    }
    const shabbat = askedAt.filter((at) => at > Date.parse('2026-11-13T15:00:00Z') && at < Date.parse('2026-11-14T15:00:00Z'));
    assert.deepEqual(shabbat, []);
    assert.equal(await s.stalledAlerts(), 0);
    s.ctl.fail = () => null;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    assert.equal(s.to('שבת').length, 3);
  });
});

describe('how the provider counts its day', () => {
  it('SES counts a rolling 24 hours, Brevo a calendar day', () => {
    const ses = createSesOutbound({ region: 'eu-central-1', configurationSet: 'x', snsTopicArn: 'arn:aws:sns:eu-central-1:1:x', maxSendRate: 1, dailyBudget: 1, maxAttachmentBytes: 1, platformMailDomain: 'x.test', client: null } as never);
    const brevo = createBrevoOutbound({ apiKey: null, webhookToken: null, maxAttachmentBytes: 1, dailyBudget: 1 } as never);
    assert.equal(ses.senderCapabilities().quotaWindow, 'rolling_24h');
    assert.equal(brevo.senderCapabilities().quotaWindow, 'calendar_day');
  });

  for (const quotaWindow of ['calendar_day', 'rolling_24h'] as const) {
    it(`${quotaWindow}: room used at 07:00 is ${quotaWindow === 'calendar_day' ? 'back at 08:00' : 'back a day later'}`, async () => {
      const s = await setup(`rv-${quotaWindow}`, 8, { start: '2026-09-08T04:00:00.000Z' });   // 07:00 in Israel
      const port = s.t.app.ports.outboundMail;
      const caps = port.senderCapabilities();
      port.senderCapabilities = () => ({ ...caps, dailyBudget: 5, quotaWindow });
      await composeBroadcast(s.t, s.shop.id, { subject: 'חלון' });
      await s.t.app.worker.drain();
      assert.equal(s.to('חלון').length, 4, 'five, less the one kept back');
      await s.clock.advance(2 * HOUR); await s.t.app.worker.drain();          // 09:00, after our own day turned
      assert.equal(s.to('חלון').length, quotaWindow === 'calendar_day' ? 8 : 4);
      await s.clock.advance(22 * HOUR + 60_000); await s.t.app.worker.drain();
      assert.equal(s.to('חלון').length, 8);
      assert.equal((await sendingCapacity(s.sending, s.shop.id, s.clock.now())).dailyLimit, 5);
    });
  }
});

describe('the provider is down', () => {
  it('fails nobody however long it lasts; an address the provider refuses fails at once', async () => {
    const s = await setup('rv-outage', 4);
    let down = true;
    s.ctl.fail = (m) => {
      if (down) return new TransientError('fake-outbound', 'send returned 503');
      return m.to.startsWith('reader2@') ? new PermanentError('fake-outbound', 'bad address') : null;
    };
    const { broadcast } = await composeBroadcast(s.t, s.shop.id, { subject: 'תקלה' });
    await s.t.app.worker.drain();
    for (let i = 0; i < 20; i++) { await s.clock.advance(HOUR); await s.t.app.worker.drain(); }
    let rows = await broadcastRecipients(s.t.db, s.shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => [r.status, r.sendAttempts]), Array(4).fill(['queued', 0]));
    down = false;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    rows = await broadcastRecipients(s.t.db, s.shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => r.status).sort(), ['failed', 'sent', 'sent', 'sent']);
  });

  it('a confirmation waits out the outage', async () => {
    const s = await setup('rv-outage-mail', 0);
    let down = true;
    s.ctl.fail = () => (down ? new TransientError('fake-outbound', 'connection refused') : null);
    await deliverInbound(s.t, { to: s.shop.address('+subscribe'), from: 'new@reader.example', body: 'הצטרפות', messageId: '<o1>' });
    await s.t.app.worker.drain();
    for (let i = 0; i < 60; i++) { await s.clock.advance(HOUR); await s.t.app.worker.drain(); }
    down = false;
    await s.clock.advance(HOUR); await s.t.app.worker.drain();
    assert.equal(s.accepted.filter((m) => m.to === 'new@reader.example').length, 1);
  });
});

describe('an import whose job stopped', () => {
  const kill = (t: TestApp) => t.db.withSystem((tx) => tx.query(`UPDATE jobs SET state = 'dead', completed_at = now() WHERE kind LIKE 'import_%' AND state = 'queued'`));

  it('shows as stopped, and "try again" finishes it, at the reading step and at the sending step', async () => {
    const t = await createTestApp({ label: 'rv-import', clock: manualClock(), env: { IMPORT_COMMIT_ENABLED: 'true' } });
    apps.push(t);
    const shop = await createTenant(t.db, 'shop');
    const owner = await importOwner(t, shop);
    const get = async (id: string) => (await api<BatchView & { stalled: boolean }>(t, owner, 'GET', `/api/imports/${id}`)).body;
    const retry = (id: string) => api<BatchView & { stalled: boolean }>(t, owner, 'POST', `/api/imports/${id}/retry`, {});

    const up = (await api<BatchView>(t, owner, 'POST', '/api/imports/paste', { text: 'a@lists.example\nb@lists.example' })).body;
    assert.equal((await get(up.id)).stalled, false, 'a queued job is working on it');
    assert.equal((await retry(up.id)).status, 409);
    await kill(t);
    assert.equal((await get(up.id)).stalled, true);
    assert.equal((await retry(up.id)).status, 200);
    await t.app.worker.drain();
    assert.equal((await get(up.id)).status, 'staged');

    const mapped = await mapEmailColumn(t, owner, up.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${up.id}/ready`, readyBody(mapped));
    await api(t, owner, 'POST', `/api/imports/${up.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    await kill(t);
    const stopped = await get(up.id);
    assert.deepEqual([stopped.status, stopped.stalled], ['committing', true]);
    assert.equal((await retry(up.id)).status, 200);
    await t.app.worker.drain();
    assert.equal((await get(up.id)).status, 'committed');
  });
});
