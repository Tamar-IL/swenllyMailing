-- 0311_consent_records_owner_attestation.sql — FT-2 Phase 1a, decision M10
-- (docs/design/20-ft2-architecture.md §2.7.2): `owner_attestation` is an ADDITION to the consent
-- evidence model, never a relaxation of it.
--
-- Today `consent_records_confirmed_has_evidence` (0161) requires the REQUEST leg to be a DMARC pass
-- (or an operator release). An imported person has no inbound request, so an attestation row has
-- `request_dmarc = 'absent'`. The change is exactly ONE new disjunct for the request leg, and a new
-- CHECK that then pins the attestation row's whole shape in EVERY state: always double opt-in, never
-- a request message, never an operator release, provenance present, and CONFIRMED ONLY by the
-- person's own DMARC-verified "כן" from their own address. `materialize.ts`'s SENDABLE predicate and
-- trigger 0192 are untouched, so AC-S4's proof is untouched: a `pending` row is never sendable.
CREATE TYPE consent_request_kind AS ENUM ('inbound_email', 'owner_attestation');

ALTER TABLE consent_records
  ADD COLUMN request_kind        consent_request_kind NOT NULL DEFAULT 'inbound_email',
  ADD COLUMN import_batch_id     uuid,
  ADD COLUMN attested_by_user_id uuid REFERENCES users (id),
  ADD COLUMN consent_basis       import_consent_basis,
  ADD COLUMN attestation_version integer,
  ADD CONSTRAINT consent_records_import_batch_fkey
    FOREIGN KEY (tenant_id, import_batch_id) REFERENCES import_batches (tenant_id, id);

CREATE INDEX consent_records_by_import_batch ON consent_records (tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

-- (a) the existing evidence CHECK gains exactly ONE new disjunct, for the request leg only.
ALTER TABLE consent_records DROP CONSTRAINT consent_records_confirmed_has_evidence;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_confirmed_has_evidence CHECK (
  state <> 'confirmed' OR (
    confirmed_at IS NOT NULL
    AND (request_dmarc = 'pass' OR trust_basis = 'operator_release' OR request_kind = 'owner_attestation')
    AND (mode = 'single_opt_in'
         OR (confirmation_raw_text IS NOT NULL
             AND (confirmation_dmarc = 'pass' OR trust_basis = 'operator_release')))));

-- (b) the attestation row's whole shape, in every state. Each clause is a pinned test (M10).
ALTER TABLE consent_records ADD CONSTRAINT consent_records_owner_attestation_shape CHECK (
  request_kind <> 'owner_attestation' OR (
        mode = 'double_opt_in'                                          -- P1: never single opt-in
    AND request_inbound_message_id IS NULL                              -- P2: there was no inbound request
    AND request_dmarc = 'absent'                                        -- P3: and we never claim one
    AND trust_basis = 'dmarc_verified'                                  -- P4: never confirmable by an operator release
    AND import_batch_id IS NOT NULL AND attested_by_user_id IS NOT NULL
    AND consent_basis IS NOT NULL AND attestation_version IS NOT NULL   -- P5: provenance
    AND (state <> 'confirmed' OR (                                      -- P6: confirmed ONLY by the person's own verified "כן"
          confirmation_dmarc = 'pass'
      AND confirmation_raw_text IS NOT NULL
      AND confirmation_inbound_message_id IS NOT NULL
      AND confirmation_from_address = email))));

-- v_consent_proof appends request_kind / consent_basis / import_batch_id (CREATE OR REPLACE VIEW
-- may only APPEND columns). The certificate renders the request leg as the owner's statement, never
-- as a verified request.
CREATE OR REPLACE VIEW v_consent_proof WITH (security_invoker = true) AS
  SELECT sub.tenant_id,
         sub.id AS subscriber_id,
         sub.email,
         sub.status,
         sub.is_test,
         c.mode,
         c.state AS consent_state,
         c.requested_at,
         c.request_from_address,
         c.request_dmarc,
         c.confirmed_at,
         c.confirmation_dmarc,
         c.retain_until,
         c.id AS consent_record_id,
         c.request_raw_text,
         c.confirmation_from_address,
         c.confirmation_raw_text,
         c.trust_basis,
         c.released_by_user_id,
         c.released_at,
         -- appended by 0311 (M10)
         c.request_kind,
         c.consent_basis,
         c.import_batch_id
    FROM subscribers sub
    LEFT JOIN LATERAL (
      SELECT cr.*
        FROM consent_records cr
       WHERE cr.tenant_id = sub.tenant_id AND cr.subscriber_id = sub.id
         AND cr.revoked_at IS NULL
       ORDER BY (cr.state = 'confirmed') DESC, cr.created_at DESC
       LIMIT 1
    ) c ON true;
