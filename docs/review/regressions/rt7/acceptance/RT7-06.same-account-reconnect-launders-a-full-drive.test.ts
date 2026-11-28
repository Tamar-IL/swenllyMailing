/**
 * RT7-06 (AI Red Team, pass 7 — **Low**) — *the "closed list" of `degraded` clearers
 * (storageAccounts.ts: `markAccountVerified` + `markAccountWriteSucceeded`, "any THIRD clearer
 * must state which reasons it may erase") is not closed: the swap branch of `handleCallback` is a
 * third, unlisted one. Reconnecting the SAME Google account while its Drive is full retires the
 * `degraded` row and inserts a fresh `active` row with `last_error_code = NULL` — for the same
 * `(provider, external_account_id)`, whose Drive has exactly as little room as a second ago.*
 *
 * Reconnecting is what an owner tries first when a card says something is wrong with their Drive.
 * The UX §6.5 card disappears, `resolvePrivateShareAccount` picks the account again, the next file
 * is a wasted upload and a fresh degrade + operator alert. Low because it needs an owner action
 * and self-corrects on the next file; filed because it falsifies the comment R15-1 relies on.
 *
 * Property that would make it a non-issue: **a reconnect of the same Google account inherits an
 * unresolved `storage_quota_exceeded` degradation; only a write that consumed storage clears it.**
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

const OWNER_ACCOUNT = 'rt7-06-owner';

describe('RT7-06: reconnecting the same Google account does not clear a full-Drive degradation', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  async function connect(): Promise<void> {
    t.server.nextAccount(OWNER_ACCOUNT, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
  }

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt7six', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt7sixshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
    await connect();
  });
  after(async () => { await t?.drop(); });

  it('the owner\'s view still says "full" after a same-account reconnect while the Drive is still full', async () => {
    t.server.setScenario({ storageQuotaExceeded: [OWNER_ACCOUNT] });
    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '', messageId: '<rt7-06-1>' });
    for (let i = 0; i < 14; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    const before = await api<{ status: string | null; lastErrorCode: string | null }>(t, owner, 'GET', '/api/integrations/drive');
    assert.deepEqual({ s: before.body.status, c: before.body.lastErrorCode }, { s: 'degraded', c: 'storage_quota_exceeded' },
      'setup check: the full Drive is degraded with the quota code');

    await connect(); // same Google account, Drive unchanged (still full)

    const after = await api<{ connected: boolean; status: string | null; lastErrorCode: string | null }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(after.body.lastErrorCode, 'storage_quota_exceeded',
      `after a same-account reconnect the owner sees status=${after.body.status}, lastErrorCode=${after.body.lastErrorCode}: `
      + 'handleCallback\'s swap retired the degraded row and inserted a fresh active row with no error for '
      + 'the same Google account — a third clearer of a quota degradation, outside the "closed list" '
      + 'storageAccounts.ts documents, that proved nothing about free space.');
  });
});
