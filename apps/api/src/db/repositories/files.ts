/**
 * apps/api/src/db/repositories/files.ts — every statement that touches the file tables, in one
 * place, as visible SQL (architecture §1: "no ORM; the tenant boundary and the invariants are
 * expressed AS SQL").
 *
 * Two rules this module keeps:
 *   - Every read and write here runs inside `withTenant()`, so RLS bounds it to one tenant even
 *     if a `WHERE tenant_id` is forgotten. The explicit `tenant_id = $1` is a second line, never
 *     the enforcement.
 *   - **A provider id is never returned as an identity** (ADV4). `files.id` is the identity;
 *     `(storage_account_id, external_id)` is a location beneath it, and it is only ever handed
 *     to a port.
 */
import type { Tx } from '../pool.ts';
import type { FileRecord } from '../../domain/delivery/lane.ts';

const FILE_COLUMNS = `id, tenant_id, name, size_bytes, content_type, sha256, blob_key, status::text AS status, (waiting_since IS NOT NULL) AS waiting`;

type RawFile = {
  id: string; tenant_id: string; name: string; size_bytes: string; content_type: string | null;
  sha256: string; blob_key: string; status: string; waiting: boolean;
};

export type FileRow = FileRecord & { status: 'active' | 'deleted' };

// `size_bytes` is a bigint and node-postgres hands bigints back as strings; Number() is safe up
// to 2^53, which is 9 PB — several orders of magnitude past anything this product will attach.
const toFile = (r: RawFile): FileRow => ({
  id: r.id, tenantId: r.tenant_id, name: r.name, sizeBytes: Number(r.size_bytes),
  contentType: r.content_type, sha256: r.sha256, blobKey: r.blob_key,
  status: r.status as FileRow['status'], waiting: r.waiting,
});

export async function insertFile(tx: Tx, input: {
  tenantId: string; name: string; sizeBytes: number; contentType: string | null;
  sha256: string; blobKey: string; createdBy?: string | null; waitingSince?: Date | null;
}): Promise<FileRow> {
  const r = await tx.query<RawFile>(
    `INSERT INTO files (tenant_id, name, size_bytes, content_type, sha256, blob_key, created_by, waiting_since)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING ${FILE_COLUMNS}`,
    [input.tenantId, input.name, input.sizeBytes, input.contentType, input.sha256, input.blobKey,
     input.createdBy ?? null, input.waitingSince ?? null]);
  return toFile(r.rows[0]!);
}

export async function findFileById(tx: Tx, tenantId: string, fileId: string): Promise<FileRow | null> {
  const r = await tx.query<RawFile>(
    `SELECT ${FILE_COLUMNS} FROM files WHERE tenant_id=$1 AND id=$2`, [tenantId, fileId]);
  return r.rows[0] ? toFile(r.rows[0]) : null;
}

/** AppSec L-3 (`docs/review/20-appsec.md`) / migration 0121: the per-tenant upload quota's usage
 *  query. `active` files only — a deleted file's bytes are no longer "using" the tenant's
 *  allowance, mirroring how `files_by_tenant`/`v_...` reads already scope to `status='active'`. */
export type TenantFileUsage = { bytesUsed: number; fileCount: number };

export async function getTenantFileUsage(tx: Tx, tenantId: string): Promise<TenantFileUsage> {
  const r = await tx.query<{ bytes_used: string; file_count: string }>(
    `SELECT coalesce(sum(size_bytes), 0)::text AS bytes_used, count(*)::text AS file_count
       FROM files WHERE tenant_id = $1 AND status = 'active'`,
    [tenantId]);
  const row = r.rows[0];
  return { bytesUsed: Number(row?.bytes_used ?? 0), fileCount: Number(row?.file_count ?? 0) };
}

// ---------------------------------------------------------------------------------------------
// request tokens — AC-F1 / AC-F2. The token IS the file identity on the wire; the body never is.
// ---------------------------------------------------------------------------------------------

export type FileTokenRow = {
  id: string; tenantId: string; fileId: string; token: string;
  purpose: 'button_b' | 'broadcast' | 'manual';
  state: 'active' | 'revoked';
  expiresAt: Date | null;
};

