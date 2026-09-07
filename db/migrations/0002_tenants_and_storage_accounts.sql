-- 0002_tenants_and_storage_accounts.sql
-- ADV4 (decision record): storage_accounts exists in the FIRST migrations, before a single file
-- row can be written, so surviving a Google/Zoho account suspension is "insert a row and
-- re-provision" rather than a schema migration. A provider object id is never a durable identity.

CREATE TYPE tenant_status            AS ENUM ('active', 'suspended', 'closed');
CREATE TYPE consent_mode             AS ENUM ('double_opt_in', 'single_opt_in');
CREATE TYPE unknown_requester_policy AS ENUM ('confirm', 'allow');

CREATE TABLE tenants (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the <tenantSlug> in cust-<tenantSlug>+file-<token>@ (architecture §11). Constrained here so
  -- an address grammar can never be broken by a row the dashboard accepted.
  slug                        citext NOT NULL UNIQUE
                                CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
  display_name                text   NOT NULL CHECK (btrim(display_name) <> ''),
  owner_email                 citext NOT NULL,
  status                      tenant_status NOT NULL DEFAULT 'active',

  -- AC-S6: consent mode is per-tenant, recorded, and shown in the dashboard.
  -- D8: it may not be flipped to the weaker mode self-serve (trigger below).
  consent_mode                consent_mode NOT NULL DEFAULT 'double_opt_in',
  -- A3: default `confirm` — an unknown requester must confirm before a file is shared.
  unknown_requester_policy    unknown_requester_policy NOT NULL DEFAULT 'confirm',

  -- ADV3 per-tenant lane kill switches. The global switches live in config; either can disable.
  lane_public_link_enabled    boolean NOT NULL DEFAULT true,
  lane_private_share_enabled  boolean NOT NULL DEFAULT true,
  lane_attachment_enabled     boolean NOT NULL DEFAULT true,

  -- A12: own-domain sending is a seam only. The column exists; onboarding is not built.
  sending_domain              text,

  -- Per-tenant overrides of the §7.2 config defaults. NULL = "use the config default", which is
  -- why they are nullable rather than defaulted: a default here would silently pin the value.
  attachment_max_bytes        bigint  CHECK (attachment_max_bytes > 0),
  share_soft_threshold        integer CHECK (share_soft_threshold > 0),
  share_pace_per_minute       integer CHECK (share_pace_per_minute > 0),
  pending_subscriber_ttl_days integer CHECK (pending_subscriber_ttl_days BETWEEN 1 AND 90),
  raw_inbound_ttl_days        integer CHECK (raw_inbound_ttl_days BETWEEN 1 AND 90),
  consent_retention_years     integer CHECK (consent_retention_years BETWEEN 1 AND 30),
  daily_send_budget           integer CHECK (daily_send_budget > 0),

  settings                    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER tenants_set_updated_at BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- D8: single opt-in is legally load-bearing at ₪1,000/message, so it is support-assisted.
-- swenlly_app (every dashboard request) cannot weaken it; swenlly_owner (support/migration) can.
CREATE OR REPLACE FUNCTION tenants_guard_consent_mode() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.consent_mode IS DISTINCT FROM OLD.consent_mode AND current_user = 'swenlly_app' THEN
    RAISE EXCEPTION 'consent_mode is support-assisted (decision D8): % may not change it',
      current_user USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_guard_consent_mode BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_guard_consent_mode();

-- ---------------------------------------------------------------------------------------------
-- storage_accounts — platform-level, deliberately NOT tenant-scoped: the MVP model is one central
-- Google account and one central Zoho account shared by every tenant (locked decision).
-- ---------------------------------------------------------------------------------------------
CREATE TYPE storage_provider       AS ENUM ('gdrive', 'zoho_workdrive', 's3', 'fs');
CREATE TYPE storage_account_kind   AS ENUM ('private_share', 'public_link', 'blob');
CREATE TYPE storage_account_status AS ENUM ('active', 'degraded', 'suspended', 'retired');

CREATE TABLE storage_accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider       storage_provider NOT NULL,
  kind           storage_account_kind NOT NULL,
  display_name   text NOT NULL,
  -- The NAME of a secret in the host's secret manager (e.g. 'GOOGLE_OAUTH_REFRESH_TOKEN'),
  -- never the secret itself. §7.3: nothing credential-shaped is stored in Postgres in the MVP.
  credential_ref text NOT NULL,
  root_folder_id text,
  status         storage_account_status NOT NULL DEFAULT 'active',
  quota_bytes    bigint CHECK (quota_bytes > 0),
  used_bytes     bigint NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, credential_ref)
);

CREATE INDEX storage_accounts_usable ON storage_accounts (provider, kind) WHERE status = 'active';

CREATE TRIGGER storage_accounts_set_updated_at BEFORE UPDATE ON storage_accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE storage_accounts IS
  'ADV4: central provider accounts as data. files.id is durable identity; '
  '(storage_account_id, external_id) is only a resolvable location beneath it.';
