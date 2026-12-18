-- db/roles/roles.sql — the FIVE database roles of architecture §5 (amended by
-- `docs/design/17-drive-connection-architecture.md` §2.3 from three to four).
-- Run as the cluster superuser by scripts/db-up.sh. Idempotent: the CREATEs are guarded and the
-- ALTERs re-assert the security-relevant attributes on every run, so a role that was tampered
-- with is repaired rather than silently trusted.
--
--   swenlly_owner   owns the schema; runs migrations. Nothing else uses it.
--   swenlly_app     every request and every job, always inside withTenant(). RLS-bound.
--   swenlly_system  the PRE-TENANT-RESOLUTION stage and the queue. Holds GRANTs only on the
--                   system tables (db/policies/rls.sql). It cannot read subscribers, files,
--                   consent_records, broadcasts… — not by policy, by GRANT.
--   swenlly_secrets the token VAULT only (`storage_account_secrets`, plus identity-column reads
--                   on `storage_accounts` — db/policies/rls.sql). Neither `swenlly_app` nor
--                   `swenlly_system` holds any grant on the vault at all: the blast radius of a
--                   bug on the tenant path or the pre-auth ingest path does not include a
--                   customer's Google refresh token. `db/pool.ts`'s `withSecrets` is its only
--                   caller — a plain read/write on a global table, not a tenant transaction.
--
-- NOBYPASSRLS on app, system and secrets is the load-bearing attribute: a role with BYPASSRLS
-- would make every policy in db/policies/rls.sql decorative. apps/api/test/arch/rls.test.ts
-- asserts it for all four.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'swenlly_owner') THEN
    CREATE ROLE swenlly_owner LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'swenlly_app') THEN
    CREATE ROLE swenlly_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'swenlly_system') THEN
    CREATE ROLE swenlly_system LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'swenlly_secrets') THEN
    CREATE ROLE swenlly_secrets LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'swenlly_assistant') THEN
    CREATE ROLE swenlly_assistant LOGIN;
  END IF;
END
$$;

-- CREATEDB on the owner is what lets the test harness do
-- `CREATE DATABASE swenlly_test_<n> TEMPLATE swenlly_test_template` without a superuser.
ALTER ROLE swenlly_owner   NOSUPERUSER NOBYPASSRLS NOCREATEROLE CREATEDB;
ALTER ROLE swenlly_app     NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
ALTER ROLE swenlly_system  NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
ALTER ROLE swenlly_secrets NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
-- FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.4): the assistant principal. It can read no address column and write
-- no owner-commit table (db/policies/rls.sql, the swenlly_assistant block). NOINHERIT-by-membership: it is a member of
-- no role, and a test asserts that, because an inherited role would import privileges silently.
ALTER ROLE swenlly_assistant NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;

-- Code review M1's `pg_signal_backend` grant (test-harness teardown needs to terminate another
-- role's backend before `DROP DATABASE ... WITH (FORCE)`) used to live HERE, applied to every
-- database this file ever touches — including a restored PRODUCTION database, per
-- `docs/30-runbook.md`'s own restore procedure, which runs this file unconditionally. Should-fix
-- 1 (`docs/review/26-code-review-2.md`): `pg_signal_backend` lets its holder terminate ANY
-- non-superuser backend in the WHOLE CLUSTER, not just this database's own connections — a
-- capability with no production runtime use (this file's own header: "swenlly_owner ... runs
-- migrations. Nothing else uses it") has no business being permanent on a cluster that might ever
-- be shared with another tenant/app (e.g. a managed multi-database RDS instance). MOVED to
-- `db/roles/test-roles.sql` — applied by the test harness / CI / `db-up.sh --with-test-roles`,
-- never by the production restore runbook. See that file for the grant itself and the full
-- reasoning.

-- Belt and braces: a statement that forgets SET LOCAL should fail fast, not hang.
ALTER ROLE swenlly_app     SET statement_timeout = '30s';
ALTER ROLE swenlly_system  SET statement_timeout = '30s';
ALTER ROLE swenlly_secrets SET statement_timeout = '30s';
-- The loop runs many short transactions; a stuck assistant statement must never hold a connection for long (§6.11 rule 1).
ALTER ROLE swenlly_assistant SET statement_timeout = '5s';
