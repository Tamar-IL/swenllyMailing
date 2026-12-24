-- 0402_consent_records_web_form.sql: a web form as the REQUEST leg of a consent record.
--
-- Anybody can fill in a form for anybody, so this leg proves nothing on its own. It is an ADDITION to the evidence model
-- in the way 0311 was (the owner's statement for an import): one new disjunct for the request leg, and a CHECK that pins
-- the row's shape in every state. Confirmed ONLY by the person's own DMARC-verified answer from that very address; never
-- single opt-in, never by an operator's release.
ALTER TABLE consent_records
  ADD COLUMN signup_form_id      uuid,
  ADD COLUMN signup_form_version integer,
  ADD CONSTRAINT consent_records_signup_form_fkey
    FOREIGN KEY (tenant_id, signup_form_id, signup_form_version) REFERENCES signup_form_versions (tenant_id, form_id, version);

ALTER TABLE consent_records DROP CONSTRAINT consent_records_confirmed_has_evidence;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_confirmed_has_evidence CHECK (
  state <> 'confirmed' OR (
    confirmed_at IS NOT NULL
    AND (request_dmarc = 'pass' OR trust_basis = 'operator_release' OR request_kind IN ('owner_attestation', 'web_form'))
    AND (mode = 'single_opt_in'
         OR (confirmation_raw_text IS NOT NULL
             AND (confirmation_dmarc = 'pass' OR trust_basis = 'operator_release')))));

ALTER TABLE consent_records ADD CONSTRAINT consent_records_web_form_shape CHECK (
  (request_kind = 'web_form') = (signup_form_id IS NOT NULL AND signup_form_version IS NOT NULL)
  AND (request_kind <> 'web_form' OR (
        mode = 'double_opt_in'
    AND request_inbound_message_id IS NULL
    AND request_dmarc = 'absent'
    AND trust_basis = 'dmarc_verified'
    AND (state <> 'confirmed' OR (
          confirmation_dmarc IS NOT NULL AND confirmation_dmarc = 'pass'
      AND confirmation_raw_text IS NOT NULL
      AND confirmation_inbound_message_id IS NOT NULL
      AND confirmation_from_address IS NOT NULL AND confirmation_from_address = email)))));
