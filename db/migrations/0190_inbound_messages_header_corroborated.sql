-- 0190_inbound_messages_header_corroborated.sql — fix round 7A, RT4-03 (AI red team, pass 4, HIGH,
-- `docs/review/31-red-team-pass4.md`) / Round 12 (binding, `docs/design/13-orchestrator-
-- decisions.md`): the N-2 alarm was hard-wired ON — a value nobody wrote.
--
-- THE DEFECT THIS CLOSES. `readAuthResults` (`adapters/mailgun/authResults.ts`) computes
-- `headerCorroborated: true` correctly, at parse time, for the RFC 8601-normal shape (a trusted
-- FIELD and an agreeing same-id HEADER, both present). `insertInboundMessage` (`db/repositories/
-- inbound.ts`) persisted `spf, dkim, dmarc, dmarc_from_domain, auth_source, auth_raw,
-- auth_ambiguous` from that same `AuthResults` value — and never `headerCorroborated`.
-- `loadInbound` therefore rebuilt an `AuthResults` with that key simply absent, and `pipeline.ts`
-- stage ② — which runs ASYNCHRONOUSLY, off the RELOADED row, never off the original parse — handed
-- that object to `diagnoseQuarantine`, whose `auth.headerCorroborated ?? false` collapsed to
-- `false` unconditionally. Migration 0160's `observed_authserv_header_corroborated` column was
-- therefore `false` for EVERY message ever quarantined, in every deployment: a value produced,
-- never wired to where the database could read it back — CLAUDE.md §3's "implemented is not
-- wired", extended to values.
--
-- CONSEQUENCE, undone by this migration. `docs/30-runbook.md` §2 step 4 makes the flag load-
-- bearing three times: (d) `headerCorroborated: false` is "an EXPLICIT ALARM"; (f) the interlock
-- may be flipped only once (d) shows one CORROBORATED provider id; (g) if (d) shows
-- `headerCorroborated: false`, do NOT flip the interlock. An operator who followed the runbook
-- honestly could never flip the interlock — the one control standing between C-1/RT-01 and
-- production was decorative, because it could never observe itself PASS (CLAUDE.md §3's mirror
-- rule: a gate never observed to pass is exactly as untested as one never observed to fail).
--
-- THE FIX. `inbound_messages` gains its own `auth_header_corroborated` column, written by
-- `insertInboundMessage` from `msg.auth.headerCorroborated ?? false` at INSERT time (the only
-- place the real parsed value still exists) and read back by `loadInbound` into the `AuthResults`
-- object handed to stage ②'s `diagnoseQuarantine` — the value now makes the SAME round trip every
-- other auth field already made. `NOT NULL DEFAULT false` matches `AuthResults.headerCorroborated`
-- being optional and false-by-default everywhere else in the codebase; a historical row (there are
-- none reachable in a fresh install, but the column must still be representable for a restore)
-- reads as "not corroborated", the fail-closed direction for an alarm.
ALTER TABLE inbound_messages
  ADD COLUMN auth_header_corroborated boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN inbound_messages.auth_header_corroborated IS
  'RT4-03: readAuthResults()''s headerCorroborated, persisted so it survives the reload stage 2 '
  'of the pipeline (pipeline.ts) performs before diagnoseQuarantine ever sees it. Before this '
  'column existed the value was computed and then dropped on every write path, so '
  'inbound_quarantine.observed_authserv_header_corroborated (migration 0160) was false for every '
  'quarantined message ever — see this migration''s header.';
