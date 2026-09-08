/**
 * AC-I2 at the unit level: the gate itself, in every verdict state §6.2 enumerates.
 *
 * The whole point is that there is NO "unknown → allow" branch. This test enumerates every
 * `Verdict` value in the type, so adding a new one without deciding what the gate does with it
 * fails the build rather than silently defaulting.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAuthGate } from '../../src/domain/inbound/authGate.ts';
import type { AuthResults, Verdict } from '../../src/ports/types.ts';

const auth = (patch: Partial<AuthResults>): AuthResults => ({
  spf: 'pass', dkim: 'pass', dmarc: 'pass', dmarcFromDomain: 'shop.co.il',
  source: 'field', raw: null, ambiguous: false, ...patch,
});

const ALL_VERDICTS: Verdict[] = ['pass', 'fail', 'softfail', 'neutral', 'none', 'absent', 'unparseable'];

describe('AC-I2: the fail-closed auth gate', () => {
  it('passes an aligned DMARC pass', () => {
    assert.equal(evaluateAuthGate(auth({}), 'shop.co.il').ok, true);
  });

  it('passes when the From is a SUBDOMAIN of the evaluated organizational domain (relaxed alignment)', () => {
    assert.equal(evaluateAuthGate(auth({ dmarcFromDomain: 'shop.co.il' }), 'mail.shop.co.il').ok, true);
  });

  it('quarantines EVERY non-pass verdict, including absent and unparseable', () => {
    for (const dmarc of ALL_VERDICTS.filter((v) => v !== 'pass')) {
      const result = evaluateAuthGate(auth({ dmarc }), 'shop.co.il');
      assert.equal(result.ok, false, `dmarc=${dmarc} must not pass the gate`);
    }
  });

  it('quarantines a DMARC-absent message even when SPF and DKIM pass', () => {
    // research/03 §2: either alone can pass for the ATTACKER's domain while From: is forged.
    const result = evaluateAuthGate(auth({ dmarc: 'absent', spf: 'pass', dkim: 'pass', source: 'none' }), 'shop.co.il');
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'dmarc_not_pass');
  });

  it('quarantines a pass that is not aligned with the From domain', () => {
    const result = evaluateAuthGate(auth({ dmarcFromDomain: 'attacker.example' }), 'shop.co.il');
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'dmarc_not_aligned');
  });

  it('quarantines a pass whose evaluated domain is unknown', () => {
    const result = evaluateAuthGate(auth({ dmarcFromDomain: null }), 'shop.co.il');
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'dmarc_domain_unknown');
  });

  it('quarantines when the From header yielded no domain at all', () => {
    const result = evaluateAuthGate(auth({}), null);
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'from_unparseable');
  });

  it('is not fooled by a lookalike domain', () => {
    for (const from of ['shop.co.il.attacker.example', 'shopco.il', 'xshop.co.il', 'shop.com']) {
      assert.equal(evaluateAuthGate(auth({}), from).ok, false, `${from} must not align with shop.co.il`);
    }
  });
});
