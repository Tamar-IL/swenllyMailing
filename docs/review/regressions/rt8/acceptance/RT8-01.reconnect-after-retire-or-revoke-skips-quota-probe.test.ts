/**
 * RT8-01 (AI Red Team pass 8, Low) -- R16-2's reconnect probe is gated on the row being replaced
 * NOT being `retired`, and on its `last_error_code` still reading `storage_quota_exceeded`.
 * Two owner-reachable routes put the full-Drive row into a state the gate skips, and the reconnect
 * then inserts a clean `active` row without ever asking Drive whether there is room:
 *
 *   (a) disconnect, then connect the SAME Google account: `findAnyCustomerDriveAccount` returns the
 *       retired row, `previous.status !== 'retired'` is false, no probe.
 *   (b) the grant dies at Google while degraded (owner removes Swenlly at
 *       myaccount.google.com/permissions, or any `invalid_grant`): the daily check moves the row
 *       `degraded` -> `revoked` and overwrites the code with `credential_revoked`, so the gate's
 *       `lastErrorCode === 'storage_quota_exceeded'` is false, no probe.
 *
 * R16-1/R16-2 property under attack: "a quota degradation clears only on evidence of free space".
 * Both routes are a fourth clearer that proves nothing about free space.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { signIn, api, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../../../../apps/api/src/lib/clock.ts';
import { markAccountDegraded } from '../../../../../apps/api/src/db/repositories/storageAccounts.ts';

const ACCT = 'rt8-01-owner';
const GB = 1024 * 1024 * 1024;

describe('RT8-01: a full Drive cannot be laundered to active by disconnect/revoke + reconnect', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session; let runs = 0;

  async function connect(): Promise<void> {
    await clock.advance(1_000);
    t.server.nextAccount(ACCT, { email: `${ACCT}@personal.example`, hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
  }
  const newest = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string; status: string; last_error_code: string | null }>(
    `SELECT id, status::text AS status, last_error_code FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' ORDER BY connected_at DESC, id DESC LIMIT 1`, [shop.id]))).rows[0]!;
  async function degradeNewest(): Promise<void> {
    const r = await newest();
    assert.ok(await t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, r.id, 'storage_quota_exceeded', clock.now())));
  }
  async function dailyCheck(): Promise<void> {
    runs += 1;
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', tenantId: null, payload: {}, idempotencyKey: `rt8-01-${runs}` });
    await t.app.worker.drain();
  }

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt8one', clock });
    shop = await createTenant(t.db, 'rt8oneshop');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('(a) disconnect then reconnect the same account: still full => the new row must inherit the degradation', async () => {
    await connect(); await degradeNewest();
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB, limitBytes: 15 * GB }); // completely full
    const dc = await api(t, owner, 'POST', '/api/integrations/drive/disconnect');
    assert.ok(dc.status < 300, `disconnect failed: ${dc.status}`);
    await t.app.worker.drain();
    await connect();
    const r = await newest();
    assert.deepEqual({ s: r.status, c: r.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' },
      'the reconnect after a disconnect inserted a clean active row for a Drive the probe would call full: '
      + "`handleCallback` skips R16-2's probe when `previous.status === 'retired'`");
  });

  it('(b) grant revoked at Google while degraded, then reconnect: still full => must inherit', async () => {
    // Fresh start for this route: make the newest row a quota-degraded live row.
    await connect(); await degradeNewest();
    t.server.setStorageQuota(ACCT, { usageBytes: 15 * GB, limitBytes: 15 * GB });
    t.server.setScenario({ revokedGrant: true });
    await dailyCheck();
    t.server.resetScenario();
    assert.equal((await newest()).status, 'revoked', 'precondition: the daily check saw invalid_grant');
    await connect();
    const r = await newest();
    assert.deepEqual({ s: r.status, c: r.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' },
      'the daily check overwrote `storage_quota_exceeded` with `credential_revoked`; the reconnect gate keys on '
      + 'the code and so never probes -- the full Drive came back `active`');
  });
});
