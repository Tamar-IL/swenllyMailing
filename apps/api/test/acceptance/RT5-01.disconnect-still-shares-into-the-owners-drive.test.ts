/**
 * RT5-01 (AI Red Team, pass 5 — **High**) — *after the owner disconnects their Drive and the
 * revoke job has destroyed the credential, a **new** recipient is still granted a permission on a
 * file sitting inside that ex-customer's Drive.*
 *
 * THE MECHANISM, in two lines of product code.
 *
 *   `domain/integrations/driveConnect.ts#disconnect`  → `UPDATE tenants SET file_storage='central'`
 *   `domain/sharing/engine.ts#grantShare`             → `if (fileStorage === 'customer_drive') { …
 *                                                          re-check the copy's account health … }`
 *
 * The health re-check that exists precisely to move a file off an account that stopped being
 * usable (architecture §3.4, "lazy re-homing") is gated on the tenant PREFERRING customer_drive —
 * and disconnect is the one event that clears that preference. So from the instant of a
 * disconnect, every active copy already living in the customer's Drive is permanently exempt from
 * the check: `grantShare` walks straight to `privateShare.addViewer(ref)` on the RETIRED account.
 *
 * It succeeds because nothing on the credential path looks at the account's status either:
 * `domain/integrations/driveCredentials.ts#resolveAccessToken` keys a 45-minute in-memory cache
 * by storage-account id and `getAccountIdentity` reads `kind`, never `status`. The refresh token
 * is gone from the vault and revoked at Google; the cached ACCESS token is not, and it is all
 * `permissions.create` needs.
 *
 * WHY IT MATTERS. "ניתוק החיבור" is the strongest promise this tier makes — architecture §2.5
 * step 1 states it as "from this instant nothing selects the account", and UX §3.2 tells the
 * owner existing shares keep working while NEW files use Swenlly's own Drive. Both are false for
 * the window measured here: the disconnected owner's Drive keeps taking new viewers — people who
 * were not recipients when they were connected — with no UI, audit or alert saying so. A5
 * ("retire ≠ revoke") protects viewers who ALREADY had a share; it says nothing about minting new
 * ones on a retired account.
 *
 * THE CORRECTED INVARIANT ASSERTED BELOW: after a disconnect, no NEW share is created on the
 * retired customer account — the grant is served from the central account (the §3.4 fallback,
 * which re-uploads our own canonical bytes) or not at all.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { makeSubscriber, seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';

const BIG = 20_000_000; // over the attachment ceiling: forces the private-share lane

/** Drive the real authorize URL and hand back the app's own callback query string. */
async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302, 'the fake Google must accept the authorize request');
  return new URL(res.headers.get('location')!).search;
}

