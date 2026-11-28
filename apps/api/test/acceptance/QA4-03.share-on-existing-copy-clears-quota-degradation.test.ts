/**
 * QA4-03 (QA follow-up gate, **Medium**) — *RT6-01 re-opens through its own fix's second entrance:
 * a successful SHARE of a file that already lives on the full Drive flips `degraded` back to
 * `active` and nulls `last_error_code`, while the Drive is still full.*
 *
 * R15-1 made the daily token check unable to clear `storage_quota_exceeded` and named "a successful
 * write" the only legitimate clearer (`markAccountWriteSucceeded`), wired into `grantShare`'s
 * `addViewer` success. But `permissions.create` consumes no storage — on a full Drive it succeeds —
 * so it proves nothing about whether bytes can be written. The condition RT6-01 forbids ("a
 * degradation a refresh can disprove" => "a degradation THIS evidence can disprove") is violated
 * again: the owner's only notice (the `last_error_code`) vanishes on the next share of any old file,
 * the account flips back to `active`, the next new file is uploaded to the full Drive, fails,
 * degrades again, and re-pages the operator.
 *
 * Also: `markAccountWriteSucceeded` has NO test — replacing its UPDATE with a no-op leaves the whole
 * acceptance suite green (mutation M6 in docs/review/36-qa-drive-2.md).
 *
 * CORRECT BEHAVIOUR: only evidence that bytes can be stored again (a successful upload/copy) may
 * clear a `storage_quota_exceeded` degradation. A share on an existing copy must not.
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

const OWNER = 'qa4-03-owner';
async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('QA4-03: sharing an existing copy does not prove a full Drive has room', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4three', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa4threeshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'first@example.com');
    await makeSubscriber(t.db, shop.id, 'second@example.com');
  });
  after(async () => { await t?.drop(); });

  const request = async (file: { requestToken: string }, from: string, id: string) => {
    await deliverInbound(t, { to: shop.address(`+file-${file.requestToken}`), from, body: '', messageId: `<${id}>` });
    for (let i = 0; i < 14; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    await t.app.worker.drain();
  };
  const state = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!;

  it('a still-full Drive stays degraded after a share on a file that already lives there', async () => {
    t.server.nextAccount(OWNER, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    const early = await uploadTestFile(t, shop, { name: 'early.pdf', sizeBytes: 20_000_000 });
    await request(early, 'first@example.com', 'qa4-03-a');          // lives on the customer Drive

    t.server.setScenario({ storageQuotaExceeded: [OWNER] });          // the Drive fills up
    const late = await uploadTestFile(t, shop, { name: 'late.pdf', sizeBytes: 20_000_000 });
    await request(late, 'first@example.com', 'qa4-03-b');            // upload fails -> degraded
    const degraded = await state();
    assert.equal(degraded.status, 'degraded', 'setup check: the Drive is full and the account is degraded');
    assert.equal(degraded.last_error_code, 'storage_quota_exceeded', 'setup check');

    // A second subscriber asks for the OLD file: permissions.create on a full Drive succeeds.
    await request(early, 'second@example.com', 'qa4-03-c');
    const after = await state();

    assert.equal(after.status, 'degraded',
      'the account was flipped back to `active` by a share on an existing object — the Drive is '
      + 'still full (the scenario was never lifted) and the next new file will fail and degrade again');
    assert.equal(after.last_error_code, 'storage_quota_exceeded',
      '`last_error_code` was nulled although nothing disproved it — the owner\'s only notice is gone');
  });
});
