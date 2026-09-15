-- 0211_storage_accounts_customer_drive_columns.sql — second half of the split begun in 0210
-- (that file's own header explains why this cannot be the same transaction).
--
-- `storage_accounts` gains a `tenant_id`: NULL for the existing platform-shared rows (the MVP's
-- one central Google/Zoho account), NOT NULL for a customer's own connected Drive. The two CHECK
-- constraints below make the pairing bidirectional — 'customer_drive' <=> tenant_id IS NOT NULL —
-- so the enum value and the ownership column can never drift apart, and `db/policies/rls.sql`'s
-- new tenant_isolation policy on this table (its `USING (tenant_id IS NULL OR ...)` arm) can trust
-- the invariant rather than re-deriving it.
--
-- Column choices, `docs/design/17-drive-connection-architecture.md` §2.1:
--   external_account_id  Google `sub` — a STABLE identity that survives the owner changing their
--                         Google account's email; `account_email` is display-only and MUST NOT be
--                         used to re-identify a returning connection.
--   granted_scopes        the FULL list Google actually granted, recorded even on a superset grant
--                         (§1.6) so an anomaly is provable from the row, not just from a log line.
--   last_verified_at / last_error_code / last_error_at
--                         the diagnostics surface (§5.3): a typed error code from lib/errors.ts,
--                         never a raw provider body — the same discipline every adapter already
--                         keeps for everything that reaches an audit `detail` or an API response.

ALTER TABLE storage_accounts
  ADD COLUMN tenant_id           uuid REFERENCES tenants (id) ON DELETE RESTRICT,
  ADD COLUMN external_account_id text,
  ADD COLUMN account_email       citext,
  ADD COLUMN granted_scopes      text[],
  ADD COLUMN connected_at        timestamptz,
  ADD COLUMN connected_by        uuid REFERENCES users (id),
  ADD COLUMN disconnected_at     timestamptz,
  ADD COLUMN last_verified_at    timestamptz,
  ADD COLUMN last_error_code     text,
  ADD COLUMN last_error_at       timestamptz,
  ADD CONSTRAINT storage_accounts_customer_has_tenant
    CHECK (kind <> 'customer_drive' OR tenant_id IS NOT NULL),
  ADD CONSTRAINT storage_accounts_tenant_only_customer
    CHECK (tenant_id IS NULL OR kind = 'customer_drive'),
  -- The composite FK target for storage_account_secrets (0213) — a single-column FK would let a
  -- ciphertext row resolve against a `storage_accounts` row RLS hides (`14-data-model.md`'s rule,
  -- `test/arch/rls.test.ts`'s "every FK ... includes tenant_id").
  ADD CONSTRAINT storage_accounts_tenant_id_unique UNIQUE (id, tenant_id);

-- R13-3 (`docs/design/13-orchestrator-decisions.md`): one customer connection per tenant, and one
-- Google account may not back two tenants at once (§2.1 — a shared account would mingle two
-- customers' share-velocity budgets and files invisibly). Partial on kind='customer_drive' so the
-- platform-shared rows (tenant_id NULL) are untouched by either index.
CREATE UNIQUE INDEX storage_accounts_one_live_customer_drive
  ON storage_accounts (tenant_id)
  WHERE kind = 'customer_drive' AND status IN ('active', 'degraded');
CREATE UNIQUE INDEX storage_accounts_one_tenant_per_google_account
  ON storage_accounts (provider, external_account_id)
  WHERE kind = 'customer_drive' AND external_account_id IS NOT NULL
    AND status IN ('active', 'degraded');

COMMENT ON COLUMN storage_accounts.tenant_id IS
  'NULL = platform-shared account (the MVP central Drive/Zoho). NOT NULL only for kind=customer_drive '
  '(0211 CHECKs enforce the pairing both ways). R13-3: the central-lookup query filters '
  'tenant_id IS NULL explicitly, in code, even though the CHECK already makes it redundant — '
  'defence in depth per CLAUDE.md §3, never trusting a single control to hold at every entrance.';
