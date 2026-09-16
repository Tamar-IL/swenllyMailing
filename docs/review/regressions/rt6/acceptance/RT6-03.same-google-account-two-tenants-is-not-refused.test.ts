/**
 * RT6-03 (AI Red Team, pass 6 — **High**) — *"one Google account may not back two tenants" is not
 * implemented as a refusal. It is implemented as an unhandled `23505`: the second tenant's connect
 * raises a raw database exception out of `handleCallback`, the owner gets a 500 instead of the
 * Hebrew refusal the design specifies, and no audit row records that the control fired.*
 *
 * THE CONTROL. `docs/design/17-drive-connection-architecture.md` §1.6's own decision table:
 *
 *   | A customer connects an account already connected to **another tenant**
 *   | → Refuse (partial unique index, §3.1). Two tenants sharing one Drive would share a
 *   |   share-velocity budget invisibly and mingle two customers' files.
 *   | → "החשבון הזה כבר מחובר לחשבון סוונלי אחר." Support-assisted override exists.
 *
 * This is founder concern 7, and migration 0211's
 * `storage_accounts_one_tenant_per_google_account` is the mechanism.
 *
 * WHAT IS ACTUALLY THERE. The index exists and fires. Nothing reads it:
 *
 *   - `domain/integrations/driveConnect.ts#handleCallback` calls `insertCustomerDriveAccount`
 *     inside a bare `db.withTenant(...)` with no `catch` — `grep -rn 23505 apps/api/src` finds
 *     four COMMENTS about unique indexes and zero handlers;
 *   - `CallbackOutcome` has no member for this case, so `http/routes/dashboard.ts`'s closed
 *     `/settings?drive=<outcome>` enum has no value to redirect to even if it were caught;
 *   - the Hebrew string above appears ONLY in the architecture doc — `grep -rn "כבר מחובר"
 *     apps/web apps/api` is empty, so the copy the design specifies does not exist in the product;
 *   - no `integration.connect_denied` audit row is written for this refusal, unlike every other
 *     refusal path in the same function (`no_refresh_token`, `scope_refused`, `no_id_token`,
 *     `no_email_claim`, `invalid_state`), each of which audits.
 *
 * This is `CLAUDE.md` §3's "implemented is not wired… trace the VALUE from where it is produced to
 * where the decision reads it" applied to a constraint violation: the index produces a `23505`
 * that nothing reads.
 *
 * WHY THIS IS PASS 6 AND NOT PASS 5. RT5-07 was the only test in the neighbourhood of this
 * control, and the fix round AMENDED it into vacuity: it now asserts both connects return
 * `scope_refused` (because the modelled token response has no `id_token`, which AppSec M-2 now
 * refuses outright), so its `external_account_id`/`live.length <= 1` loops iterate over ZERO rows.
 * Its own amendment comment says so — "which is a STRICTLY STRONGER outcome" — but the strength is
 * about the no-identity path only. The ORDINARY path, where Google DOES return an `id_token` and
 * two tenants really do present the same `sub`, is exercised by nothing in the suite. A control
 * whose only test passes vacuously has not been observed to hold (`CLAUDE.md` §3).
 *
 * THE REQUIREMENT ASSERTED BELOW: the second tenant's connect is REFUSED — an ordinary outcome
 * redirect, never a 5xx — at most one tenant ends up holding a live connection to that Google
 * account, and the refusal is auditable like every sibling refusal in the same handler.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';

/** ONE Google account — the same `sub`, the same email — offered to two different tenants. */
const SHARED_ACCOUNT = 'rt6-03-one-google-account';

describe('RT6-03: one Google account cannot back two tenants', () => {
  let t: DriveTestApp;
  let a: Awaited<ReturnType<typeof createTenant>>; let aOwner: Session;
  let b: Awaited<ReturnType<typeof createTenant>>; let bOwner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt6three' });
    a = await createTenant(t.db, 'rt6threea');
    b = await createTenant(t.db, 'rt6threeb');
    aOwner = await signIn(t, a);
    bOwner = await signIn(t, b);
  });
  after(async () => { await t?.drop(); });

  /** The real `/connect` → fake Google → `/callback` round trip, through the real routes. */
  async function connectSharedAccount(session: Session): Promise<{ status: number; location: string | null }> {
    const start = await api<{ authorizeUrl: string }>(t, session, 'POST', '/api/integrations/drive/connect');
    t.server.nextAccount(SHARED_ACCOUNT, { email: 'shared@gmail.example', hd: null });
    const redirected = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    assert.equal(redirected.status, 302, 'the fake Google must accept the authorize request');
    const query = new URL(redirected.headers.get('location')!).search;
    // Injected directly rather than through the `api` helper: this assertion is about the 303's
    // `location` header, which that helper does not surface.
    const cb = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${query}`,
      headers: { cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken },
    });
    return { status: cb.statusCode, location: (cb.headers['location'] as string | undefined) ?? null };
  }

  it('the second tenant is refused, not 500ed, and never ends up sharing the first tenant\'s Drive', async () => {
    const first = await connectSharedAccount(aOwner);
    assert.equal(first.status, 303, 'setup check: the FIRST tenant connects normally');
    assert.equal(first.location, '/settings?drive=connected', 'setup check: and is told so');

    // ---- the same Google account is now offered to a DIFFERENT Swenlly tenant ---------------
    const second = await connectSharedAccount(bOwner);

    assert.equal(second.status, 303,
      `the second tenant's callback returned ${second.status}. `
      + '`insertCustomerDriveAccount` violates `storage_accounts_one_tenant_per_google_account` '
      + 'and the 23505 propagates out of `handleCallback` uncaught — architecture §1.6 specifies '
      + 'this case as a REFUSAL with its own message ("החשבון הזה כבר מחובר לחשבון סוונלי אחר"), '
      + 'and every other refusal in this same handler returns an outcome redirect and writes an '
      + '`integration.connect_denied` audit row. A database exception is not a refusal: the owner '
      + 'is shown a server error, learns nothing about why, and their consumed `state` is gone.');

    assert.notEqual(second.location, '/settings?drive=connected',
      'the second tenant was told the connection succeeded');

    // ---- the invariant the index exists to protect -------------------------------------------
    const liveFor = async (tenantId: string) => (await t.db.withTenant(tenantId, (tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM storage_accounts
        WHERE tenant_id=$1 AND kind='customer_drive' AND status IN ('active','degraded')`,
      [tenantId]))).rows[0]!.n;

    assert.equal(await liveFor(b.id), '0',
      'tenant B holds a live connection to a Google account tenant A already owns — one Drive, '
      + 'one share-velocity budget, two customers\' files (founder concern 7)');
    assert.equal(await liveFor(a.id), '1', 'and tenant A\'s own working connection is untouched');

    // ---- the refusal is recorded, like every sibling refusal in the same handler --------------
    const denied = await t.db.withTenant(b.id, (tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_log
        WHERE tenant_id=$1 AND action IN ('integration.connect_denied', 'integration.connect_scope_refused')`,
      [b.id]));
    assert.notEqual(denied.rows[0]!.n, '0',
      'nothing in the audit trail records that the one-tenant-per-Google-account control fired — '
      + 'an operator handling the "Support-assisted override" §1.6 promises has no evidence the '
      + 'refusal ever happened');
  });
});
