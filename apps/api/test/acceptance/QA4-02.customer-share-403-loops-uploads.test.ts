/**
 * QA4-02 (QA follow-up gate, **High**) — *a non-quota 403 on `permissions.create` against the
 * customer's Drive makes the Sharing Engine re-upload the file into the owner's Drive on every
 * pass — 96 copies of a 20 MB file in one request's retry budget — never degrades the account,
 * never falls back, never tells anyone.*
 *
 * `grantShare`'s R14-2 recovery branch routes `AuthError` (and `StorageExhaustedError`) raised by
 * `addViewer` to `rotate(…'account_migration')`. The comment there says `resolvePrivateShareAccount`
 * "excludes an account this call just marked unusable" — but in the GRANT path nothing marks it:
 * `recordAccountDegradation` is only called from `rotate`'s own catch, i.e. for errors raised inside
 * `rotateLocked` (upload/copy). So `rotate` resolves the SAME `active` account, re-uploads the
 * bytes (which succeeds), the grant fails again with the same 403, and the loop repeats
 * (`MAX_ATTEMPTS = 8` per job attempt x 12 job attempts).
 *
 * A Workspace domain that forbids sharing outside the domain is the realistic cause (Google answers
 * `permissions.create` with a 403 that is not a rate-limit or quota reason).
 *
 * CORRECT BEHAVIOUR (architecture §2.5 "one error, one outcome", AC-F5 "a working share or an honest
 * refusal, never silence"): the first such failure marks the account `degraded` with a typed code,
 * the request is served through the central fallback in the SAME job, and the owner's Drive receives
 * at most one extra copy.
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

const OWNER = 'qa4-02-owner';
async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('QA4-02: a persistent 403 on the customer Drive share is not an upload loop', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  const realFetch = globalThis.fetch;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4two', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa4twoshop');
    owner = await signIn(t, shop);
    for (const r of ['reader@example.com', 'reader2@example.com', 'reader3@example.com']) await makeSubscriber(t.db, shop.id, r);
  });
  after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

  it('three distinct refused recipients alert the operator, leave the account active, and never re-upload', async () => {
    // AMENDED 2026-11-28 (R19-1/R19-2): `domainPolicy` is recipient-dependent under a Workspace allowlist, so
    // it is a per-recipient refusal and never degrades the account (R18-1 stands). What QA4-02 guards is
    // unchanged -- no upload loop -- and the owner/operator signal is now R19-1's: the account refused
    // three DISTINCT recipients inside 24 h, so `integration.drive_sharing_refusals` is raised once, with a
    // count and no address, while the account stays `active`.
    t.server.nextAccount(OWNER, { email: 'owner@workspace.example', hd: 'workspace.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    // The customer's Drive refuses every share of its own objects (domain sharing policy).
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
      if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST'
          && t.server.filesOf(OWNER).some((id) => url.includes(id))) {
        return new Response(JSON.stringify({
          error: { code: 403, message: 'Sharing outside the domain is not allowed', errors: [{ reason: 'domainPolicy' }] },
        }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    const readers = ['reader@example.com', 'reader2@example.com', 'reader3@example.com'];
    for (const [i, r] of readers.entries()) {
      await deliverInbound(t, {
        to: shop.address(`+file-${file.requestToken}`), from: r, body: '', messageId: `<qa4-02-${i}>`,
      });
    }
    for (let i = 0; i < 14; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    await t.app.worker.drain();

    const uploads = t.server.filesOf(OWNER).length;
    const acct = await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
      `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]));

    assert.ok(uploads <= 3,
      `${uploads} copies of a 20 MB file were uploaded into the owner's Drive for three requests. `
      + 'A refused share must never route to a re-upload (QA4-02: 96 x 20 MB observed).');
    assert.deepEqual({ s: acct.rows[0]?.status, c: acct.rows[0]?.last_error_code }, { s: 'active', c: null },
      'R18-1/R19-2: a recipient-dependent refusal never degrades the owner\'s Drive');
    for (const r of readers) {
      assert.equal(t.outbound.to(r).length, 1, `AC-F5: ${r} got exactly one honest outcome, not silence`);
    }
    const refusalAlerts = await t.db.withSystem((tx) => tx.query<{ detail: Record<string, unknown> }>(
      `SELECT payload->'detail' AS detail FROM jobs WHERE kind='send_operator_alert' AND tenant_id=$1
          AND payload->>'class'='integration.drive_sharing_refusals'`, [shop.id]));
    assert.equal(refusalAlerts.rows.length, 1, 'R19-1: alerted exactly once for three distinct refused recipients');
    assert.deepEqual(refusalAlerts.rows[0]!.detail, { count: 3 }, 'the payload is a count, never an address');
  });
});
