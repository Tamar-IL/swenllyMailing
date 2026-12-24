-- 0405_api_keys.sql — keys another program uses to reach one account, and the record that makes a repeated write harmless.
--
-- The key itself is never stored: `secret_hash` is the SHA-256 of 256 random bits, so there is nothing to guess and nothing
-- to leak from a backup. `public_id` is the part before the dot; it finds the row and proves nothing.
CREATE TABLE api_keys (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  public_id          text NOT NULL UNIQUE CHECK (public_id ~ '^[a-z2-7]{16}$'),
  secret_hash        text NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  scopes             text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['read','subscribers','drafts']),
  created_at         timestamptz NOT NULL,
  expires_at         timestamptz CHECK (expires_at > created_at),
  last_used_at       timestamptz,
  revoked_at         timestamptz,
  revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX api_keys_by_tenant ON api_keys (tenant_id, created_at DESC, id DESC);

-- One row per (key, Idempotency-Key). It is written in the transaction of the write it describes, so the answer exists if and
-- only if the write does. The stored answer can hold a person's address: it is kept for a day and purged.
CREATE TABLE api_idempotency (
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  api_key_id   uuid NOT NULL,
  idem_key     text NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 100),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status       integer NOT NULL DEFAULT 0,
  response     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, api_key_id, idem_key),
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES api_keys (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX api_idempotency_age ON api_idempotency (tenant_id, created_at);
