/**
 * RT5-04 (AI Red Team, pass 5 — **High**) — *the owner deletes, from their own Drive, a file
 * Swenlly put there. Every future request for that file fails forever: `permissions.create`
 * 404s, the sharing engine rethrows, and nothing rotates, falls back, degrades or tells anyone —
 * even though our own canonical bytes are sitting in the blob store.*
 *
 * This is the tier's most ordinary user action. The whole design tells the owner these objects
 * are theirs and stay theirs: architecture §2.5 step 5 ("they stay in their Drive, we do not
 * delete them"), UX §3.2's disconnect copy, the settings screen's file counts. An owner tidying
 * up, or moving a file to the trash, is not an attacker — it is Tuesday.
 *
 * WHERE IT BREAKS. `engine.ts#copyOrReupload` already knows the right answer: a `NotFoundError`
 * from the provider "is recoverable from our own bytes" and re-uploads. But that branch only
 * exists on the ROTATION path. On the ordinary grant path, `privateShare.addViewer` raises
 * `NotFoundError` (adapter: 404 → `NotFoundError`) and `grantShare`'s catch handles exactly one
 * error class — `ShareQuotaExceededError` — and rethrows everything else. `NotFoundError` is not
 * retryable and not `PermanentError`, so: no rotation, no lane fallback, no
 * `provider.permanent_error` alert, no owner banner (the account is still `active`, and
 * `last_error_code` is still NULL because nothing marks a Drive failure at all — see RT5-06).
 * The copy row stays `state='active'` pointing at an object id that no longer exists, so every
 * subsequent request repeats the same six-attempt death.
 *
 * `drive.file` makes this WORSE than for the central account: we can only see files we created,
 * so a 404 here is indistinguishable from "the owner removed it", and the owner has a Drive UI
 * inviting them to do exactly that.
 *
 * CORRECTED INVARIANT: a grant whose target object has vanished rotates onto a fresh copy from
 * the blob store (our bytes, §3.1) — the same answer `copyOrReupload` already gives — and the
 * requester is served.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { signIn, api, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { makeSubscriber, seedStorageAccounts, uploadTestFile } from '../../../../../apps/api/test/helpers/files.ts';
import { buildDriveIntegrationPorts } from '../../../../../apps/api/src/composition.ts';
import { createDriveTokenProvider } from '../../../../../apps/api/src/domain/integrations/driveCredentials.ts';

const BIG = 20_000_000;

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('RT5-04: a file the owner deleted from their own Drive still reaches its requester', () => {
  let t: DriveTestApp; let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-04' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt5four');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('deleting the Drive object does not strand the file', async () => {
    await makeSubscriber(t.db, shop.id, 'before@example.com');
    await makeSubscriber(t.db, shop.id, 'after@example.com');

    t.server.nextAccount('rt5-04-owner', { email: 'owner@personal.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'before@example.com', body: '',
      messageId: '<rt5-04-before>',
    });
    await t.app.worker.drain();

    // ---- the owner opens Drive and deletes the file Swenlly created there ---------------------
    const accountId = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!.id;
    const dip = buildDriveIntegrationPorts(t.config);
    const resolve = createDriveTokenProvider({
      db: t.db, clock: t.clock, kms: dip.kms, oauth: dip.driveOAuth, central: null,
    });
    const accessToken = await resolve(accountId);
    const objects = t.server.filesOf('rt5-04-owner');
    assert.ok(objects.length > 0, 'setup check: the file really is in the customer\'s Drive');
    for (const id of objects) {
      const res = await fetch(`${t.server.driveBaseUrl}/files/${id}`,
        { method: 'DELETE', headers: { authorization: `Bearer ${accessToken}` } });
      assert.equal(res.status, 204, 'setup check: the owner can delete their own object');
    }

    // ---- someone new asks for the file --------------------------------------------------------
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'after@example.com', body: '',
      messageId: '<rt5-04-after>',
    });
    for (let i = 0; i < 4; i++) await t.app.worker.drain();

    const stuck = await t.db.withSystem((tx) => tx.query<{ last_error: string | null }>(
      `SELECT last_error FROM jobs WHERE kind='deliver_file' AND state <> 'done'`));
    assert.deepEqual(stuck.rows.map((r) => r.last_error), [],
      'the delivery job is looping on a vanished Drive object '
      + `(${stuck.rows[0]?.last_error ?? ''}): \`grantShare\` catches only ShareQuotaExceededError, `
      + 'so the `NotFoundError` that `copyOrReupload` already knows how to recover from — by '
      + 're-uploading our own canonical bytes — is rethrown on the grant path instead');

    const request = (await t.db.withTenant(shop.id, (tx) => tx.query<{ state: string }>(
      `SELECT state::text AS state FROM file_requests
        WHERE tenant_id=$1 AND requester_email='after@example.com'::citext`, [shop.id]))).rows[0]!;
    assert.ok(request.state === 'granted' || request.state === 'denied',
      `the requester was left in state '${request.state}' — AC-F5 requires a working share or an `
      + 'honest refusal, never a file that quietly stops being deliverable');
  });
});
