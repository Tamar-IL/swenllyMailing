/**
 * RT2-02 (AI Red Team, pass 2) — **the one remaining `pass` channel is a string the sender types.**
 *
 * The RT-01 amendment narrowed `readAuthResults` to exactly one way of returning `pass`:
 *
 *   > the only way this file returns `pass` is a `Shape B` field whose OWN embedded authserv-id
 *   > equals the configured one exactly.
 *
 * The amendment's own premise is that `fields['authentication-results']` is attacker-supplied:
 *
 *   > Mailgun posts every MIME header of the incoming message as its own form parameter, so a
 *   > sender's own `authentication-results:` header becomes this field.
 *
 * Those two sentences are in the same docstring, and together they say that the attacker writes
 * the value the "checkable claim of origin" is checked against. The check is string equality with
 * `config.inbound.authservId` — which must equal whatever Mailgun actually stamps, i.e.
 * `mx.mailgun.org`, a public, documented, guessable identifier. `config.ts` making the value
 * REQUIRED in production does not make it secret; it only makes it explicit.
 *
 * So the field forgery RT-01 reported is closed only for authserv-ids the attacker does not
 * guess, and the accidental thing standing in the way of the guess is RT2-01's over-strict
 * disagreement rule: the same header ALSO lands in `message-headers`, where its `pass` is
 * downgraded, and the two "disagree". Remove the attacker's header from `message-headers` (or fix
 * RT2-01 the obvious way, by comparing pre-downgrade verdicts) and the Critical is fully back.
 *
 * The case below is `scenarios.dmarcAbsent()` — the provider supplied no evidence of its own —
 * plus ONE appended form field. Nothing else.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import {
  TEST_AUTHSERV_ID, createTenant, createTestApp, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { postInbound } from '../helpers/inbound.ts';
import { consentRecords, quarantined, subscribers } from '../helpers/assertAudit.ts';
import { readAuthResults } from '../../src/adapters/mailgun/authResults.ts';
import { evaluateAuthGate } from '../../src/domain/inbound/authGate.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

const BYSTANDER = 'rivka@shop.co.il';

/** RT-01's helper, unchanged: one extra multipart part, exactly as an extra MIME header would
 *  arrive on a fully-parsed Mailgun route. The signature covers `timestamp + token` only. */
function withExtraField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')?.[1] ?? '';
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

// Fix round 6A (critic C-1 residual (i)): `evaluateAuthGate`'s interlock parameter is now
// REQUIRED — `true` is passed explicitly below, unchanged from the implicit default this file
// relied on (this suite tests the RT2-02 completeness rule, orthogonal to the C-1 interlock).
describe('RT2-02: a field claiming OUR authserv-id is still a sender-written string', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt2-02' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('unit: the configured authserv-id in a field the sender wrote must not be a pass', () => {
    const forged = `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il`;
    const auth = readAuthResults(new Map([['authentication-results', forged]]), [], TEST_AUTHSERV_ID);
    assert.notEqual(auth.dmarc, 'pass',
      'the accepted authserv-id is the provider\'s PUBLIC identifier, not a shared secret');
    assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, false);
  });

  it('unit: a pass asserted with no SPF and no DKIM evidence at all is not evidence', () => {
    // Note what the forgery does NOT have to carry: the whole stamp is three tokens long.
    const auth = readAuthResults(
      new Map([['authentication-results', `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il`]]),
      [], TEST_AUTHSERV_ID);
    assert.deepEqual([auth.spf, auth.dkim], ['absent', 'absent']);
    assert.notEqual(auth.dmarc, 'pass');
  });

  it('end to end: it subscribes a stranger and mints a consent record in their name', async () => {
    const request = withExtraField(
      t.inbound.buildRequest({
        to: shop.address('+subscribe'), from: BYSTANDER, body: 'הצטרפות',
        messageId: '<rt2-02@attacker.example>', scenario: scenarios.dmarcAbsent(),
      }),
      'authentication-results',
      `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il`);

    await postInbound(t, request);
    await t.app.worker.drain();

    assert.deepEqual((await subscribers(t.db, shop.id)).filter((r) => r.email === BYSTANDER), [],
      'a message whose only auth evidence is attacker-authored must not create a subscriber');
    assert.deepEqual((await consentRecords(t.db, shop.id)).filter((c) => c.state === 'pending'), [],
      'and must never mint a consent record — the ₪1,000/message artifact that cannot be un-written');
    assert.deepEqual(t.outbound.sent, [], 'and must send no mail in the tenant\'s name');
    assert.ok((await quarantined(t.db)).length > 0, 'it must be quarantined');
  });
});
