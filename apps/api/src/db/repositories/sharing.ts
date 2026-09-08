/**
 * apps/api/src/db/repositories/sharing.ts — the `share_map` statements (architecture §4.1).
 *
 * `file_copies` is the SOURCE OF TRUTH for "which provider object is live and how many shares it
 * carries". The Drive folder is never enumerated to answer a question — enumerating it would
 * make an anti-abuse throttle on the provider side into a correctness bug on ours.
 *
 * The three idempotency layers of §4.2 live in the SCHEMA, not here; this module's only job is to
 * write statements that let the database enforce them:
 *   1. `copy_intents_key (file_id, from_copy_id, reason) NULLS NOT DISTINCT` — a retried job
 *      finds its intent and reuses the copy it already made.
 *   2. `file_copies_one_active (file_id) WHERE state='active'` — two ACTIVE copies are
 *      unrepresentable even if the code above is wrong.
 *   3. `file_shares_once (copy_id, recipient_email)` — a repeated request is a no-op grant.
 */
import type { Tx } from '../pool.ts';

export type CopyState = 'provisioning' | 'active' | 'retired' | 'failed';

export type FileCopyRow = {
  id: string; fileId: string; storageAccountId: string; externalId: string | null;
  state: CopyState; shareCount: number; softThreshold: number | null;
};

type RawCopy = {
  id: string; file_id: string; storage_account_id: string; external_id: string | null;
  state: string; share_count: number; soft_threshold: number | null;
};

const COPY_COLUMNS = `id, file_id, storage_account_id, external_id, state::text AS state,
  share_count, soft_threshold`;

const toCopy = (r: RawCopy): FileCopyRow => ({
  id: r.id, fileId: r.file_id, storageAccountId: r.storage_account_id, externalId: r.external_id,
  state: r.state as CopyState, shareCount: r.share_count, softThreshold: r.soft_threshold,
});

export async function findActiveCopy(tx: Tx, tenantId: string, fileId: string): Promise<FileCopyRow | null> {
  const r = await tx.query<RawCopy>(
    `SELECT ${COPY_COLUMNS} FROM file_copies WHERE tenant_id=$1 AND file_id=$2 AND state='active'`,
    [tenantId, fileId]);
  return r.rows[0] ? toCopy(r.rows[0]) : null;
}

export async function insertActiveCopy(tx: Tx, input: {
  tenantId: string; fileId: string; storageAccountId: string; externalId: string;
  softThreshold: number | null;
}): Promise<FileCopyRow> {
  const r = await tx.query<RawCopy>(
    `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state,
        soft_threshold, activated_at)
     VALUES ($1,$2,$3,$4,'active',$5, now())
     RETURNING ${COPY_COLUMNS}`,
    [input.tenantId, input.fileId, input.storageAccountId, input.externalId, input.softThreshold]);
  return toCopy(r.rows[0]!);
}

/**
 * A5, and it is the whole difference between AC-F5 passing and the product breaking: **retire
 * means "no new shares on this copy", never "revoke"**. Existing viewers keep working;
 * `file_shares.revoked_at` is untouched, because only an explicit revoke sets it.
 */
export async function retireCopy(tx: Tx, tenantId: string, copyId: string): Promise<void> {
  await tx.query(
    `UPDATE file_copies SET state='retired', retired_at=now()
      WHERE tenant_id=$1 AND id=$2 AND state='active'`, [tenantId, copyId]);
}

export async function bumpShareCount(tx: Tx, tenantId: string, copyId: string): Promise<void> {
  await tx.query(
    `UPDATE file_copies SET share_count = share_count + 1, last_share_at = now()
      WHERE tenant_id=$1 AND id=$2`, [tenantId, copyId]);
}

// ---------------------------------------------------------------------------------------------
// copy_intents — the idempotency key of §4.2 layer 1.
// ---------------------------------------------------------------------------------------------

export type CopyIntentRow = {
  id: string; fileId: string; fromCopyId: string | null; reason: string;
  state: 'provisioning' | 'done' | 'failed'; newCopyId: string | null; attempts: number;
};

type RawIntent = {
  id: string; file_id: string; from_copy_id: string | null; reason: string; state: string;
  new_copy_id: string | null; attempts: number;
};

const toIntent = (r: RawIntent): CopyIntentRow => ({
  id: r.id, fileId: r.file_id, fromCopyId: r.from_copy_id, reason: r.reason,
  state: r.state as CopyIntentRow['state'], newCopyId: r.new_copy_id, attempts: r.attempts,
});

/**
 * Claim or re-find the intent for this rotation. The `ON CONFLICT ... DO UPDATE` is what makes a
 * retried job reuse the copy an earlier attempt already made instead of provisioning a second
 * one — the returned `state` tells the caller which case it is in.
 */
export async function claimCopyIntent(tx: Tx, input: {
  tenantId: string; fileId: string; fromCopyId: string | null;
  reason: 'first_copy' | 'quota' | 'account_migration' | 'manual';
}): Promise<CopyIntentRow> {
  const r = await tx.query<RawIntent>(
    `INSERT INTO copy_intents (tenant_id, file_id, from_copy_id, reason, state, attempts)
     VALUES ($1,$2,$3,$4::copy_intent_reason,'provisioning',1)
     ON CONFLICT (file_id, from_copy_id, reason)
       DO UPDATE SET updated_at = now(), attempts = copy_intents.attempts + 1
     RETURNING id, file_id, from_copy_id, reason::text AS reason, state::text AS state,
               new_copy_id, attempts`,
    [input.tenantId, input.fileId, input.fromCopyId, input.reason]);
  return toIntent(r.rows[0]!);
}

