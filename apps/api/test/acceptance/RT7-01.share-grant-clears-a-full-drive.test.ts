/**
 * RT7-01 (AI Red Team, pass 7 — **High**) — *the "second clearer" of `degraded` that R15-1 added,
 * `markAccountWriteSucceeded`, is wired at `grantShare`'s `addViewer` success. `addViewer` is
 * Drive's `permissions.create`: it adds a reader to an object that ALREADY EXISTS and writes zero
 * bytes. A Drive that is full accepts it. So the first requester of any file already living in a
 * full customer Drive clears the `storage_quota_exceeded` degradation, the owner's "your Drive is
 * full" card disappears, and the next new file is routed back into the still-full Drive.*
 *
 * RT6-01 was "a token check clears a degradation it never tested". R15-1 moved the clearing right
 * to "a successful WRITE to that account" and then wired it to a call that is not a write. Same
 * property, re-opened through the other clearer — exactly the re-attack pass 6 promised.
 *
 * Product path (no attacker; any second requester of an older file is enough):
 *
 *   1. file A is delivered while the customer Drive is healthy → its copy lives in that Drive;
 *   2. the Drive fills; file B's first upload fails → `degraded` + `storage_quota_exceeded`
 *      (the fix round's own outcome, asserted as a setup check);
 *   3. a new reader requests file A → `grantShare` keeps a `degraded` account for one more
 *      attempt (engine.ts, the pre-check reroutes only `revoked`/`retired`) → `addViewer`
 *      succeeds (permissions.create on a full Drive — the fake models this exactly as Google
 *      does) → `markAccountWriteSucceeded` → `status='active'`, `last_error_code=NULL`.
 *
 * Property that would make it a non-issue: **a `storage_quota_exceeded` degradation is cleared
 * only by an operation that consumed storage on that account (an upload or a copy) — never by a
 * permission grant.**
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

const OWNER_ACCOUNT = 'rt7-01-owner';

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302, 'the fake Google must accept the authorize request');
  return new URL(res.headers.get('location')!).search;
}

describe('RT7-01: a permission grant is not evidence that a full Drive has room again', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  async function drain(): Promise<void> {
    for (let i = 0; i < 14; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    await t.app.worker.drain();
  }
  async function accountRow() {
    const r = await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string; status: string; last_error_code: string | null }>(
      `SELECT id, status::text AS status, last_error_code FROM storage_accounts
        WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]));
    return r.rows[0];
  }

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt7one', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt7oneshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'early@example.com');
    await makeSubscriber(t.db, shop.id, 'late@example.com');

    t.server.nextAccount(OWNER_ACCOUNT, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);
  });
  after(async () => { await t?.drop(); });

  it('the first grant on an OLD file in a full Drive does not clear storage_quota_exceeded', async () => {
    // 1. File A is delivered while the Drive is healthy: its copy now lives in the customer Drive.
    const fileA = await uploadTestFile(t, shop, { name: 'old.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${fileA.requestToken}`), from: 'early@example.com', body: '', messageId: '<rt7-01-a1>' });
    await drain();
    const acct = await accountRow();
    const copyA = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM file_copies WHERE tenant_id=$1 AND file_id=$2 AND state='active'`, [shop.id, fileA.file.id]));
    assert.equal(copyA.rows[0]?.storage_account_id, acct?.id, 'setup check: file A lives in the customer Drive');

    // 2. The Drive fills. File B's first upload fails and degrades the account (R14-2, asserted).
    t.server.setScenario({ storageQuotaExceeded: [OWNER_ACCOUNT] });
    const fileB = await uploadTestFile(t, shop, { name: 'new.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${fileB.requestToken}`), from: 'early@example.com', body: '', messageId: '<rt7-01-b1>' });
    await drain();
    const degraded = await accountRow();
    assert.equal(degraded?.status, 'degraded', 'setup check: a full Drive degrades the account');
    assert.equal(degraded?.last_error_code, 'storage_quota_exceeded', 'setup check: with the quota code');

    // 3. A new reader asks for the OLD file. Nothing about the Drive changed — it is still full.
    await deliverInbound(t, { to: shop.address(`+file-${fileA.requestToken}`), from: 'late@example.com', body: '', messageId: '<rt7-01-a2>' });
    await drain();

    const after = await accountRow();
    assert.deepEqual(
      { status: after?.status, lastErrorCode: after?.last_error_code },
      { status: 'degraded', lastErrorCode: 'storage_quota_exceeded' },
      'a permissions.create on an EXISTING object (grantShare → addViewer, zero bytes written) '
      + 'cleared a storage_quota_exceeded degradation: engine.ts calls markAccountWriteSucceeded on '
      + 'addViewer success, and a full Drive accepts permission grants. The Drive is still full; the '
      + 'owner\'s §6.5 card is gone and resolvePrivateShareAccount will pick this account again.');

    // The consequence, measured: the next NEW file goes back into the full Drive and fails again.
    const fileC = await uploadTestFile(t, shop, { name: 'newer.pdf', sizeBytes: 20_000_000 });
    const uploadsBefore = t.server.requests.filter((r) => r.url.startsWith('/upload/drive/v3/files') && r.status === 403).length;
    await deliverInbound(t, { to: shop.address(`+file-${fileC.requestToken}`), from: 'early@example.com', body: '', messageId: '<rt7-01-c1>' });
    await drain();
    const wasted = t.server.requests.filter((r) => r.url.startsWith('/upload/drive/v3/files') && r.status === 403).length - uploadsBefore;
    assert.equal(wasted, 0,
      `the next new file was sent to the still-full customer Drive again (${wasted} rejected upload(s)) — `
      + 'the flip-flop RT6-01 described, restored through the other clearer');
  });
});
