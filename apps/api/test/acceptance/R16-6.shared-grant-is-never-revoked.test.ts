/**
 * R16-6 (RT7-04, `docs/review/37-red-team-drive-pass3.md`): the harness can now SEE the damage --
 * `fakeGoogleServer.ts` revokes per GRANT (revoking any token of an account kills every token it
 * minted for that account), as Google's token-revocation documentation implies for a refresh
 * token's own access token and as the red team reads for the whole grant. These tests assert the
 * consequence, not only the call count: the live tenant's credential still works afterwards.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';

const G = 'r16-6-one-google-account';

describe('R16-6: a Google grant a live row depends on is discarded locally, never revoked', () => {
  let t: DriveTestApp;
  let a: Awaited<ReturnType<typeof createTenant>>; let aOwner: Session;
  let b: Awaited<ReturnType<typeof createTenant>>; let bOwner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'r16six' });
    a = await createTenant(t.db, 'r16sixa'); b = await createTenant(t.db, 'r16sixb');
    aOwner = await signIn(t, a); bOwner = await signIn(t, b);
  });
  after(async () => { await t?.drop(); });

  async function connectG(session: Session): Promise<string | null> {
    const start = await api<{ authorizeUrl: string }>(t, session, 'POST', '/api/integrations/drive/connect');
    t.server.nextAccount(G, { email: 'shared@gmail.example', hd: null });
    const redirected = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    const query = new URL(redirected.headers.get('location')!).search;
    const cb = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${query}`,
      headers: { cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken },
    });
    return (cb.headers['location'] as string | undefined) ?? null;
  }
  const revokes = () => t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;
  const audits = (tenantId: string, action: string) => t.db.withTenant(tenantId, (tx) => tx.query<{ detail: Record<string, unknown> }>(
    `SELECT detail FROM audit_log WHERE tenant_id=$1 AND action=$2`, [tenantId, action]));
  const statusOf = async (tenantId: string) => (await t.db.withTenant(tenantId, (tx) => tx.query<{ status: string }>(
    `SELECT status::text AS status FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive' ORDER BY connected_at DESC`, [tenantId]))).rows.map((r) => r.status);
  async function runCredentialCheck(): Promise<void> {
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', payload: {}, idempotencyKey: `r16-6-check-${Date.now()}-${Math.random()}` });
    for (let i = 0; i < 3; i++) await t.app.worker.drain();
  }

  it('a refused second tenant leaves the first tenant\'s credential alive, and says so in its own audit trail', async () => {
    assert.equal(await connectG(aOwner), '/settings?drive=connected');
    const before = revokes();
    assert.equal(await connectG(bOwner), '/settings?drive=already_connected');
    assert.equal(revokes() - before, 0, 'no /revoke for a grant tenant A is live on');
    await runCredentialCheck();
    assert.deepEqual(await statusOf(a.id), ['active'], 'with a per-grant revoke the check would find invalid_grant and mark A revoked');
    const discarded = await audits(b.id, 'integration.grant_discarded_not_revoked');
    assert.deepEqual(discarded.rows.map((r) => r.detail), [{ reason: 'live_connection_shares_google_grant' }]);
  });

  it('a disconnect whose row is NOT shared still revokes (the old behaviour is kept where it is safe)', async () => {
    const before = revokes();
    const res = await api(t, aOwner, 'POST', '/api/integrations/drive/disconnect');
    assert.equal(res.status, 200);
    for (let i = 0; i < 3; i++) await t.app.worker.drain();
    assert.equal(revokes() - before, 1, 'nothing else depends on G, so the grant is revoked at Google');
  });

  it('a revoke job that runs AFTER another tenant connected the same account sends nothing', async () => {
    assert.equal(await connectG(aOwner), '/settings?drive=connected');
    const disconnected = await api(t, aOwner, 'POST', '/api/integrations/drive/disconnect');
    assert.equal(disconnected.status, 200);
    // The revoke job is queued but not yet run; B connects the freed account first.
    assert.equal(await connectG(bOwner), '/settings?drive=connected');
    const before = revokes();
    for (let i = 0; i < 3; i++) await t.app.worker.drain();
    assert.equal(revokes() - before, 0, 'B is live on G now: the superseded row\'s token is destroyed locally only');
    await runCredentialCheck();
    assert.deepEqual(await statusOf(b.id), ['active'], 'B\'s credential survived A\'s queued revoke');
    assert.equal((await audits(a.id, 'integration.grant_discarded_not_revoked')).rowCount, 1);
  });
});
