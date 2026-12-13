-- 0030_consent_proof_raw_text.sql — decision record B1.
--
-- `v_consent_proof` (0008) exposed the metadata of a consent record but not the two RAW TEXTS
-- that AC-S3 actually names ("request timestamp + raw request text, confirmation timestamp +
-- raw confirmation text"). The consequence was a split read path: the proof SCREEN would have
-- read the view for half its fields and `consent_records` for the other half, and the half that
-- matters legally would have been the half nobody had a view for. B1 rules that the view carries
-- them, so the certificate has ONE read path and `security_invoker = true` still applies to it.
--
-- CREATE OR REPLACE (rather than DROP + CREATE) keeps the existing GRANT and appends the new
-- columns after the existing ones — PostgreSQL permits added trailing columns and nothing else,
-- which is exactly the shape of this change. `security_invoker` must be restated: a replace
-- rebuilds the view's options, and losing it would turn the view into a tunnel through every RLS
-- policy (data model §3 trap 2). apps/api/test/arch/rls.test.ts fails the build if it is missing.
--
-- Four columns, and why each is here rather than fetched separately:
--   consent_record_id       the certificate prints it as `מזהה פנימי` (UX §2.3), with a copy button
--   request_raw_text        AC-S3, verbatim, quoted in the certificate
--   confirmation_from_address  B2: the confirmation must come from the subscriber's OWN address,
--                              so the address that sent it is part of the proof, not a detail
--   confirmation_raw_text   AC-S3, verbatim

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
         -- appended by 0030 (B1)
         c.id AS consent_record_id,
         c.request_raw_text,
         c.confirmation_from_address,
         c.confirmation_raw_text
    FROM subscribers sub
    LEFT JOIN consent_records c
      ON c.tenant_id = sub.tenant_id AND c.subscriber_id = sub.id
     AND c.state = 'confirmed' AND c.revoked_at IS NULL;

COMMENT ON VIEW v_consent_proof IS
  'AC-S3 proof surface. B1: carries the two raw consent-bearing texts so the certificate screen '
  'has a single security_invoker read path instead of joining the view to consent_records.';
