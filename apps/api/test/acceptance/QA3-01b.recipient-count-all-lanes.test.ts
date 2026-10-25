/**
 * QA3-01b — the fix for QA3-01, driven across EVERY lane that can produce a delivery, not just
 * the attachment one the red test (`QA3-01.file-ledger-attachment-undercount.test.ts`) pins.
 *
 * QA3-01's root cause was `readFileLedgerSummary` and `FILE_COLUMNS.recipient_count` counting
 * `DISTINCT recipient_email FROM file_shares` — a table the attachment lane never writes. The fix
 * (`domain/dashboard/files.ts`) points both at `v_file_recipients` (migrations `0020`/`0217`)
 * instead, the single source `docs/design/13-orchestrator-decisions.md` Round 14's QA3-01 entry
 * requires. This test proves that source is right for every lane the Drive tier can produce, not
 * only the one QA's red test happened to catch it on:
 *
 *   1. attachment                       — no file_shares row at all (QA3-01's own case)
 *   2. central private share            — file_shares row, storage_kind='private_share'
 *   3. customer-Drive share             — file_shares row, storage_kind='customer_drive'
 *   4. drive-fallback (degraded->central) — file_shares row, storage_kind='central' via the
 *      resolver, `note: 'drive_fallback'` on the row-level ledger
 *
 * Each of the four deliveries goes to a DIFFERENT recipient on a DIFFERENT file, so each must
 * independently count as exactly 1 everywhere the count is surfaced: the per-file ledger summary
 * (`GET /api/files/:id/recipients`), the Files-list badge (`GET /api/files`), the file-detail
 * badge (`GET /api/files/:id`) — and the tenant-wide total (`GET /api/file-log`) must be the SUM,
 * 4, proving the fix does not merely move the undercount from "per file" to "across the tenant".
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { seedStorageAccounts, uploadTestFile, makeSubscriber } from '../helpers/files.ts';
import type { Db } from '../../src/db/pool.ts';

const MB = 1_000_000;
const BIG = 20 * MB; // over the default 15MB attachment ceiling -> forces the private-share lane

/**
 * A `customer_drive` `storage_accounts` row, seeded directly the way a real OAuth connect
 * callback leaves one — same pattern as `AC-F7.share-audit.test.ts`'s and
 * `drive-lane-resolution.test.ts`'s own local helpers (each test file keeps its own copy rather
 * than adding a shared one it alone needs).
 */
async function seedCustomerDrive(db: Db, tenantId: string): Promise<string> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO storage_accounts (
         provider, kind, display_name, credential_ref, status, tenant_id, external_account_id,
         account_email, granted_scopes, connected_at
       ) VALUES (
         'gdrive', 'customer_drive', 'test customer drive', $1, 'active', $2, $3,
         'owner@customer-drive.example'::citext,
         ARRAY['openid','email','https://www.googleapis.com/auth/drive.file'], now()
       ) RETURNING id`,
      [`db:storage_account_secrets/${tenantId}`, tenantId, `sub-${tenantId}`]);
    return r.rows[0]!.id;
  });
}

async function setFileStorage(db: Db, tenantId: string, mode: 'central' | 'customer_drive'): Promise<void> {
  await db.withSystem((tx) => tx.query(`UPDATE tenants SET file_storage=$2 WHERE id=$1`, [tenantId, mode]));
}

async function revokeCustomerDrive(db: Db, tenantId: string, accountId: string): Promise<void> {
  await db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE storage_accounts SET status='revoked' WHERE tenant_id=$1 AND id=$2`, [tenantId, accountId]));
}