describe('RT5-01: a disconnected Drive takes no new shares', () => {
  let t: DriveTestApp; let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-01' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt5one');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a recipient who asks AFTER the disconnect is not granted access inside the ex-customer Drive', async () => {
    await makeSubscriber(t.db, shop.id, 'before@example.com');
    await makeSubscriber(t.db, shop.id, 'after@example.com');

    t.server.nextAccount('rt5-01-owner', { email: 'owner@personal.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const cb = await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);
    assert.equal(cb.status, 303);

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'before@example.com', body: '',
      messageId: '<rt5-01-before>',
    });
    await t.app.worker.drain();

    const customerAccountId = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'
        ORDER BY connected_at DESC LIMIT 1`, [shop.id]))).rows[0]!.id;
    const firstCopy = (await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM file_copies WHERE tenant_id=$1 AND file_id=$2 AND state='active'`,
      [shop.id, file.file.id]))).rows[0]!;
    assert.equal(firstCopy.storage_account_id, customerAccountId,
      'setup check: while connected, the copy really does live in the customer\'s own Drive');

    // ---- the owner disconnects, and the revoke job finishes its work ------------------------
    const disc = await api(t, owner, 'POST', '/api/integrations/drive/disconnect');
    assert.equal(disc.status, 200);
    await t.app.worker.drain();
    const revokedAt = t.server.requests.length;
    assert.ok(t.server.requests.some((r) => r.url.startsWith('/revoke')),
      'setup check: the credential really was revoked at Google');

    // ---- a NEW person asks for the same file --------------------------------------------------
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'after@example.com', body: '',
      messageId: '<rt5-01-after>',
    });
    await t.app.worker.drain();

    const sharesOnTheRetiredAccount = await t.db.withTenant(shop.id, (tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM file_shares fs JOIN file_copies fc ON fc.id = fs.copy_id
        WHERE fs.tenant_id=$1 AND fs.recipient_email='after@example.com'::citext
          AND fc.storage_account_id = $2`,
      [shop.id, customerAccountId]));
    assert.equal(sharesOnTheRetiredAccount.rows[0]!.n, '0',
      'a share was granted to a NEW recipient on the account the owner disconnected: '
      + '`grantShare`\'s account-health re-check is gated on `fileStorage === \'customer_drive\'`, '
      + 'and `disconnect` sets `tenants.file_storage = \'central\'` in the same breath as retiring '
      + 'the account — so the one check that would have re-homed the copy is switched off by the '
      + 'very act that made it necessary (architecture §2.5 step 1: "from this instant nothing '
      + 'selects the account")');

    // AMENDED (disclosed, per the backend fix round): this originally asserted ZERO
    // `permissions.create` calls succeeded anywhere after the revoke — correct when this harness
    // had NO working central fallback at all (`createDriveTestApp`'s `central: null`), so the
    // ONLY way a grant could succeed was against the ex-customer's own Drive. The fix round wires
    // a real central fallback account into this harness by default (QA gate finding, `docs/
    // review/34-qa-drive.md` §4) precisely so §3.4's fallback becomes testable — so a CORRECT
    // fallback grant against the CENTRAL account is now an expected, successful
    // `permissions.create` call after the revoke, and the coarse "zero calls anywhere" assertion
    // would fail on the fix working as designed. Narrowed to what RT5-01 actually claims: no
    // grant succeeds against a file id that lives in the EX-CUSTOMER's own Drive specifically.
    const exCustomerFileIds = new Set(t.server.filesOf('rt5-01-owner'));
    const grantsAfterRevokeOnExCustomerDrive = t.server.requests
      .slice(revokedAt)
      .filter((r) => {
        const m = /\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(r.url.split('?')[0]!);
        return m !== null && r.status === 200 && exCustomerFileIds.has(decodeURIComponent(m[1]!));
      });
    assert.deepEqual(grantsAfterRevokeOnExCustomerDrive, [],
      'permissions.create succeeded against the customer\'s OWN Drive AFTER the credential was '
      + 'revoked — `resolveAccessToken`\'s 45-minute in-memory cache is keyed by storage-account id '
      + 'and never re-checks `storage_accounts.status`, so a destroyed vault entry does not stop the '
      + 'access token it already minted');

    // The positive half of the same invariant: the new recipient is not merely REFUSED on the
    // ex-account — architecture §3.4's fallback actually serves them from the central account.
    const mail = t.outbound.to('after@example.com');
    assert.equal(mail.length, 1,
      'the fallback did not deliver anything to the new recipient — AC-F5 requires a working '
      + 'share or an honest refusal, never silence, once the ex-account is correctly excluded');
    const afterShare = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT fc.storage_account_id FROM file_shares fs JOIN file_copies fc ON fc.id = fs.copy_id
        WHERE fs.tenant_id=$1 AND fs.recipient_email='after@example.com'::citext`, [shop.id]));
    assert.notEqual(afterShare.rows[0]?.storage_account_id, customerAccountId,
      'the new recipient\'s share landed on the disconnected account rather than the fallback');
  });
});
