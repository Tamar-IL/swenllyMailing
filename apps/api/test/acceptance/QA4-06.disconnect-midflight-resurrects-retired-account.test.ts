/**
 * QA4-06 (QA follow-up gate, **Medium**) — *a disconnect that lands while a delivery is mid-upload
 * is undone by that delivery's failure: `markAccountDegraded` has no status guard, so a `retired`
 * account is written back to `degraded` (and `markAccountWriteSucceeded` would then take it to
 * `active`).*
 *
 * `rotate` resolves the account (`active`), the owner presses Disconnect (row `retired`,
 * preference `central`, revoke job queued), the in-flight upload then fails (full Drive or a 403) and
 * `recordAccountDegradation` runs `UPDATE storage_accounts SET status='degraded' WHERE id=…` with no
 * `status IN ('active','degraded')` predicate. Observed: the disconnected account reports
 * `status:'degraded'`, `lastErrorCode:'storage_quota_exceeded'`, `disconnected_at` still set;
 * `resolveAccessToken` accepts `degraded` again (until the revoke job's vault deletion lands), and
 * it counts as a "live" row for the unique indexes.
 * The same missing guard exists on `markAccountVerified` (nulls `last_error_code` on a `revoked`
 * row) and `markAccountWriteSucceeded`.
 *
 * CORRECT BEHAVIOUR: a terminal status (`retired`, `revoked`) is never rewritten by a late failure
 * or success signal.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('QA4-06: a late failure does not resurrect a disconnected account', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  const realFetch = globalThis.fetch;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4six', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa4sixshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
  });
  after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

  it('stays retired when the in-flight upload fails after the owner pressed Disconnect', async () => {
    t.server.nextAccount('qa4-06-owner', { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    let fired = false;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
      if (!fired && /\/upload\/drive\/v3\/files/.test(url) && (init?.method ?? 'GET') === 'POST') {
        fired = true;
        const r = await api(t, owner, 'POST', '/api/integrations/drive/disconnect'); // lands mid-upload
        assert.equal(r.status, 200, 'setup check: the disconnect itself succeeded');
        return new Response(JSON.stringify({
          error: { code: 403, errors: [{ reason: 'storageQuotaExceeded', message: 'storage quota exceeded' }] },
        }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<qa4-06>',
    });
    for (let i = 0; i < 6; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    await t.app.worker.drain();

    const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string }>(
      `SELECT status::text AS status FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!;
    assert.equal(row.status, 'retired',
      `the disconnected account is now '${row.status}': markAccountDegraded has no status predicate`);
    const status = await api<{ status: string }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(status.body.status, 'retired', 'the owner\'s own status endpoint contradicts the Disconnect they pressed');
  });
});
