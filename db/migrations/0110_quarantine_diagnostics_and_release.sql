-- 0110_quarantine_diagnostics_and_release.sql — S-3 (`docs/review/25-critic.md`): the observe-only
-- bring-up diagnostic and the quarantine-release path.
--
-- CONTEXT. While `INBOUND_AUTHRESULTS_VERIFIED=false` (the shipped default), `authGate.ts`'s C-1
-- interlock quarantines EVERY message regardless of what its auth verdict actually says
-- (`authresults_unverified`). That is the correct fail-closed behaviour, but it leaves an operator
-- with no way to tell "the interlock is correctly protecting me from an unverifiable channel" from
-- "MAILGUN_INBOUND_AUTHSERV_ID is typed wrong and 100% of subscribes are silently dying" — both
-- look identical from the dashboard today: everything quarantines, nothing is sent, nobody is
-- paged. This migration adds the columns two features need:
--
--   1. DIAGNOSTIC. `would_have_been` records, for every quarantined message, what `evaluateAuthGate`
--      would have decided had the interlock been on — computed and stored at quarantine time
--      (`pipeline.ts`), never re-derived later from a possibly-purged raw body. `observed_authserv_id`
--      / `configured_authserv_id` let an operator compare what Mailgun (or an attacker) is actually
--      sending against what this deployment trusts, BEFORE flipping the interlock — exactly the gap
--      the critic named ("no way to validate MAILGUN_INBOUND_AUTHSERV_ID against real traffic").
--   2. RELEASE. `released_at`/`released_by` and `dismissed_at`/`dismissed_by` record an operator's
--      disposition of one quarantined message. The CHECK below makes "released AND dismissed" — two
--      contradictory dispositions on one row — unrepresentable, the same discipline the rest of this
--      schema applies to state machines (see `file_requests_unknown_never_granted`, etc).
--
-- `would_have_been` is intentionally NOT a Postgres ENUM: the closed set it draws from
-- (`domain/inbound/diagnostics.ts`'s `WouldHaveBeen`) is application-level classification logic
-- layered on top of `authGate.ts`'s own reasons, not a new database-level state machine, and a
-- CHECK constraint gets the same "closed list" property without a second enum type to keep in sync
-- across two files. The CHECK is deliberately permissive of NULL: a row from before this migration,
-- or an unresolved-tenant DROP (which never reaches `inbound_quarantine` at all), carries no verdict.
--
-- Grants: `swenlly_app` needs UPDATE on `inbound_quarantine` (previously SELECT-only) for the
-- release/dismiss actions, which run inside `withTenant()` — added to `db/policies/rls.sql`
-- (this file's own convention: "EVERY... grant, in one reviewable file"), not here.
ALTER TABLE inbound_quarantine
  ADD COLUMN would_have_been        text,
  ADD COLUMN would_have_detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN observed_authserv_id   text,
  ADD COLUMN configured_authserv_id text,
  ADD COLUMN released_at           timestamptz,
  ADD COLUMN released_by           uuid REFERENCES users (id),
  ADD COLUMN dismissed_at          timestamptz,
  ADD COLUMN dismissed_by          uuid REFERENCES users (id),
  ADD CONSTRAINT inbound_quarantine_would_have_been_closed CHECK (
    would_have_been IS NULL
    OR would_have_been IN ('pass', 'fail', 'absent', 'unparseable', 'injection_suspected')
  ),
  -- A row is released XOR dismissed, never both — the two dispositions are mutually exclusive
  -- outcomes of the same operator review, not independent flags.
  ADD CONSTRAINT inbound_quarantine_release_dismiss_exclusive CHECK (
    released_at IS NULL OR dismissed_at IS NULL
  ),
  -- Both halves of each disposition are set together or not at all — an "-at" with no "-by" is an
  -- unattributed override, which is exactly what CLAUDE.md §3 calls a control worth nothing.
  ADD CONSTRAINT inbound_quarantine_released_has_actor CHECK (
    (released_at IS NULL) = (released_by IS NULL)
  ),
  ADD CONSTRAINT inbound_quarantine_dismissed_has_actor CHECK (
    (dismissed_at IS NULL) = (dismissed_by IS NULL)
  );

-- The operator summary endpoint (item 1) groups by (tenant, would_have_been) over a recent window;
-- the release/dismiss actions filter on (tenant, id) with a NULL check on both dispositions —
-- covered by the table's existing PRIMARY KEY, so only the summary query needs a new index.
CREATE INDEX inbound_quarantine_diagnostic
  ON inbound_quarantine (tenant_id, would_have_been, created_at DESC);