export async function completeCopyIntent(
  tx: Tx, tenantId: string, intentId: string, newCopyId: string,
): Promise<void> {
  await tx.query(
    `UPDATE copy_intents SET state='done', new_copy_id=$3 WHERE tenant_id=$1 AND id=$2`,
    [tenantId, intentId, newCopyId]);
}

export async function failCopyIntent(
  tx: Tx, tenantId: string, intentId: string, error: string,
): Promise<void> {
  await tx.query(
    `UPDATE copy_intents SET state='failed', last_error=$3 WHERE tenant_id=$1 AND id=$2`,
    [tenantId, intentId, error.slice(0, 2000)]);
}

// ---------------------------------------------------------------------------------------------
// file_shares — one grant per (copy, recipient). Layer 3.
// ---------------------------------------------------------------------------------------------

export type FileShareRow = {
  id: string; copyId: string; recipientEmail: string;
  providerPermissionId: string | null; openUrl: string | null;
};

/**
 * Insert the PROVISIONAL grant before calling the provider. Returns `null` when the row already
 * exists, which is the idempotent case: this address already has a working share, so the reply
 * repeats and nothing is granted twice.
 */
export async function claimShare(tx: Tx, input: {
  tenantId: string; fileId: string; copyId: string; recipientEmail: string;
  fileRequestId: string | null;
  /**
   * Written from the INJECTED clock, never left to SQL `now()` — the same rule `jobs.run_after`
   * obeys, and for the same reason. `countRecentShares` compares `granted_at` against a window
   * derived from that clock; if one side came from the database's wall clock and the other from
   * an injected one, the pace window would silently never match. It did: the AC-F7 pacing test
   * measured 3 grants against a limit of 2 because every `granted_at` fell outside a window the
   * manual clock had placed hours away.
   */
  at: Date;
}): Promise<{ id: string } | null> {
  const r = await tx.query<{ id: string }>(
    `INSERT INTO file_shares (tenant_id, file_id, copy_id, recipient_email, file_request_id, granted_at)
     VALUES ($1,$2,$3,$4::citext,$5,$6)
     ON CONFLICT (copy_id, recipient_email) DO NOTHING
     RETURNING id`,
    [input.tenantId, input.fileId, input.copyId, input.recipientEmail, input.fileRequestId, input.at]);
  return r.rows[0] ?? null;
}

/** Undo the provisional row when the provider refused. Not a revoke — the grant never existed. */
export async function dropShare(tx: Tx, tenantId: string, shareId: string): Promise<void> {
  await tx.query(`DELETE FROM file_shares WHERE tenant_id=$1 AND id=$2`, [tenantId, shareId]);
}

export async function completeShare(tx: Tx, input: {
  tenantId: string; shareId: string; permissionId: string; openUrl: string;
}): Promise<void> {
  await tx.query(
    `UPDATE file_shares SET provider_permission_id=$3, open_url=$4 WHERE tenant_id=$1 AND id=$2`,
    [input.tenantId, input.shareId, input.permissionId, input.openUrl]);
}

export async function findShare(
  tx: Tx, tenantId: string, copyId: string, recipientEmail: string,
): Promise<FileShareRow | null> {
  const r = await tx.query<{
    id: string; copy_id: string; recipient_email: string;
    provider_permission_id: string | null; open_url: string | null;
  }>(
    `SELECT id, copy_id, recipient_email::text AS recipient_email, provider_permission_id, open_url
       FROM file_shares WHERE tenant_id=$1 AND copy_id=$2 AND recipient_email=$3::citext`,
    [tenantId, copyId, recipientEmail]);
  const row = r.rows[0];
  return row ? {
    id: row.id, copyId: row.copy_id, recipientEmail: row.recipient_email,
    providerPermissionId: row.provider_permission_id, openUrl: row.open_url,
  } : null;
}

/**
 * The most recent working share this address holds for this file, on ANY copy — including a
 * RETIRED one (A5: retiring never revokes). This is what makes a repeat request idempotent
 * across a rotation instead of granting the same person a second seat on the new copy.
 */
export async function findLiveShareForFile(
  tx: Tx, tenantId: string, fileId: string, recipientEmail: string,
): Promise<FileShareRow | null> {
  const r = await tx.query<{
    id: string; copy_id: string; recipient_email: string;
    provider_permission_id: string | null; open_url: string | null;
  }>(
    `SELECT id, copy_id, recipient_email::text AS recipient_email, provider_permission_id, open_url
       FROM file_shares
      WHERE tenant_id=$1 AND file_id=$2 AND recipient_email=$3::citext
        AND revoked_at IS NULL AND provider_permission_id IS NOT NULL
      ORDER BY granted_at DESC LIMIT 1`,
    [tenantId, fileId, recipientEmail]);
  const row = r.rows[0];
  return row ? {
    id: row.id, copyId: row.copy_id, recipientEmail: row.recipient_email,
    providerPermissionId: row.provider_permission_id, openUrl: row.open_url,
  } : null;
}

/**
 * §4.2 pacing: how many grants this copy has taken inside the window. A burst of queued grants
 * against a FRESH copy must be spread, not blasted, or we re-trigger the velocity heuristic on
 * the new object and the rotation bought us nothing.
 */
export async function countRecentShares(
  tx: Tx, tenantId: string, copyId: string, since: Date,
): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_shares
      WHERE tenant_id=$1 AND copy_id=$2 AND granted_at >= $3`, [tenantId, copyId, since]);
  return Number(r.rows[0]?.n ?? '0');
}
