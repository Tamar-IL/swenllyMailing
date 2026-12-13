/**
 * apps/api/src/db/repositories/secrets.ts — the token vault's own repository (architecture §2).
 *
 * Every function here runs on `db.withSecrets`'s connection (`swenlly_secrets`), never on the app
 * or system pool — there is no other way to reach `storage_account_secrets` at all (§2.3).
 */
import type { Tx } from '../pool.ts';

export const REFRESH_TOKEN_PURPOSE = 'google_refresh_token';

export type SecretRow = {
  storageAccountId: string;
  tenantId: string;
  kekId: string;
  wrappedDek: Buffer;
  dekWrapNonce: Buffer | null;
  ciphertext: Buffer;
  nonce: Buffer;
  aad: string;
  version: number;
};

type RawRow = {
  storage_account_id: string; tenant_id: string; kek_id: string; wrapped_dek: Buffer;
  dek_wrap_nonce: Buffer | null; ciphertext: Buffer; nonce: Buffer; aad: string; version: number;
};

const toRow = (r: RawRow): SecretRow => ({
  storageAccountId: r.storage_account_id, tenantId: r.tenant_id, kekId: r.kek_id,
  wrappedDek: r.wrapped_dek, dekWrapNonce: r.dek_wrap_nonce, ciphertext: r.ciphertext,
  nonce: r.nonce, aad: r.aad, version: r.version,
});

export async function getSecret(tx: Tx, storageAccountId: string): Promise<SecretRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT storage_account_id, tenant_id, kek_id, wrapped_dek, dek_wrap_nonce, ciphertext, nonce, aad, version
       FROM storage_account_secrets WHERE storage_account_id = $1`,
    [storageAccountId]);
  return r.rows[0] ? toRow(r.rows[0]) : null;
}

/** The FIRST write for a newly-connected account (architecture §1's callback handler). */
export async function insertSecret(tx: Tx, input: {
  storageAccountId: string; tenantId: string; kekId: string; wrappedDek: Buffer;
  dekWrapNonce: Buffer | null; ciphertext: Buffer; nonce: Buffer; aad: string; createdAt: Date;
}): Promise<void> {
  await tx.query(
    `INSERT INTO storage_account_secrets
       (storage_account_id, tenant_id, purpose, kek_id, wrapped_dek, dek_wrap_nonce, ciphertext, nonce, aad, version, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10)`,
    [
      input.storageAccountId, input.tenantId, REFRESH_TOKEN_PURPOSE, input.kekId, input.wrappedDek,
      input.dekWrapNonce, input.ciphertext, input.nonce, input.aad, input.createdAt,
    ]);
}

/**
 * §2.5's rotation guard: `rowCount === 0` means another worker rotated first (or destroyed the
 * row entirely — a disconnect racing a refresh) and this write must be DISCARDED, never retried
 * blindly. This is what makes "two concurrent refreshes cannot write the older token last"
 * (security review #13) a database fact rather than an application promise.
 */
export async function rotateSecret(tx: Tx, input: {
  storageAccountId: string; expectedVersion: number; kekId: string; wrappedDek: Buffer;
  dekWrapNonce: Buffer | null; ciphertext: Buffer; nonce: Buffer; rotatedAt: Date;
}): Promise<boolean> {
  const r = await tx.query(
    `UPDATE storage_account_secrets
        SET ciphertext=$3, nonce=$4, wrapped_dek=$5, dek_wrap_nonce=$6, kek_id=$7,
            version = version + 1, rotated_at = $8
      WHERE storage_account_id = $1 AND version = $2`,
    [
      input.storageAccountId, input.expectedVersion, input.ciphertext, input.nonce,
      input.wrappedDek, input.dekWrapNonce, input.kekId, input.rotatedAt,
    ]);
  return (r.rowCount ?? 0) === 1;
}

/** §2.5 step 3/4: destroy the secret. Cascades naturally on account delete too (the FK), but the
 *  disconnect/revoke path calls this explicitly so the moment of destruction is provable in time. */
export async function deleteSecret(tx: Tx, storageAccountId: string): Promise<void> {
  await tx.query(`DELETE FROM storage_account_secrets WHERE storage_account_id = $1`, [storageAccountId]);
}

export type AccountIdentity = { id: string; tenantId: string; kind: string; status: string };

/**
 * The cross-tenant identity read `swenlly_secrets`'s own GRANT permits (§2.3: "id, tenant_id,
 * provider, kind, status, root_folder_id, external_account_id" — never `credential_ref`,
 * `granted_scopes` or `last_error_*`). Callers that only hold a bare `storageAccountId` (the
 * credential resolver, the revoke job) use this to learn whether the row is a customer_drive
 * account at all before deciding which credential flow applies.
 */
export async function getAccountIdentity(tx: Tx, storageAccountId: string): Promise<AccountIdentity | null> {
  const r = await tx.query<{ id: string; tenant_id: string | null; kind: string; status: string }>(
    `SELECT id, tenant_id, kind::text AS kind, status::text AS status
       FROM storage_accounts WHERE id = $1`,
    [storageAccountId]);
  const row = r.rows[0];
  if (!row) return null;
  return { id: row.id, tenantId: row.tenant_id ?? '', kind: row.kind, status: row.status };
}

/**
 * R16-6 / RT7-04: how many OTHER rows, in ANY tenant, still hold a live connection to the same
 * Google account. Reads through `swenlly_secrets`' cross-tenant identity-column grant (`id`,
 * `status`, `external_account_id`, `provider`, `kind` -- the same visibility
 * `storage_accounts_one_tenant_per_google_account` is enforced with); a tenant-scoped query could
 * never see another tenant's row, which is exactly the case this exists for.
 *
 * "Live" = `active`, `degraded` or `suspended`: a row whose credential Google has not told us is
 * dead. `retired` (disconnected) and `revoked` (Google said `invalid_grant`) depend on nothing.
 */
export async function countLiveRowsForGoogleAccount(
  tx: Tx, externalAccountId: string, excludeStorageAccountId: string | null,
): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM storage_accounts
      WHERE provider = 'gdrive' AND kind = 'customer_drive' AND external_account_id = $1
        AND status IN ('active', 'degraded', 'suspended')
        AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [externalAccountId, excludeStorageAccountId]);
  return Number(r.rows[0]?.n ?? '0');
}

/** The Google account id a row is connected to (identity column; cross-tenant for `swenlly_secrets`). */
export async function getExternalAccountId(tx: Tx, storageAccountId: string): Promise<string | null> {
  const r = await tx.query<{ external_account_id: string | null }>(
    `SELECT external_account_id FROM storage_accounts WHERE id = $1`, [storageAccountId]);
  return r.rows[0]?.external_account_id ?? null;
}
