/**
 * AC-I3 — "Inbound webhook calls are rejected unless the Mailgun request signature verifies (an
 * unsigned/forged POST to the webhook produces no action)" (`research/03 §risk 6`).
 *
 * The signature check under test is the REAL one: HMAC-SHA256 over `timestamp + token`, compared
 * with `crypto.timingSafeEqual`, in `adapters/mailgun/inbound.ts`. The fake provider only builds
 * the payloads; it does not verify them. So a regression in the verifier fails here.
 *
 * Also covered, because §6.1 makes them part of the same control: freshness (step 4), single-use
 * nonces (step 5) and message-level idempotency (step 6).
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound, postInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows, inboundStatuses, subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

describe('AC-I3: webhook signature, freshness and replay', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'aci3' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  const rejected = [
    ['a corrupt signature (same length, valid hex, wrong value)', scenarios.badSignature()],
    ['no signature fields at all — a raw POST at the endpoint', scenarios.unsignedRequest()],
    ['a timestamp ten minutes old', scenarios.staleTimestamp()],
  ] as const;

  for (const [name, scenario] of rejected) {
    it(`rejects ${name} with 401 and no action`, async () => {
      const before = (await subscribers(t.db, shop.id)).length;

      const res = await deliverInbound(t, {
        to: shop.address('+subscribe'), from: 'attacker@example.com', body: 'הצטרפות', scenario,
      });

      assert.equal(res.statusCode, 401);
      assert.equal((await subscribers(t.db, shop.id)).length, before, 'no subscriber');
      assert.deepEqual(t.outbound.sent, [], 'no mail');
      assert.deepEqual(await inboundStatuses(t.db), [], 'the message must not even be stored');
    });
  }

  it('never answers 500 on a malformed body — a 500 is a fuzzing oracle', async () => {
    for (const payload of [Buffer.alloc(0), Buffer.from('garbage'), Buffer.from('--nope--\r\n')]) {
      const res = await t.app.http.inject({
        method: 'POST', url: t.app.inboundWebhookPath,
        headers: { 'content-type': 'multipart/form-data; boundary=nope' }, payload,
      });
      assert.equal(res.statusCode, 401, `a malformed body must be 401, got ${res.statusCode}`);
    }
  });

  it('answers 404 — not 401 — on the wrong path secret, so probing learns nothing', async () => {
    const request = t.inbound.buildRequest({ to: shop.address('+subscribe'), from: 'a@example.com', body: '' });
    const res = await postInbound(t, request, '/hooks/inbound/wrong-secret-entirely');
    assert.equal(res.statusCode, 404);
    assert.deepEqual(await inboundStatuses(t.db), []);
  });

  it('records the rejection: an audit row and a dashboard anomaly', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'attacker@example.com', body: '', scenario: scenarios.badSignature(),
    });
    const rows = (await auditRows(t.db, null)).filter((r) => r.action === 'webhook.rejected');
    assert.ok(rows.length > 0, 'the rejection must be provable, not merely absent');
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'webhook.bad_signature'));
  });

  it('a REPLAYED (timestamp, token, signature) triple is answered 200 and acted on ONCE', async () => {
    const request = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: 'replay@example.com', body: 'הצטרפות',
      scenario: scenarios.replayedToken('a-fixed-token'),
    });

    const first = await postInbound(t, request);
    const second = await postInbound(t, request);   // byte-identical delivery
    await t.app.worker.drain();

    assert.equal(first.statusCode, 200);
    // 200, so the provider stops retrying. The action is the ABSENCE of an action.
    assert.equal(second.statusCode, 200);

    assert.equal((await subscribers(t.db, shop.id)).filter((s) => s.email === 'replay@example.com').length, 1);
    assert.equal(t.outbound.to('replay@example.com').length, 1, 'exactly one confirmation, not two');
    assert.ok((await auditRows(t.db, null)).some((r) => r.action === 'webhook.replayed'));
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'webhook.replay'));
  });

  it('a provider retry with a FRESH nonce but the same message id is still acted on once', async () => {
    // §6.1 step 6: message-level idempotency is separate from the nonce, because Mailgun's own
    // delivery retries carry a new signature triple.
    const spec = {
      to: shop.address('+subscribe'), from: 'retry@example.com', body: 'הצטרפות',
      messageId: '<duplicate-message-id@example.com>',
    };
    await deliverInbound(t, spec);
    const afterFirst = t.outbound.to('retry@example.com').length;
    await deliverInbound(t, spec);   // fresh nonce, same Message-Id

    assert.equal((await subscribers(t.db, shop.id)).filter((s) => s.email === 'retry@example.com').length, 1);
    assert.equal(t.outbound.to('retry@example.com').length, afterFirst,
      'a provider retry must not produce a second confirmation');
  });

  it('a genuinely signed, fresh, unique message is accepted', async () => {
    const res = await deliverInbound(t, { to: shop.address('+subscribe'), from: 'good@example.com', body: 'הצטרפות' });
    assert.equal(res.statusCode, 200);
    assert.ok((await subscribers(t.db, shop.id)).some((s) => s.email === 'good@example.com'));
  });
});
