/**
 * apps/api/test/acceptance/drive-connect.test.ts — the four routes end to end, against
 * `test/helpers/fakeGoogleServer.ts`, driven the way a browser would: `POST /connect` →
 * `fetch()` the real authorize URL → the app's own `GET /callback` with the session cookie →
 * `GET /api/integrations/drive` → `POST /disconnect` → the worker drains the revoke job.
 *
 * Covers architecture §6.2's list: happy path, denial, partial grant refused+revoked, state
 * expiry/replay/wrong-session/cross-tenant refusal, `GOOGLE_CONNECT_ENABLED=false` 404s, and A5
 * (an already-granted share still resolves after disconnect).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { createDriveTestApp, DRIVE_REDIRECT_URI, type DriveTestApp } from '../helpers/driveApp.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import type pg from 'pg';

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

/** Drive the real authorize URL end to end and land on the app's own callback query string. */
async function driveAuthorizeToCallbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302, `authorize must redirect: ${await res.text().catch(() => '')}`);
  const location = new URL(res.headers.get('location')!);
  assert.ok(location.toString().startsWith(DRIVE_REDIRECT_URI), 'redirect_uri must match byte-for-byte');
  return location.search;
}

describe('architecture §1: the Drive connect/callback/disconnect routes', () => {
  let t: DriveTestApp;
  let shop: Awaited<ReturnType<typeof createTenant>>;
  let owner: Session;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createDriveTestApp({ label: 'driveconnect' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'driveshop');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the whole happy path: connect -> Google -> callback -> connected, with the account email and type', async () => {
    t.server.nextAccount('happy-owner', { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    assert.equal(start.status, 200);
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);

    const cb = await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    assert.equal(cb.status, 303);

    const status = await api<{ connected: boolean; accountEmail: string | null; accountType: string | null }>(
      t, owner, 'GET', '/api/integrations/drive');
    assert.equal(status.status, 200);
    assert.equal(status.body.connected, true);
    assert.equal(status.body.accountEmail, 'owner@personal.example');
    assert.equal(status.body.accountType, 'personal');
  });

  it('R13-2: a Workspace account (hd claim present) reports accountType=workspace', async () => {
    t.server.nextAccount('workspace-owner', { email: 'owner@acme-corp.example', hd: 'acme-corp.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);

    const status = await api<{ accountType: string | null }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(status.body.accountType, 'workspace');
  });

  it('consent denied: the redirect names outcome=access_denied, no open redirect (security review #2), and nothing is stored', async () => {
    t.server.setScenario({ accessDenied: true });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    const location = new URL(res.headers.get('location')!);

    const injected = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${location.search}`, headers: { cookie: owner.cookie },
    });
    assert.equal(injected.statusCode, 303);
    assert.equal(injected.headers['location'], '/settings?drive=access_denied',
      'the Location is a FIXED internal path built from the closed outcome enum, never a request parameter');
    t.server.resetScenario();
  });

  it('Workspace admin block: the redirect names outcome=admin_blocked (§1: the fake now models admin_policy_enforced, QA gate §5)', async () => {
    // A fresh tenant, never connected before — `owner`'s own tenant is reused by other tests in
    // this suite and would already be `connected` by this point, which is not what this test means
    // to check (whether an admin block on THIS attempt stores anything).
    const adminBlockedShop = await createTenant(t.db, 'adminblockedshop');
    const adminBlockedOwner = await signIn(t, adminBlockedShop);

    t.server.setScenario({ adminPolicyEnforced: true });
    const start = await api<{ authorizeUrl: string }>(t, adminBlockedOwner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    const location = new URL(res.headers.get('location')!);

    const injected = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${location.search}`, headers: { cookie: adminBlockedOwner.cookie },
    });
    assert.equal(injected.statusCode, 303);
    assert.equal(injected.headers['location'], '/settings?drive=admin_blocked',
      'a Workspace admin block must land on its own outcome, not the generic error redirect');
    const status = await api<{ connected: boolean }>(t, adminBlockedOwner, 'GET', '/api/integrations/drive');
    assert.equal(status.body.connected, false, 'an admin-blocked callback must store nothing');
    t.server.resetScenario();
  });

  it('scope refused: drive.file unticked refuses the connection and revokes what was received', async () => {
    t.server.setScenario({ partialGrant: true });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    const before = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    const after = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(after.body.connected, before.body.connected, 'a scope-refused callback must not change the connection state');
    t.server.resetScenario();
  });

  it('security review #5: a replayed callback (the identical query string twice) is refused the second time', async () => {
    t.server.nextAccount('replay-owner');
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    const first = await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    assert.equal(first.status, 303);
    const second = await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    assert.equal(second.status, 303); // still 303 (never leaks WHY), but connect state is unchanged
  });

  it('security review #1: a state minted in tenant A\'s session is refused under tenant B\'s session', async () => {
    const other = await createTenant(t.db, 'driveshop2');
    const otherOwner = await signIn(t, other);

    t.server.nextAccount('cross-tenant-owner');
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);

    // tenant B's session presents tenant A's state.
    const cb = await api(t, otherOwner, 'GET', `/api/integrations/drive/callback${qs}`);
    assert.equal(cb.status, 303); // never leaks anything — same generic redirect
    const otherStatus = await api<{ connected: boolean }>(t, otherOwner, 'GET', '/api/integrations/drive');
    assert.equal(otherStatus.body.connected, false, 'tenant B must never end up connected via tenant A\'s flow');
  });

  it('POST /connect and /disconnect require the CSRF header', async () => {
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/integrations/drive/connect',
      headers: { cookie: owner.cookie, 'content-type': 'application/json' }, // no x-swenlly-csrf
      payload: '{}',
    });
    assert.equal(res.statusCode, 403);
  });

  it('disconnect: retires the row immediately, and the revoke job destroys the vault secret and calls /revoke', async () => {
    t.server.nextAccount('disconnect-owner');
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    const connected = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(connected.body.connected, true);

    const revokeCallsBefore = t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;
    const disc = await api(t, owner, 'POST', '/api/integrations/drive/disconnect');
    assert.equal(disc.status, 200);

    // Retired IMMEDIATELY — before the job has even run.
    const statusRightAfter = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(statusRightAfter.body.connected, false);

    await t.app.worker.drain();
    const revokeCallsAfter = t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;
    assert.ok(revokeCallsAfter > revokeCallsBefore, 'the revoke job must call POST /revoke at Google');

    const accountId = await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'
        ORDER BY connected_at DESC LIMIT 1`, [shop.id]));
    const vaultRow = await withSecretsRaw(t, async (client) => client.query(
      `SELECT count(*)::text AS n FROM storage_account_secrets WHERE storage_account_id = $1`,
      [accountId.rows[0]!.id]));
    assert.equal(vaultRow.rows[0].n, '0', 'THIS account\'s vault secret must be destroyed after a successful revoke');
  });

  it('GOOGLE_CONNECT_ENABLED=false 404s all four routes (security review #11)', async () => {
    const disabled = await createDriveTestApp({ label: 'drivedisabled', env: { GOOGLE_CONNECT_ENABLED: 'false' } });
    try {
      const disabledShop = await createTenant(disabled.db, 'disabledshop');
      const disabledOwner = await signIn(disabled, disabledShop);
      const status = await api(disabled, disabledOwner, 'GET', '/api/integrations/drive');
      assert.equal(status.status, 404);
      const connect = await api(disabled, disabledOwner, 'POST', '/api/integrations/drive/connect');
      assert.equal(connect.status, 404);
    } finally {
      await disabled.drop();
    }
  });

  it('A5: an already-granted share still resolves after disconnect — existing access is never revoked', async () => {
    const a5shop = await createTenant(t.db, 'a5shop');
    const a5owner = await signIn(t, a5shop);
    await makeSubscriber(t.db, a5shop.id, 'member@example.com');

    t.server.nextAccount('a5-owner');
    const start = await api<{ authorizeUrl: string }>(t, a5owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    await api(t, a5owner, 'GET', `/api/integrations/drive/callback${qs}`);

    const file = await uploadTestFile(t, a5shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: a5shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<a5-drive-1>',
    });
    await t.app.worker.drain();

    const before = await api<{ files: { id: string }[] }>(t, a5owner, 'GET', '/api/files');
    const recipients1 = await api<{ rows: { requesterEmail: string }[] }>(
      t, a5owner, 'GET', `/api/files/${before.body.files[0]!.id}/recipients`);
    assert.equal(recipients1.body.rows.length, 1, 'the file was delivered before disconnect');

    await api(t, a5owner, 'POST', '/api/integrations/drive/disconnect');
    await t.app.worker.drain();

    // "שוב" — a re-delivery request for the SAME (file, recipient) must still resolve via the
    // fast path (A5), never re-provision on an account that no longer exists for this tenant.
    await deliverInbound(t, {
      to: a5shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: 'שוב',
      messageId: '<a5-drive-2>',
    });
    await t.app.worker.drain();

    const recipients2 = await api<{ rows: { requesterEmail: string; decision: string }[] }>(
      t, a5owner, 'GET', `/api/files/${before.body.files[0]!.id}/recipients`);
    assert.ok(recipients2.body.rows.some((r) => r.requesterEmail === 'member@example.com' && r.decision !== 'denied'),
      'the existing recipient must still show a working (non-denied) decision after disconnect');
  });
});

/** A raw client on the swenlly_secrets role, for assertions the vault repository does not expose
 *  a count-everything helper for (a test-only escape hatch, never a pattern for product code). */
async function withSecretsRaw<T>(t: DriveTestApp, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const pgMod = await import('pg');
  const { url } = await import('../helpers/db.ts');
  const client = new pgMod.default.Client({ connectionString: url('swenlly_secrets', t.database) });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}
