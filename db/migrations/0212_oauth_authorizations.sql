-- 0212_oauth_authorizations.sql — the OAuth `state` table (architecture §1.3).
--
-- CLASS: TENANT (tenant_id NOT NULL). RLS + FORCE + tenant_isolation come from
-- db/policies/rls.sql's generic loop, in the same commit (architecture §8). swenlly_system gets
-- NO grant: starting a connect flow happens inside a signed-in owner's session, never on the
-- pre-tenant-resolution ingest path.
--
-- Only `sha256(state)` is stored (`state_hash`) — the raw 256-bit value lives nowhere but the
-- authorize URL, so a database read alone can never mint a callback (`lib/secrets.ts` rule 2's
-- own reasoning, applied here). `session_key` is `sha256(session id)`, recomputed from the
-- presented cookie on callback and required to match — a `state` leaked from a referrer or a
-- shared screen is worthless in a different browser (security review #1).
--
-- Single-use is enforced by a ROWCOUNT on the consuming UPDATE
-- (`UPDATE ... SET consumed_at=$now WHERE id=$1 AND consumed_at IS NULL`), never a read-then-write
-- — security review #5's replay control. `expires_at` and `consumed_at` are both written from the
-- application's injected Clock (CLAUDE.md §3 "one clock"); there is no SQL `now()` anywhere on
-- this table's write path.

CREATE TABLE oauth_authorizations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id),
  provider     text NOT NULL CHECK (provider = 'google'),
  state_hash   char(64) NOT NULL CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  session_key  char(64) NOT NULL CHECK (session_key ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  outcome      text CHECK (outcome IN ('connected', 'denied', 'scope_refused', 'error'))
);

CREATE UNIQUE INDEX oauth_authorizations_state_hash ON oauth_authorizations (state_hash);
CREATE INDEX oauth_authorizations_expiry ON oauth_authorizations (expires_at) WHERE consumed_at IS NULL;

COMMENT ON TABLE oauth_authorizations IS
  'A single-use, session-bound, 10-minute OAuth `state`. security review #1/#4/#5 — architecture §1.3.';

-- Purged like every other short-lived challenge row (0140's "one clock" shape): `p_now` is the
-- LAST parameter, defaulted to the database''s own clock so an ad-hoc call keeps working, while
-- the scheduled job (`jobs/handlers/purge.ts`) threads the injected Clock through explicitly.
-- Both consumed and never-consumed rows are purged past expiry — the durable record of what
-- happened (connected/denied/scope_refused/error) lives in audit_log, permanently; this table is
-- only ever "is this flow still live", so nothing worth keeping outlives `expires_at`.
CREATE FUNCTION purge_expired_oauth_authorizations(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM oauth_authorizations WHERE expires_at < p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
