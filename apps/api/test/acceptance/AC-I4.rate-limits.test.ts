/**
 * AC-I4 — "Rate limits are enforced per sender, per customer, and per file; exceeding a limit
 * drops further messages and raises a dashboard anomaly, WITHOUT AFFECTING OTHER TENANTS."
 *
 * The last clause is the one that needs a real adversary, so the `requestBomb` shape is run for
 * real: one sender, many messages, one tenant — and tenant B is asserted untouched throughout.
 *
 * Two properties beyond the letter of the criterion, both from §6.3:
 *   - a drop is NEVER a bounce or an auto-reply (the address on a bombing run is usually forged,
 *     so a "you are sending too much" reply is mail we send to a victim);
 *   - the 200 messages collapse into ONE dashboard row with occurrences=N, not 200 rows.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows, subscribers } from '../helpers/assertAudit.ts';

const SENDER_TENANT_LIMIT = 5;

describe('AC-I4: the rate gate', () => {
  let t: TestApp; let shop: TestTenant; let yeshiva: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'aci4',
      env: {
        RATE_LIMIT_SENDER_TENANT: String(SENDER_TENANT_LIMIT),
        RATE_LIMIT_SENDER: '50',
        RATE_LIMIT_TENANT: '100',
        RATE_WINDOW_SECONDS: '3600',   // one window for the whole test run: no boundary flakiness
      },
    });
    shop = await createTenant(t.db, 'shop');
    yeshiva = await createTenant(t.db, 'yeshiva');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('drops further messages once a sender is over its per-tenant limit, and never replies', async () => {
    const bomber = 'bomber@example.com';
    const n = SENDER_TENANT_LIMIT + 4;

    for (let i = 0; i < n; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: bomber, body: 'הצטרפות',
        messageId: `<bomb-${i}@example.com>`,
      });
    }

    const rows = await auditRows(t.db, shop.id);
    const limited = rows.filter((r) => r.action === 'inbound.rate_limited');
    assert.equal(limited.length, n - SENDER_TENANT_LIMIT,
      `the first ${SENDER_TENANT_LIMIT} pass and the rest are dropped`);
    assert.ok(limited.every((r) => r.decision === 'dropped'));

    // One subscriber (the first request created it; the rest were repeats or drops), and at most
    // one confirmation mail per accepted message — never one per bomb.
    assert.equal((await subscribers(t.db, shop.id)).filter((s) => s.email === bomber).length, 1);
    assert.ok(t.outbound.to(bomber).length <= SENDER_TENANT_LIMIT,
      'a dropped message must not produce a reply of any kind');
  });

  it('collapses the bomb into ONE dashboard row rather than N', async () => {
    const flags = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.rate_limited');
    assert.equal(flags.length, 1, 'the partial unique index must fold repeats into one open anomaly');
    assert.ok((flags[0]?.occurrences ?? 0) >= 2, 'and count them');
  });

  it('tenant B is completely unaffected while tenant A is over limit', async () => {
    // Same sender, other tenant: the `sender|tenant` key carries the tenant id, so A's breach
    // cannot consume B's budget. This is a property of the KEY, not of a WHERE clause.
    await deliverInbound(t, {
      to: yeshiva.address('+subscribe'), from: 'bomber@example.com', body: 'הצטרפות',
      messageId: '<other-tenant@example.com>',
    });

    const mine = await subscribers(t.db, yeshiva.id);
    assert.deepEqual(mine.map((s) => [s.email, s.status]), [['bomber@example.com', 'PENDING']],
      'tenant B must process the same sender normally');
    assert.equal(t.outbound.to('bomber@example.com').length, 1, 'and send its confirmation');

    const bRows = await auditRows(t.db, yeshiva.id);
    assert.equal(bRows.filter((r) => r.action === 'inbound.rate_limited').length, 0);
  });

  it('a different sender to the throttled tenant is still served', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'innocent@example.com', body: 'הצטרפות',
      messageId: '<innocent@example.com>',
    });
    assert.ok((await subscribers(t.db, shop.id)).some((s) => s.email === 'innocent@example.com'),
      'per-sender scoping must not turn into a per-tenant outage');
  });

  it('the gate runs BEFORE dispatch, so a dropped message writes no subscriber and no consent', async () => {
    const before = (await subscribers(t.db, shop.id)).length;
    for (let i = 0; i < 3; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: 'bomber@example.com', body: 'הצטרפות',
        messageId: `<late-${i}@example.com>`,
      });
    }
    assert.equal((await subscribers(t.db, shop.id)).length, before);
  });
});
