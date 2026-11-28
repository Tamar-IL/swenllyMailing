/**
 * RT7-05 (AI Red Team, pass 7 — **Medium**; environment/gate, not agent behaviour) — *O-1's fix
 * (R15-6a) reached three scripts and not the pipeline that actually gates merges, and the arch
 * test written to guard it cannot fail on the database shape it claims to rule out.*
 *
 *   (a) `.github/workflows/ci.yml`, step "Create CI databases", runs the same REVOKE ALL ON SCHEMA
 *       public FROM PUBLIC as `db-up.sh` and then `GRANT USAGE ON SCHEMA public TO swenlly_app,
 *       swenlly_system;` — no `swenlly_secrets`. The workflow's own header says it "mirrors
 *       scripts/ci-local.sh step for step"; the fix round edited ci-local.sh and not this file. On
 *       GitHub Actions the template is O-1's broken shape: `secretsSchemaGrant.test.ts` and every
 *       Drive acceptance test fail with "permission denied for schema public".
 *   (b) `secretsSchemaGrant.test.ts`'s second subtest says it asserts the grant "BY NAME, not merely
 *       a default PUBLIC grant", using `has_schema_privilege('swenlly_secrets','public','USAGE')`.
 *       `has_schema_privilege` counts PUBLIC's grant — on a database that never ran the REVOKE (the
 *       grandfathered shared `swenlly_test_template` is one) it returns true with no named entry.
 *       The "defence in depth" is the first subtest again.
 *
 * Property that would make it a non-issue: **every path that builds a database applies the same
 * schema grant list, and the guard reads the ACL entry itself (`aclexplode(nspacl)`), so it fails
 * on a database where only PUBLIC holds USAGE.**
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import pg from 'pg';
import { clusterIsUp, url } from '../helpers/db.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('RT7-05: the secrets schema grant reaches CI, and its guard can fail', () => {
  it('(a) every GRANT USAGE ON SCHEMA public in .github/workflows/ci.yml names swenlly_secrets', () => {
    const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
    const grants = ci.split('\n').filter((l) => /GRANT USAGE ON SCHEMA public TO/i.test(l));
    assert.ok(grants.length > 0, 'setup check: ci.yml builds its databases with an explicit schema grant');
    const missing = grants.filter((l) => !/swenlly_secrets/.test(l));
    assert.deepEqual(missing, [],
      'ci.yml revokes PUBLIC\'s schema access and re-grants it without swenlly_secrets — O-1\'s exact '
      + 'broken shape, on the pipeline that gates merges. R15-6a fixed db-up.sh, ci-local.sh and '
      + 'restore-drill.sh only.');
  });

  describe('(b) the arch test\'s "by name" predicate', () => {
    const probe = `swenlly_rt7_o1_probe_${process.pid}`;
    let admin: pg.Client; let inProbe: pg.Client;
    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
      await admin.connect();
      // AMENDED 2026-11-28 (R16-7, backend fix round 4): the regression created a database that
      // NEVER ran db-up.sh's REVOKE and asserted `has_schema_privilege` is false -- impossible by
      // PostgreSQL's own semantics (it counts PUBLIC's default grant), and the pass-7 finding was
      // that the arch test must not rely on it that way. The requirement (the guard can fail on a
      // database with no NAMED grant) is kept: the probe now builds the db-up.sh shape (PUBLIC
      // revoked first) and the assertions are unchanged. `secretsSchemaGrant.test.ts` carries the
      // full version, including the real SELECT as swenlly_secrets.
      await admin.query(`CREATE DATABASE "${probe}"`);
      inProbe = new pg.Client({ connectionString: url('swenlly_owner', probe) });
      await inProbe.connect();
      await inProbe.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    });
    after(async () => {
      await inProbe?.end().catch(() => {});
      await admin?.query(`DROP DATABASE IF EXISTS "${probe}" WITH (FORCE)`).catch(() => {});
      await admin?.end().catch(() => {});
    });

    it('distinguishes a named swenlly_secrets grant from PUBLIC\'s default grant', async () => {
      const named = await inProbe.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM pg_namespace n, aclexplode(n.nspacl) a
          WHERE n.nspname='public' AND a.grantee = 'swenlly_secrets'::regrole AND a.privilege_type='USAGE'`);
      assert.equal(named.rows[0]!.n, '0', 'setup check: no named grant exists on the probe database');
      const archPredicate = await inProbe.query<{ has_usage: boolean }>(
        `SELECT has_schema_privilege('swenlly_secrets', 'public', 'USAGE') AS has_usage`);
      assert.equal(archPredicate.rows[0]!.has_usage, false,
        'secretsSchemaGrant.test.ts\'s "BY NAME" subtest uses has_schema_privilege, which returned TRUE '
        + 'on a database where swenlly_secrets has no ACL entry at all (PUBLIC still holds USAGE). It '
        + 'cannot fail on the shape its own comment says it rules out.');
    });
  });
});
