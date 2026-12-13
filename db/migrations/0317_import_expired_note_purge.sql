-- 0317_import_expired_note_purge.sql — FT-2 Phase 1a: an import that was held (`ready`) but never
-- committed is purged on schedule, and with it the owner's free-text consent note and the mapping
-- (recipient-adjacent data that has no reason to outlive the rows). The attestation freeze (0310)
-- must therefore let `consent_note` go to NULL, and ONLY when the batch becomes `expired`. Every
-- other attestation field stays frozen; a committed batch's note is evidence and is never touched.
CREATE OR REPLACE FUNCTION import_batches_freeze_attestation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.owner_ready_at IS NOT NULL AND (
       NEW.owner_ready_at       IS DISTINCT FROM OLD.owner_ready_at
    OR NEW.ready_by_user_id     IS DISTINCT FROM OLD.ready_by_user_id
    OR NEW.consent_basis        IS DISTINCT FROM OLD.consent_basis
    OR (NEW.consent_note        IS DISTINCT FROM OLD.consent_note
        AND NOT (NEW.status = 'expired' AND OLD.status = 'ready' AND NEW.consent_note IS NULL))
    OR NEW.attestation_version  IS DISTINCT FROM OLD.attestation_version
    OR NEW.attestation_text     IS DISTINCT FROM OLD.attestation_text
    OR NEW.source               IS DISTINCT FROM OLD.source) THEN
    RAISE EXCEPTION 'the attestation of import batch % is frozen once saved', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE import_batches DROP CONSTRAINT import_batches_other_basis_has_note;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_other_basis_has_note CHECK (
  consent_basis IS DISTINCT FROM 'other' OR consent_note IS NOT NULL OR status = 'expired');
