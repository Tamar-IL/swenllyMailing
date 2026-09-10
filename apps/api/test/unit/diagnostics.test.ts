/**
 * S-3, item 1 (`docs/review/25-critic.md`) at the unit level: `diagnoseQuarantine` classifies
 * what the auth gate WOULD have decided had the interlock been on, and reads back whatever
 * authserv-id a message's raw evidence carried — without ever changing what the gate actually
 * decided in the real pipeline (that call always passes the REAL `authresultsVerified`).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseQuarantine } from '../../src/domain/inbound/diagnostics.ts';
import type { AuthResults } from '../../src/ports/types.ts';

const CONFIGURED = 'mx.mailgun.org';

const auth = (patch: Partial<AuthResults>): AuthResults => ({
  spf: 'pass', dkim: 'pass', dmarc: 'pass', dmarcFromDomain: 'shop.co.il',
  source: 'field', raw: null, ambiguous: false, ...patch,
});

describe('S-3 item 1: diagnoseQuarantine — the bring-up classifier', () => {
  it('classifies a genuinely-passing message as "pass" even though the REAL gate quarantined it', () => {
    // This is the exact shape the interlock produces: `evaluateAuthGate(..., false)` refuses
    // upstream in the real pipeline call, but the diagnostic always asks the hypothetical
    // "if it were true" question.
    const d = diagnoseQuarantine(auth({}), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'pass');
    assert.equal(d.configuredAuthservId, CONFIGURED);
  });

  it('classifies an absent verdict as "absent", not a generic "fail"', () => {
    const d = diagnoseQuarantine(auth({ dmarc: 'absent', source: 'none' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'absent');
  });

  it('classifies a genuine DMARC failure as "fail"', () => {
    const d = diagnoseQuarantine(auth({ dmarc: 'fail' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'fail');
  });

  it('classifies a not-aligned pass as "fail" (the alignment failure, not the dmarc verdict, decided it)', () => {
    const d = diagnoseQuarantine(auth({ dmarcFromDomain: 'attacker.example' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'fail');
  });

  it('classifies an ambiguous (two-source-disagreement) message as "injection_suspected"', () => {
    const d = diagnoseQuarantine(auth({ ambiguous: true }), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'injection_suspected');
  });

  it('classifies an incomplete Shape-B claim (RT2-02) as "unparseable", not "fail"', () => {
    const d = diagnoseQuarantine(auth({ incomplete: true, dmarc: 'unparseable' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'unparseable');
  });

  it('classifies an unparseable From as "unparseable"', () => {
    const d = diagnoseQuarantine(auth({}), null, CONFIGURED);
    assert.equal(d.wouldHaveBeen, 'unparseable');
  });

  it('reads the authserv-id back out of a Shape-B field, verbatim', () => {
    const d = diagnoseQuarantine(
      auth({ raw: `${CONFIGURED}; spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il` }),
      'shop.co.il', CONFIGURED);
    assert.equal(d.observedAuthservId, CONFIGURED);
  });

  it('reports a WRONG authserv-id honestly — this is the whole point of the diagnostic', () => {
    const d = diagnoseQuarantine(
      auth({
        dmarc: 'unparseable', source: 'none',
        raw: 'mailgun.org; spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il',
      }),
      'shop.co.il', CONFIGURED);
    assert.equal(d.observedAuthservId, 'mailgun.org');
    assert.notEqual(d.observedAuthservId, d.configuredAuthservId);
  });

  it('reads no authserv-id from a Shape-A (JSON) claim — that shape carries none', () => {
    const d = diagnoseQuarantine(
      auth({ dmarc: 'unparseable', source: 'none', raw: '{"dmarc":"pass"}' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.observedAuthservId, null);
  });

  it('never throws on garbage raw text — reads back whatever token looks like an id, or null', () => {
    assert.doesNotThrow(() => diagnoseQuarantine(
      auth({ dmarc: 'unparseable', source: 'none', raw: 'not-even-close-to-an-auth-results-value' }),
      'shop.co.il', CONFIGURED));
  });

  it('reads null from no raw evidence at all', () => {
    const d = diagnoseQuarantine(auth({ raw: null, source: 'none' }), 'shop.co.il', CONFIGURED);
    assert.equal(d.observedAuthservId, null);
  });
});
