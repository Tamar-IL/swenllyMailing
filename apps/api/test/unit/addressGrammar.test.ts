/**
 * Architecture §11 — the inbound address grammar, and decision A13 (`+` and `-` both accepted).
 *
 * The interesting cases are the ambiguous ones: a slug may contain hyphens, so
 * `cust-my-shop-subscribe@` has two grammatical readings and only the tenant table can break the
 * tie. The parser's job is to produce the candidate readings in the right ORDER; the resolver
 * picks. These tests pin that order, because getting it backwards would route one tenant's mail
 * to another.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseLocalPart } from '../../src/domain/tenant/resolveAddress.ts';
import { inboundAddress } from '../../src/domain/tenant/senderIdentity.ts';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz'.slice(0, 26);           // 26 chars of [a-z2-7]
const BAD_TOKEN = 'SHORT';

describe('§11: parsing the inbound local part', () => {
  it('reads the four `+` intents', () => {
    assert.deepEqual(parseLocalPart('cust-shop+subscribe')[0]?.slot, { kind: 'subscribe' });
    assert.deepEqual(parseLocalPart(`cust-shop+confirm-${TOKEN}`)[0]?.slot, { kind: 'confirm', token: TOKEN });
    assert.deepEqual(parseLocalPart(`cust-shop+file-${TOKEN}`)[0]?.slot, { kind: 'file', token: TOKEN });
    assert.deepEqual(parseLocalPart(`cust-shop+unsub-${TOKEN}`)[0]?.slot, { kind: 'unsub', token: TOKEN });
  });

  it('reads the bare catch-all', () => {
    const c = parseLocalPart('cust-shop');
    assert.equal(c.length, 1);
    assert.deepEqual(c[0]?.slot, { kind: 'bare' });
  });

  it('is case-insensitive', () => {
    assert.deepEqual(parseLocalPart('CUST-Shop+SUBSCRIBE')[0], { slug: 'shop', slot: { kind: 'subscribe' }, confidence: 'plus' });
  });

  it('A13: accepts `-` as the separator when a client mangles plus-addressing', () => {
    // RT-02 (2026-09-08): `bare` now outranks `dash` in the candidate order (see below), so a
    // dash reading is offered as a FALLBACK, not first — but it is still offered, which is the
    // property A13 actually needs: a client that mangles plus-addressing still routes once the
    // more specific `bare` reading fails to resolve to a real tenant.
    const c = parseLocalPart('cust-shop-subscribe');
    const dash = c.find((x) => x.confidence === 'dash');
    assert.deepEqual(dash?.slot, { kind: 'subscribe' });
    assert.equal(dash?.slug, 'shop');
  });

  it('offers BOTH readings, `bare` first — RT-02: the address\'s own tenant is the more specific one', () => {
    // `my-shop-subscribe` bare, or `my-shop` + subscribe. Only the tenant table knows which
    // exists, but the ORDER itself is a security property: a tenant whose own slug happens to
    // end in a reserved intent word must never be shadowed by a dash-split reading of a
    // DIFFERENT tenant (RT-02, `docs/review/22-red-team.md`).
    const c = parseLocalPart('cust-my-shop-subscribe');
    assert.deepEqual(c.map((x) => [x.slug, x.slot.kind, x.confidence]), [
      ['my-shop-subscribe', 'bare', 'bare'],
      ['my-shop', 'subscribe', 'dash'],
    ]);
  });

  it('a `+` reading always outranks a `-` reading, because `+` cannot appear in a slug', () => {
    const c = parseLocalPart('cust-my-shop+subscribe');
    assert.equal(c.length, 1);
    assert.equal(c[0]?.confidence, 'plus');
    assert.equal(c[0]?.slug, 'my-shop');
  });

  // ---- AC-I1: anything else is nothing ------------------------------------------------------
  it('produces no candidate for a local part that is not ours', () => {
    for (const local of ['postmaster', 'shop+subscribe', 'cust-', 'cust', '', 'custshop']) {
      assert.deepEqual(parseLocalPart(local), [], `${JSON.stringify(local)} must not resolve`);
    }
  });

  it('does NOT downgrade an unknown `+` intent to the bare address', () => {
    // `cust-shop+nonsense@` must not act as `cust-shop@` — that would let an attacker reach the
    // low-trust keyword path from an address the owner never published.
    assert.deepEqual(parseLocalPart('cust-shop+nonsense'), []);
    assert.deepEqual(parseLocalPart('cust-shop+'), []);
  });

  it('rejects a malformed token rather than treating it as an intent', () => {
    assert.deepEqual(parseLocalPart(`cust-shop+file-${BAD_TOKEN}`), []);
    assert.deepEqual(parseLocalPart('cust-shop+confirm-'), []);
  });

  it('rejects a slug that the tenants table could never contain', () => {
    assert.deepEqual(parseLocalPart('cust-a+subscribe'), []);            // too short for the CHECK
    assert.deepEqual(parseLocalPart('cust-sh op+subscribe'), []);
    assert.deepEqual(parseLocalPart(`cust-${'x'.repeat(64)}+subscribe`), []);
  });
});

describe('§11: minting the same grammar back out', () => {
  it('round-trips every slot through the parser', () => {
    const cases = [
      inboundAddress('shop', 'mg.swenlly.test', { kind: 'bare' }),
      inboundAddress('shop', 'mg.swenlly.test', { kind: 'confirm', token: TOKEN }),
      inboundAddress('shop', 'mg.swenlly.test', { kind: 'file', token: TOKEN }),
      inboundAddress('shop', 'mg.swenlly.test', { kind: 'unsub', token: TOKEN }),
    ];
    for (const address of cases) {
      const local = address.slice(0, address.indexOf('@'));
      const candidates = parseLocalPart(local);
      assert.ok(candidates.length > 0, `${address} must parse back`);
      assert.equal(candidates[0]?.slug, 'shop');
    }
  });

  it('mints `+`, per the PRD, even though the parser also accepts `-`', () => {
    assert.equal(inboundAddress('shop', 'mg.swenlly.test', { kind: 'confirm', token: TOKEN }),
      `cust-shop+confirm-${TOKEN}@mg.swenlly.test`);
  });
});
