/**
 * RT5-06 (AI Red Team, pass 5 — **Medium**) — *the §3.4 fallback's three promised signals are
 * one signal: the audit `detail` is written, the operator alert is never raised, and the whole
 * `degraded` half of the account state machine is dead code.*
 *
 * Architecture §3.4: "Every step 2/3 delivery additionally does three things: **Audit** …
 * **Operator alert**: new `AlertClass` `integration.drive_unavailable`, raised through the
 * existing `raiseOperatorAlert` chokepoint … **Owner-visible notice** …". The class exists —
 * `domain/alerts/alerts.ts` declares it, with a comment describing exactly when it fires — and
 * **no line of code raises it**. Same for the audit action `integration.drive_degraded`
 * (declared in `domain/audit/log.ts`, never written) and for `markAccountDegraded`
 * (`db/repositories/storageAccounts.ts`, **zero call sites**).
 *
 * The consequences compound with RT5-05 and RT5-01: `storage_accounts.status` can only ever be
 * `active`, `retired` or `revoked`, so `last_error_code` is only ever NULL or
 * `'credential_revoked'`; `customerCredentialCheck`'s "recovered from degraded" counter can never
 * increment; `GET /api/integrations/drive`'s `degradedDeliveries7d` is computed and read by
 * nothing in `apps/web`; and the one place the platform learns that a paying customer's Drive
 * stopped working — before their own recipients tell them — does not exist.
 *
 * This is `docs/lessons.md`'s 2026-09-10 RT4 lesson, verbatim, in a new tier: *"a column nobody
 * writes, a count nobody computes, and a `detail` key nobody reads are the same defect"* — extended
 * there to values, and here to an alert class and a whole status value.
 *
 * CORRECTED INVARIANT: a delivery that falls back off a customer's dead connection raises
 * `integration.drive_unavailable` once per (class, tenant, window), through the existing chokepoint.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../../../../../apps/api/test/helpers/app.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { makeSubscriber, seedStorageAccounts, uploadTestFile } from '../../../../../apps/api/test/helpers/files.ts';
import { auditRows } from '../../../../../apps/api/test/helpers/assertAudit.ts';
import type { Db } from '../../../../../apps/api/src/db/pool.ts';

const BIG = 20_000_000;

/** What a real connect leaves behind, then a real revocation: the §3.4 fallback's own premise. */
async function seedDeadCustomerDrive(db: Db, tenantId: string): Promise<void> {
  await db.withTenant(tenantId, (tx) => tx.query(
    `INSERT INTO storage_accounts (
       provider, kind, display_name, credential_ref, status, tenant_id, external_account_id,
       account_email, granted_scopes, connected_at, last_error_code
     ) VALUES ('gdrive','customer_drive','dead customer drive',$1,'revoked',$2,$3,
               $4::citext, ARRAY['openid','email','https://www.googleapis.com/auth/drive.file'],
               now(), 'credential_revoked')`,
    [`db:storage_account_secrets/${tenantId}`, tenantId, `sub-${tenantId}`, 'owner@dead-drive.example']));
  await db.withSystem((tx) => tx.query(
    `UPDATE tenants SET file_storage='customer_drive' WHERE id=$1`, [tenantId]));
}

describe('RT5-06: a fallback off a dead customer Drive reaches the operator', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt5-06' });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('raises integration.drive_unavailable, not only an audit detail', async () => {
    const shop = await createTenant(t.db, 'rt5six');
    await makeSubscriber(t.db, shop.id, 'member@example.com');
    await seedDeadCustomerDrive(t.db, shop.id);

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<rt5-06>',
    });
    await t.app.worker.drain();

    const granted = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_share.granted');
    assert.equal((granted.at(-1)!.detail as Record<string, unknown>)['degradedFrom'], 'customer_drive',
      'setup check: the delivery really did fall back off the customer\'s dead Drive');

    const alerts = await t.db.withSystem((tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs
        WHERE kind='send_operator_alert' AND payload->>'class' = 'integration.drive_unavailable'`));
    assert.notEqual(alerts.rows[0]!.n, '0',
      'no `integration.drive_unavailable` alert was raised for a fallback delivery: the AlertClass '
      + 'is declared in `domain/alerts/alerts.ts` and raised from nowhere, so §3.4\'s second '
      + 'promised signal does not exist — the platform learns a paying customer\'s Drive died only '
      + 'when the customer says so');
  });
});
