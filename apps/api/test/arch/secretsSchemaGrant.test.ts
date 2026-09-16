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

  it('the schema ACL names swenlly_secrets explicitly, not merely a default PUBLIC grant', async () => {
    // Defence in depth against the OTHER way this could pass for the wrong reason: a template
    // that never ran the REVOKE ALL FROM PUBLIC step at all would give every role implicit USAGE
    // via the default PUBLIC grant, and the test above would pass even though the documented
    // procedure's own REVOKE would break it. Assert the grant is there BY NAME.
    const acl = await secretsClient.query<{ has_usage: boolean }>(
      `SELECT has_schema_privilege('swenlly_secrets', 'public', 'USAGE') AS has_usage`);
    assert.equal(acl.rows[0]?.has_usage, true,
      'has_schema_privilege reports swenlly_secrets lacks USAGE on schema public');
  });
});
