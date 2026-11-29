/**
 * R20-4 / R20-7 — the delivery webhook routes BY PROVIDER, accepts every configured provider's
 * events (not only the active one), and verifies an SES event the way SNS requires.
 *
 * What is real: the Fastify route and its `text/plain` raw-body capture, the SNS signature check
 * (a real RSA signature from `fakeSns.ts`, verified by the production verifier), the shared
 * parser, the job queue, attribution through the send log, and suppression. What is not: AWS —
 * the SES client is the fake, and every payload shape is UNVERIFIED until a live capture.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { createApp } from '../../src/app.ts';
import { buildPorts } from '../../src/composition.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { createFakeSesOutbound, FAKE_SES_TOPIC_ARN } from '../../src/adapters/fakes/fakeSesOutbound.ts';
import { sesEventJson } from '../../src/adapters/fakes/fakeSns.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { anomalies, assertAudited, auditRows, subscribers } from '../helpers/assertAudit.ts';
import { composeBroadcast, configureSender, deliveryEvents, subscribeAndConfirm, suppressions } from '../helpers/broadcast.ts';
import { TEST_MAIL_DOMAIN } from '../helpers/app.ts';

const secret = (t: TestApp) => t.config.delivery.webhookPathSecret;
const postSns = (t: TestApp, body: Buffer | string, opts: { path?: string; contentType?: string } = {}) =>
  t.app.http.inject({
    method: 'POST', url: opts.path ?? `/hooks/delivery/ses/${secret(t)}`,
    headers: { 'content-type': opts.contentType ?? 'text/plain; charset=UTF-8' }, payload: body,
  });

describe('R20: the SES delivery webhook', () => {
  let t: TestApp;
  let shop: TestTenant;
  const reader = 'reader@shop.example';
  let messageId = '';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'r20hook', outbound: 'ses' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, reader, 'r1');
    await composeBroadcast(t, shop.id, { subject: 'דיוור ראשון' });
    await t.app.worker.drain();
    const sent = t.ses!.to(reader).find((m) => m.subject.includes('דיוור ראשון'));
    assert.ok(sent, 'the broadcast must have left through SES');
    messageId = sent.providerMessageId;
    t.ses!.drainEvents();
  });
  after(async () => { await t?.drop(); });

  it('the active provider is SES, and the send log is keyed by it', async () => {
    assert.equal(t.app.ports.outboundMail.provider, 'ses');
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ provider: string }>(
      `SELECT DISTINCT provider FROM outbound_sends`)).rows.map((r) => r.provider));
    assert.deepEqual(rows, ['ses']);
  });

  it('accepts SNS text/plain, verifies, and a hard bounce suppresses the address that WE sent to', async () => {
    const body = t.ses!.sns.notification(sesEventJson('Bounce', { messageId, recipients: [reader] }), { messageId: 'sns-bounce-1' });
    const res = await postSns(t, body);
    assert.equal(res.statusCode, 200, res.body);
    await t.app.worker.drain();
    assert.equal((await suppressions(t.db, shop.id)).find((s) => s.email === reader)?.reason, 'hard_bounce');
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === reader)?.status, 'BOUNCED');
    const ev = (await deliveryEvents(t.db, shop.id)).filter((e) => e.type === 'hard_bounce');
    assert.equal(ev.length, 1);
    await assertAudited(t.db, 'delivery.recorded', shop.id);
  });

  it('is idempotent: an SNS retry of the same message is the same event', async () => {
    const before = (await deliveryEvents(t.db, shop.id)).length;
    const body = t.ses!.sns.notification(sesEventJson('Delivery', { messageId, recipients: [reader] }), { messageId: 'sns-delivery-1' });
    for (const _ of [1, 2, 3]) { await postSns(t, body); await t.app.worker.drain(); }
    assert.equal((await deliveryEvents(t.db, shop.id)).length, before + 1);
  });

  it('MADE TO FAIL: a tampered body is 401, audited, raises an anomaly, and applies nothing', async () => {
    const before = (await deliveryEvents(t.db, shop.id)).length;
    const msg = JSON.parse(t.ses!.sns.notification(sesEventJson('Complaint', { messageId, recipients: [reader] })).toString());
    msg.Message = msg.Message.replace(reader, 'someone-else@elsewhere.example');
    const res = await postSns(t, JSON.stringify(msg));
    assert.equal(res.statusCode, 401);
    await t.app.worker.drain();
    assert.equal((await deliveryEvents(t.db, shop.id)).length, before);
    const rejected = (await auditRows(t.db, null)).filter((r) => r.action === 'webhook.rejected');
    assert.ok(rejected.some((r) => r.detail['provider'] === 'ses' && r.detail['reason'] === 'mismatch'));
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'webhook.bad_signature' && a.scopeKey === 'delivery:ses:mismatch'));
  });

  it('MADE TO FAIL: a foreign TopicArn and a foreign certificate host are 401 and cost no certificate fetch', async () => {
    const fetchesBefore = t.ses!.certFetches();
    const foreignTopic = t.ses!.sns.signedObject({
      Type: 'Notification', MessageId: 'x1', TopicArn: 'arn:aws:sns:eu-central-1:999999999999:other',
      Message: JSON.stringify(sesEventJson('Complaint', { messageId, recipients: [reader] })), Timestamp: '2026-11-29T10:00:00.000Z',
    });
    const foreignCert = t.ses!.sns.signedObject({
      Type: 'Notification', MessageId: 'x2', TopicArn: FAKE_SES_TOPIC_ARN,
      Message: JSON.stringify(sesEventJson('Complaint', { messageId, recipients: [reader] })), Timestamp: '2026-11-29T10:00:00.000Z',
      SigningCertURL: 'https://sns.eu-central-1.amazonaws.com.evil.example/x.pem',
    });
    for (const m of [foreignTopic, foreignCert]) {
      assert.equal((await postSns(t, JSON.stringify(m))).statusCode, 401);
    }
    assert.equal(t.ses!.certFetches(), fetchesBefore);
    assert.ok((await anomalies(t.db)).some((a) => a.scopeKey === 'delivery:ses:untrusted_origin'));
  });

  it('a certificate fetch failure is a 503 (SNS retries) and is NOT recorded as an attack', async () => {
    const rejectedBefore = (await auditRows(t.db, null)).filter((r) => r.action === 'webhook.rejected').length;
    const broken = createFakeSesOutbound({ clock: t.clock, platformMailDomain: TEST_MAIL_DOMAIN });
    // Rebuild the verifier path with a failing fetch: the real adapter, a failing network.
    const { createSesOutbound } = await import('../../src/adapters/ses/outbound.ts');
    const failing = createSesOutbound({
      region: 'eu-central-1', configurationSet: 'x', snsTopicArn: FAKE_SES_TOPIC_ARN,
      maxSendRate: 1, dailyBudget: 1, maxAttachmentBytes: 1, platformMailDomain: TEST_MAIL_DOMAIN, client: null,
      nowMs: () => t.clock.epochMs(), sleep: async () => {}, fetchPem: async () => { throw new Error('ETIMEDOUT'); },
    });
    const app2 = createApp({
      config: t.config, db: t.db, clock: t.clock, logger: silentLogger(),
      ports: { ...t.app.ports, outboundProviders: { ...t.app.ports.outboundProviders, ses: failing } },
    });
    try {
      const res = await app2.http.inject({
        method: 'POST', url: `/hooks/delivery/ses/${secret(t)}`, headers: { 'content-type': 'text/plain' },
        payload: broken.sns.notification(sesEventJson('Delivery', { messageId, recipients: [reader] })),
      });
      assert.equal(res.statusCode, 503);
    } finally { await app2.worker.stop(); await app2.http.close(); }
    assert.equal((await auditRows(t.db, null)).filter((r) => r.action === 'webhook.rejected').length, rejectedBefore);
  });

  it('SubscriptionConfirmation: confirmed for our topic (the allowlisted SubscribeURL is fetched once)', async () => {
    t.ses!.confirmations.length = 0;
    const res = await postSns(t, t.ses!.sns.subscriptionConfirmation());
    assert.equal(res.statusCode, 200);
    assert.equal(t.ses!.confirmations.length, 1);
    await t.app.worker.drain();
    assert.equal((await deliveryEvents(t.db, shop.id)).filter((e) => e.type === 'delivered').length >= 1, true, 'no events were invented from it');
  });

  it('MADE TO FAIL: a foreign-topic confirmation is 401 and an off-host SubscribeURL is never fetched', async () => {
    t.ses!.confirmations.length = 0;
    const foreign = t.ses!.sns.subscriptionConfirmation({ topicArn: 'arn:aws:sns:eu-central-1:999999999999:other' });
    assert.equal((await postSns(t, foreign)).statusCode, 401);
    const offHost = t.ses!.sns.subscriptionConfirmation({ subscribeUrl: 'https://evil.example/confirm?x=1' });
    assert.equal((await postSns(t, offHost)).statusCode, 200, 'signed by our topic: acknowledged, but acted on by nobody');
    assert.deepEqual(t.ses!.confirmations, []);
  });

  it('routing: a wrong secret and an unknown provider are the same 404, on both paths', async () => {
    const body = t.ses!.sns.notification(sesEventJson('Delivery', { messageId, recipients: [reader] }));
    for (const url of ['/hooks/delivery/ses/not-the-secret', `/hooks/delivery/mailchimp/${secret(t)}`, `/hooks/delivery/${secret(t)}x`, '/hooks/delivery/ses/']) {
      assert.equal((await postSns(t, body, { path: url })).statusCode, 404, url);
    }
  });

  it('the old path is an alias for BREVO, so an SES event posted there is refused by Brevo\'s own check', async () => {
    const body = t.ses!.sns.notification(sesEventJson('Complaint', { messageId, recipients: [reader] }));
    const res = await postSns(t, body, { path: `/hooks/delivery/${secret(t)}` });
    assert.equal(res.statusCode, 401, 'each provider verifies with ITS OWN scheme');
  });
});

describe('R20-4: a Brevo event is accepted and applied while SES is the ACTIVE provider', () => {
  it('a Brevo complaint that arrives after the switch suppresses the address (a consent event is never dropped)', async () => {
    assert.ok(clusterIsUp());
    // Phase 1: Brevo is active. A broadcast leaves through it; its events have not arrived yet.
    const before = await createTestApp({ label: 'r20switch', scenario: scenarios.complaint() });
    let switched: ReturnType<typeof createApp> | null = null;
    try {
      const shop = await createTenant(before.db, 'shop');
      await configureSender(before.db, shop.id);
      const angry = 'angry@shop.example';
      await subscribeAndConfirm(before, shop, angry, 'a1');
      before.outbound.drainEvents();
      await composeBroadcast(before, shop.id, { subject: 'לפני המעבר' });
      await before.app.worker.drain();
      const lateEvents = before.outbound.drainEvents();
      assert.ok(lateEvents.some((e) => e.type === 'complaint' && e.email === angry));
      const brevoBytes = before.outbound.encodeEvents(lateEvents);

      // Phase 2: restart with SES active; Brevo stays registered (its token is still configured).
      const rebuilt = buildPorts({ config: before.config, clock: before.clock });
      const ses = createFakeSesOutbound({ clock: before.clock, platformMailDomain: TEST_MAIL_DOMAIN });
      switched = createApp({
        config: before.config, db: before.db, clock: before.clock, logger: silentLogger(),
        ports: { ...rebuilt, outboundMail: ses, outboundProviders: { ses, brevo: rebuilt.outboundMail } },
      });
      const live: ReturnType<typeof createApp> = switched;
      assert.equal(live.ports.outboundMail.provider, 'ses');

      // Both URL shapes reach Brevo's adapter, which verifies with Brevo's token.
      for (const path of [`/hooks/delivery/brevo/${secret(before)}`, `/hooks/delivery/${secret(before)}`]) {
        const res = await live.http.inject({
          method: 'POST', url: path,
          headers: { 'content-type': 'application/json', 'x-brevo-token': before.outbound.webhookToken }, payload: brevoBytes,
        });
        assert.equal(res.statusCode, 200, `${path}: ${res.body}`);
      }
      await live.worker.drain();

      const row = (await suppressions(before.db, shop.id)).find((s) => s.email === angry);
      assert.equal(row?.reason, 'complaint');
      assert.equal(row?.permanent, true);
      assert.equal((await subscribers(before.db, shop.id)).find((s) => s.email === angry)?.status, 'UNSUBSCRIBED');

      // And Brevo's check still gates it: a wrong token is refused on the same route.
      const bad = await live.http.inject({
        method: 'POST', url: `/hooks/delivery/brevo/${secret(before)}`,
        headers: { 'content-type': 'application/json', 'x-brevo-token': 'wrong' }, payload: brevoBytes,
      });
      assert.equal(bad.statusCode, 401);
    } finally {
      if (switched) { await switched.worker.stop(); await switched.http.close(); }
      await before.drop();
    }
  });

  it('a provider with no credentials is NOT registered: its route is a 404, not an open door', async () => {
    const t = await createTestApp({ label: 'r20noreg', outbound: 'ses' });
    try {
      const app2 = createApp({
        config: t.config, db: t.db, clock: t.clock, logger: silentLogger(),
        ports: { ...t.app.ports, outboundProviders: { ses: t.ses! } },   // Brevo not configured
      });
      try {
        const res = await app2.http.inject({
          method: 'POST', url: `/hooks/delivery/brevo/${secret(t)}`,
          headers: { 'content-type': 'application/json', 'x-brevo-token': t.outbound.webhookToken }, payload: '[]',
        });
        assert.equal(res.statusCode, 404);
      } finally { await app2.worker.stop(); await app2.http.close(); }
    } finally { await t.drop(); }
  });
});
