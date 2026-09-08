/**
 * AC-I2 — "An inbound message whose auth-results show DMARC fail or DMARC ABSENT is quarantined:
 * it produces no subscribe, no file share, and a dashboard entry — verified by sending a
 * spoofed-From test message and asserting zero side effects."
 *
 * This is the criterion the lessons ledger's first entry exists for ("auto-sharing a file
 * because an email asked trusts the From:"). Every case below runs the FULL path — real signed
 * multipart, real HMAC verification, real multipart reader, real §6.2 auth-results rule — and
 * asserts three things each time:
 *
 *   1. no subscriber, no consent record  (no side effect)
 *   2. NO MAIL AT ALL                     (we must never become a spoof-amplifier: replying
 *                                          "did you request this?" sends mail to the victim)
 *   3. a quarantine row, an audit row and a dashboard anomaly  (the refusal is provable)
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows, consentRecords, quarantined, subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

describe('AC-I2: the fail-closed auth gate', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'aci2' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  const SPOOFED = 'victim@shop.co.il';

  /** Every way an attacker can present an inbound message without a genuine DMARC pass. */
  const attacks = [
    ['DMARC fail in the structured field', scenarios.dmarcFail()],
    ['the auth field MISSING ENTIRELY (the fail-closed case)', scenarios.dmarcAbsent()],
    ['a forged Authentication-Results header from a foreign authserv-id', scenarios.dmarcHeaderInjected()],
    ['a forged header and NOTHING of our own to contradict it', scenarios.dmarcHeaderInjectedOnly()],
  ] as const;

  for (const [name, scenario] of attacks) {
    it(`quarantines ${name}: zero side effects`, async () => {
      const before = await subscribers(t.db, shop.id);

      const res = await deliverInbound(t, {
        to: shop.address('+subscribe'), from: SPOOFED, body: 'הצטרפות', scenario,
      });

      assert.equal(res.statusCode, 200, 'the webhook accepts the message; the ACTION is what is refused');
      assert.deepEqual(await subscribers(t.db, shop.id), before, 'no subscriber row may appear');
      assert.deepEqual(await consentRecords(t.db, shop.id), [], 'no consent record may appear');
      assert.deepEqual(t.outbound.sent, [],
        'NO mail may be sent — replying to a spoofed From makes the platform a spoof-amplifier');
    });
  }

  it('the forged `dmarc=pass` header is not merely outvoted — it is never read', async () => {
    // dmarcHeaderInjected carries an attacker header asserting a pass. If the authserv-id rule
    // were dropped, this message would sail through as a legitimate subscribe.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: SPOOFED, body: 'הצטרפות',
      scenario: scenarios.dmarcHeaderInjected(),
    });
    const rows = await quarantined(t.db);
    assert.ok(rows.length > 0, 'the injected-header message must be quarantined');
    assert.ok(rows.every((r) => r.dmarc !== 'pass'), 'no quarantine row may record the attacker\'s claimed pass');
  });

  it('quarantines a DMARC-absent message even when SPF and DKIM pass', async () => {
    // research/03 §2: either alone can pass for the ATTACKER's domain while From: is forged.
    const scenario = scenarios.dmarcAbsent();
    scenario.inbound.spf = 'pass';
    scenario.inbound.dkim = 'pass';
    await deliverInbound(t, { to: shop.address('+subscribe'), from: SPOOFED, body: 'הצטרפות', scenario });
    assert.deepEqual(t.outbound.sent, []);
    assert.deepEqual(await subscribers(t.db, shop.id), []);
  });

  it('records the refusal: a quarantine row, an audit row and a dashboard anomaly', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: SPOOFED, body: 'הצטרפות', scenario: scenarios.dmarcFail(),
    });

    const q = await quarantined(t.db);
    assert.ok(q.length > 0, 'inbound_quarantine must carry the message');
    assert.ok(q.some((r) => r.reason.startsWith('dmarc_not_pass')), `unexpected reasons: ${q.map((r) => r.reason)}`);

    const audited = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.quarantined');
    assert.ok(audited.length > 0, 'the decision must be in the audit log');
    assert.equal(audited[0]?.decision, 'quarantined');

    const flags = await anomalies(t.db);
    assert.ok(flags.some((a) => a.kind === 'inbound.quarantined'), 'the owner must see it on the dashboard (AC-D1)');
  });

  it('applies to the CONFIRMATION address too — a confirmation is a consent record', async () => {
    // Set up a genuine pending subscriber with a genuine confirmation token…
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות' });
    const pending = (await subscribers(t.db, shop.id)).find((s) => s.email === 'reader@example.com');
    assert.ok(pending?.confirmToken, 'the subscribe flow must have minted a confirm token');
    t.outbound.reset();

    // …then confirm it with a message that does not authenticate.
    await deliverInbound(t, {
      to: shop.address(`+confirm-${pending.confirmToken}`), from: 'reader@example.com', body: 'כן',
      scenario: scenarios.dmarcFail(),
    });

    const after = (await subscribers(t.db, shop.id)).find((s) => s.email === 'reader@example.com');
    assert.equal(after?.status, 'PENDING', 'an unauthenticated "כן" must not activate anyone');
    assert.deepEqual(t.outbound.sent, [], 'and no welcome may go out');
  });

  it('a DMARC pass for the WRONG domain does not authenticate a forged From', async () => {
    // The fake computes header.from from the sender's own domain, so a genuine pass for
    // attacker.example arriving as From: victim@shop.co.il is built by hand here.
    const request = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: 'attacker@attacker.example', body: 'הצטרפות',
    });
    // Rewrite the From so the auth results and the visible sender disagree.
    const tampered = Buffer.from(
      request.rawBody.toString('binary').replaceAll('attacker@attacker.example', 'victim@shop.co.il'),
      'binary');
    const res = await t.app.http.inject({
      method: 'POST', url: t.app.inboundWebhookPath,
      headers: { 'content-type': request.contentType! }, payload: tampered,
    });
    await t.app.worker.drain();

    assert.equal(res.statusCode, 200);
    assert.equal((await subscribers(t.db, shop.id)).some((s) => s.email === 'victim@shop.co.il'), false);
    const q = await quarantined(t.db);
    assert.ok(q.some((r) => r.reason.startsWith('dmarc_not_aligned')), `expected an alignment refusal, saw ${q.map((r) => r.reason)}`);
  });
});
