-- db/roles/roles.sql — the three database roles of architecture §5.
-- Run as the cluster superuser by scripts/db-up.sh. Idempotent: the CREATEs are guarded and the
-- ALTERs re-assert the security-relevant attributes on every run, so a role that was tampered
-- with is repaired rather than silently trusted.
--
--   swenlly_owner   owns the schema; runs migrations. Nothing else uses it.
--   swenlly_app     every request and every job, always inside withTenant(). RLS-bound.
--   swenlly_system  the PRE-TENANT-RESOLUTION stage and the queue. Holds GRANTs only on the
--                   system tables (db/policies/rls.sql). It cannot read subscribers, files,
--                   consent_records, broadcasts… — not by policy, by GRANT.
--
-- NOBYPASSRLS on app and system is the load-bearing attribute: a role with BYPASSRLS would make
-- every policy in db/policies/rls.sql decorative. apps/api/test/arch/rls.test.ts asserts it.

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
END
$$;

-- CREATEDB on the owner is what lets the test harness do
-- `CREATE DATABASE swenlly_test_<n> TEMPLATE swenlly_test_template` without a superuser.
ALTER ROLE swenlly_owner  NOSUPERUSER NOBYPASSRLS NOCREATEROLE CREATEDB;
ALTER ROLE swenlly_app    NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
ALTER ROLE swenlly_system NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;

-- Belt and braces: a statement that forgets SET LOCAL should fail fast, not hang.
ALTER ROLE swenlly_app    SET statement_timeout = '30s';
ALTER ROLE swenlly_system SET statement_timeout = '30s';
