/**
 * §6.2 — the authserv-id rule, which architecture §10.4 calls "the entire defense" and names as
 * the first thing the AI red team should attack.
 *
 * `Authentication-Results` is text the SENDER can write. Every case below is a way an attacker
 * would try to get a `dmarc=pass` out of this reader, and every one of them must fail closed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthenticationResults, readAuthResults } from '../../src/adapters/mailgun/authResults.ts';
import type { Header } from '../../src/ports/types.ts';

const OURS = 'mx.mailgun.org';
const ar = (id: string, methods: string): string => `${id}; ${methods}`;
const PASS = 'spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il';
const FAIL = 'spf=fail smtp.mailfrom=shop.co.il; dkim=fail header.d=shop.co.il; dmarc=fail header.from=shop.co.il';

const header = (name: string, value: string): Header => ({ name, value });
const noFields = new Map<string, string>();

describe('parsing an Authentication-Results value', () => {
  it('reads the authserv-id, the three verdicts and header.from', () => {
    const p = parseAuthenticationResults(ar(OURS, PASS));
    assert.equal(p.authservId, OURS);
    assert.equal(p.spf, 'pass');
    assert.equal(p.dkim, 'pass');
    assert.equal(p.dmarc, 'pass');
    assert.equal(p.dmarcFromDomain, 'shop.co.il');
  });

  it('ignores RFC 5322 comments around a verdict', () => {
    const p = parseAuthenticationResults(`${OURS}; dmarc=pass (p=none sp=none dis=none) header.from=shop.co.il`);
    assert.equal(p.dmarc, 'pass');
    assert.equal(p.dmarcFromDomain, 'shop.co.il');
  });

  it('tolerates an authserv-id version token', () => {
    assert.equal(parseAuthenticationResults(`${OURS} 1; dmarc=pass header.from=x.com`).authservId, OURS);
  });

  it('maps an unknown result keyword to unparseable, never to pass', () => {
    assert.equal(parseAuthenticationResults(`${OURS}; dmarc=maybe header.from=x.com`).dmarc, 'unparseable');
    assert.equal(parseAuthenticationResults(`${OURS}; dmarc=temperror`).dmarc, 'unparseable');
  });
});

describe('§6.2 readAuthResults', () => {
  it('prefers the provider structured field', () => {
    const fields = new Map([['authentication-results', ar(OURS, PASS)]]);
    const r = readAuthResults(fields, [], OURS);
    assert.equal(r.source, 'field');
    assert.equal(r.dmarc, 'pass');
  });

  it('RT-01 amendment: the JSON shape of the structured field is READ but never TRUSTED for a pass', () => {
    // Shape A carries no authserv-id at all — there is nothing in it to verify against our
    // configured id, so a claimed `pass` cannot be told apart from RT-01's forged JSON case.
    // It is still parsed (so a genuine `fail` remains informative), just never elevated.
    const fields = new Map([['authentication-results', JSON.stringify({
      spf: { result: 'pass' }, dkim: 'pass', dmarc: { result: 'pass', 'header.from': 'shop.co.il' },
    })]]);
    const r = readAuthResults(fields, [], OURS);
    assert.equal(r.source, 'field');
    assert.notEqual(r.dmarc, 'pass', 'a JSON-shaped field can never prove its own origin');
  });

  it('RT-01 amendment: a header claiming OUR authserv-id is read, but ALONE is not proof of a pass', () => {
    // `mx.mailgun.org` is Mailgun's own public, documented identifier — matching it proves
    // nothing about who WROTE the header if our own MX happened to stamp nothing this time
    // (RT-01's second half). Only a verified provider FIELD may grant a pass.
    const r = readAuthResults(noFields, [header('Authentication-Results', ar(OURS, PASS))], OURS);
    assert.equal(r.source, 'header');
    assert.notEqual(r.dmarc, 'pass', 'a bare header must never be sufficient to grant a pass');
  });

  // ---- THE ATTACK -------------------------------------------------------------------------
  it('IGNORES a header from a foreign authserv-id, even when it claims dmarc=pass', () => {
    const r = readAuthResults(noFields, [
      header('Authentication-Results', ar('spoofed-relay.attacker.example', PASS)),
    ], OURS);
    assert.equal(r.dmarc, 'absent', 'an attacker-written A-R header must not produce a verdict');
    assert.equal(r.source, 'none');
  });

  it('IGNORES the forged header even when our own header says fail', () => {
    const r = readAuthResults(noFields, [
      header('Authentication-Results', ar('spoofed-relay.attacker.example', PASS)),
      header('Authentication-Results', ar(OURS, FAIL)),
    ], OURS);
    assert.equal(r.dmarc, 'fail');
    assert.equal(r.source, 'header');
  });

  it('is not fooled by an authserv-id that merely CONTAINS ours', () => {
    for (const id of ['mx.mailgun.org.attacker.example', 'evil-mx.mailgun.org', 'mx.mailgun.orgx']) {
      const r = readAuthResults(noFields, [header('Authentication-Results', ar(id, PASS))], OURS);
      assert.equal(r.dmarc, 'absent', `${id} must not be accepted as ${OURS}`);
    }
  });

  it('takes the TOPMOST of two headers claiming our id, and records ambiguity', () => {
    const r = readAuthResults(noFields, [
      header('Authentication-Results', ar(OURS, FAIL)),
      header('Authentication-Results', ar(OURS, PASS)),
    ], OURS);
    assert.equal(r.dmarc, 'fail');
    assert.equal(r.ambiguous, true);
  });

  it('returns absent when there is nothing at all', () => {
    const r = readAuthResults(noFields, [header('From', 'a@b.com')], OURS);
    assert.equal(r.dmarc, 'absent');
    assert.equal(r.source, 'none');
  });

  it('returns unparseable — never pass — when the reader throws', () => {
    // A Map whose `get` explodes is the cheapest stand-in for "anything inside this function
    // threw". §6.2: an exception is treated identically to a fail.
    const hostile = { get: () => { throw new Error('boom'); } } as unknown as ReadonlyMap<string, string>;
    const r = readAuthResults(hostile, [], OURS);
    assert.equal(r.dmarc, 'unparseable');
    assert.notEqual(r.dmarc, 'pass');
  });

  it('does not treat a malformed structured field as a pass', () => {
    const fields = new Map([['authentication-results', '{not json']]);
    const r = readAuthResults(fields, [], OURS);
    assert.equal(r.dmarc, 'unparseable');
  });
});
