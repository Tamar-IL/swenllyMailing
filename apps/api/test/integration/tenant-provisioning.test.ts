/**
 * apps/api/test/integration/tenant-provisioning.test.ts — C-3 (critic, `docs/review/25-critic.md`).
 *
 * Before this file: the only `INSERT INTO tenants` anywhere in the tree was `scripts/seed-dev.ts`,
 * and `ensureRoute` — the Mailgun Routes call that makes `cust-<slug>+…@` exist — was called by
 * nothing outside its own contract test. This exercises `provisionTenant`, the ONE function both
 * `scripts/create-tenant.ts` (the operator CLI) and `scripts/seed-dev.ts` now call, through the
 * FAKE inbound provider so the route call is observed for real (not mocked out).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { InvalidSlugError, provisionTenant, routePatternFor } from '../../src/domain/tenant/provision.ts';

describe('C-3: tenant onboarding + inbound route provisioning', () => {
  let t: TestApp;
  const webhookForwardUrl = 'https://app.swenlly.test/hooks/inbound/test-inbound-path-secret';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'provision' });
  });
  after(async () => { await t?.drop(); });

  it('creates the tenant + owner, and provisions the inbound route via the port', async () => {
    const result = await provisionTenant(t.db, t.inbound, {
      slug: 'newco', displayName: 'New Co Ltd', ownerEmail: 'owner@newco.example',
      ownerPassword: 'a-strong-password-123', platformMailDomain: t.config.platformMailDomain,
      webhookForwardUrl,
    });

    assert.ok(result.tenantId, 'a tenant id must come back');
    assert.ok(result.userId, 'an owner user id must come back');
    assert.ok(result.route, 'a freshly created tenant must have its route provisioned');
    assert.equal(t.inbound.routes.length, 1, 'exactly one route exists at the provider');
    assert.equal(t.inbound.routes[0]!.pattern, routePatternFor('newco', t.config.platformMailDomain));

    const tenantRow = await t.db.withSystem(async (tx) => (await tx.query<{ slug: string; owner_email: string }>(
      `SELECT slug::text AS slug, owner_email::text AS owner_email FROM tenants WHERE id = $1`,
      [result.tenantId])).rows[0]);
    assert.equal(tenantRow?.slug, 'newco');
    assert.equal(tenantRow?.owner_email, 'owner@newco.example');

    const member = await t.db.withTenant(result.tenantId, async (tx) => (await tx.query<{ role: string }>(
      `SELECT role::text AS role FROM tenant_members WHERE user_id = $1`, [result.userId])).rows[0]);
    assert.equal(member?.role, 'owner', 'the created user must be the tenant\'s owner');

    assert.equal(result.addresses.subscribe, `cust-newco+subscribe@${t.config.platformMailDomain}`);
    assert.equal(result.addresses.catchAll, `cust-newco@${t.config.platformMailDomain}`);
  });

  it('a reserved slug (migration 0060) is refused before any insert or route call', async () => {
    const routesBefore = t.inbound.routes.length;
    for (const reserved of ['subscribe', 'confirm', 'file', 'unsub']) {
      await assert.rejects(
        provisionTenant(t.db, t.inbound, {
          slug: reserved, displayName: 'x', ownerEmail: `${reserved}@x.example`,
          ownerPassword: 'a-strong-password-123', platformMailDomain: t.config.platformMailDomain,
          webhookForwardUrl,
        }),
        InvalidSlugError,
        `${reserved} must be refused as a reserved intent word`);
    }
    assert.equal(t.inbound.routes.length, routesBefore, 'a refused slug must never reach ensureRoute');
    const row = await t.db.withSystem((tx) => tx.query(
      `SELECT 1 FROM tenants WHERE slug = ANY($1::text[])`, [['subscribe', 'confirm', 'file', 'unsub']]));
    assert.equal(row.rowCount, 0, 'nothing was inserted for any reserved slug');
  });

  it('RT2-06: a slug that would capture an existing tenant\'s A13 dash-form address is refused', async () => {
    // `newco` already exists (created above). `newco-subscribe` would resolve, at
    // `resolveAddress`'s top-ranked `bare` tier, ahead of `newco`'s own `dash` reading of
    // `cust-newco-subscribe@` — exactly RT2-06's capture. The registration path must refuse it
    // before any insert or route call; the OTHER half of RT2-06 (the parser still routing
    // `newco`'s dash-form mail correctly even when such a slug gets into the table some other
    // way) is proven by `RT2-06.dash-form-slug-capture.test.ts`, which provisions its own
    // colliding tenant directly on the system pool on purpose — see that file's header, and
    // `assertNoSlugCollision`'s own docstring, for why this check is not a migration.
    const routesBefore = t.inbound.routes.length;
    for (const suffix of ['subscribe', 'confirm', 'file', 'unsub']) {
      await assert.rejects(
        provisionTenant(t.db, t.inbound, {
          slug: `newco-${suffix}`, displayName: 'x', ownerEmail: `newco-${suffix}@x.example`,
          ownerPassword: 'a-strong-password-123', platformMailDomain: t.config.platformMailDomain,
          webhookForwardUrl,
        }),
        InvalidSlugError,
        `newco-${suffix} must be refused — it would capture newco's own dash-form address`);
    }
    assert.equal(t.inbound.routes.length, routesBefore, 'a refused slug must never reach ensureRoute');
    const row = await t.db.withSystem((tx) => tx.query(
      `SELECT 1 FROM tenants WHERE slug LIKE 'newco-%'`));
    assert.equal(row.rowCount, 0, 'nothing was inserted for any colliding slug');
  });

  it('a malformed slug is refused with the migration-0002 shape rule named', async () => {
    await assert.rejects(
      provisionTenant(t.db, t.inbound, {
        slug: 'UP',  // uppercase + too short for `^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$`
        displayName: 'x', ownerEmail: 'up@x.example', ownerPassword: 'a-strong-password-123',
        platformMailDomain: t.config.platformMailDomain, webhookForwardUrl,
      }),
      /migration 0002/);
  });

  it('re-running for the same slug is idempotent: no duplicate tenant, no duplicate route', async () => {
    const routesBefore = t.inbound.routes.length;
    const again = await provisionTenant(t.db, t.inbound, {
      slug: 'newco', displayName: 'New Co Ltd', ownerEmail: 'owner@newco.example',
      ownerPassword: 'a-different-password-456', platformMailDomain: t.config.platformMailDomain,
      webhookForwardUrl,
    });

    assert.equal(again.route, null, 're-provisioning an existing tenant must not call ensureRoute again');
    assert.equal(t.inbound.routes.length, routesBefore, 'the route count must not grow on a re-run');

    const count = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM tenants WHERE slug = 'newco'::citext`)).rows[0]!.n);
    assert.equal(count, '1', 'exactly one tenant row for the slug, before and after the re-run');
  });
});