type RawToken = {
  id: string; tenant_id: string; file_id: string; token: string; purpose: string; state: string;
  expires_at: Date | null;
};

const toToken = (r: RawToken): FileTokenRow => ({
  id: r.id, tenantId: r.tenant_id, fileId: r.file_id, token: r.token,
  purpose: r.purpose as FileTokenRow['purpose'], state: r.state as FileTokenRow['state'],
  expiresAt: r.expires_at,
});

export async function insertFileToken(tx: Tx, input: {
  tenantId: string; fileId: string; token: string; purpose?: FileTokenRow['purpose'];
}): Promise<FileTokenRow> {
  const r = await tx.query<RawToken>(
    `INSERT INTO file_request_tokens (tenant_id, file_id, token, purpose)
     VALUES ($1,$2,$3,$4::file_token_purpose)
     RETURNING id, tenant_id, file_id, token, purpose::text AS purpose, state::text AS state, expires_at`,
    [input.tenantId, input.fileId, input.token, input.purpose ?? 'button_b']);
  return toToken(r.rows[0]!);
}

/**
 * THE file-request lookup (AC-F2). One statement, one input: the token from the address. There is
 * deliberately no variant of this function that takes a name, a subject or a body.
 */
export async function findFileByRequestToken(tx: Tx, tenantId: string, token: string): Promise<
  { token: FileTokenRow; file: FileRow } | null
> {
  const r = await tx.query<RawToken & RawFile & { token_id: string; file_row_id: string }>(
    `SELECT t.id AS token_id, t.tenant_id, t.file_id, t.token, t.purpose::text AS purpose,
            t.state::text AS state, t.expires_at,
            f.id AS file_row_id, f.name, f.size_bytes, f.content_type, f.sha256, f.blob_key,
            f.status::text AS status, (f.waiting_since IS NOT NULL) AS waiting
       FROM file_request_tokens t
       JOIN files f ON f.tenant_id = t.tenant_id AND f.id = t.file_id
      WHERE t.tenant_id = $1 AND t.token = $2`,
    [tenantId, token]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    token: toToken({ ...row, id: row.token_id }),
    file: toFile({ ...row, id: row.file_row_id }),
  };
}

export async function revokeFileToken(tx: Tx, tenantId: string, tokenId: string): Promise<void> {
  await tx.query(
    `UPDATE file_request_tokens SET state='revoked', revoked_at=now()
      WHERE tenant_id=$1 AND id=$2 AND state='active'`, [tenantId, tokenId]);
}

// ---------------------------------------------------------------------------------------------
// requester trust — A3's allowlist
// ---------------------------------------------------------------------------------------------

export async function isAllowlisted(tx: Tx, tenantId: string, email: string): Promise<boolean> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM requester_allowlist WHERE tenant_id=$1 AND email=$2::citext`,
    [tenantId, email]);
  return Number(r.rows[0]?.n ?? '0') > 0;
}

/** UX §4.6 [BE]: on confirmation the address joins the allowlist, so the step never repeats. */
export async function addToAllowlist(tx: Tx, tenantId: string, email: string, note: string): Promise<void> {
  await tx.query(
    `INSERT INTO requester_allowlist (tenant_id, email, note) VALUES ($1,$2::citext,$3)
     ON CONFLICT (tenant_id, email) DO NOTHING`, [tenantId, email, note]);
}

/**
 * RT-06 amendment (2026-09-08): "the step never repeats for them" (UX §4.6) is true FOR THAT
 * FILE, not for the tenant's whole library — confirming one file-request is consent about that
 * one file, not a standing credential. This checks the ONLY evidence that actually says so: a
 * PRIOR request for this exact (tenant, file, requester) that was actually granted. See
 * `domain/files/confirmRequest.ts` and `domain/files/request.ts`'s `evaluateTrust`.
 */
export async function hasGrantedFileRequest(
  tx: Tx, tenantId: string, fileId: string, email: string,
): Promise<boolean> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_requests
      WHERE tenant_id=$1 AND file_id=$2 AND requester_email=$3::citext AND state='granted'`,
    [tenantId, fileId, email]);
  return Number(r.rows[0]?.n ?? '0') > 0;
}

