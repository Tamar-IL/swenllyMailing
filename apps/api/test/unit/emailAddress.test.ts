/**
 * Address parsing and organizational-domain comparison — the second half of the §6.2 gate.
 *
 * DMARC alignment is a comparison of REGISTRABLE domains, and the Israeli market means `co.il`
 * has to be right or `shop.co.il` and `attacker.co.il` would compare equal. The implementation
 * is a short suffix list rather than the Public Suffix List; these cases pin both the behaviour
 * and the stated failure direction (an unknown multi-label suffix is STRICTER, never looser).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { domainsAligned, organizationalDomain, parseAddress } from '../../src/lib/emailAddress.ts';

describe('parsing a From header value', () => {
  it('reads the three shapes a mail client emits', () => {
    assert.equal(parseAddress('a@shop.co.il')?.address, 'a@shop.co.il');
    assert.equal(parseAddress('<a@shop.co.il>')?.address, 'a@shop.co.il');
    assert.equal(parseAddress('"כהן, יוסי" <a@shop.co.il>')?.displayName, 'כהן, יוסי');
  });

  it('lower-cases the address, because the schema compares it as citext', () => {
    assert.equal(parseAddress('A.Cohen@SHOP.CO.IL')?.address, 'a.cohen@shop.co.il');
  });

  it('returns null rather than a guess for anything malformed', () => {
    for (const raw of ['', '   ', 'not-an-address', 'a@', '@b.com', 'a@b', 'a b@c.com', 'a@b..com',
      'Name <a@b.com', null, undefined]) {
      assert.equal(parseAddress(raw), null, `${JSON.stringify(raw)} must not parse`);
    }
  });

  it('does not let a display name smuggle in a second address', () => {
    // The LAST angle bracket group wins, which is what a mail client renders.
    assert.equal(parseAddress('"victim@bank.example" <attacker@evil.example>')?.address, 'attacker@evil.example');
  });
});

describe('organizational domain', () => {
  it('handles the Israeli multi-label suffixes this product actually meets', () => {
    assert.equal(organizationalDomain('mail.shop.co.il'), 'shop.co.il');
    assert.equal(organizationalDomain('shop.co.il'), 'shop.co.il');
    assert.equal(organizationalDomain('yeshiva.org.il'), 'yeshiva.org.il');
  });

  it('handles the ordinary two-label case', () => {
    assert.equal(organizationalDomain('mx1.mail.example.com'), 'example.com');
  });

  it('is case- and trailing-dot-insensitive', () => {
    assert.equal(organizationalDomain('MAIL.Shop.CO.IL.'), 'shop.co.il');
  });

  it('returns null for a non-domain', () => {
    assert.equal(organizationalDomain('localhost'), null);
    assert.equal(organizationalDomain(''), null);
    assert.equal(organizationalDomain(null), null);
  });
});

describe('relaxed DMARC alignment', () => {
  it('aligns a subdomain with its organizational domain', () => {
    assert.equal(domainsAligned('shop.co.il', 'mail.shop.co.il'), true);
  });

  it('does not align two different registrable domains under the same suffix', () => {
    assert.equal(domainsAligned('shop.co.il', 'attacker.co.il'), false);
  });

  it('does not align a suffix-extended lookalike', () => {
    assert.equal(domainsAligned('shop.co.il', 'shop.co.il.attacker.example'), false);
  });

  it('a null on either side is NEVER aligned — an unknown domain does not satisfy the gate', () => {
    assert.equal(domainsAligned(null, 'shop.co.il'), false);
    assert.equal(domainsAligned('shop.co.il', null), false);
    assert.equal(domainsAligned(null, null), false);
  });
});
