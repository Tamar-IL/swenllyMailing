-- 0409_api_invites.sql — which invitations a program sent, and whether the account's program may send more.
-- release: compatible
-- (A column that is false for whatever the release before writes, and a table it does not know.)
ALTER TABLE import_batches ADD COLUMN via_api boolean NOT NULL DEFAULT false;
-- "How were the invitations of the last month received" is asked before every new one.
CREATE INDEX import_batches_via_api ON import_batches (tenant_id, committed_at) WHERE via_api;

-- One row an account, made the first time something has to be remembered. No person's details.
CREATE TABLE api_invites (
  tenant_id     uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  paused_at     timestamptz,
  paused_reason text CHECK (paused_reason IN ('few_answers', 'declines', 'bounces', 'complaints')),
  -- The owner switched it on again: what came before is not held against it a second time.
  health_since  timestamptz,
  CONSTRAINT api_invites_pause_has_reason CHECK ((paused_at IS NULL) = (paused_reason IS NULL))
);
