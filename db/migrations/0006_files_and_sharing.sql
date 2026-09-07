-- 0006_files_and_sharing.sql — files, request tokens, the trust gate, and the Sharing Engine's
-- share_map (architecture §4). AC-F1, AC-F2, AC-F3, AC-F5, AC-F6, AC-F7, A3, A5, ADV3, ADV4.

CREATE TYPE file_status         AS ENUM ('active', 'deleted');
CREATE TYPE token_state         AS ENUM ('active', 'revoked');
CREATE TYPE file_token_purpose  AS ENUM ('button_b', 'broadcast', 'manual');
CREATE TYPE link_state          AS ENUM ('active', 'revoked');
CREATE TYPE copy_state          AS ENUM ('provisioning', 'active', 'retired', 'failed');
CREATE TYPE copy_intent_state   AS ENUM ('provisioning', 'done', 'failed');
CREATE TYPE copy_intent_reason  AS ENUM ('first_copy', 'quota', 'account_migration', 'manual');
CREATE TYPE requester_trust     AS ENUM ('allowlist', 'subscriber', 'confirmed', 'policy_allow', 'unknown');
CREATE TYPE file_request_state  AS ENUM ('pending_confirmation', 'granted', 'denied', 'dropped');
CREATE TYPE delivery_lane       AS ENUM ('public_link', 'private_share', 'attachment');

-- ---------------------------------------------------------------------------------------------
-- files — files.id IS the durable identity (ADV4). There is deliberately NO zoho_public_url and
-- no drive_file_id column: a provider URL/id is a resolvable location, never the contract (ADV3).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (btrim(name) <> ''),
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  content_type text,
  sha256       char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  blob_key     text NOT NULL,          -- our canonical bytes (ports/blob-store), the system of record
  status       file_status NOT NULL DEFAULT 'active',
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  UNIQUE (tenant_id, id),
  CONSTRAINT files_deleted_has_timestamp CHECK (status <> 'deleted' OR deleted_at IS NOT NULL)
);
CREATE INDEX files_by_tenant ON files (tenant_id, created_at DESC) WHERE status = 'active';
CREATE TRIGGER files_set_updated_at BEFORE UPDATE ON files
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- file_request_tokens — the opaque token in cust-<slug>+file-<token>@ (AC-F1).
-- It is a table rather than a files column so a leaked token can be revoked and reminted without
-- changing the file's identity or breaking any share already granted (A3's residual hole).
-- Globally unique, because it is unguessable secret material, not a per-tenant name.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE file_request_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  file_id    uuid NOT NULL,
  token      text NOT NULL UNIQUE CHECK (token ~ '^[a-z2-7]{26}$'),  -- 128-bit, base32 lowercase
  purpose    file_token_purpose NOT NULL DEFAULT 'button_b',
  state      token_state NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES files (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT file_request_tokens_revoked_has_timestamp
    CHECK (state <> 'revoked' OR revoked_at IS NOT NULL)
);
CREATE INDEX file_request_tokens_live ON file_request_tokens (tenant_id, file_id)
  WHERE state = 'active';

-- ---------------------------------------------------------------------------------------------
-- requester_allowlist — A3's "allowlist or confirm".
-- ---------------------------------------------------------------------------------------------
CREATE TABLE requester_allowlist (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email      citext NOT NULL,
  note       text,
  created_by uuid REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);

