-- 0346_setup_milestones.sql — FT-2 Phase 5, doc 21 section 13.2 row F7 (docs/design/20-ft2-architecture.md section 14).
--
-- Two facts per tenant for the founder's 30-day review, as typed columns (no free text, no recipient data, no PII):
--   1. the setup mode the owner actually used in their FIRST session, and
--   2. the setup mode they were in when the four-step setup was FIRST OBSERVED complete.
-- Setup progress is derived (0330), so "first" and "first complete" are detected when the owner's own setup routes read or
-- change the state, and written once. Both writes are insert-once / set-once; later mode switches never touch them.
-- ONE CLOCK: the timestamps have no default; the application writes them from the injected clock.
-- The assistant role gets nothing (INV-AI-2); only the owner's session writes (swenlly_app, RLS-forced).
CREATE TYPE setup_first_session_source AS ENUM ('setup_read', 'mode_set');

CREATE TABLE setup_milestones (
  tenant_id                    uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  first_session_mode           setup_mode NOT NULL,
  first_session_source         setup_first_session_source NOT NULL,
  first_session_at             timestamptz NOT NULL,
  completed_mode               setup_mode,
  completed_at                 timestamptz,
  -- true when the very first observation already found the setup complete (a tenant that finished before this shipped):
  -- exclude these rows when comparing how the modes perform.
  completed_when_first_seen    boolean,
  CONSTRAINT setup_milestones_completed_together CHECK (
    (completed_mode IS NULL AND completed_at IS NULL AND completed_when_first_seen IS NULL)
    OR (completed_mode IS NOT NULL AND completed_at IS NOT NULL AND completed_when_first_seen IS NOT NULL))
);
