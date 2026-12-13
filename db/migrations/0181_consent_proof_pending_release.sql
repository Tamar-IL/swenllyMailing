-- 0181_consent_proof_pending_release.sql — QA2-01 (second QA gate, `docs/review/30-qa-2.md` §2,
-- Medium): the AC-S3 certificate goes blind to an operator release for as long as a double-opt-in
-- subscriber stays PENDING.
--
-- ROOT CAUSE. `v_consent_proof` (migration 0161) still joins `consent_records` with
-- `AND c.state = 'confirmed'` — a condition dating to migration 0008/0030, written years before
-- `trust_basis` (0161) gave the REQUEST half of a record its own override marker, independent of
-- whether it has been CONFIRMED yet. A record that is released but not yet confirmed is not "no
-- record at all" — it exists, carries `trust_basis = 'operator_release'`, `released_by_user_id`
-- and `released_at` — the view simply never surfaced it. `readConsentProof`
-- (`domain/dashboard/subscribers.ts`) needed NO code change once the view is fixed: it already
-- reads `trust_basis`/`released_by_user_id`/`released_at`/`consent_state` straight off whatever
-- row the view hands it, and already computes `complete` from `consent_state === 'confirmed'` —
-- which correctly stays `false` for a pending-but-released row without any special-casing.
--
-- THE FIX. Replace the flat `LEFT JOIN ... AND state = 'confirmed'` with a `LEFT JOIN LATERAL`
-- that picks ONE row per subscriber, preferring the live confirmed one (the
-- `consent_records_one_live` unique index already guarantees at most one such row exists) and
-- falling back to the most recently created NON-REVOKED row otherwise (in practice, the single
-- live `pending` row an operator just released, or an ordinary pending request awaiting a "כן").
-- A flat `LEFT JOIN ... AND revoked_at IS NULL` alone would risk fanning a subscriber out across
-- more than one `consent_records` row (there is no uniqueness constraint on `pending` rows — a
-- subscriber can accumulate more than one over time, e.g. an expired-then-repeated request), which
-- would silently multiply `v_consent_proof`'s rows-per-subscriber; the LATERAL + `LIMIT 1` keeps
-- the view's existing "one row per subscriber" contract every reader of it (including
-- `AC-S3.consent-proof.test.ts`'s "another tenant cannot see it" case and
-- `isolation.test.ts`) already assumes.
--
-- Revoked rows are still excluded, exactly as before this fix (`revoked_at IS NULL`) — an
-- unsubscribed subscriber's certificate going back to showing nothing is UNCHANGED, pre-existing
-- behaviour and out of QA2-01's scope; only the "released, still pending, not yet revoked" gap
-- closes here.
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
         c.released_at
    FROM subscribers sub
    LEFT JOIN LATERAL (
      SELECT cr.*
        FROM consent_records cr
       WHERE cr.tenant_id = sub.tenant_id AND cr.subscriber_id = sub.id
         AND cr.revoked_at IS NULL
       ORDER BY (cr.state = 'confirmed') DESC, cr.created_at DESC
       LIMIT 1
    ) c ON true;

COMMENT ON VIEW v_consent_proof IS
  'AC-S3 proof surface. B1: carries the two raw consent-bearing texts so the certificate screen '
  'has a single security_invoker read path instead of joining the view to consent_records. '
  '0161/RT3-02: also carries trust_basis/released_by_user_id/released_at so an operator-released '
  'record renders the override instead of a verified badge. 0181/QA2-01: the join is a LATERAL '
  'pick of the live confirmed row, or else the most recent non-revoked row (a pending, possibly '
  'released, request) — never gated on state=confirmed alone, so a released-but-pending record is '
  'visible too, and never more than one row per subscriber.';
