-- 0251_storage_accounts_transition_guard.sql -- R18-2 / R18-4 (RT8-01, RT8-04, RT8-05; held H2).
--
-- THE TRANSITION RULES ARE A DATABASE FACT, NOT AN APPLICATION CONVENTION. Before this, "retired
-- and revoked are terminal" and "a full Drive is cleared only by evidence of free space" were
-- enforced by `WHERE status IN (...)` clauses in one repository file, and a grep test over the
-- source. A writer that grep could not see (a SECURITY DEFINER function, a `.sh`, an upsert) was
-- not bound by either. A BEFORE UPDATE trigger binds every writer, whatever it is written in.
--
-- LEGAL (OLD.status -> NEW.status), derived from the repository's own source-state predicates
-- (`db/repositories/storageAccounts.ts`) and architecture §2.5; an UPDATE that leaves status
-- unchanged is not a transition and is always allowed:
--
--   active    -> degraded | revoked | retired | suspended
--   degraded  -> active   | revoked | retired | suspended
--   suspended -> active   | retired | revoked
--   revoked   -> retired
--   retired   -> (nothing)       TERMINAL: a reconnect INSERTs a new row
--
-- STICKY QUOTA CODE (R18-2). While `last_error_code = 'storage_quota_exceeded'`, that value may
-- change (to another code OR to NULL) only inside a transaction that declared, through the
-- transaction-local setting `swenlly.quota_clear`, which of the three entitled paths it is:
--   'probe'    the quota probe saw free space (`markAccountQuotaVerified`)
--   'write'    bytes were written into the Drive successfully (`markAccountWriteSucceeded`)
--   'operator' the audited manual clearer (`scripts/tenant-settings.ts --clear-drive-degradation`)
-- Every other writer (`markAccountDegraded`, `markAccountRevoked`, `markAccountVerified`, anything
-- written later) is refused. The setting is advisory for a hostile superuser, who can do anything;
-- its job is to make an UNINTENDED writer fail loudly, in tests and in production.
--
-- `last_error_detail`: the code a sticky writer would have stored, kept so nothing is lost.
ALTER TABLE storage_accounts ADD COLUMN last_error_detail text;

COMMENT ON COLUMN storage_accounts.last_error_detail IS
  'R18-2: the most recent error code that did NOT replace a sticky storage_quota_exceeded last_error_code.';

CREATE FUNCTION storage_accounts_guard_transition() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  legal boolean;
  clearer text := coalesce(current_setting('swenlly.quota_clear', true), '');
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    legal := CASE OLD.status::text
      WHEN 'active'    THEN NEW.status::text IN ('degraded', 'revoked', 'retired', 'suspended')
      WHEN 'degraded'  THEN NEW.status::text IN ('active', 'revoked', 'retired', 'suspended')
      WHEN 'suspended' THEN NEW.status::text IN ('active', 'retired', 'revoked')
      WHEN 'revoked'   THEN NEW.status::text IN ('retired')
      ELSE false
    END;
    IF NOT legal THEN
      RAISE EXCEPTION 'storage_accounts: illegal status transition % -> %', OLD.status, NEW.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  IF OLD.last_error_code = 'storage_quota_exceeded'
     AND NEW.last_error_code IS DISTINCT FROM OLD.last_error_code
     AND clearer NOT IN ('probe', 'write', 'operator') THEN
    RAISE EXCEPTION 'storage_accounts: storage_quota_exceeded is cleared only by the quota probe, a byte write or the operator'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER storage_accounts_guard_transition
  BEFORE UPDATE ON storage_accounts
  FOR EACH ROW EXECUTE FUNCTION storage_accounts_guard_transition();
