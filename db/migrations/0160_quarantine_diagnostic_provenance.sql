-- 0160_quarantine_diagnostic_provenance.sql — fix round 6A, RT3-01 (HIGH, `docs/review/28-red-team-pass3.md`)
-- + critic N-2 (`docs/review/29-critic-final.md`).
--
-- THE DEFECT THIS CLOSES. `observed_authserv_id` (migration 0110) was filled from `AuthResults.raw`
-- with no record of WHERE that text came from. For a message whose only `Authentication-Results`
-- evidence was one the adapter REJECTED (a foreign authserv-id, or an outright forgery),
-- `authResults.ts` sets `raw` to the sender's own rejected header text, verbatim — so the bring-up
-- diagnostic (`GET /api/inbound/diagnostics`) filed an unauthenticated stranger's own claim under
-- the same heading as a genuine provider stamp, with no count, no source, no sender-domain
-- distribution to distinguish the two. RT3-01 demonstrated the full chain to an auth-gate bypass.
--
-- THE FIX. Every quarantined message now records WHICH CHANNEL its observed authserv-id (if any)
-- came from, alongside the existing string:
--
--   observed_authserv_id_source — 'provider_field' | 'provider_header' | 'sender_claimed'.
--     'provider_field'/'provider_header' mean `readAuthResults` matched this id against our
--     configured one on a TRUSTED channel (`auth.source` was 'field'/'header') — this is the ONLY
--     shape corroborated by a checkable claim of origin. 'sender_claimed' means the id was read
--     back out of text the adapter REJECTED (a foreign or unmatched claim, never trusted for
--     anything) — this is exactly the attacker-writable case RT3-01 exploited, and it is now
--     stored as what it is rather than left indistinguishable from the trusted channels.
--   observed_authserv_header_corroborated — true only when a `provider_field` reading was ALSO
--     accompanied by an agreeing `Authentication-Results` HEADER (RFC 8601's normal shape). N-2:
--     a `provider_field` pass with this false for EVERY message in a window is consistent with
--     100% forgery of the one channel this codebase can still be fooled by (a field carrying our
--     own, PUBLIC, documented authserv-id) — the diagnostic now shows that as an explicit alarm
--     line instead of silently recommending the id as "safe to flip".
--
-- `domain/dashboard/inbound.ts`'s `summarizeQuarantineDiagnostics` groups by
-- (observed_authserv_id, source) and reports provider-sourced ids and sender-claimed ids as two
-- SEPARATE, explicitly labelled buckets — never one list an operator could mistake for a
-- recommendation. See that file and `docs/30-runbook.md` §2 step 4 (rewritten in this same round).
ALTER TABLE inbound_quarantine
  ADD COLUMN observed_authserv_id_source text,
  ADD COLUMN observed_authserv_header_corroborated boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT inbound_quarantine_authserv_id_source_closed CHECK (
    observed_authserv_id_source IS NULL
    OR observed_authserv_id_source IN ('provider_field', 'provider_header', 'sender_claimed')
  ),
  -- A row with no observed id has no source and no corroboration claim either — both null/false
  -- together, never a source with no id or a corroboration flag with no source.
  ADD CONSTRAINT inbound_quarantine_authserv_source_needs_id CHECK (
    observed_authserv_id IS NOT NULL OR observed_authserv_id_source IS NULL
  );

-- The diagnostic summary groups by (tenant, observed_authserv_id, source); the existing
-- `inbound_quarantine_diagnostic` index (0110) covers (tenant, would_have_been, created_at) and is
-- not useful for this grouping, so a dedicated index is added rather than widened.
CREATE INDEX inbound_quarantine_authserv_provenance
  ON inbound_quarantine (tenant_id, observed_authserv_id, observed_authserv_id_source)
  WHERE observed_authserv_id IS NOT NULL;
