/**
 * apps/api/test/helpers/files.ts — the file/lane/sharing half of the test harness.
 *
 * Everything here goes through the REAL domain functions (`uploadFile`, the lane registry, the
 * Sharing Engine) against a REAL database. Only the four providers are fakes, and each is a
 * deterministic model of the provider's behaviour including its failure modes — which is the
 * whole point of architecture §3.3: without credentials, a fake that lies produces green tests
 * and a broken product.
 */
import { createHash } from 'node:crypto';
import type { TestApp, TestTenant } from './app.ts';
import type { Db } from '../../src/db/pool.ts';
import { uploadFile, type UploadResult } from '../../src/domain/files/upload.ts';
import { buildFileBlock, type FileBlock } from '../../src/domain/files/buttons.ts';
import { laneSettingsFor } from '../../src/domain/files/deliver.ts';
import { findTenantById, type TenantRow } from '../../src/domain/tenant/resolveAddress.ts';
import type { TenantLaneSettings } from '../../src/domain/delivery/lane.ts';

/** The central Zoho account (ADV4). `seedStorageAccount` in `seed.ts` covers the Drive one. */
export async function seedPublicLinkAccount(db: Db): Promise<string> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
       VALUES ('zoho_workdrive','public_link','central workdrive','ZOHO_REFRESH_TOKEN','team-root')
       ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`);
    return r.rows[0]!.id;
  });
}

export async function seedPrivateShareAccount(db: Db): Promise<string> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
       VALUES ('gdrive','private_share','central drive','GOOGLE_OAUTH_REFRESH_TOKEN','drive-root')
       ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`);
    return r.rows[0]!.id;
  });
}

/** Both central accounts, which is the locked MVP model: one Google, one Zoho. */
export async function seedStorageAccounts(db: Db): Promise<{ drive: string; zoho: string }> {
  return { drive: await seedPrivateShareAccount(db), zoho: await seedPublicLinkAccount(db) };
}

export async function tenantRow(t: TestApp, tenantId: string): Promise<TenantRow> {
  const row = await t.db.withSystem((tx) => findTenantById(tx, tenantId));
  if (!row) throw new Error(`no tenant ${tenantId}`);
  return row;
}

export async function laneSettings(t: TestApp, tenantId: string): Promise<TenantLaneSettings> {
  return laneSettingsFor(await tenantRow(t, tenantId), {
    attachmentMaxBytes: t.config.limits.attachmentMaxBytes,
  });
}

/** An owner's upload, so it always has an address. */
export type UploadedFile = UploadResult & { requestToken: string; block: FileBlock };

/**
 * Upload one file the way the dashboard would, and build its two-button block. `sizeBytes` fills
 * the buffer with deterministic bytes — content-addressed storage means two files of the same
 * size would otherwise share a blob key and a sha256.
 */
export async function uploadTestFile(
  t: TestApp, tenant: TestTenant,
  opts: { name: string; sizeBytes: number; contentType?: string; fill?: number },
): Promise<UploadedFile> {
  const bytes = Buffer.alloc(opts.sizeBytes, opts.fill ?? opts.name.charCodeAt(0) % 256);
  const settings = await laneSettings(t, tenant.id);

  const result = await uploadFile(
    {
      db: t.db, clock: t.clock, blobStore: t.app.ports.blobStore, lanes: t.app.lanes,
      quota: {
        bytesQuota: t.config.limits.uploadQuotaBytesPerTenant,
        maxFiles: t.config.limits.uploadMaxFilesPerTenant,
      },
    },
    {
      tenantId: tenant.id, name: opts.name, bytes,
      contentType: opts.contentType ?? 'application/pdf', tenant: settings,
    },
  );

  const requestToken = result.requestToken!;
  const block = await buildFileBlock(t.app.lanes, {
    file: result.file,
    tenantSlug: tenant.slug,
    platformMailDomain: t.config.platformMailDomain,
    requestToken,
    tenant: settings,
  });

  return { ...result, requestToken, block };
}

// ---------------------------------------------------------------------------------------------
// Readers — every one goes through RLS, exactly as the application does.
// ---------------------------------------------------------------------------------------------

export type CopyView = { id: string; externalId: string | null; state: string; shareCount: number };

export async function copies(db: Db, tenantId: string, fileId: string): Promise<CopyView[]> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ id: string; external_id: string | null; state: string; share_count: number }>(
      `SELECT id, external_id, state::text AS state, share_count
         FROM file_copies WHERE tenant_id=$1 AND file_id=$2 ORDER BY created_at`, [tenantId, fileId]);
    return r.rows.map((row) => ({
      id: row.id, externalId: row.external_id, state: row.state, shareCount: row.share_count,
    }));
  });
}

