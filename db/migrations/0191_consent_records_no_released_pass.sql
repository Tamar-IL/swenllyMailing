-- 0191_consent_records_no_released_pass.sql — fix round 7A, RT4-02 (AI red team, pass 4, HIGH,
-- `docs/review/31-red-team-pass4.md`) / Round 12 (binding, `docs/design/13-orchestrator-
-- decisions.md`): a released row could carry `request_dmarc = 'pass'` AND
-- `trust_basis = 'operator_release'` AT THE SAME TIME.
--
-- THE DEFECT THIS CLOSES. RT3-02's fix (migration 0161) was stated three times as a fact about
-- the STORED VERDICT staying "the real one". There is no "real verdict" on a quarantined message:
-- `message.auth.dmarc` is whatever `readAuthResults` concluded, and under the shipped default
-- (`INBOUND_AUTHRESULTS_VERIFIED=false`) the gate quarantines EVERY message regardless of that
-- conclusion — including one whose forged full-shape `authentication-results` field made
-- `auth.dmarc = 'pass'` (`authResults.ts`'s own documented residual). `domain/consent/
-- records.ts#recordRequest` copied that claim straight into `request_dmarc`. With BOTH
-- `request_dmarc = 'pass'` and `trust_basis = 'operator_release'` true on one row,
-- `consent_records_confirmed_has_evidence` stops distinguishing anything: any event that loses or
-- defaults `trust_basis` (a restore predating 0161, a CSV export, a future migration's
-- `DEFAULT 'dmarc_verified'`, a report selecting `request_dmarc` alone) silently converts an
-- audited override into a row byte-identical to genuine DMARC-verified consent.
--
-- THE FIX, in two layers (CLAUDE.md §3: "a trust rule applies at every entrance"). The
-- APPLICATION layer is `records.ts#honestReleasedVerdict`, called from BOTH `recordRequest` (the
-- request leg) and `confirmRecord` (the confirmation leg, symmetric): whichever leg an operator
-- release actually touches, that leg's stored verdict is never `'pass'`. This CHECK is the SCHEMA
-- layer — RT4-02's own regression file asserts both halves, so a writer-only fix does not close
-- it — but it must be scoped correctly, not merely "any `pass` anywhere on an operator_release
-- row": Round 11 (RT3-02) deliberately allows a row whose REQUEST was genuinely DMARC-verified
-- (`request_dmarc = 'pass'`, real evidence) and whose LATER, SEPARATE confirmation reply is what
-- needed an override — `trust_basis` becomes `operator_release` for the row as a whole (the
-- evidentiary chain is no longer end-to-end DMARC-verified, which is exactly why `materialize.ts`
-- excludes it), but the REQUEST half's own honest `pass` is not retroactively a lie and is not
-- rewritten. The CONFIRMATION half is a different story: once a confirmation exists at all
-- (`confirmed_at IS NOT NULL`), THAT half's own verdict must never claim `pass` while
-- `trust_basis = 'operator_release'` — the confirmation is the one the override actually
-- happened on, symmetric with the request-leg case. Before any confirmation exists
-- (`confirmed_at IS NULL`, the `pending` shape RT4-02's own direct-INSERT test constructs), the
-- ONLY leg that could possibly explain `trust_basis = 'operator_release'` is the request, so
-- `request_dmarc = 'pass'` is exactly as dishonest there as `confirmation_dmarc = 'pass'` ever is.
ALTER TABLE consent_records ADD CONSTRAINT consent_records_no_released_pass CHECK (
  NOT (trust_basis = 'operator_release' AND confirmed_at IS NULL AND request_dmarc = 'pass')
  AND NOT (trust_basis = 'operator_release' AND confirmation_dmarc = 'pass')
);
