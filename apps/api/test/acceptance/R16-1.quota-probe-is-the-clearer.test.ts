/**
 * R16-1 (RT7-01): the daily check clears a `storage_quota_exceeded` degradation only when Drive's
 * own `about.get` quota shows `limit - usage >= DRIVE_QUOTA_HEADROOM_BYTES` (unlimited = limit
 * absent = room); a probe that cannot answer never clears; an auth degradation is still cleared by
 * the token refresh alone. (A permission grant is not a clearer: RT7-01 itself.)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { markAccountDegraded } from '../../src/db/repositories/storageAccounts.ts';

const ACCT = 'r16-1-owner';
const MB = 1024 * 1024; const GB = 1024 * MB;

describe('R16-1: the quota probe is the clearer of a storage_quota_exceeded degradation', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session; let accountId: string;
  let runs = 0;

  const row = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE id=$1`, [accountId]))).rows[0]!;
  const degrade = (code: string) => t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, accountId, code, clock.now()));
  async function dailyCheck(): Promise<void> {
    runs += 1;
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', tenantId: null, payload: {}, idempotencyKey: `r16-1-${runs}` });
    await t.app.worker.drain();
  }
  const outcome = async () => { const r = await row(); return { s: r.status, c: r.last_error_code }; };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'r16one', clock });
    shop = await createTenant(t.db, 'r16oneshop');
    owner = await signIn(t, shop);
    t.server.nextAccount(ACCT, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
    accountId = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!.id;
  });
  after(async () => { await t?.drop(); });

  it('still full: stays degraded with its code', async () => {
    await degrade('storage_quota_exceeded');
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB, limitBytes: 15 * GB });
    await dailyCheck();
    assert.deepEqual(await outcome(), { s: 'degraded', c: 'storage_quota_exceeded' });
  });

  it('free space BELOW the headroom (10 MB < 50 MB): stays degraded', async () => {
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB - 10 * MB, limitBytes: 15 * GB });
    await dailyCheck();
    assert.deepEqual(await outcome(), { s: 'degraded', c: 'storage_quota_exceeded' });
  });

  it('a probe that cannot answer (about.get 503) never clears', async () => {
    t.server.setStorageQuota(ACCT, { usageBytes: 1 * GB, limitBytes: 15 * GB });
    t.server.setScenario({ aboutStatus: 503 });
    await dailyCheck();
    t.server.resetScenario();
    assert.deepEqual(await outcome(), { s: 'degraded', c: 'storage_quota_exceeded' });
  });

  it('free space AT the headroom: clears status and code, and says so in the audit trail', async () => {
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB - 50 * MB, limitBytes: 15 * GB });
    await dailyCheck();
    assert.deepEqual(await outcome(), { s: 'active', c: null });
    const audited = await t.db.withTenant(shop.id, (tx) => tx.query(
      `SELECT 1 FROM audit_log WHERE tenant_id=$1 AND action='integration.drive_quota_recovered'`, [shop.id]));
    assert.equal(audited.rowCount, 1);
  });

  it('an unlimited quota (no `limit`) clears', async () => {
    await degrade('storage_quota_exceeded');
    t.server.setStorageQuota(ACCT, { usageBytes: 99 * GB, limitBytes: null });
    await dailyCheck();
    assert.deepEqual(await outcome(), { s: 'active', c: null });
  });

  it('an AUTH degradation is still cleared by the token refresh alone (no probe needed)', async () => {
    await degrade('auth');
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB, limitBytes: 15 * GB }); // full Drive: irrelevant to `auth`
    await dailyCheck();
    assert.deepEqual(await outcome(), { s: 'active', c: null });
  });
});
