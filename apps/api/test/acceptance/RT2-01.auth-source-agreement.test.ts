/**
 * RT2-01 (AI Red Team, pass 2) — **the RT-01 patch quarantines the provider's own DMARC pass.**
 *
 * The §6.2 amendment added two rules that interact badly:
 *
 *   1. a `pass` read from an `Authentication-Results` HEADER is DOWNGRADED to `unparseable`
 *      ("a matching id string is not proof Mailgun stamped it"), and
 *   2. field and header that "DISAGREE (after the above downgrades)" produce `unparseable`,
 *      `ambiguous: true`, which `authGate.ts` now refuses on.
 *
 * The downgrade is applied to the header side BEFORE the comparison, so for the one verdict that
 * matters the two sources can never agree: field says `pass`, header says `unparseable`, and the
 * combiner reads two byte-identical copies of the SAME provider stamp as a contradiction.
 *
 * That is the RFC 8601 shape. An MTA that computes authentication results records them in an
 * `Authentication-Results` header on the message; Mailgun's `message-headers` field is a verbatim
 * list of the message's headers, and the release note the design cites ("Authentication results
 * now included in inbound route URL posts") describes the structured field as an ADDITION, not a
 * replacement. In any deployment where both are present — the normal one — this gate quarantines
 * 100% of legitimate inbound mail: no subscribes, no confirmations, no unsubscribes, no file
 * requests. AC-I2 forbids a bounce, so the outage is silent on both sides.
 *
 * Note the coupling before "fixing" this by comparing pre-downgrade verdicts: RT2-02 shows that
 * the accidental consequence of this same rule is the ONLY thing still blocking a sender-written
 * `authentication-results:` header from forging a full DMARC pass.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readAuthResults } from '../../src/adapters/mailgun/authResults.ts';
import { evaluateAuthGate } from '../../src/domain/inbound/authGate.ts';

const ID = 'mx.mailgun.org';
const STAMP = `${ID}; spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il;`
  + ' dmarc=pass header.from=shop.co.il';

// Fix round 6A (critic C-1 residual (i)): `evaluateAuthGate`'s interlock parameter is now
// REQUIRED — the implicit `true` default this file relied on is gone. Every call below now
// passes `true` explicitly; the value is unchanged (this suite tests the field/header agreement
// logic, which is orthogonal to the C-1 interlock), so no assertion here changes.
describe('RT2-01: the provider agreeing with itself is read as a contradiction', () => {
  it('field alone is a pass (the baseline the other two cases must not be worse than)', () => {
    const auth = readAuthResults(new Map([['authentication-results', STAMP]]), [], ID);
    assert.equal(auth.dmarc, 'pass');
    assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, true);
  });

  it('the SAME stamp in the field AND in message-headers must still be a pass', () => {
    const auth = readAuthResults(
      new Map([['authentication-results', STAMP]]),
      [{ name: 'Authentication-Results', value: STAMP }],
      ID);

    assert.equal(auth.ambiguous, false,
      'one stamp reported twice by the same provider is corroboration, not ambiguity');
    assert.equal(auth.dmarc, 'pass',
      'two byte-identical copies of the provider\'s own verdict must not read as a disagreement');
    assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, true,
      'every genuine message would otherwise be quarantined, silently, with no bounce (AC-I2)');
  });

  it('a header-only deployment (no structured field at all) is not a permanent outage either', () => {
    // Mailgun is documented to record its own checks in X-Mailgun-Spf / X-Mailgun-Dkim-Check-Result
    // and MAY never emit the structured `authentication-results` field. The amendment's own text
    // accepts that this case can no longer pass; it is asserted here so the consequence is a
    // recorded decision and not a surprise at bring-up: the ONLY reachable pass in the shipped
    // code is a field whose embedded authserv-id matches, and nothing in the tree proves such a
    // field exists.
    const auth = readAuthResults(new Map(), [{ name: 'Authentication-Results', value: STAMP }], ID);
    assert.equal(auth.dmarc, 'unparseable');
    assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, false);
  });
});
