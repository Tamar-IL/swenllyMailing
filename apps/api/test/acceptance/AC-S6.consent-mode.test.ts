/**
 * AC-S6 — "The consent default is double opt-in; a customer may switch to single confirmed
 * opt-in, and the active mode is recorded per customer and shown in the dashboard" — as amended
 * by decision **D8**: the switch is SUPPORT-ASSISTED, not self-serve.
 *
 * D8 is stricter than the PRD and is enforced by the database, not by a UI that hides a button:
 * `tenants_guard_consent_mode` raises `42501` when `swenlly_app` — the role every dashboard
 * request runs as — tries to weaken the mode. A one-click path to the largest liability in the
 * product does not exist at all.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditActions, consentRecords, subscribers } from '../helpers/assertAudit.ts';

describe('AC-S6 / D8: the per-tenant consent mode', () => {
  let t: TestApp; let double: TestTenant; let single: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs6' });
    double = await createTenant(t.db, 'shop');
    single = await createTenant(t.db, 'yeshiva', { consentMode: 'single_opt_in' });
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('double opt-in is the default a new tenant gets', async () => {
    const fresh = await createTenant(t.db, 'default-shop');
    const mode = await t.db.withSystem(async (tx) => (await tx.query<{ consent_mode: string }>(
      `SELECT consent_mode::text AS consent_mode FROM tenants WHERE id=$1`, [fresh.id])).rows[0]?.consent_mode);
    assert.equal(mode, 'double_opt_in');
  });

  it('under double opt-in the subscriber stays PENDING until they reply', async () => {
    await deliverInbound(t, { to: double.address('+subscribe'), from: 'a@example.com', body: 'הצטרפות', messageId: '<d1>' });
    const row = (await subscribers(t.db, double.id)).find((s) => s.email === 'a@example.com');
    assert.equal(row?.status, 'PENDING');
    assert.equal(t.outbound.to('a@example.com')[0]?.subject, `אישור הצטרפות לרשימת התפוצה של ${double.displayName}`);
  });

  it('under single opt-in the request IS the consent: ACTIVE immediately, welcome sent', async () => {
    await deliverInbound(t, { to: single.address('+subscribe'), from: 'b@example.com', body: 'הצטרפות', messageId: '<s1>' });

    const row = (await subscribers(t.db, single.id)).find((s) => s.email === 'b@example.com');
    assert.equal(row?.status, 'ACTIVE');

    const mail = t.outbound.to('b@example.com');
    assert.equal(mail.length, 1);
    assert.equal(mail[0]?.subject, `ההצטרפות אושרה — ${single.displayName}`, 'a welcome, not a confirmation request');
  });

  it('the consent record records the MODE in force when the row was created', async () => {
    const singleRecords = await consentRecords(t.db, single.id);
    assert.equal(singleRecords[0]?.mode, 'single_opt_in');
    assert.equal(singleRecords[0]?.state, 'confirmed');
    assert.equal(singleRecords[0]?.requestDmarc, 'pass');
    assert.equal(singleRecords[0]?.confirmationRawText, null,
      'there is no confirmation text under single opt-in, and the schema permits that ONLY in this mode');

    const doubleRecords = await consentRecords(t.db, double.id);
    assert.equal(doubleRecords[0]?.mode, 'double_opt_in');
    assert.equal(doubleRecords[0]?.state, 'pending');
  });

  it('the audit trail distinguishes the two modes', async () => {
    const singleActions = await auditActions(t.db, single.id);
    assert.ok(singleActions.includes('subscribe.confirmed'));
    assert.ok(singleActions.includes('subscribe.welcome_sent'));

    const doubleActions = await auditActions(t.db, double.id);
    assert.ok(doubleActions.includes('subscribe.confirmation_sent'));
    assert.equal(doubleActions.includes('subscribe.confirmed'), false, 'nobody is confirmed until they reply');
  });

  it('D8: the app role CANNOT weaken the mode — the database refuses it', async () => {
    await assert.rejects(
      t.db.withTenant(double.id, (tx) => tx.query(
        `UPDATE tenants SET consent_mode = 'single_opt_in' WHERE id = $1`, [double.id])),
      (err: unknown) => {
        assert.equal((err as { code?: string }).code, '42501',
          'a one-click path to the largest liability in the product must not exist');
        return true;
      });
  });

  it('D8: support (the platform role) can still change it', async () => {
    const supported = await createTenant(t.db, 'support-shop');
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET consent_mode='single_opt_in' WHERE id=$1`, [supported.id]));
    const mode = await t.db.withSystem(async (tx) => (await tx.query<{ consent_mode: string }>(
      `SELECT consent_mode::text AS consent_mode FROM tenants WHERE id=$1`, [supported.id])).rows[0]?.consent_mode);
    assert.equal(mode, 'single_opt_in');
  });

  it('the mode is readable by the tenant for the dashboard to display', async () => {
    const mode = await t.db.withTenant(single.id, async (tx) => (await tx.query<{ consent_mode: string }>(
      `SELECT consent_mode::text AS consent_mode FROM tenants`)).rows[0]?.consent_mode);
    assert.equal(mode, 'single_opt_in', 'AC-S6 requires the active mode to be shown per customer');
  });
});
