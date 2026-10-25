-- 0001_extensions.sql — extensions and the shared helper functions every later migration uses.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email addresses, compared correctly

-- ---------------------------------------------------------------------------------------------
-- app_current_tenant() — the single definition of "who am I" used by every RLS policy.
--
-- current_setting(..., true) returns NULL when app.tenant_id was never set, so the policy
-- comparison is NULL, so the row is invisible and the INSERT is rejected. Forgetting
-- SET LOCAL app.tenant_id is a zero-row result, never a cross-tenant one (architecture §5).
--
-- Owned by swenlly_owner; swenlly_app cannot CREATE OR REPLACE it (no CREATE on schema public).
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

COMMENT ON FUNCTION app_current_tenant() IS
  'Tenant of the current transaction, from SET LOCAL app.tenant_id. NULL when unset => no rows.';

-- Maintains updated_at without the application having to remember.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- Append-only enforcement for audit_log. FORCE ROW LEVEL SECURITY stops cross-tenant reads;
-- this stops history being rewritten, including by the schema owner.
CREATE OR REPLACE FUNCTION forbid_update_delete() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only (% is not permitted)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;
