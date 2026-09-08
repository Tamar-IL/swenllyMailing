/**
 * RT2-03 (AI Red Team, pass 2) — **the RT-04 pre-auth meter is a targeted, unauthenticated
 * inbound outage against any domain the attacker names.**
 *
 * `checkPreAuthRate` runs at pipeline stage ①.5, BEFORE the auth gate, and is keyed on
 *
 *     preauth:domain:<sha256(claimed From domain)>|tenant:<id>     limit = limits.tenant
 *
 * The comment justifies the key as "something a spoofing attacker cannot vary as freely as the
 * `From` they forge: the CLAIMED sender's domain". But at stage ①.5 nothing has been verified —
 * the claimed domain is exactly as free as the claimed address, and the attacker does not need to
 * own it. What the key DOES do is put spoofed traffic and genuine traffic in the SAME bucket:
 * a legitimate, DMARC-passing sender at `reader.co.il` is counted against the same counter an
 * attacker fills by writing `From: anything@reader.co.il` on unsigned, unauthenticated junk.
 *
 * So RT-04's fix converted an unmetered flood into a precision weapon: `RATE_LIMIT_TENANT + 1`
 * spoofed messages naming a domain shut that domain's real senders out of the tenant for the rest
 * of the window. In this market that domain is `gmail.com` or one of a handful of providers, and
 * the failure is silent by design (AC-I4: "never a bounce and never an auto-reply"), so neither
 * the reader nor the owner learns that a subscribe, a confirmation, an unsubscribe or a file
 * request was dropped.
 *
 * The property this test asserts is the one the fix needs and does not have: metering the refusal
 * path must not be able to spend a budget that legitimate, VERIFIED senders also draw on.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

/** The tenant ceiling the pre-auth meter borrows. Small, so the attack is one loop. */
const TENANT_LIMIT = 5;
/** The domain the attacker wants silenced. They do not own it and never authenticate as it. */
const TARGET_DOMAIN = 'reader.co.il';
const REAL_READER = `chaya@${TARGET_DOMAIN}`;

describe('RT2-03: spoofed mail locks a real domain out of a tenant', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt2-03',
      env: {
        RATE_LIMIT_TENANT: String(TENANT_LIMIT),
        RATE_LIMIT_DOMAIN_TENANT: '1000',
        RATE_LIMIT_SENDER: '1000',
        RATE_LIMIT_SENDER_TENANT: '1000',
        RATE_LIMIT_PLATFORM: '10000',
        RATE_WINDOW_SECONDS: '3600',
      },
    });
    shop = await createTenant(t.db, 'shop');

    // The whole attack: junk that fails DMARC, claiming a domain the attacker does not own.
    // No signature forgery, no token, no relationship with the tenant.
    for (let i = 0; i <= TENANT_LIMIT; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `burner-${i}@${TARGET_DOMAIN}`, body: 'הצטרפות',
        messageId: `<rt2-03-flood-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
    t.outbound.reset();
  });
  after(async () => { await t?.drop(); });

  it('a genuine, DMARC-verified reader at that domain is still served', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: REAL_READER, body: 'הצטרפות',
      messageId: '<rt2-03-genuine@reader.co.il>',
    });

    const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === REAL_READER);
    assert.equal(rows.length, 1,
      'a verified sender must not be dropped because someone else forged their domain');
    assert.equal(t.outbound.sent.length, 1,
      'and must still receive the double-opt-in confirmation (AC-S1)');
  });

  it('a sender at an untouched domain proves the lockout is targeted, not global', async () => {
    const other = 'sara@other.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: other, body: 'הצטרפות',
      messageId: '<rt2-03-other@other.co.il>',
    });
    assert.equal((await subscribers(t.db, shop.id)).filter((r) => r.email === other).length, 1,
      'control: the same message from a domain the attacker did not name goes through');
  });
});
