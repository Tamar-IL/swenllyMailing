-- 0240_oauth_authorizations_already_connected_outcome.sql — RT6-03 / R15-3
-- (`docs/review/35-red-team-drive-pass2.md`, `docs/design/13-orchestrator-decisions.md` Round 15).
--
-- THE DEFECT THIS CLOSES. Architecture §1.6's own decision table: a customer connecting a Google
-- account already connected to ANOTHER tenant must be REFUSED, with its own Hebrew copy and a
-- "support-assisted override" story. The mechanism existed
-- (`storage_accounts_one_tenant_per_google_account`, migration 0211) but nothing in
-- `domain/integrations/driveConnect.ts#handleCallback` ever caught the `23505` it raises — the
-- violation propagated as an unhandled exception (a 500), not a refusal, and no audit row recorded
-- that the control fired.
--
-- `oauth_authorizations.outcome` (migration 0212) is a CLOSED enum precisely so a future refusal
-- kind cannot be silently spelled as an existing one that means something else ("denied" already
-- means "the OWNER declined at Google's consent screen" — a materially different, and
-- Hebrew-copy-different, event from "this Google account already backs someone else's tenant").
-- Widened the same way migration 0161 widened `consent_records_confirmed_has_evidence`: DROP +
-- ADD the named CHECK, never a bare column-default rename.
ALTER TABLE oauth_authorizations DROP CONSTRAINT oauth_authorizations_outcome_check;
ALTER TABLE oauth_authorizations ADD CONSTRAINT oauth_authorizations_outcome_check
  CHECK (outcome IN ('connected', 'denied', 'scope_refused', 'already_connected', 'error'));
