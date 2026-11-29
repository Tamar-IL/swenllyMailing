/**
 * AS-01 / R21-1 (`docs/review/40-appsec-ses.md`) — an address on the platform mail domain can only
 * be one of OUR sender identities, so it is refused as a subscriber and audited; an address that
 * merely CONTAINS the domain text on someone else's domain is an ordinary subscriber and halts
 * nothing. (The mapSesError half is `test/unit/AS-01.*`.)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_MAIL_DOMAIN, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { isPlatformDomainAddress } from '../../src/domain/subscribe/subscribe.ts';

describe('AS-01: subscribers on the platform mail domain are refused', () => {
  let t: TestApp; let shop: TestTenant;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'as01' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('x@<platform domain> creates no subscriber, sends no mail, and is audited with a typed reason', async () => {
    const own = `x@${TEST_MAIL_DOMAIN}`;
    await deliverInbound(t, { to: shop.address('+subscribe'), from: own, body: 'הצטרפות' });
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
    assert.equal(t.outbound.to(own).length, 0);
    const row = (await auditRows(t.db, shop.id)).find((r) => r.action === 'subscribe.refused_platform_domain');
    assert.ok(row, 'the refusal must be audited');
    assert.equal(row.decision, 'denied');
    assert.equal(row.detail.reason, 'platform_mail_domain');
  });

  it(`${TEST_MAIL_DOMAIN}@example.org is an ordinary subscriber (it is not on the domain)`, async () => {
    const odd = `${TEST_MAIL_DOMAIN}@example.org`;
    await deliverInbound(t, { to: shop.address('+subscribe'), from: odd, body: 'הצטרפות' });
    const rows = await subscribers(t.db, shop.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'PENDING');
    assert.equal(t.outbound.to(odd).length, 1);
  });

  it('the predicate: exact domain and subdomains, case-insensitive; never a substring', () => {
    const d = 'mg.swenlly.com';
    assert.equal(isPlatformDomainAddress('x@mg.swenlly.com', d), true);
    assert.equal(isPlatformDomainAddress('X@MG.Swenlly.com', d), true);
    assert.equal(isPlatformDomainAddress('x@a.mg.swenlly.com', d), true);
    assert.equal(isPlatformDomainAddress('mg.swenlly.com@example.org', d), false);
    assert.equal(isPlatformDomainAddress('x@evilmg.swenlly.com', d), false);
    assert.equal(isPlatformDomainAddress('x@mg.swenlly.com.evil.example', d), false);
  });
});
