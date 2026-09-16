/**
 * apps/api/src/db/repositories/storageAccounts.ts — the customer-connected `storage_accounts`
 * half (architecture §2.1, §3.1). `db/repositories/files.ts` keeps the pre-existing platform-
 * account queries; this file is additive and owns everything that reads/writes `tenant_id`,
 * `kind='customer_drive'` or the connection-lifecycle columns 0211 added.
 */
import type { Tx } from '../pool.ts';

export type StorageAccountStatus = 'active' | 'degraded' | 'suspended' | 'retired' | 'revoked';

export type AccountType = 'workspace' | 'personal';

export type CustomerDriveAccountRow = {
  id: string;
  tenantId: string;
  status: StorageAccountStatus;
  rootFolderId: string | null;
  externalAccountId: string | null;
  accountEmail: string | null;
  grantedScopes: string[];
  accountType: AccountType | null;
  connectedAt: Date | null;
  disconnectedAt: Date | null;
  lastVerifiedAt: Date | null;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
};

type RawRow = {
  id: string; tenant_id: string; status: string; root_folder_id: string | null;
  external_account_id: string | null; account_email: string | null; granted_scopes: string[] | null;
  account_type: string | null;
  connected_at: Date | null; disconnected_at: Date | null; last_verified_at: Date | null;
  last_error_code: string | null; last_error_at: Date | null;
};

const COLUMNS = `id, tenant_id, status::text AS status, root_folder_id, external_account_id,
  account_email::text AS account_email, granted_scopes, account_type, connected_at, disconnected_at,
  last_verified_at, last_error_code, last_error_at`;

const toRow = (r: RawRow): CustomerDriveAccountRow => ({
  id: r.id, tenantId: r.tenant_id, status: r.status as StorageAccountStatus,
  rootFolderId: r.root_folder_id, externalAccountId: r.external_account_id,
  accountEmail: r.account_email, grantedScopes: r.granted_scopes ?? [],
  accountType: r.account_type as AccountType | null,
  connectedAt: r.connected_at, disconnectedAt: r.disconnected_at,
  lastVerifiedAt: r.last_verified_at, lastErrorCode: r.last_error_code, lastErrorAt: r.last_error_at,
});

/** architecture §3.1's `resolvePrivateShareAccount`: `status='active'` ONLY — a degraded/revoked/
 *  retired row must fall through to the central lane, never be handed to the sharing engine. */
export async function findCustomerDriveAccount(tx: Tx, tenantId: string): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND status='active'`, [tenantId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/** Any status — the Settings screen and the disconnect/reconnect routes need to see a dead one too. */
export async function findAnyCustomerDriveAccount(tx: Tx, tenantId: string): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive'
      ORDER BY connected_at DESC NULLS LAST LIMIT 1`, [tenantId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/**
 * RT5-03 (`docs/review/33-red-team-drive.md`): every `customer_drive` row for this tenant, newest
 * first — not just the one `findAnyCustomerDriveAccount` would return. `#disconnect` uses this to
 * sweep up any SUPERSEDED row a prior swap left behind (before this fix round, a swap retired the
 * old row without ever enqueuing its revoke job — see `driveConnect.ts#handleCallback`), so a
 * disconnect is not limited to cleaning up only the account it is actively retiring.
 */
export async function findAllCustomerDriveAccounts(tx: Tx, tenantId: string): Promise<CustomerDriveAccountRow[]> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive'
      ORDER BY connected_at DESC NULLS LAST`, [tenantId]);
  return r.rows.map(toRow);
}

export async function findCustomerDriveAccountById(
  tx: Tx, tenantId: string, accountId: string,
): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'`, [tenantId, accountId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/**
 * Insert a brand-new customer_drive row under a CALLER-SUPPLIED id (`randomUUID()` in
 * `domain/integrations/driveConnect.ts`, not the column default) — the caller must know the id
 * before this INSERT because it seals the vault secret's AAD to it (architecture §2.2) first, and
 * `credential_ref` (the sentinel naming the vault row, §2.1) is derived from the same id. The
 * existing `(provider, credential_ref)` UNIQUE index needs no change.
 * `storage_accounts_one_live_customer_drive` (migration 0211) is what actually enforces "one
 * connection per tenant" — a concurrent second connect loses the race with 23505.
 */
export async function insertCustomerDriveAccount(tx: Tx, input: {
  id: string; tenantId: string; externalAccountId: string; accountEmail: string; grantedScopes: string[];
  accountType: AccountType | null; connectedBy: string; connectedAt: Date;
}): Promise<CustomerDriveAccountRow> {
  const id = input.id;
  const r = await tx.query<RawRow>(
    `INSERT INTO storage_accounts (
       id, provider, kind, display_name, credential_ref, status, tenant_id,
       external_account_id, account_email, granted_scopes, account_type, connected_at, connected_by
     ) VALUES (
       $1, 'gdrive', 'customer_drive', $2, $3, 'active', $4, $5, $6::citext, $7, $8, $9, $10
     ) RETURNING ${COLUMNS}`,
    [
      id, `Customer Drive (${input.accountEmail})`, `db:storage_account_secrets/${id}`,
      input.tenantId, input.externalAccountId, input.accountEmail, input.grantedScopes,
      input.accountType, input.connectedAt, input.connectedBy,
    ]);
  return toRow(r.rows[0]!);
}

/** §2.5 step 1: the customer-initiated disconnect. From this instant nothing selects the account
 *  (the `active`-only predicate above), so the customer's "disconnect" is true immediately. */
export async function retireCustomerDriveAccount(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE storage_accounts SET status='retired', disconnected_at=$3
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'`,
    [tenantId, accountId, at]);
}

/** §2.5's Google-initiated revoke: `invalid_grant` on a refresh — definitive, never guessed at. */
export async function markAccountRevoked(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE storage_accounts SET status='revoked', last_error_code='credential_revoked', last_error_at=$3
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'`,
    [tenantId, accountId, at]);
}

