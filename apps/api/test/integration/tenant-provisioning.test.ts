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
import pg from 'pg';
import { clusterIsUp, url } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import {
  InvalidSlugError, MailDomainMismatchError, assertMailDomainConsistency, provisionTenant, routePatternFor,
} from '../../src/domain/tenant/provision.ts';

/** The EXACT lock expression `provisionTenant` holds for its whole check-then-insert critical
 *  section (`domain/tenant/provision.ts`) — a global, namespaced advisory lock, released only on
 *  commit/rollback (`pg_advisory_xact_lock`, never the session-scoped `pg_advisory_lock`). */
const PROVISIONING_LOCK_SQL =
  `SELECT pg_advisory_xact_lock(hashtextextended('swenlly.tenant_provisioning', 0))`;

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

  it('nice-to-have 4a: provisionTenant\'s lock genuinely serializes — a second holder blocks ' +
     'until the first commits, then proceeds', async () => {
    // A pure lock-mechanics proof, deterministic (no dependence on how fast two SQL round trips
    // happen to interleave through the pool — the flaw the OTHER 4a test below cannot rule out on
    // its own): two REAL connections, each running the EXACT statement `provisionTenant` holds
    // for its whole check-then-insert critical section. `A` acquires it inside an open
    // transaction; `B`'s SAME acquisition must not resolve while `A` still holds it, and must
    // resolve (fast) the instant `A` commits — proving the lock is (a) the one this fix actually
    // added, (b) genuinely mutually exclusive, and (c) released on commit, not leaked.
    const a = new pg.Client({ connectionString: url('swenlly_system', t.database) });
    const b = new pg.Client({ connectionString: url('swenlly_system', t.database) });
    await a.connect();
    await b.connect();
    try {
      await a.query('BEGIN');
      await a.query(PROVISIONING_LOCK_SQL);

      let bResolved = false;
      const bAttempt = b.query(PROVISIONING_LOCK_SQL).then(() => { bResolved = true; });

      // Give B every chance to resolve if the lock were NOT actually exclusive.
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(bResolved, false, 'B must still be blocked while A holds the lock — it is not exclusive otherwise');

      await a.query('COMMIT'); // releases A's advisory lock (xact-scoped)
      await bAttempt; // must now resolve promptly
      assert.equal(bResolved, true, 'B must acquire the lock the instant A releases it by committing');
    } finally {
      await a.query('ROLLBACK').catch(() => {});
      await b.query('ROLLBACK').catch(() => {});
      await a.end();
      await b.end();
    }
  });

  it('nice-to-have 4a (`docs/review/26-code-review-2.md`): two CONCURRENT provisionings of the ' +
     'SAME new slug are serialized, not racy — both resolve to the SAME tenant, one route', async () => {
    // Before the `pg_advisory_xact_lock` fix: under plain READ COMMITTED, two concurrent calls
    // for a brand-new slug can both pass the `existing.rows[0]` check (neither sees the other's
    // in-flight, uncommitted insert), so both attempt the INSERT — the migration-0002 UNIQUE
    // constraint on `slug` then throws a raw duplicate-key error at whichever call loses the
    // race, instead of the graceful "idempotent, reuses the existing tenant" behavior this
    // function's own docstring promises. The fix serializes the whole check-then-insert critical
    // section behind one advisory lock (`hashtextextended('swenlly.tenant_provisioning', 0)`),
    // held for the transaction's lifetime — so the SECOND caller to acquire it is guaranteed to
    // see the FIRST's fully committed row, and returns the SAME tenant instead of racing it.
    const input = {
      slug: 'raceco', displayName: 'Race Co', ownerEmail: 'owner@raceco.example',
      ownerPassword: 'a-strong-password-123', platformMailDomain: t.config.platformMailDomain,
      webhookForwardUrl,
    };
    const routesBefore = t.inbound.routes.length;

    const [a, b] = await Promise.all([
      provisionTenant(t.db, t.inbound, input),
      provisionTenant(t.db, t.inbound, input),
    ]);

    assert.equal(a.tenantId, b.tenantId, 'both concurrent calls must resolve to the SAME tenant id');
    // Exactly one of the two created it (route !== null); the other found it already there.
    const createdCount = [a.route, b.route].filter((r) => r !== null).length;
    assert.equal(createdCount, 1, 'exactly one of the two concurrent calls must have created the tenant');
    assert.equal(t.inbound.routes.length, routesBefore + 1,
      'exactly one route must be provisioned, never two, however the race resolves');

    const count = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM tenants WHERE slug = 'raceco'::citext`)).rows[0]!.n);
    assert.equal(count, '1', 'exactly one tenant row, never a duplicate-key error or a duplicate row');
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

/**
 * N-6 (critic final pass, `docs/review/29-critic-final.md`) — `create-tenant.ts` will provision
 * a route for the wrong domain and say "done": `provisionTenant` used to build a tenant's whole
 * address space from whatever `platformMailDomain` the CALLING PROCESS's config resolved to, with
 * nothing durable recorded about which domain an earlier tenant in the SAME database was
 * provisioned under. Migration 0170 + `assertMailDomainConsistency` close that: every tenant
 * already in the database that recorded a domain must agree, or provisioning refuses before
 * writing anything at all.
 */
describe('N-6: mail-domain consistency across tenants in one database', () => {
  let t: TestApp;
  const webhookForwardUrl = 'https://app.swenlly.test/hooks/inbound/test-inbound-path-secret';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'provision-domain' });
  });
  after(async () => { await t?.drop(); });

  it('the first tenant in an empty database provisions under any domain, and records it', async () => {
    const result = await provisionTenant(t.db, t.inbound, {
      slug: 'firstco', displayName: 'First Co', ownerEmail: 'owner@firstco.example',
      ownerPassword: 'a-strong-password-123', platformMailDomain: 'mg.firstco.example',
      webhookForwardUrl,
    });
    assert.ok(result.route, 'the first tenant provisions its route normally — nothing to conflict with yet');

    const row = await t.db.withSystem(async (tx) => (await tx.query<{ mail_domain: string | null }>(
      `SELECT mail_domain::text AS mail_domain FROM tenants WHERE id = $1`, [result.tenantId])).rows[0]);
    assert.equal(row?.mail_domain, 'mg.firstco.example', 'the domain actually used is recorded on the row');
  });

  it('FIX CONTRACT: a second tenant under a DIFFERENT domain is refused before any write', async () => {
    const routesBefore = t.inbound.routes.length;
    await assert.rejects(
      provisionTenant(t.db, t.inbound, {
        slug: 'wrongdomainco', displayName: 'Wrong Domain Co', ownerEmail: 'owner@wrongdomain.example',
        ownerPassword: 'a-strong-password-123', platformMailDomain: 'mg.someone-elses-shell.example',
        webhookForwardUrl,
      }),
      (err: unknown) => {
        assert.ok(err instanceof MailDomainMismatchError);
        assert.match(err.message, /mg\.someone-elses-shell\.example/);
        assert.match(err.message, /mg\.firstco\.example/, 'names the EXISTING domain, not just the wrong one');
        return true;
      });

    assert.equal(t.inbound.routes.length, routesBefore, 'refused before ensureRoute was ever called');
    const row = await t.db.withSystem((tx) => tx.query(
      `SELECT 1 FROM tenants WHERE slug = 'wrongdomainco'::citext`));
    assert.equal(row.rowCount, 0, 'refused before any row was inserted — nothing to clean up');
  });

  it('the SAME domain as the existing tenant provisions normally', async () => {
    const result = await provisionTenant(t.db, t.inbound, {
      slug: 'secondco', displayName: 'Second Co', ownerEmail: 'owner@secondco.example',
      ownerPassword: 'a-strong-password-123', platformMailDomain: 'mg.firstco.example',
      webhookForwardUrl,
    });
    assert.ok(result.route, 'agreeing with the existing domain provisions normally');
  });

  it('a legacy tenant with NO recorded domain (NULL, pre-migration) is treated as unknown, never as a mismatch', async () => {
    // A FRESH database, containing ONLY a legacy NULL row — the earlier tests' `firstco`/
    // `secondco` (a real, non-null `mg.firstco.example`) would otherwise be genuine OTHER
    // evidence in this same check, defeating the point of this specific case.
    const legacy = await createTestApp({ label: 'provision-domain-legacy' });
    try {
      // Simulate a tenant provisioned before migration 0170 existed — NULL, not a stand-in value.
      await legacy.db.withSystem((tx) => tx.query(
        `INSERT INTO tenants (slug, display_name, owner_email, mail_domain)
         VALUES ('legacyco', 'Legacy Co', 'owner@legacy.example', NULL)`));

      // Must not throw for ANY domain — a NULL row carries no evidence either way.
      await legacy.db.withSystem((tx) => assertMailDomainConsistency(tx, 'mg.firstco.example'));
      await legacy.db.withSystem((tx) => assertMailDomainConsistency(tx, 'mg.some-other-domain.example'));
    } finally {
      await legacy.drop();
    }
  });
});
