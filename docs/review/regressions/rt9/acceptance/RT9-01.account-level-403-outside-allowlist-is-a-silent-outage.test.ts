/**
 * RT9-01 (AI Red Team pass 9, Low) -- R18-1 inverts the fail direction for every 403 on
 * `permissions.create` whose reason is not one of four legacy `errors[].reason` tokens. Two shapes
 * Google is documented to send reach that default:
 *   (a) `appNotAuthorizedToFile` -- Google's own drive.file 403 ("the user has not granted the app
 *       access to the file"), an APP/FILE condition, identical for every recipient;
 *   (b) the modern unified envelope (`status: 'PERMISSION_DENIED'`, no `errors[]` at all) -- the
 *       shape RT6-02 already caught Google using for storage quota. `sharingReasons` reads only
 *       `errors[].reason`, so ANY account-level condition in this envelope has reasons=[] and is
 *       "per-recipient" by construction.
 * Either way, every requester of every large file is terminally `denied` with a `lane_unavailable`
 * refusal mail, the account stays `active`, no operator alert exists, and the only signal is a
 * digest line that tells the OWNER that Google refused the RECIPIENTS. The runbook (R18-1) describes
 * the symptom as "a rising digest count" and names the operator as the one who extends the
 * allowlist -- but nothing the operator watches ever shows it.
 *
 * PROPERTY. When one account refuses several unrelated recipients and grants none, somebody who can
 * act is told by an ACCOUNT-level signal (the account leaves `active`, or an `integration.*` operator
 * alert is raised). A tripwire on refusals-without-grants per account keeps R18-1's protection
 * (one requester cannot degrade the Drive) and closes the silent outage.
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

const REQUESTERS = ['a@one.example', 'b@two.example', 'c@three.example'];

const LEGACY_APP_NOT_AUTHORIZED = {
  error: { code: 403, message: 'The user has not granted the app 1234 write access to the file abc.',
    errors: [{ domain: 'global', reason: 'appNotAuthorizedToFile', message: 'The user has not granted the app 1234 write access to the file abc.', locationType: 'header', location: 'Authorization' }] },
};
const MODERN_PERMISSION_DENIED = {
  error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SHARING_DISABLED_BY_ADMIN', domain: 'googleapis.com' }] },
};

for (const [label, body] of [['appNotAuthorizedToFile (legacy envelope)', LEGACY_APP_NOT_AUTHORIZED], ['PERMISSION_DENIED (modern envelope, no errors[])', MODERN_PERMISSION_DENIED]] as const) {
  describe(`RT9-01: an account that refuses EVERY recipient with ${label} is surfaced, not silent`, () => {
    let t: DriveTestApp; let clock: ManualClock;
    let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
    const realFetch = globalThis.fetch;
    const slug = label.startsWith('app') ? 'rt9oneleg' : 'rt9onemod';

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      clock = manualClock('2026-11-28T06:00:00.000Z');
      t = await createDriveTestApp({ label: slug, clock });
      await seedStorageAccounts(t.db);
      shop = await createTenant(t.db, `${slug}shop`);
      owner = await signIn(t, shop);
      for (const r of REQUESTERS) await makeSubscriber(t.db, shop.id, r);
      t.server.nextAccount(`${slug}-owner`, { email: 'owner@personal.example', hd: null });
      const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
      const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
      await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
      // Every share call on every file is refused, whoever the recipient is: an account condition.
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
        if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST') {
          return new Response(JSON.stringify(body), { status: 403, headers: { 'content-type': 'application/json' } });
        }
        return realFetch(input as Parameters<typeof fetch>[0], init);
      }) as typeof fetch;
    });
    after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

    it('three unrelated requesters, zero grants: an account-level signal exists', async () => {
      let i = 0;
      for (const r of REQUESTERS) {
        i += 1;
        const f = await uploadTestFile(t, shop, { name: `f${i}.pdf`, sizeBytes: 20_000_000 + i, fill: i });
        await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: r, body: '', messageId: `<${slug}-${i}>` });
        await t.app.worker.drain();
      }
      const reqs = (await t.db.withTenant(shop.id, (tx) => tx.query<{ state: string; denial_reason: string | null; refused: boolean }>(
        `SELECT state::text AS state, denial_reason, recipient_refused_at IS NOT NULL AS refused FROM file_requests WHERE tenant_id=$1`, [shop.id]))).rows;
      const acct = (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string }>(
        `SELECT status::text AS status FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive' AND status <> 'retired'`, [shop.id]))).rows[0]!;
      const alerts = (await t.db.withSystem((tx) => tx.query<{ c: string }>(
        `SELECT payload->>'class' AS c FROM jobs WHERE kind='send_operator_alert' AND payload->>'class' LIKE 'integration.%'`))).rows;
      assert.ok(acct.status !== 'active' || alerts.length > 0,
        `every requester was refused (${JSON.stringify(reqs)}) yet the account is '${acct.status}' and no integration.* alert exists: `
        + 'an account-wide refusal outside ACCOUNT_LEVEL_SHARING_REASONS is a silent, terminal tenant-wide outage (engine.ts#isPerRecipientRefusal)');
    });
  });
}