/** A Drive 401/403 that is not the definitive `invalid_grant` signal — degrade, don't revoke. */
export async function markAccountDegraded(
  tx: Tx, tenantId: string, accountId: string, errorCode: string, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE storage_accounts SET status='degraded', last_error_code=$3, last_error_at=$4
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'`,
    [tenantId, accountId, errorCode, at]);
}

/**
 * §5.3's token-only liveness check succeeded — clears a `degraded` status back to `active`, BUT
 * ONLY for a degradation a token refresh can actually disprove.
 *
 * RT6-01 (`docs/review/35-red-team-drive-pass2.md`, R15-1 `docs/design/13-…md` Round 15): this
 * used to clear ANY `degraded` row unconditionally — correct for the only degradation reason that
 * existed when it was written (a 401/403 auth blip, where a successful refresh really is evidence
 * the blip passed), and wrong the moment `storage_quota_exceeded` became a second reason a
 * `customer_drive` account degrades. Architecture §5.3 is explicit that this check is "token-ONLY
 * ... no Drive write, no quota, no velocity" — it can prove the credential is alive, and it can
 * prove NOTHING about how much room is left in the Drive. Clearing a full Drive back to `active`
 * on a successful token refresh resurrected the exact green-card lie RT5-05/QA3-02 were filed to
 * eliminate, on a 24-hour timer.
 *
 * THIS IS THE FIRST HALF OF THE CLOSED LIST OF `degraded` CLEARERS (the second is
 * `markAccountWriteSucceeded` below — see its own comment for why a write is the only other
 * thing that may clear a quota degradation). Any THIRD clearer added to this codebase must state,
 * in its own doc comment, which degradation reasons it is entitled to erase and why — CLAUDE.md
 * §3's "a trust rule applies at every entrance" applies to what UNSETS a state exactly as much as
 * to what sets it.
 */
