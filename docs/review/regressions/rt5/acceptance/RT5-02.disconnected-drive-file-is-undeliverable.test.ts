/**
 * RT5-02 (AI Red Team, pass 5 — **High**) — *the other end of RT5-01's single root cause: once
 * the minted access token has expired, every file whose active copy lives in a disconnected
 * Drive becomes permanently undeliverable — no rotation, no fallback, no refusal, no notice.*
 *
 * Same two lines as RT5-01 (`disconnect` clears `tenants.file_storage`; `grantShare`'s
 * account-health re-check only runs while it is `customer_drive`), followed a token-cache
 * lifetime later by:
 *
 *     resolveAccessToken → getAccountIdentity(kind='customer_drive') → refreshCustomer
 *       → getSecret(…) === null → AuthError('no vault entry for storage account …')
 *
 * `AuthError` is not `ShareQuotaExceededError`, so `grantShare` rethrows it; the private-share
 * lane does not catch it either (`lanes.ts` only maps `no_storage_account`/`paced`), so
 * `deliverFileRequest` never reaches its own lane-fallback branch and the job simply fails. It is
 * not a `PermanentError`, so `jobs/worker.ts` raises no `provider.permanent_error` alert either:
 * the request burns its six attempts, lands in `dead`, and NOTHING tells the owner or the
 * operator. The requester gets no file and no honest refusal mail — AC-F5's "never a silent
 * drop", broken by the most ordinary owner action in the tier.
 *
 * The clock here is manual only to expire the 45-minute in-memory access-token cache without
 * waiting; a worker restart, a deploy or a second process reaches the identical state at once.
 *
 * CORRECTED INVARIANT: a request that arrives after a disconnect is either delivered (the §3.4
 * fallback re-uploads our own canonical bytes to the central account) or refused honestly
 * (`file_requests.state='denied'`, `denial_reason='lane_unavailable'` + the rejection mail).
 * Never an auth error looping in the job queue.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { signIn, api, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { makeSubscriber, seedStorageAccounts, uploadTestFile } from '../../../../../apps/api/test/helpers/files.ts';
import { manualClock } from '../../../../../apps/api/src/lib/clock.ts';

const BIG = 20_000_000;

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('RT5-02: a file in a disconnected Drive still reaches its requester', () => {
  let t: DriveTestApp; let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  const clock = manualClock();

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-02', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt5two');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('after the access-token cache expires the request is answered, not silently stuck', async () => {
    await makeSubscriber(t.db, shop.id, 'before@example.com');
    await makeSubscriber(t.db, shop.id, 'after@example.com');

    t.server.nextAccount('rt5-02-owner', { email: 'owner@personal.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'before@example.com', body: '',
      messageId: '<rt5-02-before>',
    });
    await t.app.worker.drain();

    await api(t, owner, 'POST', '/api/integrations/drive/disconnect');
    await t.app.worker.drain();

    // A worker restart, a deploy, or simply an hour — the in-process token cache is gone.
    await clock.advance(60 * 60 * 1000);

    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'after@example.com', body: '',
      messageId: '<rt5-02-after>',
    });
    for (let i = 0; i < 4; i++) await t.app.worker.drain();

    const request = (await t.db.withTenant(shop.id, (tx) => tx.query<{ state: string; denial_reason: string | null }>(
      `SELECT state::text AS state, denial_reason::text AS denial_reason
         FROM file_requests WHERE tenant_id=$1 AND requester_email='after@example.com'::citext`,
      [shop.id]))).rows[0]!;

    const stuck = await t.db.withSystem((tx) => tx.query<{ state: string; last_error: string | null }>(
      `SELECT state::text AS state, last_error FROM jobs
        WHERE kind='deliver_file' AND state <> 'done'`));

    assert.deepEqual(
      stuck.rows.map((r) => r.last_error), [],
      'the delivery job is looping on a credential error for an account the owner disconnected '
      + `(${stuck.rows[0]?.last_error ?? ''}): AuthError is neither ShareQuotaExceededError (so the `
      + 'sharing engine rethrows it) nor PermanentError (so the worker raises no alert), and the '
      + 'private-share lane never turns it into a refusal — so the request dies in the queue');
    assert.ok(request.state === 'granted' || request.state === 'denied',
      `the requester was left in state '${request.state}': AC-F5 requires a working share or an `
      + 'honest refusal, and §3.4 step 2 requires the central lane to carry the file from our own '
      + 'canonical bytes when the customer\'s connection is gone');
  });
});
