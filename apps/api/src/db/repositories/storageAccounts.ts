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
  /** R18-2: the newer error code that did NOT replace a sticky `storage_quota_exceeded`. */
  lastErrorDetail: string | null;
};

type RawRow = {
  id: string; tenant_id: string; status: string; root_folder_id: string | null;
  external_account_id: string | null; account_email: string | null; granted_scopes: string[] | null;
  account_type: string | null;
  connected_at: Date | null; disconnected_at: Date | null; last_verified_at: Date | null;
  last_error_code: string | null; last_error_at: Date | null; last_error_detail: string | null;
};

const COLUMNS = `id, tenant_id, status::text AS status, root_folder_id, external_account_id,
  account_email::text AS account_email, granted_scopes, account_type, connected_at, disconnected_at,
  last_verified_at, last_error_code, last_error_at, last_error_detail`;

const toRow = (r: RawRow): CustomerDriveAccountRow => ({
  id: r.id, tenantId: r.tenant_id, status: r.status as StorageAccountStatus,
  rootFolderId: r.root_folder_id, externalAccountId: r.external_account_id,
  accountEmail: r.account_email, grantedScopes: r.granted_scopes ?? [],
  accountType: r.account_type as AccountType | null,
  connectedAt: r.connected_at, disconnectedAt: r.disconnected_at,
  lastVerifiedAt: r.last_verified_at, lastErrorCode: r.last_error_code, lastErrorAt: r.last_error_at,
  lastErrorDetail: r.last_error_detail,
});

/** architecture §3.1's `resolvePrivateShareAccount`: `status='active'` ONLY — a degraded/revoked/
 *  retired row must fall through to the central lane, never be handed to the sharing engine. */
export async function findCustomerDriveAccount(tx: Tx, tenantId: string): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND status='active'`, [tenantId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/**
 * Any status — the Settings screen and the disconnect/reconnect routes need to see a dead one too.
 * R16-13: a LIVE (non-retired) row always wins over a retired one, and ties on `connected_at`
 * (a swap inside one millisecond, or a manual test clock) break on `id`, so the swap can never pick
 * the retired row, skip the retire of the live one and collide with `one_live_customer_drive` (an
 * intermittent 500 the QA gate reproduced 2 runs in 6).
 */
export async function findAnyCustomerDriveAccount(tx: Tx, tenantId: string): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive'
      ORDER BY (status <> 'retired') DESC, connected_at DESC NULLS LAST, id DESC LIMIT 1`, [tenantId]);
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


/**
 * R18-2 / R18-4: declare, for THIS transaction only, which entitled path is about to change a sticky
 * `storage_quota_exceeded` code (`'probe' | 'write' | 'operator'`) -- the trigger in migration 0251
 * refuses every other writer. Transaction-local (`set_config(..., true)`), and reset right after the
 * statement it wraps so a later statement in the same transaction is not silently entitled too.
 */
export type QuotaClearPath = 'probe' | 'write' | 'operator';
async function withQuotaClear<T>(tx: Tx, path: QuotaClearPath, fn: () => Promise<T>): Promise<T> {
  await tx.query(`SELECT set_config('swenlly.quota_clear', $1, true)`, [path]);
  try { return await fn(); } finally { await tx.query(`SELECT set_config('swenlly.quota_clear', '', true)`); }
}

/**
 * R18-2 / RT8-01: the MOST RECENT row this tenant ever held for one Google account, in ANY status
 * (retired and revoked included). A reconnect decides whether the full-Drive evidence carries over
 * from it -- keyed on the Google account, not on whichever row happens to be newest overall.
 */
export async function findLatestRowForExternalAccount(
  tx: Tx, tenantId: string, externalAccountId: string,
): Promise<CustomerDriveAccountRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT ${COLUMNS} FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND external_account_id=$2
      ORDER BY connected_at DESC NULLS LAST, id DESC LIMIT 1`, [tenantId, externalAccountId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/** §2.5 step 1: the customer-initiated disconnect. From this instant nothing selects the account
 *  (the `active`-only predicate above), so the customer's "disconnect" is true immediately. */
export async function retireCustomerDriveAccount(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE storage_accounts SET status='retired', disconnected_at=$3
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive' AND status <> 'retired'`,
    [tenantId, accountId, at]);
  return (r.rowCount ?? 0) === 1;
}

/** §2.5's Google-initiated revoke: `invalid_grant` on a refresh — definitive, never guessed at.
 *  R18-2: a sticky `storage_quota_exceeded` survives it (the newer code goes to `last_error_detail`), so a
 *  reconnect of the same Google account can still see that the Drive was full (RT8-01 b). */
export async function markAccountRevoked(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE storage_accounts
        SET status='revoked',
            last_error_code   = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_code ELSE 'credential_revoked' END,
            last_error_detail = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN 'credential_revoked' ELSE last_error_detail END,
            last_error_at     = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_at ELSE $3 END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive' AND status IN ('active', 'degraded', 'suspended')`,
    [tenantId, accountId, at]);
  return (r.rowCount ?? 0) === 1;
}

