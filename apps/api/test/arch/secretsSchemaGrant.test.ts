/**
 * apps/api/test/arch/secretsSchemaGrant.test.ts — O-1 (`docs/review/35-red-team-drive-pass2.md`,
 * R15-6 `docs/design/13-orchestrator-decisions.md` Round 15).
 *
 * THE DEFECT THIS GUARDS. A cluster built from scratch by the documented procedure
 * (`scripts/db-up.sh`'s `create_db_if_missing`) produced a Drive tier that could not read its own
 * vault: the function's `REVOKE ALL ON SCHEMA public FROM PUBLIC` strips the default PUBLIC
 * schema access every fresh database gets, and the `GRANT USAGE ON SCHEMA public TO ...` line
 * that follows it only re-granted `swenlly_app` and `swenlly_system` — never `swenlly_secrets`,
 * the FOURTH role architecture §2.3 added specifically for the token vault. Every table-level
 * `GRANT` in `db/policies/rls.sql` (`storage_account_secrets`, the identity columns on
 * `storage_accounts`) is correct and useless without it: PostgreSQL checks schema USAGE before it
 * ever consults a table grant. `db/roles/roles.sql` cannot be where this is fixed — it runs
 * against the `postgres` database (`scripts/db-up.sh`), and `GRANT ... ON SCHEMA public` is
 * PER-DATABASE. The fix landed in `scripts/db-up.sh` (and its siblings `scripts/ci-local.sh`,
 * `scripts/restore-drill.sh`, `scripts/perf-seed.ts`'s doc comment) — the only places that already
 * run this REVOKE/GRANT dance against a specific database.
 *
 * WHAT THIS TEST PROVES, on the LIVE template this repository's test lanes actually use: that
 * `swenlly_secrets` can open a connection to it and read `storage_account_secrets` at all. It does
 * NOT re-run `db-up.sh` (forbidden in this environment) or assert anything about the SQL text of
 * the fix — a schema-usage regression here would silently reduce to "every Drive acceptance test
 * fails with `permission denied for schema public`", which is exactly the failure mode O-1 named
 * as easy to miss until someone builds a cluster the documented way.
 *
 * MADE TO FAIL ONCE, BY HAND (CLAUDE.md §3 — recorded in the backend report, not re-run here since
 * reverting a grant on a shared template is destructive): `REVOKE USAGE ON SCHEMA public FROM
 * swenlly_secrets` on `TEMPLATE`, confirmed this test's own query then fails with `permission
 * denied for schema public`, then `GRANT USAGE ON SCHEMA public TO swenlly_secrets` to restore.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url, TEMPLATE } from '../helpers/db.ts';

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

describe('arch: swenlly_secrets holds USAGE on schema public', () => {
  let secretsClient: pg.Client;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    secretsClient = new pg.Client({ connectionString: url('swenlly_secrets', TEMPLATE) });
    await secretsClient.connect();
  });
  after(async () => { await secretsClient?.end().catch(() => {}); });

  it('can SELECT from storage_account_secrets — schema USAGE, not only the table GRANT, is present', async () => {
    // A missing schema USAGE grant fails BEFORE the table grant is even consulted:
    // `permission denied for schema public`, not `permission denied for table
    // storage_account_secrets` — the two are different PostgreSQL privilege checks, and O-1 is
    // specifically about the first one being absent while the second (db/policies/rls.sql's
    // table-level GRANT) was always correct.
    await assert.doesNotReject(
      () => secretsClient.query('SELECT count(*) FROM storage_account_secrets'),
      'swenlly_secrets could not read storage_account_secrets on this template — if this fails '
      + 'with "permission denied for schema public", the template was built without swenlly_secrets '
      + 'in the GRANT USAGE ON SCHEMA public list (scripts/db-up.sh\'s create_db_if_missing, or '
      + 'whichever of its siblings built this database) and O-1 has regressed.',
    );
  });

  it('the template\'s schema ACL carries a NAMED swenlly_secrets entry (the ACL itself, not has_schema_privilege)', async () => {
    // R16-7 / RT7-05(b): `has_schema_privilege` COUNTS PUBLIC's default grant, so it returns true
    // for a database that never ran the REVOKE. The ACL entry is the thing the documented
    // procedure creates, so read that.
    const named = await secretsClient.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_namespace n, aclexplode(n.nspacl) a
        WHERE n.nspname = 'public' AND a.grantee = 'swenlly_secrets'::regrole AND a.privilege_type = 'USAGE'`);
    assert.equal(named.rows[0]?.n, '1', 'no named USAGE entry for swenlly_secrets on the template\'s public schema');
  });
});

/**
 * R16-7 / RT7-05(b): the guard, proven able to FAIL. A throwaway database is built the way
 * `scripts/db-up.sh` builds one -- `REVOKE ALL ON SCHEMA public FROM PUBLIC` FIRST -- so PUBLIC's
 * default grant cannot make the check pass for the wrong reason. Without the named grant both
 * `has_schema_privilege` and a real SELECT as `swenlly_secrets` must say no; with it, both yes.
 */