export async function markAccountVerified(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<{ status: StorageAccountStatus } | null> {
  // The status/last_error_code read this decides on is the row's OWN current value, read
  // server-side inside the UPDATE — never a value the caller passed in. `swenlly_secrets`'
  // column-level grant on `storage_accounts` (`db/policies/rls.sql`) deliberately excludes
  // `last_error_code` ("this role never sees a customer's ... last_error text"); the caller here
  // (`jobs/handlers/customerCredentialCheck.ts`, running on `withSecrets`) must never be asked to
  // supply it, or that boundary is the next thing a fix quietly reaches around.
  const r = await tx.query<{ status: StorageAccountStatus }>(
    `UPDATE storage_accounts
        SET last_verified_at=$3,
            last_error_code = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_code ELSE NULL END,
            last_error_at   = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_at   ELSE NULL END,
            status = CASE WHEN status = 'degraded' AND last_error_code = 'storage_quota_exceeded' THEN status
                          WHEN status = 'degraded' THEN 'active'
                          ELSE status END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'
      RETURNING status::text AS status`,
    [tenantId, accountId, at]);
  return r.rows[0] ?? null;
}

/**
 * The SECOND (and, per the comment above `markAccountVerified`, currently LAST) clearer of
 * `degraded`. A `storage_quota_exceeded` degradation is not a credential problem — the token is
 * fine, the Drive is full — so nothing about it can be disproved by a token check; it can only be
 * disproved by the ONE thing the degradation is actually about: successfully writing bytes to
 * that Drive again (RT6-01, R15-1). Wired at the real call site in
 * `domain/sharing/engine.ts` — a successful `addViewer`/`copy`/`upload` against a `customer_drive`
 * account that was `degraded` — never guessed at from a timer or a token.
 *
 * Deliberately as permissive as the OLD (pre-RT6-01) `markAccountVerified` — a genuine successful
 * write is exactly the stronger evidence architecture §5.3's token-only check was never allowed to
 * manufacture, so clearing every degradation reason here (not only `storage_quota_exceeded`) is
 * correct, not a regression: if the account can serve a real request, it is not `degraded`.
 */
export async function markAccountWriteSucceeded(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE storage_accounts
        SET last_verified_at=$3, last_error_code=NULL, last_error_at=NULL,
            status = CASE WHEN status = 'degraded' THEN 'active' ELSE status END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'`,
    [tenantId, accountId, at]);
}

export type StorageAccountClass = {
  kind: 'customer_drive' | 'central'; accountEmail: string | null; status: StorageAccountStatus | null;
};

/**
 * What kind of account backs an already-resolved `storage_account_id` (architecture §3.3): the
 * FAST path of `grantShare` (an already-granted share, A5) never re-runs `resolvePrivateShareAccount`
 * — it needs to classify the account the EXISTING copy already lives on, so the audit `detail` and
 * the mail template's `ownerDriveEmail` are still correct on the fast path, not just the slow one.
 */
export async function classifyStorageAccount(tx: Tx, storageAccountId: string): Promise<StorageAccountClass> {
  const r = await tx.query<{ kind: string; account_email: string | null; status: string }>(
    `SELECT kind::text AS kind, account_email::text AS account_email, status::text AS status
       FROM storage_accounts WHERE id = $1`, [storageAccountId]);
  const row = r.rows[0];
  return {
    kind: row?.kind === 'customer_drive' ? 'customer_drive' : 'central',
    accountEmail: row?.account_email ?? null,
    status: (row?.status as StorageAccountStatus | undefined) ?? null,
  };
}

/** UX §4.1's own rule: the drive-source badge (and `driveEverConnected` in the file-list/-detail
 *  API) renders only for a tenant that has connected a Drive account at least once, EVER —
 *  including a currently-disconnected tenant. `ANY status` on purpose. */
export async function hasEverConnectedDrive(tx: Tx, tenantId: string): Promise<boolean> {
  const r = await tx.query<{ exists: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive') AS exists`,
    [tenantId]);
  return r.rows[0]?.exists ?? false;
}

/** §4's convergence counter: how many of this tenant's ACTIVE copies still live on the central
 *  account while the tenant's own preference is customer_drive — `GET /api/integrations/drive`'s
 *  `files_still_central`. */
export async function countFilesStillCentral(tx: Tx, tenantId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM file_copies fc
       JOIN storage_accounts sa ON sa.id = fc.storage_account_id
      WHERE fc.tenant_id = $1 AND fc.state = 'active' AND sa.kind <> 'customer_drive'`,
    [tenantId]);
  return Number(r.rows[0]?.n ?? '0');
}

/** §3.4's per-tenant-per-day digest/mail signal and the Home banner's own count: degraded
 *  deliveries in a trailing window, read from the audit trail's own `detail.degradedFrom` — the
 *  value the fallback WROTE, not a re-derivation (CLAUDE.md §3: trace the value to its read). */
export async function countDegradedDeliveries(tx: Tx, tenantId: string, since: Date): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log
      WHERE tenant_id=$1 AND action='file_share.granted' AND occurred_at >= $2
        AND detail->>'degradedFrom' = 'customer_drive'`,
    [tenantId, since]);
  return Number(r.rows[0]?.n ?? '0');
}
