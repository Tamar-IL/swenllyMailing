/**
 * RT8-02 (AI Red Team pass 8, Medium) -- R16-9 decides `sharing_forbidden` at the `addViewer`
 * call from "any 403 that is not a rate/share limit". `permissions.create` names the RECIPIENT, and
 * a 403 there can be a property of the recipient, not of the owner's account: the recipient's own
 * Workspace domain refusing inbound shares from outside, a recipient address Google will not share
 * with, and so on. The classifier never looks at the reason (`privateShare.ts#fail` maps every such
 * 403 to `AuthError{status:403}`), and the engine turns it into an ACCOUNT-level `degraded`.
 *
 * ATTACK. The requester is untrusted inbound email. Anyone who can request a file (subscribe once,
 * or pass the unknown-requester confirm step from an inbox they control) chooses an address that
 * draws a 403 from Google. One request:
 *   - degrades the owner's Drive for EVERY requester of EVERY file (`findCustomerDriveAccount` is
 *     `status='active'` only), forcing all new provisioning onto the platform's central account
 *     (a cost shift onto the platform) until the next daily token check clears it -- after which
 *     the attacker repeats, once a day, indefinitely;
 *   - shows the owner a "sharing is forbidden on your Drive" card for a condition of a stranger's
 *     mailbox.
 *
 * PROPERTY. A refusal tied to one recipient changes that one delivery's outcome; it never changes
 * the state of the owner's account. (Legitimate account-wide 403s -- the owner's domain forbidding
 * external sharing, QA4-02 -- are recognisable because they recur for unrelated recipients; one
 * recipient's 403 is not that evidence.)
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

const OWNER = 'rt8-02-owner';
const ATTACKER = 'mallory@refuses-shares.example';
const READER = 'reader@example.com';

describe('RT8-02: one requester\'s 403 does not degrade the owner\'s Drive for everyone', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  const realFetch = globalThis.fetch;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt8two', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt8twoshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, ATTACKER);
    await makeSubscriber(t.db, shop.id, READER);
    t.server.nextAccount(OWNER, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);

    // Google refuses to share with THIS recipient, from any sharer (a recipient-side policy). Every
    // other recipient is served normally. The reason string is deliberately generic: the classifier
    // does not read it, so any non-rate 403 behaves identically.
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

  const account = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND status <> 'retired'`, [shop.id]))).rows[0]!;

  it('the attacker\'s request leaves the owner\'s account active', async () => {
    const bait = await uploadTestFile(t, shop, { name: 'bait.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${bait.requestToken}`), from: ATTACKER, body: '', messageId: '<rt8-02-a>' });
    await t.app.worker.drain();
    const a = await account();
    assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'active', c: null },
      'one requester-chosen address drew a 403 on permissions.create and the engine degraded the OWNER\'s account '
      + '(`engine.ts` R16-9: any AuthError status 403 => `sharing_forbidden` on the account)');
  });

  it('an unrelated requester of an unrelated file is still served from the owner\'s Drive', async () => {
    const other = await uploadTestFile(t, shop, { name: 'catalogue.pdf', sizeBytes: 20_000_001, fill: 7 });
    await deliverInbound(t, { to: shop.address(`+file-${other.requestToken}`), from: READER, body: '', messageId: '<rt8-02-b>' });
    await t.app.worker.drain();
    const kinds = (await t.db.withTenant(shop.id, (tx) => tx.query<{ kind: string }>(
      `SELECT sa.kind::text AS kind FROM file_shares fs
         JOIN file_copies fc ON fc.tenant_id = fs.tenant_id AND fc.id = fs.copy_id
         JOIN storage_accounts sa ON sa.id = fc.storage_account_id
        WHERE fs.tenant_id=$1 AND fs.recipient_email=$2::citext AND fs.file_id=$3`, [shop.id, READER, other.file.id]))).rows.map((r) => r.kind);
    assert.deepEqual(kinds, ['customer_drive'],
      `the reader's share landed on ${JSON.stringify(kinds)}: the attacker's 403 pushed every tenant delivery onto the platform's central account`);
  });
});