export async function shares(db: Db, tenantId: string, fileId: string): Promise<
  { recipient: string; copyId: string; permissionId: string | null; revokedAt: Date | null }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      recipient_email: string; copy_id: string; provider_permission_id: string | null; revoked_at: Date | null;
    }>(
      `SELECT recipient_email::text AS recipient_email, copy_id, provider_permission_id, revoked_at
         FROM file_shares WHERE tenant_id=$1 AND file_id=$2 ORDER BY granted_at`, [tenantId, fileId]);
    return r.rows.map((row) => ({
      recipient: row.recipient_email, copyId: row.copy_id,
      permissionId: row.provider_permission_id, revokedAt: row.revoked_at,
    }));
  });
}

export async function fileRequests(db: Db, tenantId: string): Promise<
  { id: string; fileId: string; requester: string; state: string; trustBasis: string; laneId: string | null }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      id: string; file_id: string; requester_email: string; state: string; trust_basis: string;
      lane_id: string | null;
    }>(
      `SELECT id, file_id, requester_email::text AS requester_email, state::text AS state,
              trust_basis::text AS trust_basis, lane_id::text AS lane_id
         FROM file_requests WHERE tenant_id=$1 ORDER BY created_at`, [tenantId]);
    return r.rows.map((row) => ({
      id: row.id, fileId: row.file_id, requester: row.requester_email, state: row.state,
      trustBasis: row.trust_basis, laneId: row.lane_id,
    }));
  });
}

export async function copyIntents(db: Db, tenantId: string, fileId: string): Promise<
  { reason: string; state: string; fromCopyId: string | null }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ reason: string; state: string; from_copy_id: string | null }>(
      `SELECT reason::text AS reason, state::text AS state, from_copy_id
         FROM copy_intents WHERE tenant_id=$1 AND file_id=$2 ORDER BY created_at`, [tenantId, fileId]);
    return r.rows.map((row) => ({ reason: row.reason, state: row.state, fromCopyId: row.from_copy_id }));
  });
}

export async function publicLinks(db: Db, tenantId: string, fileId: string): Promise<
  { url: string | null; state: string }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ url: string | null; state: string }>(
      `SELECT url, state::text AS state FROM public_links WHERE tenant_id=$1 AND file_id=$2`,
      [tenantId, fileId]);
    return r.rows;
  });
}

/** AC-F7's read path, exercised as the dashboard would: through the view, under RLS. */
export async function fileRecipients(db: Db, tenantId: string, fileId: string): Promise<
  {
    recipient: string; trustBasis: string | null; laneId: string | null; copyState: string;
    storageKind: string | null;
  }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      recipient_email: string; trust_basis: string | null; lane_id: string | null; copy_state: string;
      storage_kind: string | null;
    }>(
      `SELECT recipient_email::text AS recipient_email, trust_basis::text AS trust_basis,
              lane_id::text AS lane_id, copy_state::text AS copy_state, storage_kind
         FROM v_file_recipients WHERE tenant_id=$1 AND file_id=$2 ORDER BY granted_at`,
      [tenantId, fileId]);
    return r.rows.map((row) => ({
      recipient: row.recipient_email, trustBasis: row.trust_basis,
      laneId: row.lane_id, copyState: row.copy_state, storageKind: row.storage_kind,
    }));
  });
}

export async function allowlist(db: Db, tenantId: string): Promise<string[]> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{ email: string }>(
      `SELECT email::text AS email FROM requester_allowlist WHERE tenant_id=$1 ORDER BY email`, [tenantId]);
    return r.rows.map((row) => row.email);
  });
}

/** Make an address a trusted requester the way a real ACTIVE subscriber is (A3). */
export async function makeSubscriber(db: Db, tenantId: string, email: string): Promise<void> {
  await db.withTenant(tenantId, async (tx) => {
    const s = await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2::citext,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
      [tenantId, email, unsubToken(`${tenantId}:${email}`)]);
    const id = s.rows[0]!.id;
    await tx.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
          request_from_address, request_dmarc, request_raw_text, confirmed_at,
          confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
       VALUES ($1,$2,$3::citext,'confirmed','double_opt_in', now(), $3::citext,'pass','הצטרפות',
               now(), $3::citext,'pass','כן', now() + interval '7 years')`,
      [tenantId, id, email]);
    await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  });
}

/**
 * 26 chars of `[a-z2-7]`, derived from TENANT + address with SHA-256.
 *
 * A hand-rolled FNV variant sat here first and produced COLLIDING tokens for different addresses,
 * which surfaced as `subscribers_unsubscribe_token_key` violations in the AC-F5 setup. The token
 * is globally unique in the schema, so a weak hash in a helper turns into a confusing failure in
 * an unrelated test — use a real digest.
 */
function unsubToken(seed: string): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const digest = createHash('sha256').update(seed).digest();
  let out = '';
  for (let i = 0; i < 26; i++) out += alphabet[digest[i]! % 32];
  return out;
}