describe('QA3-01b: the recipient count is right for every lane, and the tenant total sums them', () => {
  let t: TestApp; let shop: TestTenant; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'qa301b',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa301bshop');
    owner = await signIn(t, shop);
    for (const email of [
      'attachment@example.com', 'central@example.com', 'owndrive@example.com', 'fallback@example.com',
    ]) {
      await makeSubscriber(t.db, shop.id, email);
    }
  });
  after(async () => { await t?.drop(); });

  async function recipientsFor(fileId: string): Promise<number> {
    // The three read paths QA3-01 named, checked together every time so a fix that satisfies one
    // and not the others (the exact way the bug shipped: `readFileLedger` was already correct
    // while its two siblings were not) cannot pass silently.
    const ledger = await api<{ summary: { recipients: number } }>(
      t, owner, 'GET', `/api/files/${fileId}/recipients`);
    assert.equal(ledger.status, 200);
    const files = await api<{ files: { id: string; recipientCount: number }[] }>(t, owner, 'GET', '/api/files');
    const listed = files.body.files.find((f) => f.id === fileId);
    assert.ok(listed, 'the file must appear in the Files list');
    const detail = await api<{ file: { recipientCount: number } }>(t, owner, 'GET', `/api/files/${fileId}`);
    assert.equal(detail.status, 200);
    assert.equal(
      ledger.body.summary.recipients, listed!.recipientCount,
      'the ledger header and the Files-list badge must always agree — same underlying query',
    );
    assert.equal(
      listed!.recipientCount, detail.body.file.recipientCount,
      'the Files-list badge and the file-detail badge must always agree — same underlying query',
    );
    return ledger.body.summary.recipients;
  }

  it('1. attachment lane: no file_shares row at all, still counts as 1', async () => {
    const file = await uploadTestFile(t, shop, { name: 'attach.pdf', sizeBytes: 1_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'attachment@example.com', body: '',
      messageId: '<qa301b-attach>',
    });
    assert.equal(await recipientsFor(file.file.id), 1);
  });

  it('2. central private-share lane: file_shares written, storage_kind=private_share', async () => {
    const file = await uploadTestFile(t, shop, { name: 'central.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'central@example.com', body: '',
      messageId: '<qa301b-central>',
    });
    await t.app.worker.drain();
    assert.equal(await recipientsFor(file.file.id), 1);
  });

  it('3. customer-Drive share: the tenant\'s own connected account', async () => {
    await seedCustomerDrive(t.db, shop.id);
    await setFileStorage(t.db, shop.id, 'customer_drive');

    const file = await uploadTestFile(t, shop, { name: 'owndrive.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'owndrive@example.com', body: '',
      messageId: '<qa301b-owndrive>',
    });
    await t.app.worker.drain();
    assert.equal(await recipientsFor(file.file.id), 1);
  });

  it('4. drive-fallback: the connection just died, delivery falls back to central', async () => {
    // The SAME tenant is still `file_storage='customer_drive'` from the previous test — this is
    // deliberately the mixed-broadcast shape QA3-01's own writeup warned about (some recipients
    // via the customer's Drive, one via fallback), not a fresh tenant.
    const account = await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]));
    await revokeCustomerDrive(t.db, shop.id, account.rows[0]!.id);

    const file = await uploadTestFile(t, shop, { name: 'fallback.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'fallback@example.com', body: '',
      messageId: '<qa301b-fallback>',
    });
    await t.app.worker.drain();

    const ledger = await api<{ rows: { requesterEmail: string; note: string | null }[] }>(
      t, owner, 'GET', `/api/files/${file.file.id}/recipients`);
    const row = ledger.body.rows.find((r) => r.requesterEmail === 'fallback@example.com');
    assert.equal(row?.note, 'drive_fallback', 'sanity: this really is the fallback case, not a plain central send');
    assert.equal(await recipientsFor(file.file.id), 1);
  });

  it('the tenant-wide total is the SUM across every lane above, not stuck on whichever lane came last', async () => {
    const globalLog = await api<{ summary: { recipients: number } }>(t, owner, 'GET', '/api/file-log');
    assert.equal(
      globalLog.body.summary.recipients, 4,
      'one recipient from each of the four deliveries above: attachment, central, customer-Drive, fallback',
    );
  });
});
