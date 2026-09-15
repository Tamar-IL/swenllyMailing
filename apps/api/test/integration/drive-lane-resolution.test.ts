/**
 * apps/api/test/integration/drive-lane-resolution.test.ts — architecture §3.1/§3.4, binding
 * decisions R13-3 and R13-4 (`docs/design/13-orchestrator-decisions.md`).
 *
 * Exercises `domain/delivery/storageAccount.ts#resolvePrivateShareAccount` and its wiring into
 * `domain/sharing/engine.ts#rotate` through the REAL inbound → deliver → grant pipeline, against
 * the fake private-share port (no Google credentials needed for lane-selection logic — the
 * credential/OAuth machinery is proven separately against `fakeGoogleServer.ts`).
 *
 * A `customer_drive` `storage_accounts` row is seeded DIRECTLY here (bypassing the OAuth connect
 * flow, which this file is not about) — exactly what a real connect leaves behind: a row with
 * `kind='customer_drive'`, `tenant_id`, `status='active'`.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { copies, makeSubscriber, seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import type { Db } from '../../src/db/pool.ts';

const MB = 1_000_000;
const BIG = 20 * MB; // over the default 15MB attachment ceiling -> forces private-share

async function seedCustomerDrive(
  db: Db, tenantId: string, opts: { status?: string; accountEmail?: string } = {},
): Promise<string> {
  // swenlly_app, not swenlly_system: a customer_drive row's WITH CHECK requires
  // tenant_id = app_current_tenant() (architecture §5.1) — exactly what a real connect callback
  // does, and the same role a real disconnect/UPDATE uses later in these tests.
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO storage_accounts (
         provider, kind, display_name, credential_ref, status, tenant_id, external_account_id,
         account_email, granted_scopes, connected_at
       ) VALUES (
         'gdrive', 'customer_drive', 'test customer drive', $1, $2::storage_account_status, $3, $4,
         $5::citext, ARRAY['openid','email','https://www.googleapis.com/auth/drive.file'], now()
       ) RETURNING id`,
      [
        `db:storage_account_secrets/${tenantId}`, opts.status ?? 'active', tenantId, `sub-${tenantId}`,
        opts.accountEmail ?? 'owner@customer-drive.example',
      ]);
    return r.rows[0]!.id;
  });
}

async function setFileStorage(db: Db, tenantId: string, mode: 'central' | 'customer_drive'): Promise<void> {
  await db.withSystem((tx) => tx.query(`UPDATE tenants SET file_storage=$2 WHERE id=$1`, [tenantId, mode]));
}

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

describe('architecture §3.1: resolvePrivateShareAccount / R13-3 / R13-4', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'drivelane',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('R13-3 (binding): a tenant with a CONNECTED customer_drive account but file_storage=central ' +
     'still delivers from the CENTRAL account', async () => {
    const shop = await createTenant(t.db, 'r13three');
    await makeSubscriber(t.db, shop.id, 'member@example.com');
    const customerAccountId = await seedCustomerDrive(t.db, shop.id);
    await setFileStorage(t.db, shop.id, 'central'); // the tenant's own default, unchanged

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<r13-3>',
    });
    await t.app.worker.drain();

    const rows = await copies(t.db, shop.id, file.file.id);
    assert.equal(rows.length, 1, 'exactly one copy provisioned');
    const account = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM file_copies WHERE tenant_id=$1 AND id=$2`, [shop.id, rows[0]!.id]));
    assert.notEqual(account.rows[0]!.storage_account_id, customerAccountId,
      'the customer_drive account must NEVER be selected when the tenant prefers central');
  });

  it('a tenant that PREFERS customer_drive, with an ACTIVE connection, delivers from ITS account', async () => {
    const shop = await createTenant(t.db, 'prefersown');
    await makeSubscriber(t.db, shop.id, 'member@example.com');
    const customerAccountId = await seedCustomerDrive(t.db, shop.id, { accountEmail: 'owner@ownaccount.example' });
    await setFileStorage(t.db, shop.id, 'customer_drive');

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<own-1>',
    });
    await t.app.worker.drain();

    const rows = await copies(t.db, shop.id, file.file.id);
    const account = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM file_copies WHERE tenant_id=$1 AND id=$2`, [shop.id, rows[0]!.id]));
    assert.equal(account.rows[0]!.storage_account_id, customerAccountId);

    const granted = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_share.granted');
    assert.ok(granted.length > 0);
    const detail = granted[granted.length - 1]!.detail as Record<string, unknown>;
    assert.equal(detail['storageKind'], 'customer_drive');
    assert.equal(detail['degradedFrom'], undefined, 'no degradation when the connection is healthy');
    assert.equal(detail['ownerDriveEmail'], 'owner@ownaccount.example');
  });

  it('§3.4 fallback: a tenant that PREFERS customer_drive with NO active connection falls back to ' +
     'central, and the fallback is recorded as degradedFrom=customer_drive', async () => {
    const shop = await createTenant(t.db, 'degraded1');
    await makeSubscriber(t.db, shop.id, 'member@example.com');
    await seedCustomerDrive(t.db, shop.id, { status: 'revoked' }); // connected once, now dead
    await setFileStorage(t.db, shop.id, 'customer_drive');

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<degraded-1>',
    });
    await t.app.worker.drain();

    const granted = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_share.granted');
    assert.ok(granted.length > 0, 'the delivery must still succeed — never a silent failure');
    const detail = granted[granted.length - 1]!.detail as Record<string, unknown>;
    assert.equal(detail['storageKind'], 'central');
    assert.equal(detail['degradedFrom'], 'customer_drive');
  });

  it('R13-4 (binding): a rotation whose target account differs from the current copy\'s account ' +
     're-uploads from the blob store — it never calls files.copy', async () => {
    const shop = await createTenant(t.db, 'r13four');
    await makeSubscriber(t.db, shop.id, 'a@example.com');
    await makeSubscriber(t.db, shop.id, 'b@example.com');
    const customerAccountId = await seedCustomerDrive(t.db, shop.id);
    await setFileStorage(t.db, shop.id, 'customer_drive');

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'a@example.com', body: '',
      messageId: '<r13-4-a>',
    });
    await t.app.worker.drain();

    const before1 = await copies(t.db, shop.id, file.file.id);
    assert.equal(before1.length, 1);
    const copyCallsBefore = t.privateShare.calls('copy');

    // The customer's connection dies between the first and second delivery — the next grant must
    // rotate onto the central account, and because the target differs from the current copy's
    // account, the provisioning step must UPLOAD, never COPY (drive.file cannot see across
    // accounts — copyOrReupload's account-mismatch branch, engine.ts).
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE storage_accounts SET status='revoked' WHERE tenant_id=$1 AND id=$2`, [shop.id, customerAccountId]));

    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'b@example.com', body: '',
      messageId: '<r13-4-b>',
    });
    await t.app.worker.drain();

    const after2 = await copies(t.db, shop.id, file.file.id);
    const activeCopy = after2.find((c) => c.state === 'active');
    assert.ok(activeCopy, 'a fresh active copy must exist after the rotation');
    assert.notEqual(activeCopy!.id, before1[0]!.id, 'rotation must have produced a NEW copy row');

    const accountRow = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM file_copies WHERE tenant_id=$1 AND id=$2`, [shop.id, activeCopy!.id]));
    assert.notEqual(accountRow.rows[0]!.storage_account_id, customerAccountId,
      'the new copy must live on the CENTRAL account, not the now-revoked customer one');

    // The load-bearing assertion: copy() was never called again — the account-mismatch branch
    // took the upload path instead.
    assert.equal(t.privateShare.calls('copy'), copyCallsBefore,
      'a cross-account rotation must re-upload from the blob store, never call files.copy (R13-4)');
  });
});
