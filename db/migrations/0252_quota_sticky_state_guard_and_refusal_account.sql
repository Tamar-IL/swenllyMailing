-- 0252_quota_sticky_state_guard_and_refusal_account.sql -- R19-4 (RT9-04) and R19-1 (RT9-01).
-- Never edits 0251: the function is replaced here.
--
-- R19-4. 0251 guards the LABEL (`last_error_code = 'storage_quota_exceeded'`), but what makes a full
-- Drive unusable is the STATUS: the resolver selects `status = 'active'` and never reads the code. A
-- writer moving `degraded -> active` (or `degraded -> suspended -> active`) left the sticky code in
-- place and produced `active` + `storage_quota_exceeded`: a full Drive handed to uploads, and the
-- trigger silent. The trigger now also refuses any transition OUT of `degraded` while the OLD code is
-- `storage_quota_exceeded`, unless `swenlly.quota_clear` names one of the three clearing paths
-- ('probe' | 'write' | 'operator'). `degraded -> revoked | retired` stays allowed without the
-- setting: those states never hand the Drive to uploads (a disconnect or a dead grant must always be
-- able to land).
--
-- WHAT THIS IS NOT. `swenlly.quota_clear` is a transaction-local setting any session can set: it is a
-- CORRECTNESS INTERLOCK that the three clearing paths set on purpose and an unintended writer does
-- not, so a bug fails loudly. It is NOT a privilege boundary (a caller who can run SQL as
-- `swenlly_app` can set it; red-team held H8). The privilege boundary is the narrowed column grant.
--
-- R19-1. The refusal tripwire counts distinct refused requesters PER ACCOUNT. `file_requests` did not
-- say which account refused (the tenant's customer account and the central account can both refuse),
-- so the engine stamps it next to `recipient_refused_at`, from the same write.
ALTER TABLE file_requests
  ADD COLUMN recipient_refused_account_id uuid;

COMMENT ON COLUMN file_requests.recipient_refused_account_id IS
  'R19-1: the storage account whose share call refused this requester (set with recipient_refused_at). Counted per account for the repeated-refusal signal.';

CREATE INDEX file_requests_refused_by_account
  ON file_requests (recipient_refused_account_id, recipient_refused_at)
  WHERE recipient_refused_at IS NOT NULL;

CREATE OR REPLACE FUNCTION storage_accounts_guard_transition() RETURNS trigger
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

    -- R19-4: a full Drive leaves `degraded` (for a state that can serve uploads) only on evidence.
    IF OLD.status::text = 'degraded'
       AND OLD.last_error_code = 'storage_quota_exceeded'
       AND NEW.status::text NOT IN ('revoked', 'retired')
       AND clearer NOT IN ('probe', 'write', 'operator') THEN
      RAISE EXCEPTION 'storage_accounts: a degraded storage_quota_exceeded account leaves degraded only via the quota probe, a byte write or the operator'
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
