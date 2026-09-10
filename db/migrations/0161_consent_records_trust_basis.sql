-- 0161_consent_records_trust_basis.sql — fix round 6A, RT3-02 (HIGH, `docs/review/28-red-team-pass3.md`).
--
-- THE DEFECT THIS CLOSES. `domain/inbound/release.ts` forced `auth.dmarc = 'pass'` on an in-memory
-- copy of a released message before handing it to the ordinary subscribe/confirm handlers, which
-- then wrote that forced value straight into `consent_records.request_dmarc` /
-- `confirmation_dmarc`. `consent_records` carried no column recording that an operator override
-- had happened, and `v_consent_proof` — the ONE read path decision B1 mandated for the AC-S3
-- certificate — did not expose one either. A released spoof therefore produced a `confirmed`,
-- `complete: true` certificate reading `request_dmarc: 'pass'`, byte-identical to a genuine
-- DMARC-verified consent, and satisfied AC-S4's send-time consent join exactly like a real one.
-- The sharpest part: `consent_records_confirmed_has_evidence` (migration 0005) is the schema's own
-- guarantee that unverified consent is unrepresentable — release did not violate it, it SATISFIED
-- it, by writing the value the constraint looks for.
--
-- THE FIX (decision (a) from the finding, chosen over forging a fake `auth_verdict` member):
-- `release.ts` no longer overrides `auth.dmarc` at all — the REAL verdict (e.g. `fail`) is what
-- reaches `consent_records`, and `trust_basis` records SEPARATELY why the row exists anyway. The
-- CHECK that "confirmed consent has evidence" now accepts `operator_release` as its own,
-- explicit evidence kind, alongside a real DMARC pass — never by rewriting the DMARC result itself.
--
--   trust_basis            'dmarc_verified' (the ordinary path — every existing row) |
--                           'operator_release' (this consent/confirmation half was admitted by an
--                           operator's individually-audited quarantine release, not by DMARC).
--   released_by_user_id    the releasing user, set together with released_at, never alone —
--                           the same "-at implies -by" discipline `inbound_quarantine` (0110)
--                           already applies to its own released_at/released_by pair.
--   released_at
--
-- `trust_basis` is a PER-ROW fact, not per-request-half: a record whose REQUEST was released but
-- whose later confirmation arrives as an ordinary DMARC-verified reply keeps `operator_release`
-- (the request evidence is still an override — the row is never "half overridden"); a record
-- created normally whose CONFIRMATION is what gets released is upgraded to `operator_release` at
-- that point, for the identical reason — see `domain/consent/records.ts#confirmRecord`.
CREATE TYPE consent_trust_basis AS ENUM ('dmarc_verified', 'operator_release');

ALTER TABLE consent_records
  ADD COLUMN trust_basis         consent_trust_basis NOT NULL DEFAULT 'dmarc_verified',
  ADD COLUMN released_by_user_id uuid REFERENCES users (id),
  ADD COLUMN released_at         timestamptz,
  ADD CONSTRAINT consent_records_operator_release_has_actor CHECK (
    trust_basis <> 'operator_release'
    OR (released_by_user_id IS NOT NULL AND released_at IS NOT NULL)
  );

-- The evidence CHECK, widened: `operator_release` is its own accepted evidence kind. It does NOT
-- relax anything for the ordinary `dmarc_verified` path — `request_dmarc = 'pass'` (and, under
-- double opt-in, `confirmation_dmarc = 'pass'`) is still required whenever trust_basis stayed at
-- its default, exactly as migration 0005 originally enforced.
ALTER TABLE consent_records DROP CONSTRAINT consent_records_confirmed_has_evidence;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_confirmed_has_evidence CHECK (
  state <> 'confirmed' OR (
    confirmed_at IS NOT NULL
    AND (request_dmarc = 'pass' OR trust_basis = 'operator_release')
    AND (
      mode = 'single_opt_in'
      OR (
        confirmation_raw_text IS NOT NULL
        AND (confirmation_dmarc = 'pass' OR trust_basis = 'operator_release')
      )
    )
  )
);

-- ---------------------------------------------------------------------------------------------
-- v_consent_proof (0008, appended 0030) — B1's single read path for the certificate. The
-- certificate must render the release, the actor and the timestamp INSTEAD OF a verified badge
-- for an `operator_release` row — it can only do that if the view carries the new columns.
-- ---------------------------------------------------------------------------------------------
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
         -- appended by 0161 (RT3-02)
         c.trust_basis,
         c.released_by_user_id,
         c.released_at
    FROM subscribers sub
    LEFT JOIN consent_records c
      ON c.tenant_id = sub.tenant_id AND c.subscriber_id = sub.id
     AND c.state = 'confirmed' AND c.revoked_at IS NULL;

COMMENT ON VIEW v_consent_proof IS
  'AC-S3 proof surface. B1: carries the two raw consent-bearing texts so the certificate screen '
  'has a single security_invoker read path instead of joining the view to consent_records. '
  '0161/RT3-02: also carries trust_basis/released_by_user_id/released_at so an operator-released '
  'record renders the override instead of a verified badge.';
