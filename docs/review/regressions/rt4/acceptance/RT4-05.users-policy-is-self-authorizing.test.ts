/**
 * RT4-05 (AI Red Team, pass 4 — **Medium**) — *the brand-new `users` read policy authorises
 * itself: `swenlly_app` may write the very `tenant_members` row the policy consults.*
 *
 * `db/policies/rls.sql`, fix round 7A:
 *
 *   CREATE POLICY tenant_member_read ON users
 *     AS PERMISSIVE FOR SELECT TO swenlly_app
 *     USING (id IN (SELECT user_id FROM tenant_members WHERE tenant_id = app_current_tenant()));
 *
 * and its own stated property, quoted in `domain/dashboard/inbound.ts`:
 *
 *   > which refuses to resolve a foreign tenant's account even if `released_by` somehow named one
 *
 * It does not refuse it. Three lines above the policy, the same file issues
 * `GRANT SELECT, INSERT, DELETE ON tenant_members TO swenlly_app`, and `tenant_members`'
 * `tenant_isolation` policy has `WITH CHECK (tenant_id = app_current_tenant())` — a constraint on
 * the TENANT column and nothing at all on `user_id`. So the tenant-bound role can insert
 * `(my_tenant, <any uuid on the platform>, 'member')` and immediately read that account's
 * `display_name` and `email`, which the column grant explicitly exposes. The membership the
 * policy treats as evidence is a fact the reader is allowed to invent.
 *
 * REACHABILITY, stated honestly. There is no HTTP route that inserts `tenant_members` today —
 * the only writer is `createOwnerUser` during provisioning — so this is not a live data breach
 * at HEAD; it is a defence-in-depth control that does not hold, on the one table in the schema
 * that carries cross-tenant PII and that had NO grant to `swenlly_app` at all one round ago. It
 * becomes live the moment anything adds a "invite a team member" route (the obvious next
 * feature for a table already granted INSERT and DELETE), or the moment any tenant-scoped query
 * anywhere admits an injection. `CLAUDE.md` §3: *an unverified assumption that a control rests on
 * is a blocker, not a note* — this one is verifiably false, not merely unverified.
 *
 * ALSO RECORDED (not asserted here — it is disclosed in the policy's own comment and accepted):
 * `users` is `ENABLE`d but deliberately NOT `FORCE`d, so `swenlly_owner` — the migration role,
 * and the role `scripts/perf-seed.ts` and the restore drill connect as — reads the whole table
 * unconditionally. Every other tenant-bearing table in the file is FORCEd.
 *
 * THE INVARIANT (red at HEAD): a tenant-scoped connection cannot obtain a foreign account's
 * identity, by any sequence of statements it is granted.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';

describe('RT4-05: the users read policy must not be writable by the reader', () => {
  let t: TestApp; let shop: TestTenant; let rival: TestTenant;
  let rivalSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt4-05' });
    shop = await createTenant(t.db, 'shop');
    rival = await createTenant(t.db, 'rival');
    await signIn(t, shop);
    rivalSession = await signIn(t, rival);
  });
  after(async () => { await t?.drop(); });

  it('baseline: the policy does scope an ordinary read (this half works)', async () => {
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query(
      `SELECT id FROM users WHERE id = $1`, [rivalSession.userId])).rows);
    assert.deepEqual(rows, [], 'a foreign account is simply not found — as designed');
  });

  it('the reader cannot mint its own evidence of membership', async () => {
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'member')`,
        [shop.id, rivalSession.userId])),
      'tenant A must not be able to attach an arbitrary platform uuid to its own tenant — at HEAD '
      + 'this INSERT succeeds, because tenant_members\' WITH CHECK constrains tenant_id and says '
      + 'nothing about user_id');
  });

  it('and therefore never resolves a foreign tenant\'s owner name and address', async () => {
    // Even if the membership row exists by any means, the identity of an account belonging to
    // another tenant must not become readable to this one.
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'member')
       ON CONFLICT DO NOTHING`, [shop.id, rivalSession.userId])).catch(() => { /* refused = good */ });

    const leaked = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      display_name: string; email: string;
    }>(
      `SELECT display_name, email::text AS email FROM users WHERE id = $1`,
      [rivalSession.userId])).rows);

    assert.deepEqual(leaked, [],
      `tenant "shop" read tenant "rival"'s owner identity (display name + email address) from a `
      + 'tenant-scoped connection — the exact cross-tenant read `tenant_member_read` was written '
      + 'to prevent, defeated by a grant issued in the same file');
  });
});