export async function isActiveSubscriber(tx: Tx, tenantId: string, email: string): Promise<boolean> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscribers
      WHERE tenant_id=$1 AND email=$2::citext AND status='ACTIVE'`, [tenantId, email]);
  return Number(r.rows[0]?.n ?? '0') > 0;
}

// ---------------------------------------------------------------------------------------------
// public_links — the filtered-internet lane's artifact. One ACTIVE row per file, by index.
// ---------------------------------------------------------------------------------------------

export type PublicLinkRow = {
  id: string; fileId: string; storageAccountId: string; externalId: string;
  linkId: string | null; url: string | null; state: 'active' | 'revoked';
};

type RawLink = {
  id: string; file_id: string; storage_account_id: string; external_id: string;
  link_id: string | null; url: string | null; state: string;
};

const toLink = (r: RawLink): PublicLinkRow => ({
  id: r.id, fileId: r.file_id, storageAccountId: r.storage_account_id, externalId: r.external_id,
  linkId: r.link_id, url: r.url, state: r.state as PublicLinkRow['state'],
});

export async function findActivePublicLink(tx: Tx, tenantId: string, fileId: string): Promise<PublicLinkRow | null> {
  const r = await tx.query<RawLink>(
    `SELECT id, file_id, storage_account_id, external_id, link_id, url, state::text AS state
       FROM public_links WHERE tenant_id=$1 AND file_id=$2 AND state='active'`, [tenantId, fileId]);
  return r.rows[0] ? toLink(r.rows[0]) : null;
}

export async function insertPublicLink(tx: Tx, input: {
  tenantId: string; fileId: string; storageAccountId: string; externalId: string;
  linkId: string; url: string;
}): Promise<PublicLinkRow> {
  const r = await tx.query<RawLink>(
    `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id, file_id, storage_account_id, external_id, link_id, url, state::text AS state`,
    [input.tenantId, input.fileId, input.storageAccountId, input.externalId, input.linkId, input.url]);
  return toLink(r.rows[0]!);
}

// ---------------------------------------------------------------------------------------------
// storage_accounts — ADV4. Credentials are resolved PER ACCOUNT ROW, never from one global env
// var, so surviving a suspension is "insert a row and re-provision".
// ---------------------------------------------------------------------------------------------

export type StorageAccountRow = { id: string; provider: string; rootFolderId: string | null };

/**
 * R13-3 (`docs/design/13-orchestrator-decisions.md`, binding): `AND tenant_id IS NULL` is
 * defence-in-depth, not a functional necessity — migration 0211's CHECK constraints already make
 * a `customer_drive`-kind row (the only kind that ever carries `tenant_id`) unable to share a
 * `kind` value with `private_share`/`public_link`/`blob`, so this predicate cannot currently
 * change which row is returned. It is written anyway, per CLAUDE.md §3's "an unverified
 * assumption a control rests on is a blocker, not a note": if that CHECK were ever weakened or a
 * future migration widened `storage_account_kind`'s meaning, this is the query every existing
 * central-lookup call site (`domain/sharing/engine.ts`, `domain/delivery/lanes.ts`,
 * `domain/delivery/canary.ts`) already goes through, so the fix is one line here, not N call
 * sites. `test/integration/drive-lane-resolution.test.ts` seeds exactly the scenario this
 * predicate is insurance against and asserts delivery still lands centrally.
 */
export async function findActiveStorageAccount(
  tx: Tx, provider: 'gdrive' | 'zoho_workdrive' | 's3' | 'fs', kind: 'private_share' | 'public_link' | 'blob',
): Promise<StorageAccountRow | null> {
  const r = await tx.query<{ id: string; provider: string; root_folder_id: string | null }>(
    `SELECT id, provider::text AS provider, root_folder_id
       FROM storage_accounts
      WHERE provider=$1::storage_provider AND kind=$2::storage_account_kind AND status='active'
        AND tenant_id IS NULL
      ORDER BY created_at LIMIT 1`,
    [provider, kind]);
  const row = r.rows[0];
  return row ? { id: row.id, provider: row.provider, rootFolderId: row.root_folder_id } : null;
}
