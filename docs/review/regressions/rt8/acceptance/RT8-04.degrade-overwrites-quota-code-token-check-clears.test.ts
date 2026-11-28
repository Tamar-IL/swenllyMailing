/**
 * RT8-04 (AI Red Team pass 8, Medium) -- `markAccountDegraded`'s legal source states (R16-10) are
 * `active` AND `degraded`, and it SETs `last_error_code` unconditionally. So a second, different
 * degradation of an already quota-degraded account REPLACES `storage_quota_exceeded` with a reason
 * the daily token check is entitled to clear. That is a clearer of a full-Drive degradation that
 * never looked at free space -- the R16-1 property, broken through a writer the closed list files
 * under "does NOT clear".
 *
 * REACHABLE. A degraded account still serves `addViewer` for files whose active copy already lives
 * on it (`grantShare`'s pre-check reroutes only `revoked`/`retired`; "degraded still gets one more
 * real attempt"). Any `AuthError` there -- the RT8-02 requester-chosen 403 (=> `sharing_forbidden`),
 * or a plain 401 (=> `auth`) -- calls `recordAccountDegradation`, which overwrites the code. The next
 * `customer_credential_check` runs `markAccountVerified`, sees a non-quota code, flips the row to
 * `active` and never reaches `probeAndClearQuota`. The owner can do this to themselves (request a file
 * from an address that 403s); so can any requester.
 *
 * PROPERTY. While a row carries `storage_quota_exceeded`, only a byte write or the quota probe may
 * remove it; a later degradation must not displace it.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { signIn, api, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../../../../../apps/api/test/helpers/files.ts';
import { manualClock, type ManualClock } from '../../../../../apps/api/src/lib/clock.ts';
import { markAccountDegraded } from '../../../../../apps/api/src/db/repositories/storageAccounts.ts';

const OWNER = 'rt8-04-owner';
const ATTACKER = 'mallory@refuses-shares.example';
const READER = 'reader@example.com';
const GB = 1024 * 1024 * 1024;

describe('RT8-04: a second degradation cannot launder storage_quota_exceeded into a token-clearable code', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session; let accountId: string;
  const realFetch = globalThis.fetch;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt8four', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt8fourshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, ATTACKER);
    await makeSubscriber(t.db, shop.id, READER);
    t.server.nextAccount(OWNER, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
    accountId = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!.id;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
      if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST'
          && typeof init?.body === 'string' && init.body.includes(ATTACKER)) {
        return new Response(JSON.stringify({
          error: { code: 403, message: 'The recipient\'s organization does not accept files shared from outside it.',
            errors: [{ reason: 'forbidden', domain: 'global' }] },
        }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;
  });
  after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

  const row = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE id=$1`, [accountId]))).rows[0]!;

  it('the full Drive stays degraded(storage_quota_exceeded) through a later 403 and the next daily check', async () => {
    // 1. A copy of F lives in the owner's Drive (served while healthy).
    const f = await uploadTestFile(t, shop, { name: 'brochure.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: READER, body: '', messageId: '<rt8-04-r>' });
    await t.app.worker.drain();
    assert.equal(t.server.filesOf(OWNER).length, 1, 'precondition: the copy lives on the customer account');
    // 2. The Drive fills up: degraded(storage_quota_exceeded); the probe agrees it is full.
    assert.ok(await t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, accountId, 'storage_quota_exceeded', clock.now())));
    t.server.setStorageQuota(OWNER, { usageBytes: 15 * GB, limitBytes: 15 * GB });
    // 3. A request for F from an address Google refuses: addViewer on the degraded account => 403.
    await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: ATTACKER, body: '', messageId: '<rt8-04-a>' });
    await t.app.worker.drain();
    const mid = await row();
    assert.deepEqual({ s: mid.status, c: mid.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' },
      '`markAccountDegraded` (legal from `degraded`) overwrote the quota code with the 403\'s `sharing_forbidden`');
    // 4. The daily token-only check.
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', tenantId: null, payload: {}, idempotencyKey: 'rt8-04-check' });
    await t.app.worker.drain();
    const after = await row();
    assert.deepEqual({ s: after.status, c: after.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' },
      'the token refresh flipped a FULL Drive back to active: the laundered code was one `markAccountVerified` may clear, '
      + 'so the quota probe was never consulted');
  });
});
