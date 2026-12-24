-- 0380_team_and_active_business.sql — invited people, and one person in several businesses.

-- The business this session is working in. Held on the server and checked against `tenant_members` on every request
-- (domain/auth/identity.ts); the browser never names it. NULL only on a session older than this migration, which is
-- pinned on its next request. A deleted business ends the session rather than moving it to another one.
ALTER TABLE sessions ADD COLUMN active_tenant_id uuid REFERENCES tenants (id) ON DELETE CASCADE;
CREATE INDEX sessions_by_active_tenant ON sessions (active_tenant_id) WHERE revoked_at IS NULL;

-- One row per invitation. Only the code's hash is kept, and the tenant-bound role cannot read even that (rls.sql).
-- A resend mints a new code on the same row, so the older mail stops working.
CREATE TABLE team_invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email         citext NOT NULL,
  role          tenant_role NOT NULL,
  code_hash     char(64) NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  invited_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL,
  last_sent_at  timestamptz NOT NULL,
  send_count    integer NOT NULL DEFAULT 1 CHECK (send_count > 0),
  expires_at    timestamptz NOT NULL,
  accepted_at   timestamptz,
  accepted_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  cancelled_at  timestamptz,
  CHECK (accepted_at IS NULL OR cancelled_at IS NULL)
);
-- One open invitation per address in a business; the lookup by address for the person who holds the code.
CREATE UNIQUE INDEX team_invites_open ON team_invites (tenant_id, email) WHERE accepted_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX team_invites_by_email ON team_invites (email) WHERE accepted_at IS NULL AND cancelled_at IS NULL;
