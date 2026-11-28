/**
 * R16-2 (RT7-06): a same-account reconnect inherits a `storage_quota_exceeded` degradation unless
 * the quota probe, run with the freshly issued token, shows room. The probe's answer is driven
 * through the fake Drive's per-account `about.get` state (`setStorageQuota`).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { markAccountDegraded } from '../../src/db/repositories/storageAccounts.ts';

const ACCT = 'r16-2-owner';
const OTHER = 'r16-2-other';
const MB = 1024 * 1024; const GB = 1024 * MB;

describe('R16-2: reconnecting the same Google account inherits a full-Drive degradation unless the probe passes', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  async function connect(key: string): Promise<void> {
    await clock.advance(1_000); // distinct connected_at per row: `findAnyCustomerDriveAccount` orders by it
    t.server.nextAccount(key, { email: `${key}@personal.example`, hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
  }
  const live = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{
    id: string; status: string; last_error_code: string | null; last_error_at: Date | null;
  }>(`SELECT id, status::text AS status, last_error_code, last_error_at FROM storage_accounts
       WHERE tenant_id=$1 AND kind='customer_drive' AND status <> 'retired'`, [shop.id]))).rows[0]!;
  const degradeAt = new Date('2026-11-20T10:00:00.000Z');
  async function degradeLive(): Promise<void> {
    const row = await live();
    await t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, row.id, 'storage_quota_exceeded', degradeAt));
  }

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'r16two', clock });
    shop = await createTenant(t.db, 'r16twoshop');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('probe says full: the new row is degraded with the same code and the ORIGINAL last_error_at', async () => {
    await connect(ACCT); await degradeLive();
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB - 10 * MB, limitBytes: 15 * GB }); // 10 MB free < 50 MB headroom
    await connect(ACCT);
    const row = await live();
    assert.deepEqual({ s: row.status, c: row.last_error_code, at: row.last_error_at?.toISOString() },
      { s: 'degraded', c: 'storage_quota_exceeded', at: degradeAt.toISOString() });
  });

  it('probe says room (>= headroom): the new row starts active', async () => {
    await degradeLive();
    t.server.setStorageQuota(ACCT, { usageBytes: 1 * GB, limitBytes: 15 * GB });
    await connect(ACCT);
    const row = await live();
    assert.deepEqual({ s: row.status, c: row.last_error_code }, { s: 'active', c: null });
  });

  it('an unlimited quota (no `limit`) counts as room', async () => {
    await degradeLive();
    t.server.setStorageQuota(ACCT, { usageBytes: 99 * GB, limitBytes: null });
    await connect(ACCT);
    assert.equal((await live()).status, 'active');
  });

  it('a probe that cannot answer (about.get 503) is NOT evidence of room: the new row is degraded', async () => {
    await degradeLive();
    t.server.setStorageQuota(ACCT, { usageBytes: 1 * GB, limitBytes: 15 * GB });
    t.server.setScenario({ aboutStatus: 503 });
    await connect(ACCT);
    t.server.resetScenario();
    assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' });
  });

  it('a DIFFERENT Google account is a clean swap: nothing is inherited', async () => {
    await degradeLive();
    await connect(OTHER);
    assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'active', c: null });
  });
});