-- ---------------------------------------------------------------------------------------------
-- file_requests — one row per inbound file request; the record AC-F7 reports from and the state
-- of A3's confirm loop.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE file_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  file_id            uuid NOT NULL,
  token_id           uuid NOT NULL,
  requester_email    citext NOT NULL,
  inbound_message_id uuid,
  -- AC-I2/AC-F3 fail-closed, in the schema: a file request that was not DMARC-verified cannot be
  -- recorded at all, so it cannot be acted on. A quarantined message never reaches this table.
  dmarc_result       auth_verdict NOT NULL CHECK (dmarc_result = 'pass'),
  trust_basis        requester_trust NOT NULL,
  state              file_request_state NOT NULL DEFAULT 'pending_confirmation',
  confirm_token      text UNIQUE CHECK (confirm_token ~ '^[a-z2-7]{26}$'),
  lane_id            delivery_lane,
  denial_reason      text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  resolved_at        timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id)  REFERENCES files (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, token_id) REFERENCES file_request_tokens (tenant_id, id) ON DELETE CASCADE,
  -- A3 in the schema: an UNKNOWN requester can never be in the granted state. Granting requires
  -- the trust basis to have been upgraded first (allowlist / subscriber / confirmed / policy_allow),
  -- so a forwarded or leaked +file- token cannot silently deliver the file.
  CONSTRAINT file_requests_unknown_never_granted
    CHECK (state <> 'granted' OR trust_basis <> 'unknown'),
  CONSTRAINT file_requests_granted_has_lane
    CHECK (state <> 'granted' OR (lane_id IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX file_requests_by_file ON file_requests (tenant_id, file_id, created_at DESC);
CREATE INDEX file_requests_pending ON file_requests (tenant_id, requester_email)
  WHERE state = 'pending_confirmation';

-- ---------------------------------------------------------------------------------------------
-- public_links — the filtered-internet lane (Zoho-class). One active link per file.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public_links (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  file_id            uuid NOT NULL,
  storage_account_id uuid NOT NULL REFERENCES storage_accounts (id),
  external_id        text NOT NULL,          -- provider object id: a location, not an identity
  link_id            text,
  url                text,
  state              link_state NOT NULL DEFAULT 'active',
  created_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES files (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX public_links_one_active ON public_links (file_id) WHERE state = 'active';

-- ---------------------------------------------------------------------------------------------
-- file_copies — THE share_map (PRD §8). The source of truth for "which Drive object is live and
-- how many shares it carries". The Drive folder is never enumerated to answer a question.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE file_copies (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  file_id            uuid NOT NULL,
  storage_account_id uuid NOT NULL REFERENCES storage_accounts (id),
  provider           storage_provider NOT NULL DEFAULT 'gdrive',
  external_id        text,                   -- NULL while provisioning
  state              copy_state NOT NULL DEFAULT 'provisioning',
  share_count        integer NOT NULL DEFAULT 0 CHECK (share_count >= 0),
  soft_threshold     integer CHECK (soft_threshold > 0),  -- headroom snapshot; NULL = use config
  failure_reason     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  activated_at       timestamptz,
  last_share_at      timestamptz,
  retired_at         timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES files (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT file_copies_active_has_external_id CHECK (state <> 'active' OR external_id IS NOT NULL),
  CONSTRAINT file_copies_retired_has_timestamp  CHECK (state <> 'retired' OR retired_at IS NOT NULL)
);

-- AC-F6, invariant #2 of architecture §4.2: the database physically refuses a second active copy,
-- even if the code is wrong. file_id is already tenant-scoped, so this IS per (tenant, file).
CREATE UNIQUE INDEX file_copies_one_active ON file_copies (file_id) WHERE state = 'active';
-- A provider object may back exactly one copy row (ADV4: no two identities for one location).
CREATE UNIQUE INDEX file_copies_external ON file_copies (storage_account_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX file_copies_by_file ON file_copies (tenant_id, file_id, created_at DESC);

-- ---------------------------------------------------------------------------------------------
-- file_shares — one grant per (copy, recipient). AC-F3 and the idempotent reply of AC-F5.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE file_shares (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL,
  file_id                uuid NOT NULL,
  copy_id                uuid NOT NULL,
  file_request_id        uuid,
  recipient_email        citext NOT NULL,
  provider_permission_id text,
  open_url               text,
  granted_at             timestamptz NOT NULL DEFAULT now(),
  revoked_at             timestamptz,          -- A5: retire never sets this. Only an explicit revoke does.
  FOREIGN KEY (tenant_id, file_id)         REFERENCES files (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, copy_id)         REFERENCES file_copies (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_request_id) REFERENCES file_requests (tenant_id, id) ON DELETE SET NULL
);
-- Invariant #3 of §4.2: a repeated request from the same address is a no-op grant.
CREATE UNIQUE INDEX file_shares_once ON file_shares (copy_id, recipient_email);
-- AC-F7 "who has received this file", answered from one index.
CREATE INDEX file_shares_by_file ON file_shares (tenant_id, file_id, granted_at DESC);
CREATE INDEX file_shares_by_recipient ON file_shares (tenant_id, recipient_email);

-- ---------------------------------------------------------------------------------------------
-- copy_intents — invariant #1 of §4.2 and the AC-F6 idempotency key. A retried provisioning job
-- FINDS its intent and reuses the copy it already made; it never spawns a second one.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE copy_intents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  file_id      uuid NOT NULL,
  from_copy_id uuid,                          -- NULL for the very first copy of a file
  reason       copy_intent_reason NOT NULL,
  state        copy_intent_state NOT NULL DEFAULT 'provisioning',
  new_copy_id  uuid,
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, file_id)      REFERENCES files (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_copy_id) REFERENCES file_copies (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, new_copy_id)  REFERENCES file_copies (tenant_id, id) ON DELETE SET NULL,
  CONSTRAINT copy_intents_done_has_copy CHECK (state <> 'done' OR new_copy_id IS NOT NULL)
);
-- NULLS NOT DISTINCT (PG15+) is what makes the key cover the first-copy case too: without it two
-- concurrent first-provisions would both insert a (file, NULL, 'first_copy') row.
CREATE UNIQUE INDEX copy_intents_key ON copy_intents (file_id, from_copy_id, reason)
  NULLS NOT DISTINCT;
CREATE TRIGGER copy_intents_set_updated_at BEFORE UPDATE ON copy_intents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
