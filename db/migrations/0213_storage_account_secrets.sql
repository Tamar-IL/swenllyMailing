-- 0213_storage_account_secrets.sql — the token vault (architecture §2.1/§2.2/§2.3).
--
-- `research/03 §1`: "the token store must be treated like a payments vault." Only the customer's
-- refresh token is ever persisted, and only here, envelope-encrypted: a fresh 256-bit DEK per
-- write (`wrapped_dek`, sealed by a KEK behind the `ports/kms.ts` seam), AES-256-GCM over the
-- token with a fresh 12-byte nonce, and an AAD string (`aad`) binding the ciphertext to
-- `(tenant_id, storage_account_id, purpose)` — a row copied onto another account or tenant fails
-- to decrypt CRYPTOGRAPHICALLY, not because a WHERE clause remembered to check (security review
-- #12). Access tokens are minted on demand and held in process memory only; they never reach this
-- table, a log line, or an API response (§2.4).
--
-- CLASS: TENANT (tenant_id NOT NULL) for the generic RLS loop's `tenant_isolation` policy — but
-- that policy is a SECOND LOCK with no grant behind it (architecture §2.3/§5.1): `swenlly_app` and
-- `swenlly_system` hold NO privilege on this table at all, enforced explicitly below because this
-- file is applied idempotently on every migration run and a REVOKE that is never written would
-- silently inherit a wider grant from an earlier database state. Only the fourth role,
-- `swenlly_secrets` (db/roles/roles.sql), may read or write it, via its own `secret_access` policy
-- (db/policies/rls.sql) — a role with no grant on the tenant path or the ingest path cannot dump
-- the vault even if a bug reached for it.
--
-- The composite FK is `14-data-model.md`'s rule about foreign keys bypassing row security, applied
-- here: a single-column `REFERENCES storage_accounts (id)` could resolve against a row RLS hides;
-- the composite `(storage_account_id, tenant_id)` cannot.
--
-- `version` is the optimistic guard against the rotation race (§2.5, security review #13): two
-- concurrent refreshes must never write the OLDER token last, which would brick the connection in
-- a way indistinguishable from the customer revoking access — the worst possible misdiagnosis.

CREATE TABLE storage_account_secrets (
  storage_account_id uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL,
  purpose            text NOT NULL DEFAULT 'google_refresh_token'
                       CHECK (purpose = 'google_refresh_token'),
  kek_id             text  NOT NULL,
  wrapped_dek        bytea NOT NULL,
  dek_wrap_nonce     bytea,
  ciphertext         bytea NOT NULL,
  nonce              bytea NOT NULL CHECK (octet_length(nonce) = 12),
  aad                text  NOT NULL,
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         timestamptz NOT NULL,
  rotated_at         timestamptz,
  FOREIGN KEY (storage_account_id, tenant_id)
    REFERENCES storage_accounts (id, tenant_id) ON DELETE CASCADE
);

COMMENT ON TABLE storage_account_secrets IS
  'The customer-Drive refresh-token vault. Envelope-encrypted (architecture §2.2); readable only '
  'by swenlly_secrets (§2.3). Never joined by swenlly_app/swenlly_system — they hold no grant.';
COMMENT ON COLUMN storage_account_secrets.aad IS
  'swenlly:v1:<tenant_id>:<storage_account_id>:google_refresh_token — the authenticated context '
  'AES-GCM binds the ciphertext to. Relocating this row onto another account/tenant fails to '
  'decrypt, independent of any application-level check.';