/** A Drive 401/403 that is not the definitive `invalid_grant` signal — degrade, don't revoke.
 *  R18-2 / RT8-04: `storage_quota_exceeded` is STICKY -- a newer code never replaces it (it is kept in
 *  `last_error_detail`), so a second degradation cannot launder a full Drive into a code the token
 *  check may clear. Only the probe, a byte write or the operator remove it (and the trigger enforces it). */
export async function markAccountDegraded(
  tx: Tx, tenantId: string, accountId: string, errorCode: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE storage_accounts
        SET status='degraded',
            last_error_code   = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_code ELSE $3 END,
            last_error_detail = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN $3 ELSE last_error_detail END,
            last_error_at     = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_at ELSE $4 END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive' AND status IN ('active', 'degraded')`,
    [tenantId, accountId, errorCode, at]);
  return (r.rowCount ?? 0) === 1;
}

/**
 * LEGAL SOURCE STATES (R16-10 / QA4-06): every writer below carries its source states IN SQL
 * (`WHERE status IN (...)`) and returns whether it changed a row; a caller that gets `false` LOGS
 * it and does nothing else (never retries into another state). `retired` and `revoked` are
 * TERMINAL for every writer except a new connect (`insertCustomerDriveAccount`): a disconnect that
 * lands while an upload is in flight is not undone by that upload's later failure, and a refresh
 * check cannot null the code on a `revoked` row.
 *   degrade / verify / write-succeeded / quota-verified : from `active`, `degraded`
 *   revoke                                              : from `active`, `degraded`, `suspended`
 *   retire                                              : from anything but `retired`
 *
 * THE CLOSED LIST OF WRITES THAT MOVE A `customer_drive` ROW OFF `degraded` OR NULL ITS
 * `last_error_code`  (R16-1 / RT7-01, RT7-06; `docs/design/13-orchestrator-decisions.md` Round 16).
 * R18-4: migration 0251's trigger now ENFORCES this list in the database (legal status transitions,
 * and a sticky `storage_quota_exceeded` that only 'probe' | 'write' | 'operator' may remove).
 * Exactly these four, each entitled to erase exactly the reasons named here:
 *
 *   1. `markAccountVerified`      -- a token refresh succeeded. Evidence about the CREDENTIAL only:
 *                                    clears credential reasons (`auth`...), NEVER
 *                                    `storage_quota_exceeded`.
 *   2. `markAccountWriteSucceeded` -- a call that WROTE BYTES into the Drive succeeded
 *                                    (`files.create` / `files.copy`). A `permissions.create` is
 *                                    NOT a write: it adds a reader to an object that already
 *                                    exists, costs no storage, and a full Drive accepts it.
 *   3. `markAccountQuotaVerified`  -- the quota probe (`about.get`) showed free space of at least
 *                                    `DRIVE_QUOTA_HEADROOM_BYTES`. The only clearer a degraded
 *                                    account can actually reach, because the resolver never hands
 *                                    a degraded account to an upload.
 *
 *   4. `markAccountClearedByOperator` -- R18-2: the audited manual clearer for when the probe is
 *                                    refused for scope (`scripts/tenant-settings.ts`).
 *
 * Writers that do NOT clear: `retireCustomerDriveAccount`, `markAccountRevoked`,
 * `markAccountDegraded`, and `insertCustomerDriveAccount` (a NEW row: a same-account reconnect that
 * would inherit a quota degradation is handled in `handleCallback` by following the insert with
 * `markAccountDegraded`, R16-2). `test/arch/storageAccountStateWriters.test.ts` greps the source
 * for every write to these columns and fails if the set differs from `STATE_WRITERS` below, so
 * this list cannot drift silently. Any new writer must be added there, with the reasons it may
 * erase and why -- CLAUDE.md §3: a trust rule applies at every entrance, UNSETTING a state included.
 */
export const STATE_WRITERS = {
  clearers: ['markAccountVerified', 'markAccountWriteSucceeded', 'markAccountQuotaVerified', 'markAccountClearedByOperator'],
  nonClearers: ['insertCustomerDriveAccount', 'markAccountDegraded', 'markAccountRevoked', 'retireCustomerDriveAccount'],
} as const;

/**
 * §5.3's token-only liveness check succeeded -- clears a `degraded` status back to `active`, BUT
 * ONLY for a degradation a token refresh can actually disprove (clearer 1 of the closed list above).
 *
 * RT6-01: this used to clear ANY `degraded` row unconditionally -- correct for a 401/403 auth blip,
 * wrong the moment `storage_quota_exceeded` became a second reason. Architecture §5.3 is explicit
 * that this check is "token-ONLY ... no Drive write, no quota" -- it proves the credential is
 * alive and NOTHING about how much room is left.
 *
 * Returns the row's post-update `status` AND `lastErrorCode`, so the daily check can tell (from a
 * role that holds the column) that a still-degraded row is a quota one and needs the probe.
 */
