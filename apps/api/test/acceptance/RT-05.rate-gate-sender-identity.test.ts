/**
 * RT-05 (AI Red Team, Step 4 gate) — **the per-sender rate limit is keyed on a string the sender
 * chooses, so one mailbox drains a tenant's whole inbound budget.**
 *
 * `scopesFor` keys the two sender scopes on `sha256(lowercased address)`. AC-I4's cross-tenant
 * property is real — `tenant:` and `sender|tenant:` carry the tenant id, so tenant A cannot spend
 * tenant B's budget. What is NOT bounded is one PERSON: nothing in the pipeline maps
 *
 *   attacker+1@evil.example · attacker+2@evil.example · a@evil.example · b@evil.example
 *
 * back to one actor. Sub-addressing is delivered to one mailbox by every major provider, and a
 * fresh local part at a domain the attacker owns is free and passes DMARC exactly as the first one
 * did. So `RATE_LIMIT_SENDER` (20) and `RATE_LIMIT_SENDER_TENANT` (10) are per-STRING, and the
 * only limit an attacker actually meets is the shared `tenant:` bucket (600) — which is the
 * TENANT'S budget, spent on the attacker's behalf.
 *
 * The consequence is the one the rate gate exists to prevent, inverted: once the tenant bucket is
 * spent, every genuine subscribe, confirm, unsubscribe and file request is dropped — silently, by
 * design, with no bounce and no auto-reply. One domain buys a tenant-wide inbound outage.
 *
 * The gate needs a scope that survives the parts of an address a sender can vary: the sending
 * DOMAIN at minimum, and the sub-address-stripped local part alongside the raw one.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';

/** Deliberately small, so the test is about the KEY and not about how long it runs. */
const SENDER = 4;
const SENDER_TENANT = 4;
const TENANT = 12;

describe('RT-05: one mailbox exhausts a tenant by varying its own address', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt05',
      env: {
        RATE_LIMIT_SENDER: String(SENDER),
        RATE_LIMIT_SENDER_TENANT: String(SENDER_TENANT),
        RATE_LIMIT_TENANT: String(TENANT),
        RATE_WINDOW_SECONDS: '3600',   // one window for the whole run
      },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('sub-addressed variants of ONE mailbox must not each get their own budget', async () => {
    // Every one of these is delivered to attacker@evil.example by any real provider.
    for (let i = 0; i < SENDER * 3; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `attacker+${i}@evil.example`, body: 'הצטרפות',
        messageId: `<rt05-plus-${i}@evil.example>`,
      });
    }

    const limited = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.rate_limited');
    assert.ok(limited.length > 0,
      `one mailbox sent ${SENDER * 3} messages against a per-sender limit of ${SENDER} and was never throttled: `
      + 'the sender scope is keyed on a string the sender varies at will');
  });

  it('and having drained the tenant bucket, a genuine reader is dropped in silence', async () => {
    // Fresh local parts at one attacker-owned domain: no sub-addressing needed, and each one
    // passes DMARC exactly as the last did.
    for (let i = 0; i < TENANT; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `burner${i}@evil.example`, body: 'הצטרפות',
        messageId: `<rt05-burner-${i}@evil.example>`,
      });
    }
    t.outbound.reset();

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'rivka@example.com', body: 'הצטרפות',
      messageId: '<rt05-genuine@example.com>',
    });

    const enrolled = (await subscribers(t.db, shop.id)).some((s) => s.email === 'rivka@example.com');
    assert.ok(enrolled,
      'a real reader must still be able to join while one attacker-owned domain is being throttled');
    assert.equal(t.outbound.sent.length, 1,
      'and must still receive their confirmation mail');
  });
});
