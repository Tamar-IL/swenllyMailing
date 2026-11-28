/**
 * RT9-02 (AI Red Team pass 9, Low) -- the requester cannot inject a reason token (they come from
 * Google's structured `errors[].reason`, never from the echoed address), but two of the four
 * ACCOUNT_LEVEL_SHARING_REASONS are triggered by a property of the RECIPIENT the requester chooses:
 *   - `cannotShareTeamDriveWithNonGoogleAccounts` -- by its name, fires for a non-Google recipient of
 *     a shared-drive item (the adapter sends `supportsAllDrives=true`, and a Workspace owner can move
 *     the Swenlly folder into a shared drive; drive.file access survives the move);
 *   - `domainPolicy` -- under a Workspace allowlist / trust rule, fires for a recipient OUTSIDE the
 *     allowed domains while allowed recipients are served.
 * One request from a chosen address then degrades the owner's Drive (`sharing_forbidden`), every
 * delivery of the tenant moves to the platform's central account until the daily token check clears
 * the code, and the requester repeats daily: RT8-02's cost shift, gated on the owner's configuration.
 *
 * PROPERTY. One recipient's refusal never changes account state, whatever the reason token -- an
 * account-level verdict needs evidence that is not under one requester's control (refusals of
 * several unrelated recipients, or a refusal of a recipient the platform chose).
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

const ATTACKER = 'mallory@not-a-google-account.example';

for (const reason of ['cannotShareTeamDriveWithNonGoogleAccounts', 'domainPolicy'] as const) {
  describe(`RT9-02: one requester drawing '${reason}' does not degrade the owner's Drive`, () => {
    let t: DriveTestApp; let clock: ManualClock;
    let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
    const realFetch = globalThis.fetch;
    const slug = reason === 'domainPolicy' ? 'rt9twodp' : 'rt9twotd';

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      clock = manualClock('2026-11-28T06:00:00.000Z');
      t = await createDriveTestApp({ label: slug, clock });
      await seedStorageAccounts(t.db);
      shop = await createTenant(t.db, `${slug}shop`);
      owner = await signIn(t, shop);
      await makeSubscriber(t.db, shop.id, ATTACKER);
      t.server.nextAccount(`${slug}-owner`, { email: 'owner@workspace.example', hd: 'workspace.example' });
      const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
      const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
      await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
      // Google refuses THIS recipient only (its property: non-Google / outside the allowlist).
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
        if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST'
            && typeof init?.body === 'string' && init.body.includes(ATTACKER)) {
          return new Response(JSON.stringify({ error: { code: 403, message: 'Sharing refused.', errors: [{ domain: 'global', reason }] } }),
            { status: 403, headers: { 'content-type': 'application/json' } });
        }
        return realFetch(input as Parameters<typeof fetch>[0], init);
      }) as typeof fetch;
    });
    after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

    it('the account stays active after the chosen requester is refused', async () => {
      const f = await uploadTestFile(t, shop, { name: 'bait.pdf', sizeBytes: 20_000_000 });
      await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: ATTACKER, body: '', messageId: `<${slug}-a>` });
      await t.app.worker.drain();
      const a = (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
        `SELECT status::text AS status, last_error_code FROM storage_accounts
          WHERE tenant_id=$1 AND kind='customer_drive' AND status <> 'retired'`, [shop.id]))).rows[0]!;
      assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'active', c: null },
        `one requester-chosen address drew '${reason}' (a reason the RECIPIENT's property triggers) and the owner's account `
        + 'was degraded: every delivery of the tenant now goes central (engine.ts ACCOUNT_LEVEL_SHARING_REASONS)');
    });
  });
}
