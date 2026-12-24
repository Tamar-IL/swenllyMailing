/**
 * AC-B5 — "Delivery, bounce, and complaint signals for a broadcast appear on the dashboard; a
 * hard bounce suppresses the address from future sends." Plus decision **A7**: a spam complaint
 * is UNSUBSCRIBED immediately and suppressed PERMANENTLY.
 *
 * Everything here goes through the real HTTP route with real bytes: the events are encoded in
 * Brevo's documented wire shape, signed with the shared token, POSTed to the webhook, parsed by
 * the same parser the live adapter uses, and applied by the same job. The only thing that is not
 * real is that the fake — not Brevo — decided which events to emit.
 *
 * WHAT THIS CANNOT PROVE, and the decision record says so: the golden fixtures are HAND-BUILT
 * from `docs/research/05 §4` and have never been observed from a live provider, so the
 * payload-shape half of AC-B5 is a **Phase 9** item. What is proven here is everything
 * downstream of the parse: attribution, idempotency, suppression, and the refusal to act on an
 * unsigned request.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { anomalies, assertAudited, auditRows, subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import {
  broadcastRecipients, composeBroadcast, configureSender, deliveryEvents, flushDeliveryEvents,
  postDeliveryEvents, subscribeAndConfirm, suppressions,
} from '../helpers/broadcast.ts';

describe('AC-B5: delivery, bounce and complaint signals, and what they suppress', () => {
  let t: TestApp;
  let shop: TestTenant;
  const reader = 'reader@shop.example';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb5' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, reader, 'r1');
  });
  after(async () => { await t?.drop(); });

  it('a DELIVERED event lands on the broadcast and on the recipient row', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור מסירה' });
    await t.app.worker.drain();
    assert.equal(await flushDeliveryEvents(t), 4, 'a confirmation, a welcome, the broadcast, and the notice to the owner that it finished (which belongs to no business)');

    assert.deepEqual((await deliveryEvents(t.db, shop.id)).map((e) => e.type), ['delivered', 'delivered', 'delivered']);
    const recipients = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(recipients.map((r) => r.status), ['delivered']);
    await assertAudited(t.db, 'delivery.recorded', shop.id);
  });

  it('is IDEMPOTENT: the same event delivered twice changes nothing the second time', async () => {
    const before = (await deliveryEvents(t.db, shop.id)).length;
    const sends = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT provider_message_id AS id FROM outbound_sends ORDER BY sent_at DESC LIMIT 1`)).rows[0]!);

    const replay = {
      providerEventId: 'evt-replayed-once', type: 'delivered' as const, email: reader,
      occurredAt: t.clock.now(), providerMessageId: sends.id, reason: null,
    };
    for (const _ of [1, 2]) {
      await postDeliveryEvents(t, [replay]);
      await t.app.worker.drain();
    }
    assert.equal((await deliveryEvents(t.db, shop.id)).length, before + 1,
      'a retried webhook must not become a second event');
  });

  it('THE CRITERION: a HARD BOUNCE suppresses the address from future sends', async () => {
    // A whole app whose provider hard-bounces everything it is handed, so the bounce arrives the
    // way a real one does — as a webhook, after a real send — rather than as a seeded row.
    const bouncing = await createTestApp({ label: 'acb5b', scenario: scenarios.bounceHard() });
    try {
      const shop2 = await createTenant(bouncing.db, 'shop');
      await configureSender(bouncing.db, shop2.id);
      const gone = 'gone@shop.example';
      await subscribeAndConfirm(bouncing, shop2, gone, 'g1');
      bouncing.outbound.drainEvents();   // the confirmation/welcome bounces are not the point here

      const first = await composeBroadcast(bouncing, shop2.id, { subject: 'דיוור ראשון' });
      await bouncing.app.worker.drain();
      assert.equal(bouncing.outbound.to(gone).filter((m) => m.subject.includes('דיוור ראשון')).length, 1);
      await flushDeliveryEvents(bouncing);

      const row = (await suppressions(bouncing.db, shop2.id)).find((s) => s.email === gone);
      assert.equal(row?.reason, 'hard_bounce');
      assert.equal(row?.permanent, false,
        'a bounce is not a complaint: A7 makes COMPLAINTS permanent, and a mailbox can come back');
      assert.ok(row?.expiresAt instanceof Date, 'so it carries an expiry rather than a life sentence');

      assert.equal((await subscribers(bouncing.db, shop2.id)).find((s) => s.email === gone)?.status, 'BOUNCED');
      assert.deepEqual(
        (await broadcastRecipients(bouncing.db, shop2.id, first.broadcast.id)).map((r) => r.status), ['bounced']);

      // "suppresses from FUTURE sends", proved by actually sending one.
      const second = await composeBroadcast(bouncing, shop2.id, { subject: 'דיוור שני' });
      await bouncing.app.worker.drain();
      assert.deepEqual(
        await broadcastRecipients(bouncing.db, shop2.id, second.broadcast.id), [],
        'a bounced address must not be materialised into a later broadcast at all');
      assert.equal(bouncing.outbound.to(gone).filter((m) => m.subject.includes('דיוור שני')).length, 0);

      // And the DATABASE refuses it too, if the segmentation query were ever wrong.
      const subscriberId = await bouncing.db.withTenant(shop2.id, async (tx) => (await tx.query<{ id: string }>(
        `SELECT id FROM subscribers WHERE email=$1::citext`, [gone])).rows[0]!.id);
      await assert.rejects(
        bouncing.db.withTenant(shop2.id, (tx) => tx.query(
          `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id) VALUES ($1,$2,$3)`,
          [shop2.id, second.broadcast.id, subscriberId])),
        'a suppressed, non-ACTIVE subscriber must be unrepresentable as a recipient');
    } finally {
      await bouncing.drop();
    }
  });

  it('A7: a COMPLAINT unsubscribes immediately and suppresses PERMANENTLY', async () => {
    const angry = await createTestApp({ label: 'acb5c', scenario: scenarios.complaint() });
    try {
      const shop3 = await createTenant(angry.db, 'shop');
      await configureSender(angry.db, shop3.id);
      const email = 'angry@shop.example';
      await subscribeAndConfirm(angry, shop3, email, 'a1');
      angry.outbound.drainEvents();

      const { broadcast } = await composeBroadcast(angry, shop3.id, { subject: 'דיוור תלונה' });
      await angry.app.worker.drain();
      await flushDeliveryEvents(angry);

      assert.equal((await subscribers(angry.db, shop3.id)).find((s) => s.email === email)?.status,
        'UNSUBSCRIBED', 'A7: a complaint unsubscribes immediately');

      const row = (await suppressions(angry.db, shop3.id)).find((s) => s.email === email);
      assert.equal(row?.reason, 'complaint');
      assert.equal(row?.permanent, true, 'A7: permanent, because complaints damage every tenant\'s delivery');
      assert.equal(row?.expiresAt, null);

      assert.deepEqual(
        (await broadcastRecipients(angry.db, shop3.id, broadcast.id)).map((r) => r.status), ['complained']);

      // A7's teeth: re-subscribing cannot walk it back. The DATABASE refuses the activation.
      await assert.rejects(
        angry.db.withTenant(shop3.id, (tx) => tx.query(
          `UPDATE subscribers SET status='ACTIVE' WHERE tenant_id=$1 AND email=$2::citext`,
          [shop3.id, email])),
        'a permanently suppressed address must not be activatable');

      const consent = await angry.db.withTenant(shop3.id, async (tx) => (await tx.query<{ state: string }>(
        `SELECT state::text AS state FROM consent_records WHERE email=$1::citext`, [email])).rows[0]);
      assert.equal(consent?.state, 'revoked', 'a complaint is a withdrawal of consent');
    } finally {
      await angry.drop();
    }
  });

  it('ADVERSARIAL: an event with a WRONG token changes nothing and is recorded as an anomaly', async () => {
    const before = (await deliveryEvents(t.db, shop.id)).length;
    const res = await postDeliveryEvents(t, [{
      providerEventId: 'evt-forged', type: 'complaint', email: reader,
      occurredAt: t.clock.now(), providerMessageId: null, reason: null,
    }], { token: 'not-the-token' });

    assert.equal(res.statusCode, 401);
    await t.app.worker.drain();
    assert.equal((await deliveryEvents(t.db, shop.id)).length, before, 'no event may have been recorded');
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === reader)?.status, 'ACTIVE');
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'webhook.bad_signature'));
  });

  it('ADVERSARIAL: a POST to the wrong path secret is a 404 and never reaches the queue', async () => {
    const res = await postDeliveryEvents(t, [{
      providerEventId: 'evt-wrong-path', type: 'delivered', email: reader,
      occurredAt: t.clock.now(), providerMessageId: null, reason: null,
    }], { path: '/hooks/delivery/guessed-secret' });
    assert.equal(res.statusCode, 404);
  });

  it('ADVERSARIAL: an event we cannot attribute to a tenant suppresses NOBODY', async () => {
    const res = await postDeliveryEvents(t, [{
      providerEventId: 'evt-stranger', type: 'hard_bounce', email: 'stranger@nowhere.example',
      occurredAt: t.clock.now(), providerMessageId: 'brevo-never-sent', reason: 'nope',
    }]);
    assert.equal(res.statusCode, 200, 'the provider must stop retrying');
    await t.app.worker.drain();

    assert.deepEqual((await suppressions(t.db, shop.id)).filter((s) => s.email.includes('stranger')), []);
    const unmatched = (await auditRows(t.db, null)).filter((r) => r.action === 'delivery.unmatched');
    assert.ok(unmatched.length > 0, 'and it is recorded, because a bounce we could not act on is an operational fact');
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'delivery.unattributable'));
  });

  it('ADVERSARIAL: an event that names a DIFFERENT address than the one we sent to is not believed', async () => {
    const send = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string; email: string }>(
      `SELECT provider_message_id AS id, email::text AS email FROM outbound_sends
        WHERE message_class='broadcast' ORDER BY sent_at DESC LIMIT 1`)).rows[0]!);

    await postDeliveryEvents(t, [{
      providerEventId: 'evt-address-swap', type: 'hard_bounce', email: 'victim@elsewhere.example',
      occurredAt: t.clock.now(), providerMessageId: send.id, reason: 'forged',
    }]);
    await t.app.worker.drain();

    const rows = await suppressions(t.db, shop.id);
    assert.ok(!rows.some((s) => s.email === 'victim@elsewhere.example'),
      'the address the PROVIDER named must never be the address we act on');
    assert.ok(rows.some((s) => s.email === send.email),
      'the address WE sent to is the one that gets suppressed');

    const raw = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ raw: Record<string, unknown> }>(
      `SELECT raw FROM delivery_events WHERE provider_event_id='evt-address-swap'`)).rows[0]);
    assert.equal(raw?.raw['providerClaimedEmail'], 'victim@elsewhere.example',
      'the discrepancy is recorded rather than discarded');
  });
});
