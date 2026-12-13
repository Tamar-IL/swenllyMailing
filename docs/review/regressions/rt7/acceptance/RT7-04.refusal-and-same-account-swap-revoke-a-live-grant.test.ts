/**
 * RT7-04 (AI Red Team, pass 7 — **Medium**; rests on one Google behaviour I could not verify
 * live) — *R15-3's refusal path, and the pre-existing swap path, send Google a `/revoke` for a
 * token that belongs to a Google account another LIVE connection still depends on.*
 *
 * Google's OAuth grant is per (Google user, OAuth client/project), not per refresh token. Every
 * refresh token Swenlly holds for account G hangs off the SAME grant, and revoking any one of them
 * revokes the grant (Google's own staff describe this as expected behaviour; it is what "Remove
 * access" in a Google account does). The fake Google in this harness revokes token-by-token, which
 * is why nothing in the suite can see this — the same "the fake is kinder than the provider" shape
 * RT6-04 found in the exempt central account.
 *
 *   (a) **Refusal.** Tenant A holds G live. Tenant B (a second shop of the same person, an employee
 *       reusing their account) connects G → R15-3 correctly refuses with `already_connected` and
 *       then `revokeBestEffort(tokenResp.refreshToken)` (driveConnect.ts, the refusal block). At
 *       Google that kills A's grant. A's next refresh is `invalid_grant` → `revoked` → central
 *       fallback and a reconnect card, for a tenant that did nothing.
 *   (b) **Same-account swap.** Tenant A connects G again while already connected to G (the swap
 *       branch). The old row is retired and `revoke_storage_credential` is enqueued for it; that
 *       job revokes the OLD refresh token, i.e. the grant the NEW row was just issued under. The
 *       owner's own reconnect destroys itself.
 *
 * Property that would make it a non-issue: **never revoke at Google a grant that a live
 * `customer_drive` row for the same `(provider, external_account_id)` still depends on — destroy
 * the superseded/refused secret locally only.** Asserted at the boundary the harness can see:
 * which tokens reach `/revoke`.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';

const G = 'rt7-04-one-google-account';

describe('RT7-04: no /revoke for a Google grant a live connection still depends on', () => {
  let t: DriveTestApp;
  let a: Awaited<ReturnType<typeof createTenant>>; let aOwner: Session;
  let b: Awaited<ReturnType<typeof createTenant>>; let bOwner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt7four' });
    a = await createTenant(t.db, 'rt7foura');
    b = await createTenant(t.db, 'rt7fourb');
    aOwner = await signIn(t, a);
    bOwner = await signIn(t, b);
  });
  after(async () => { await t?.drop(); });

  async function connectG(session: Session): Promise<string | null> {
    const start = await api<{ authorizeUrl: string }>(t, session, 'POST', '/api/integrations/drive/connect');
    t.server.nextAccount(G, { email: 'shared@gmail.example', hd: null });
    const redirected = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    assert.equal(redirected.status, 302);
    const query = new URL(redirected.headers.get('location')!).search;
    const cb = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${query}`,
      headers: { cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken },
    });
    return (cb.headers['location'] as string | undefined) ?? null;
  }
  const revokes = () => t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;
  const live = async (tenantId: string) => (await t.db.withTenant(tenantId, (tx) => tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND status IN ('active','degraded')`, [tenantId]))).rows[0]!.n;

  it('(a) refusing tenant B does not revoke the grant tenant A is live on', async () => {
    assert.equal(await connectG(aOwner), '/settings?drive=connected', 'setup check: A connects G');
    const before = revokes();
    assert.equal(await connectG(bOwner), '/settings?drive=already_connected', 'setup check: B is refused (R15-3)');
    assert.equal(await live(a.id), '1', 'setup check: A still holds G live');
    const sent = revokes() - before;
    assert.equal(sent, 0,
      `the already_connected refusal sent ${sent} /revoke call(s) for a token of Google account G while `
      + 'tenant A holds a live connection to G. Google revokes per GRANT (user × client), so this '
      + 'disconnects A at Google; A discovers it as invalid_grant on its next refresh.');
  });

  it('(b) tenant A reconnecting the SAME Google account does not revoke the grant its new row uses', async () => {
    const before = revokes();
    assert.equal(await connectG(aOwner), '/settings?drive=connected', 'setup check: the same-account reconnect is a swap');
    for (let i = 0; i < 3; i++) await t.app.worker.drain();
    const sent = revokes() - before;
    assert.equal(sent, 0,
      `the same-account swap enqueued revoke_storage_credential for the superseded row and it sent ${sent} `
      + '/revoke call(s) for G — the grant the brand-new row was issued under.');
  });
});
