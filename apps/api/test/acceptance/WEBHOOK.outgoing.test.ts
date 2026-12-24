/** Outgoing webhooks: recorded with the change, signed, retried, paused, and kept away from everybody else's work. */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { composeBroadcast, configureSender, flushDeliveryEvents, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { BACKOFF_MS, MAX_ATTEMPTS } from '../../src/domain/webhooks/deliver.ts';
import { randomBytes } from 'node:crypto';
import { createLocalKms } from '../../src/adapters/kms-local/keyWrap.ts';
import { sealWebhookSecret } from '../../src/domain/webhooks/service.ts';
import { createWorker } from '../../src/jobs/worker.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import type { WebhookHttpError, WebhookHttpPort } from '../../src/ports/webhookHttp.ts';

const URL_A = 'https://crm.alpha.co.il/hook?token=abc';
type Endpoint = { id: string; url: string; status: string; pausedReason: string | null; lastError: string | null; failing: boolean; previousSecretUntil: string | null };
type Delivery = { id: string; event: string; status: string; attempts: number; error: string | null; httpStatus: number | null; test: boolean; nextAttemptAt: string | null };

describe('outgoing webhooks', () => {
  let t: TestApp, a: TestTenant, b: TestTenant, sa: Session, sb: Session, clock: ManualClock;
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  let next: WebhookHttpError | null = null;
  const http: WebhookHttpPort = { post: async (r) => { calls.push(r); return { status: next === null ? 200 : next === 'http_error' ? 500 : null, error: next, durationMs: 5 }; } };
  const bodies = () => calls.map((c) => JSON.parse(c.body) as { id: string; type: string; test: boolean; occurred_at: string; data: { subscriber?: { id: string; email: string; status: string }; mailing?: Record<string, unknown> } });

  before(async () => {
    clock = manualClock('2026-06-02T09:00:00.000Z');
    t = await createTestApp({ label: 'hooks', clock, captureLogs: true, webhookHttp: http });
    a = await createTenant(t.db, 'alpha'); b = await createTenant(t.db, 'beta');
    sa = await signIn(t, a); sb = await signIn(t, b);
    await configureSender(t.db, a.id); await configureSender(t.db, b.id);
  });
  after(async () => { await t?.drop(); });

  const add = async (s: Session, url: string, events: string[]) => {
    const r = await api<{ endpoint: Endpoint; secret: string }>(t, s, 'POST', '/api/webhooks', { url, events });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { ...r.body.endpoint, secret: r.body.secret };
  };
  const drop = (s: Session, id: string) => api(t, s, 'DELETE', `/api/webhooks/${id}`);
  const log = async (s: Session, id: string) => (await api<{ rows: Delivery[]; nextCursor: string | null }>(t, s, 'GET', `/api/webhooks/${id}/deliveries`)).body.rows;
  const endpoint = async (s: Session, id: string) => (await api<{ endpoints: Endpoint[] }>(t, s, 'GET', '/api/webhooks')).body.endpoints.find((e) => e.id === id)!;
  const reset = () => { calls.length = 0; next = null; };

  it('tells the owner\'s system who joined and who left, signed, and only that account\'s', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.joined', 'subscriber.unsubscribed']);
    const other = await add(sb, 'https://crm.beta.co.il/hook', ['subscriber.joined']);
    const id = await subscribeAndConfirm(t, a, 'dina@reader.example');
    await t.app.worker.drain();
    assert.equal(calls.length, 1);
    const [first] = bodies();
    assert.deepEqual([first!.type, first!.test, first!.data.subscriber!.id, first!.data.subscriber!.email, first!.data.subscriber!.status], ['subscriber.joined', false, id, 'dina@reader.example', 'active']);
    const [, time, sig] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(calls[0]!.headers['x-swenlly-signature']!)!;
    assert.equal(sig, createHmac('sha256', hook.secret).update(`${time}.${calls[0]!.body}`).digest('hex'));
    assert.equal(Number(time), Math.floor(clock.epochMs() / 1000));
    assert.equal(calls[0]!.url, URL_A);

    // The reader leaves by mail: a different writer of the same column, and the event is there all the same.
    await deliverInbound(t, { to: a.address(), from: 'dina@reader.example', subject: 'הסר', body: 'הסר', messageId: '<bye-dina>' });
    await t.app.worker.drain();
    assert.deepEqual(bodies().map((x) => x.type), ['subscriber.joined', 'subscriber.unsubscribed']);
    assert.equal((await log(sb, other.id)).length, 0);
    await drop(sa, hook.id); await drop(sb, other.id);
  });

  it('an event is recorded in the transaction of the change: roll it back and there is none', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.bounced']);
    const id = await subscribeAndConfirm(t, a, 'rolled@reader.example');
    const move = (fail: boolean) => t.db.withTenant(a.id, async (tx) => {
      await tx.query(`UPDATE subscribers SET status = 'BOUNCED', bounced_at = $2 WHERE id = $1`, [id, clock.now()]);
      if (fail) throw new Error('undo');
    });
    await assert.rejects(move(true));
    await t.app.worker.drain();
    assert.deepEqual([(await log(sa, hook.id)).length, calls.length], [0, 0]);
    await move(false);
    await t.app.worker.drain();
    assert.deepEqual(bodies().map((x) => [x.type, x.data.subscriber!.status]), [['subscriber.bounced', 'bounced']]);
    await drop(sa, hook.id);
  });

  it('the log and the queue name no person, and somebody deleted in between is not sent', async () => {
    reset(); next = 'timeout';
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    const id = await subscribeAndConfirm(t, a, 'private@reader.example');
    await t.app.worker.drain();
    const stored = await t.db.withTenant(a.id, async (tx) => JSON.stringify([(await tx.query(`SELECT * FROM webhook_deliveries`)).rows,
      (await tx.query(`SELECT payload, last_error, idempotency_key FROM jobs WHERE kind = 'deliver_webhook'`)).rows,
      (await tx.query(`SELECT detail FROM audit_log WHERE action LIKE 'webhook_endpoint.%'`)).rows]));
    assert.doesNotMatch(stored, /reader\.example/);
    assert.doesNotMatch(stored, /token=abc|whsec_/, 'neither the address with its token nor the secret');
    assert.doesNotMatch(JSON.stringify(t.logs), /whsec_|token=abc/);
    assert.ok(!JSON.stringify((await api(t, sa, 'GET', '/api/webhooks')).body).includes(hook.secret));
    await t.db.withTenant(a.id, (tx) => tx.query(`DELETE FROM subscribers WHERE id = $1`, [id]));
    next = null;
    const before = calls.length;
    await clock.advance(BACKOFF_MS[0]! + 1000); await t.app.worker.drain();
    assert.equal(calls.length, before);
    assert.deepEqual((await log(sa, hook.id)).map((d) => [d.status, d.error]), [['skipped', 'subject_gone']]);
    await drop(sa, hook.id);
  });

  it('retries with growing waits, holds newer events back meanwhile, then delivers all of them', async () => {
    reset(); next = 'http_error';
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    await subscribeAndConfirm(t, a, 'r1@reader.example'); await t.app.worker.drain();
    assert.equal(calls.length, 1);
    for (const n of [2, 3, 4]) await subscribeAndConfirm(t, a, `r${n}@reader.example`);
    await t.app.worker.drain();
    assert.equal(calls.length, 1, 'a failing address is not tried again for every event');
    assert.equal((await endpoint(sa, hook.id)).failing, true);
    await clock.advance(BACKOFF_MS[0]! - 5000); await t.app.worker.drain();
    assert.equal(calls.length, 1);
    next = null;
    await clock.advance(6000); await t.app.worker.drain();
    assert.deepEqual(new Set(bodies().map((x) => x.data.subscriber!.email)).size, 4);
    const rows = await log(sa, hook.id);
    assert.ok(rows.every((d) => d.status === 'delivered'));
    assert.deepEqual(rows.map((d) => d.attempts).sort(), [1, 1, 1, 2], 'waiting did not use up attempts');
    // One id per event, the same on every attempt: that is how a receiver drops a copy.
    const first = bodies().filter((x) => x.data.subscriber!.email === 'r1@reader.example');
    assert.deepEqual([first.length, new Set(first.map((x) => x.id)).size], [2, 1]);
    assert.equal((await endpoint(sa, hook.id)).failing, false);
    await drop(sa, hook.id);
  });

  it('ten failures at the same moment count as one', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    for (let i = 0; i < 9; i++) await t.db.withTenant(a.id, (tx) => tx.query(`SELECT record_webhook_event($1, 'subscriber.joined', gen_random_uuid(), $2)`, [a.id, clock.now()]));
    // They must have somebody to tell about, or they are skipped before any call.
    const id = await subscribeAndConfirm(t, a, 'burst@reader.example').then((x) => x);
    await t.app.worker.drain();
    await t.db.withTenant(a.id, async (tx) => { await tx.query(`DELETE FROM webhook_deliveries`); for (let i = 0; i < 10; i++) await tx.query(`SELECT record_webhook_event($1, 'subscriber.joined', $2, $3)`, [a.id, id, clock.now()]); });
    next = 'timeout';
    await t.app.worker.drain();
    const n = await t.db.withTenant(a.id, async (tx) => (await tx.query<{ n: number }>(`SELECT consecutive_failures AS n FROM webhook_endpoints WHERE id = $1`, [hook.id])).rows[0]!.n);
    assert.equal(n, 1);
    await drop(sa, hook.id);
  });

  it('after repeated failure it stops by itself, tells the owner by mail, and starts again when asked', async () => {
    reset(); next = 'timeout';
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    await subscribeAndConfirm(t, a, 'stop@reader.example');
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) { await t.app.worker.drain(); await clock.advance(BACKOFF_MS[BACKOFF_MS.length - 1]! + 1000); }
    assert.equal(calls.length, MAX_ATTEMPTS);
    const e = await endpoint(sa, hook.id);
    assert.deepEqual([e.status, e.pausedReason, e.lastError], ['paused', 'failures', 'timeout']);
    const mail = t.outbound.sent.filter((m) => m.to === a.ownerEmail && m.subject.includes('הפסקנו לשלוח'));
    assert.equal(mail.length, 1);
    assert.ok(mail[0]!.textBody.includes('crm.alpha.co.il') && !mail[0]!.textBody.includes('token=abc'));
    // While it is off nothing is recorded for it.
    next = null; calls.length = 0;
    await subscribeAndConfirm(t, a, 'while-off@reader.example'); await t.app.worker.drain();
    assert.equal(calls.length, 0);
    sa = { ...sa, ...(await signInAgain(t, sa)) };
    assert.equal((await api<{ endpoint: Endpoint }>(t, sa, 'POST', `/api/webhooks/${hook.id}/resume`)).body.endpoint.status, 'active');
    await subscribeAndConfirm(t, a, 'back-on@reader.example'); await t.app.worker.drain();
    assert.deepEqual(bodies().map((x) => x.data.subscriber!.email), ['back-on@reader.example']);
    await drop(sa, hook.id);
  });

  it('for a day after a new secret both sign, then only the new one', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    const fresh = (await api<{ secret: string }>(t, sa, 'POST', `/api/webhooks/${hook.id}/secret`)).body.secret;
    assert.notEqual(fresh, hook.secret);
    const valid = (c: typeof calls[number], secret: string): boolean => {
      const [head, ...sigs] = c.headers['x-swenlly-signature']!.split(',');
      return sigs.includes(`v1=${createHmac('sha256', secret).update(`${head!.slice(2)}.${c.body}`).digest('hex')}`);
    };
    await subscribeAndConfirm(t, a, 'rot1@reader.example'); await t.app.worker.drain();
    assert.deepEqual([valid(calls[0]!, fresh), valid(calls[0]!, hook.secret)], [true, true]);
    await clock.advance(25 * 3_600_000); await subscribeAndConfirm(t, a, 'rot2@reader.example'); await t.app.worker.drain();
    assert.deepEqual([valid(calls[1]!, fresh), valid(calls[1]!, hook.secret)], [true, false]);
    // A sealed secret opens for its own address only; what does not open is never sent unsigned.
    await t.db.withTenant(a.id, (tx) => tx.query(`UPDATE webhook_endpoints SET secret = jsonb_set(secret, '{aad}', '"x"') WHERE id = $1`, [hook.id]));
    await subscribeAndConfirm(t, a, 'rot3@reader.example'); await t.app.worker.drain();
    assert.equal(calls.length, 2);
    assert.ok((await log(sa, hook.id)).some((d) => d.error === 'secret_unreadable'));
    await drop(sa, hook.id);
  });

  it('after our own key changed, a new secret repairs the address at once, and the old one neither signs nor blocks', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    const lost = await sealWebhookSecret(createLocalKms(randomBytes(32).toString('base64')), a.id, hook.id, 'whsec_old');
    await t.db.withTenant(a.id, (tx) => tx.query(`UPDATE webhook_endpoints SET secret = $2::jsonb WHERE id = $1`, [hook.id, lost]));
    await subscribeAndConfirm(t, a, 'lost1@reader.example'); await t.app.worker.drain();
    assert.deepEqual([calls.length, (await endpoint(sa, hook.id)).lastError], [0, 'secret_unreadable']);
    const made = (await api<{ secret: string; endpoint: Endpoint }>(t, sa, 'POST', `/api/webhooks/${hook.id}/secret`)).body;
    assert.equal((await endpoint(sa, hook.id)).previousSecretUntil, null, 'the owner is not told that an unreadable secret still works');
    await t.app.worker.drain();
    assert.equal(calls.length, 1, 'what waited goes out without waiting for the next attempt');
    assert.equal(calls[0]!.headers['x-swenlly-signature']!.split(',').length, 2);
    assert.ok((await endpoint(sa, hook.id)).failing === false && made.secret.startsWith('whsec_'));
    // The key may also change during the day in which both sign: the unreadable one is left out.
    await t.db.withTenant(a.id, (tx) => tx.query(`UPDATE webhook_endpoints SET previous_secret = $2::jsonb, previous_until = $3 WHERE id = $1`, [hook.id, lost, new Date(clock.epochMs() + 3_600_000)]));
    await subscribeAndConfirm(t, a, 'lost2@reader.example'); await t.app.worker.drain();
    assert.deepEqual([calls.length, calls[1]!.headers['x-swenlly-signature']!.split(',').length], [2, 2]);
    await drop(sa, hook.id);
  });

  it('a stopped account sends nothing, not even a test', async () => {
    reset();
    const hook = await add(sb, 'https://crm.beta.co.il/hook', ['subscriber.joined']);
    const id = await subscribeAndConfirm(t, b, 'halt@reader.example'); await t.app.worker.drain(); calls.length = 0;
    await t.db.withTenant(b.id, (tx) => tx.query(`SELECT record_webhook_event($1, 'subscriber.joined', $2, $3)`, [b.id, id, clock.now()]));
    assert.equal((await api(t, sb, 'POST', `/api/webhooks/${hook.id}/test`)).status, 200);
    const set = (status: string) => t.db.withSystem((tx) => tx.query(`UPDATE tenants SET status = $2 WHERE id = $1`, [b.id, status]));
    await set('suspended');
    try { await t.app.worker.drain(); } finally { await set('active'); }
    assert.equal(calls.length, 0);
    assert.deepEqual((await log(sb, hook.id)).map((d) => `${d.status} ${d.error}`).sort(), ['delivered null', 'skipped account_inactive', 'skipped account_inactive']);
    await drop(sb, hook.id);
  });

  it('a finished mailing and a spam complaint are told once each, with the numbers of the report', async () => {
    reset();
    const angry = await createTestApp({ label: 'hooksc', clock, scenario: scenarios.complaint(), webhookHttp: http });
    try {
      const c = await createTenant(angry.db, 'gamma'), sc = await signIn(angry, c);
      await configureSender(angry.db, c.id);
      const made = await api<{ endpoint: Endpoint }>(angry, sc, 'POST', '/api/webhooks', { url: 'https://crm.gamma.co.il/', events: ['mailing.finished', 'subscriber.complained', 'subscriber.unsubscribed'] });
      assert.equal(made.status, 200);
      const id = await subscribeAndConfirm(angry, c, 'angry@reader.example');
      const { broadcast } = await composeBroadcast(angry, c.id, { subject: 'שיעור' });
      await angry.app.worker.drain(); await flushDeliveryEvents(angry); await angry.app.worker.drain();
      const seen = bodies();
      assert.deepEqual(seen.map((x) => x.type).sort(), ['mailing.finished', 'subscriber.complained', 'subscriber.unsubscribed']);
      const m = seen.find((x) => x.type === 'mailing.finished')!.data.mailing!;
      assert.deepEqual([m['id'], (m['numbers'] as { sent: number }).sent], [broadcast.id, 1]);
      assert.equal(seen.find((x) => x.type === 'subscriber.complained')!.data.subscriber!.id, id);
    } finally { await angry.drop(); }
  });

  it('a test goes out even while off, holds nobody\'s details, and is limited', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.unsubscribed']);
    await api(t, sa, 'POST', `/api/webhooks/${hook.id}/pause`);
    assert.equal((await api(t, sa, 'POST', `/api/webhooks/${hook.id}/test`)).status, 200);
    await t.app.worker.drain();
    assert.deepEqual([bodies()[0]!.test, bodies()[0]!.data.subscriber!.email], [true, 'example@example.com']);
    next = 'http_error';
    for (let i = 0; i < 9; i++) assert.equal((await api(t, sa, 'POST', `/api/webhooks/${hook.id}/test`)).status, 200);
    assert.equal((await api<{ error: string }>(t, sa, 'POST', `/api/webhooks/${hook.id}/test`)).body.error, 'test_limit');
    await t.app.worker.drain();
    const rows = await log(sa, hook.id);
    assert.deepEqual([rows.length, rows.filter((r) => r.status === 'failed' && r.httpStatus === 500 && r.attempts === 1).length], [10, 9]);
    assert.equal((await endpoint(sa, hook.id)).pausedReason, 'owner', 'a failed test is not a failure of the address');
    await drop(sa, hook.id);
  });

  it('refuses unsafe addresses when saved, more than five, and the same one twice', async () => {
    const refused = async (body: unknown) => (await api<{ error: string }>(t, sa, 'POST', '/api/webhooks', body)).body.error;
    const events = ['subscriber.joined'];
    for (const [url, code] of [['http://crm.co.il', 'url_not_https'], ['https://127.0.0.1/', 'url_private'], ['https://[::ffff:10.0.0.1]/', 'url_private'], ['https://x.internal/', 'url_private'], ['https://crm.co.il:25/', 'url_port']] as const) assert.equal(await refused({ url, events }), code);
    assert.equal(await refused({ url: URL_A, events: ['subscriber.opened'] }), 'events_invalid');
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await add(sa, `https://crm.co.il/${i}`, events)).id);
    assert.equal(await refused({ url: 'https://crm.co.il/6', events }), 'endpoint_limit');
    assert.equal((await api<{ error: string }>(t, sa, 'PATCH', `/api/webhooks/${made[0]}`, { url: 'https://crm.co.il/1' })).body.error, 'url_taken');
    assert.equal((await api<{ error: string }>(t, sa, 'PATCH', `/api/webhooks/${made[0]}`, { url: 'https://10.0.0.1/' })).body.error, 'url_private');
    for (const id of made) await drop(sa, id);
  });

  it('runs in a lane of its own: a slow address holds up no mail', async () => {
    reset();
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    await subscribeAndConfirm(t, a, 'lane@reader.example');
    await t.db.withTenant(a.id, (tx) => tx.query(`SELECT record_webhook_event($1, 'subscriber.joined', gen_random_uuid(), $2)`, [a.id, clock.now()]));
    const n = calls.length;
    while (await t.app.worker.tick() > 0) { /* the main lane alone */ }
    const left = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM jobs WHERE kind = 'deliver_webhook' AND state = 'queued'`)).rows[0]!.n);
    assert.ok(Number(left) >= 1 && calls.length === n, 'the main lane never claims a webhook');
    await t.app.worker.drain();
    await drop(sa, hook.id);
  });

  describe('accounts take turns', () => {
    let one: string, two: string;
    const jobs = (id: string, n: number) => t.db.withSystem(async (tx) => { for (let i = 0; i < n; i++) await t.app.queue.enqueue(tx, { kind: 'deliver_webhook', tenantId: id, payload: { deliveryId: '00000000-0000-4000-8000-000000000000' } }); });
    const wipe = () => t.db.withSystem((tx) => tx.query(`DELETE FROM jobs WHERE kind = 'deliver_webhook'`));
    const lane = { kind: 'deliver_webhook', size: 20, perTenant: 4, perMinute: 600 } as const;
    const claim = (free: number, over = {}) => t.app.queue.claimFairly({ ...lane, free, ...over }, 'w');
    const per = (list: { tenantId: string | null }[]) => [one, two].map((id) => list.filter((j) => j.tenantId === id).length);
    before(() => { one = a.id; two = b.id; });
    beforeEach(wipe); after(wipe);

    it('never more than its share for one account, over all workers', async () => {
      await jobs(one, 30); await jobs(two, 2);
      assert.deepEqual(per(await claim(20)), [4, 2]);
      assert.deepEqual(per(await claim(20)), [0, 0], 'a second worker counts what the first one holds');
      for (let round = 0; round < 12; round++) {
        await wipe(); await jobs(one, 20);
        const got = await Promise.all(Array.from({ length: 5 }, () => claim(20)));
        assert.equal(got.flat().length, 4, 'and so do workers that ask at the same moment');
        await wipe(); await jobs(one, 8); await jobs(two, 8);
        assert.deepEqual((await Promise.all([claim(2), claim(2), claim(2)])).map((g) => g.length), [2, 2, 2], 'and none of them comes back with nothing while there is work');
      }
    });
    it('with few places free, one each before a second for anybody', async () => {
      await jobs(one, 10); await jobs(two, 10);
      assert.deepEqual(per(await claim(2)), [1, 1]);
      assert.deepEqual(per(await claim(3)).reduce((p, n) => p + n), 3);
    });
    it('a bulk change goes out as a stream: so many a minute, then the rest', async () => {
      await jobs(one, 9);
      const now = clock.now();
      const done = async (list: Awaited<ReturnType<typeof claim>>) => { for (const j of list) assert.ok(await t.app.queue.complete(j)); };
      await done(await claim(20, { perMinute: 6 }));
      const second = await claim(20, { perMinute: 6 });
      assert.equal(second.length, 2, 'four went, two are left of six');
      await done(second);
      assert.equal((await claim(20, { perMinute: 6 })).length, 0);
      await jobs(two, 1);
      assert.deepEqual(per(await claim(20, { perMinute: 6 })), [0, 1], 'the other account does not wait');
      await clock.advance(61_000);
      assert.equal((await claim(20, { perMinute: 6 })).length, 3);
      assert.ok(clock.now() > now);
    });
    it('the running worker serves another account while one hangs, and fills a place as soon as it is free', async () => {
      await jobs(one, 8);
      const held: { id: string; go: () => void }[] = []; const served: string[] = [];
      const worker = createWorker({ queue: t.app.queue, logger: silentLogger(), workerId: 'lane', batchSize: 5, idleMs: 10, staleAfterMs: 900_000, sideLane: lane,
        clock: { ...clock, now: () => clock.now(), epochMs: () => clock.epochMs(), sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)) },
        handlers: { deliver_webhook: async (job) => { if (job.tenantId === one) await new Promise<void>((go) => held.push({ id: job.id, go })); else served.push(job.id); } } });
      const until = async (what: () => boolean) => { for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(what(), String(what)); };
      worker.start();
      try {
        await until(() => held.length === 4);
        await jobs(two, 3);
        await until(() => served.length === 3);
        assert.equal(held.length, 4, 'the slow account still holds four and no more');
        held[0]!.go();
        await until(() => held.length === 5);
      } finally { const stopping = worker.stop(); for (let i = 0; i < 20; i++) { held.forEach((h) => h.go()); await new Promise((r) => setTimeout(r, 10)); } await stopping; }
    });
    it('asks the indexes made for it, however many finished jobs there are', async () => {
      const seen: string[] = [];
      await t.db.withSystem(async (tx) => {
        await tx.query('SET LOCAL enable_seqscan = off');
        const { createQueue } = await import('../../src/jobs/queue.ts');
        const spy = { withSystem: (fn: (x: unknown) => unknown) => fn({ query: async (sql: string, args: unknown[]) => { if (/RECURSIVE/.test(sql)) seen.push((await tx.query<Record<string, string>>(`EXPLAIN ${sql}`, args)).rows.map((r) => r['QUERY PLAN']).join('\n')); return tx.query(sql, args); } }) };
        await createQueue(spy as never, clock).claimFairly({ ...lane, free: 5 }, 'w');
      });
      assert.match(seen[0]!, /jobs_webhook_ready/); assert.match(seen[0]!, /jobs_webhook_recent/);
    });
  });

  it('old log lines are swept by the injected clock', async () => {
    const hook = await add(sa, URL_A, ['subscriber.joined']);
    await api(t, sa, 'POST', `/api/webhooks/${hook.id}/test`); await t.app.worker.drain();
    const sweep = () => t.db.withSystem((tx) => t.app.queue.enqueue(tx, { kind: 'purge_api_records' }));
    await clock.advance(29 * 86_400_000); await sweep(); await t.app.worker.drain();
    const count = () => t.db.withTenant(a.id, async (tx) => (await tx.query(`SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1`, [hook.id])).rowCount);
    assert.equal(await count(), 1);
    await clock.advance(2 * 86_400_000); await sweep(); await t.app.worker.drain();
    assert.equal(await count(), 0);
  });
});

async function signInAgain(t: TestApp, s: Session): Promise<{ cookie: string; csrfToken: string }> {
  const res = await t.app.http.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'x' }, payload: JSON.stringify({ email: s.email, password: s.password }) });
  const raw = res.headers['set-cookie'];
  return { cookie: (Array.isArray(raw) ? raw[0]! : raw!).split(';')[0]!, csrfToken: (JSON.parse(res.body) as { csrfToken: string }).csrfToken };
}