describe('arch: the swenlly_secrets schema-grant check is not vacuous (PUBLIC revoked, as db-up.sh does)', () => {
  const probe = `swenlly_o1_probe_${process.pid}`;
  let admin: pg.Client; let owner: pg.Client; let secrets: pg.Client;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running');
    admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${probe}"`);
    owner = new pg.Client({ connectionString: url('swenlly_owner', probe) });
    await owner.connect();
    await owner.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    await owner.query('GRANT ALL ON SCHEMA public TO swenlly_owner');
    await owner.query(`GRANT CONNECT ON DATABASE "${probe}" TO swenlly_secrets`);
    await owner.query('CREATE TABLE probe_vault (x int)');
    await owner.query('GRANT SELECT ON probe_vault TO swenlly_secrets');
    secrets = new pg.Client({ connectionString: url('swenlly_secrets', probe) });
    await secrets.connect();
  });
  after(async () => {
    await secrets?.end().catch(() => {});
    await owner?.end().catch(() => {});
    await admin?.query(`DROP DATABASE IF EXISTS "${probe}" WITH (FORCE)`).catch(() => {});
    await admin?.end().catch(() => {});
  });

  it('PUBLIC revoked and NO named grant: has_schema_privilege is false and a real SELECT is denied', async () => {
    const acl = await owner.query<{ has_usage: boolean }>(
      `SELECT has_schema_privilege('swenlly_secrets', 'public', 'USAGE') AS has_usage`);
    assert.equal(acl.rows[0]?.has_usage, false, 'with PUBLIC revoked, only a named grant can give swenlly_secrets USAGE');
    await assert.rejects(() => secrets.query('SELECT count(*) FROM public.probe_vault'), /permission denied for schema public/);
  });

  it('with the named grant: has_schema_privilege, the ACL entry and a real SELECT all agree', async () => {
    await owner.query('GRANT USAGE ON SCHEMA public TO swenlly_secrets');
    const acl = await owner.query<{ has_usage: boolean }>(
      `SELECT has_schema_privilege('swenlly_secrets', 'public', 'USAGE') AS has_usage`);
    assert.equal(acl.rows[0]?.has_usage, true);
    const named = await owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_namespace n, aclexplode(n.nspacl) a
        WHERE n.nspname = 'public' AND a.grantee = 'swenlly_secrets'::regrole AND a.privilege_type = 'USAGE'`);
    assert.equal(named.rows[0]?.n, '1');
    await assert.doesNotReject(() => secrets.query('SELECT count(*) FROM public.probe_vault'));
  });
});

/**
 * R16-7 / QA4-05: the grant block of EVERY script that builds a database is read out of the file
 * and applied to its own throwaway database, then `swenlly_secrets` must be able to read a table.
 * The check above reads one pre-built template, so a regression in `db-up.sh`, `ci-local.sh`,
 * `restore-drill.sh` or `.github/workflows/ci.yml` was invisible to it; here a drift in any of the
 * four turns exactly that file's subtest red (shown by removing `swenlly_secrets` from `ci.yml`).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const BUILDERS = ['scripts/db-up.sh', 'scripts/ci-local.sh', 'scripts/restore-drill.sh', '.github/workflows/ci.yml'];

/** The `... ON SCHEMA public ...` statements of a builder, in file order, exactly as written. */
export function schemaStatements(text: string): string[] {
  return [...text.matchAll(/"((?:REVOKE|GRANT)[^";]*ON SCHEMA public[^";]*);?"/g)].map((m) => m[1]!);
}

describe('arch: every database builder\'s own schema grant block lets swenlly_secrets read', () => {
  for (const rel of BUILDERS) {
    it(rel, async () => {
      const statements = schemaStatements(readFileSync(resolve(repoRoot, rel), 'utf8'));
      assert.ok(statements.some((s) => /^REVOKE ALL ON SCHEMA public FROM PUBLIC/.test(s)),
        `${rel}: no REVOKE ... FROM PUBLIC found -- update this gate if the builder changed shape`);
      assert.ok(statements.some((s) => /^GRANT USAGE/.test(s)), `${rel}: no GRANT USAGE found`);
      const probe = `swenlly_o1_${rel.replace(/\W+/g, '_').slice(-14)}_${process.pid}`.toLowerCase();
      const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE "${probe}"`);
        const owner = new pg.Client({ connectionString: url('swenlly_owner', probe) });
        await owner.connect();
        try {
          for (const stmt of statements) await owner.query(stmt);
          await owner.query(`GRANT CONNECT ON DATABASE "${probe}" TO swenlly_secrets`);
          await owner.query('CREATE TABLE probe_vault (x int)');
          await owner.query('GRANT SELECT ON probe_vault TO swenlly_secrets');
          const secrets = new pg.Client({ connectionString: url('swenlly_secrets', probe) });
          await secrets.connect();
          try {
            await assert.doesNotReject(() => secrets.query('SELECT count(*) FROM public.probe_vault'),
              `a database built with ${rel}'s own grant block cannot be read by swenlly_secrets (O-1)`);
          } finally { await secrets.end().catch(() => {}); }
        } finally { await owner.end().catch(() => {}); }
      } finally {
        await admin.query(`DROP DATABASE IF EXISTS "${probe}" WITH (FORCE)`).catch(() => {});
        await admin.end().catch(() => {});
      }
    });
  }
});