export async function markAccountVerified(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<{ status: StorageAccountStatus; lastErrorCode: string | null } | null> {
  // The status/last_error_code read this decides on is the row's OWN current value, read
  // server-side inside the UPDATE -- never a value the caller passed in. `swenlly_secrets`'
  // column-level grant on `storage_accounts` (`db/policies/rls.sql`) deliberately excludes
  // `last_error_code`; the caller (`jobs/handlers/customerCredentialCheck.ts`) runs this on
  // `withTenant` (`swenlly_app`, which holds the column) and must never be asked to supply it.
  const r = await tx.query<{ status: StorageAccountStatus; last_error_code: string | null }>(
    `UPDATE storage_accounts
        SET last_verified_at=$3,
            last_error_code = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_code ELSE NULL END,
            last_error_at   = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_at   ELSE NULL END,
            last_error_detail = CASE WHEN last_error_code = 'storage_quota_exceeded' THEN last_error_detail ELSE NULL END,
            status = CASE WHEN status = 'degraded' AND last_error_code = 'storage_quota_exceeded' THEN status
                          WHEN status = 'degraded' THEN 'active'
                          ELSE status END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive' AND status IN ('active', 'degraded')
      RETURNING status::text AS status, last_error_code`,
    [tenantId, accountId, at]);
  const row = r.rows[0];
  return row ? { status: row.status, lastErrorCode: row.last_error_code } : null;
}

/**
 * Clearer 2 of the closed list: a call that WROTE BYTES into this account's Drive succeeded.
 * Wired ONLY at `rotateLocked`'s `files.create`/`files.copy` success in `domain/sharing/engine.ts`
 * -- NOT at `addViewer` (R16-1: `permissions.create` writes nothing, and RT7-01 showed the first
 * new requester of an old file clearing a full Drive's degradation through it).
 *
 * Note for the next reader: `resolvePrivateShareAccount` hands `rotate` only `active` accounts, so
 * for a `degraded` one this is currently unreachable -- which is exactly why clearer 3 exists.
 *
 * As permissive as the pre-RT6-01 `markAccountVerified`: genuine proof the account can store bytes
 * is the stronger evidence the token check was never allowed to manufacture, so it clears every
 * degradation reason, not only the quota one.
 */
export async function markAccountWriteSucceeded(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<boolean> {
  const r = await withQuotaClear(tx, 'write', () => tx.query(
    `UPDATE storage_accounts
        SET last_verified_at=$3, last_error_code=NULL, last_error_at=NULL, last_error_detail=NULL,
            status = CASE WHEN status = 'degraded' THEN 'active' ELSE status END
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive' AND status IN ('active', 'degraded')`,
    [tenantId, accountId, at]));
  return (r.rowCount ?? 0) === 1;
}

/**
 * Clearer 3 of the closed list: the quota probe showed enough free space. Clears ONLY a
 * `degraded` row whose code is `storage_quota_exceeded`, decided server-side on the row's own
 * current values (a row that re-degraded for a different reason between the probe and this write
 * is left alone). Returns whether it cleared.
 */
export async function markAccountQuotaVerified(
  tx: Tx, tenantId: string, accountId: string, at: Date,
): Promise<boolean> {
  const r = await withQuotaClear(tx, 'probe', () => tx.query(
    `UPDATE storage_accounts
        SET status='active', last_error_code=NULL, last_error_at=NULL, last_error_detail=NULL, last_verified_at=$3
      WHERE tenant_id=$1 AND id=$2 AND kind='customer_drive'
        AND status='degraded' AND last_error_code='storage_quota_exceeded'`,
    [tenantId, accountId, at]));
  return (r.rowCount ?? 0) === 1;
}

/**
 * Clearer 4 of the closed list (R18-2): the audited MANUAL clearer. `about.get` under `drive.file` is
 * unverified live; if Google refuses the probe for scope, a full-Drive degradation would otherwise be
 * permanent. An operator (`scripts/tenant-settings.ts --clear-drive-degradation`, which also audits it
 * with the reason and the operator identity) can return the tenant's live degraded row to `active`.
 * Returns the cleared account id, or null when the tenant has no degraded row.
 */
export async function markAccountClearedByOperator(
  tx: Tx, tenantId: string, at: Date,
): Promise<{ id: string; previousCode: string | null } | null> {
  const r = await withQuotaClear(tx, 'operator', () => tx.query<{ id: string; previous_code: string | null }>(
    `UPDATE storage_accounts t
        SET status='active', last_error_code=NULL, last_error_at=NULL, last_error_detail=NULL, last_verified_at=$2
       FROM (SELECT id, last_error_code FROM storage_accounts
              WHERE tenant_id=$1 AND kind='customer_drive' AND status='degraded' FOR UPDATE) old
      WHERE t.id = old.id
      RETURNING t.id, old.last_error_code AS previous_code`,
    [tenantId, at]));
  const row = r.rows[0];
  return row ? { id: row.id, previousCode: row.previous_code } : null;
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
