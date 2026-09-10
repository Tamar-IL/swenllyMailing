/**
 * QA2-02 — `provisionTenant` (called by the operator CLI, `scripts/create-tenant.ts`, and by
 * `scripts/seed-dev.ts`) leaves a ZOMBIE tenant — created, but with no working owner login and no
 * inbound route at the provider — when anything between the tenant-row insert and `ensureRoute`
 * fails, and a corrected RETRY silently never provisions the route, reporting success.
 *
 * Second QA gate (`docs/review/30-qa-2.md`), surface 8 ("operator CLIs"). Driven live via the
 * real `create-tenant.ts` CLI against a real migrated database (see the QA report for the exact
 * shell transcript this test reproduces deterministically): a first `create-tenant.ts` call with
 * a too-short `--owner-password` crashes (uncaught `Error: password must be at least 10
 * characters`, thrown by `createOwnerUser`) — AFTER the tenant row has already committed. A
 * second call for the SAME `--slug`, this time with a valid password, prints "inbound route:
 * already provisioned on an earlier run — not re-created" and exits 0 — but no route was EVER
 * provisioned; the CLI's own success-shaped message is false.
 *
 * ROOT CAUSE: `domain/tenant/provision.ts#provisionTenant` decides whether to call
 * `inbound.ensureRoute` from `created` — whether THIS CALL's own `INSERT INTO tenants` ran — not
 * from whether a route has actually, ever, been ensured for this tenant. The tenant-row insert
 * (one `db.withSystem` transaction), `createOwnerUser` (a SEPARATE step, which can throw — a
 * weak password is the cheapest repro, but a real deployment's `ensureRoute` call itself is the
 * one NETWORKED step in this whole function, per that file's own module comment, and a transient
 * Mailgun API failure lands in exactly the same state) are not atomic with each other. A tenant
 * that exists in the `tenants` table by the time the operator retries is, by this function's own
 * logic, "already provisioned" — including its route, which the code never actually checks.
 *
 * PRACTICAL IMPACT: PRD §6 MVP item 1 ("platform domain + a per-customer inbound address
 * provisioned via Mailgun Routes") — the exact thing C-3 (critic pass 1) found completely
 * unbuilt, and fix round 2 built as `provisionTenant`+`create-tenant.ts`. This finding reopens a
 * partial-failure gap in that same path: the one operator action this product depends on for
 * "one real customer" (PRD §6) can complete with the CLI printing what reads as full success
 * while the customer's inbound address is never actually routable — and the retry an operator's
 * own instinct would reach for (fix the mistake, run it again) is precisely the path that hides
 * the gap instead of closing it.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { provisionTenant } from '../../src/domain/tenant/provision.ts';

describe('QA2-02: a provisionTenant retry after a partial failure never provisions the route', () => {
  let t: TestApp;
  const webhookForwardUrl = 'https://app.swenlly.test/hooks/inbound/test-inbound-path-secret';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa2provisionretry' });
  });
  after(async () => { await t?.drop(); });

  it('a weak-password attempt leaves the tenant row committed but no route provisioned', async () => {
    await assert.rejects(
      provisionTenant(t.db, t.inbound, {
        slug: 'zombieco', displayName: 'Zombie Co', ownerEmail: 'owner@zombieco.example',
        ownerPassword: 'x', // rejected by lib/secrets.ts's hashPassword — AFTER the tenant insert
        platformMailDomain: t.config.platformMailDomain, webhookForwardUrl,
      }),
      /password must be at least/,
      'the CLI\'s own real crash (reproduced here deterministically instead of shelling out)');

    const tenantRow = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = 'zombieco'`)).rows[0]);
    assert.ok(tenantRow, 'the tenant row committed despite the overall call throwing — this is the zombie state');
    assert.equal(t.inbound.routes.length, 0, 'no route was ever provisioned for this tenant');
  });

  it('a corrected retry for the same slug must provision the route it never got the first time', async () => {
    const result = await provisionTenant(t.db, t.inbound, {
      slug: 'zombieco', displayName: 'Zombie Co', ownerEmail: 'owner@zombieco.example',
      ownerPassword: 'a-perfectly-valid-password-123', // the operator's fix
      platformMailDomain: t.config.platformMailDomain, webhookForwardUrl,
    });

    // RED at HEAD: `provisionTenant` decides whether to call `ensureRoute` from `created` (did
    // THIS call insert the tenant row?), not from whether a route has ever actually been ensured
    // for this tenant — so this retry silently skips it, exactly like the real CLI's misleading
    // "already provisioned on an earlier run" message. A retry must be able to complete what an
    // earlier partial failure left undone, not skip it a second time because a tenant row exists.
    assert.ok(result.route,
      'a retry must provision the route when one was never actually created for this tenant — '
      + 'the customer\'s inbound address must not stay silently unroutable after a successful-'
      + 'looking retry');
    assert.equal(t.inbound.routes.length, 1, 'exactly one route must now exist at the provider');
  });
});
