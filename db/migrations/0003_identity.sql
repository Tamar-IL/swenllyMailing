-- 0003_identity.sql — dashboard auth (architecture §7.1).
-- users / sessions / password_reset_codes carry NO tenant_id: they are resolved BEFORE a tenant
-- is known, on systemPool. The tenant link is tenant_members, which is tenant-scoped and RLS'd.

CREATE TYPE user_status AS ENUM ('active', 'disabled');
CREATE TYPE tenant_role AS ENUM ('owner', 'member');

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              citext NOT NULL UNIQUE,
  password_hash      text NOT NULL,               -- argon2id, §7.1
  display_name       text NOT NULL,
  status             user_status NOT NULL DEFAULT 'active',
  failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until       timestamptz,
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One users row <-> one tenant for the MVP, but the join table exists from day one so seats are
-- an additive change, not a migration of the session model (§7.1).
CREATE TABLE tenant_members (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       tenant_role NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX tenant_members_by_user ON tenant_members (user_id);

CREATE TABLE sessions (
  -- SHA-256 of the 128-bit cookie value. The raw session id is never stored (§7.1).
  id                  char(64) PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,        -- sliding, 14 days
  absolute_expires_at timestamptz NOT NULL,        -- hard cap, 90 days
  ip                  inet,
  user_agent          text,
  revoked_at          timestamptz,
  CHECK (expires_at <= absolute_expires_at)
);
CREATE INDEX sessions_by_user ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry  ON sessions (expires_at);

-- A9: password reset is an 8-digit CODE, never a link — the buyer may be behind the same filter
-- as their audience, and a reset link on an unwhitelisted domain simply does not load.
CREATE TABLE password_reset_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash  char(64) NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts   integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_codes_live ON password_reset_codes (user_id, expires_at)
  WHERE used_at IS NULL;
