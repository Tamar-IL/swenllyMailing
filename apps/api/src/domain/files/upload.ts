/**
 * apps/api/src/domain/files/upload.ts — upload a file and mint its two ways of being received
 * (PRD §5 Flow C "UPLOAD", UX §2.6, AC-F1).
 *
 * The order matters and is the reason this is not one big transaction:
 *
 *   1. **Bytes into OUR blob store first.** Content-addressed, so a re-upload of the same bytes
 *      is free — including a request that the next step goes on to reject for quota. This copy
 *      is the system of record; Google and Zoho are delivery channels (architecture §3.1).
 *      Everything downstream can be re-provisioned from it.
 *   0+2. **The per-tenant quota (AppSec L-3) is checked, and the `files` row + the
 *      `file_request_tokens` row it gates are inserted, in ONE locked transaction** (RT3-05,
 *      `docs/review/28-red-team-pass3.md`: a per-tenant `pg_advisory_xact_lock` around the
 *      check-and-insert, the same pattern `tenant/provision.ts` uses — see the fix's comment at
 *      the call site for why a bare unlocked read let N concurrent uploads all pass one quota).
 *      A file that exists with no way to request it is a dead row in the dashboard; the token is
 *      minted with the file.
 *   3. **The public-link lane is prepared BEST-EFFORT, outside that transaction.** Zoho is a
 *      third party that can be down. UX §2.6 is explicit: *"partial success is shown as partial,
 *      never as failure and never as success"* — the file saves, Button B already works, and the
 *      screen offers a retry. A failed step 3 must never roll back step 2.
 *
 * The file lands under the tenant's own folder (`swenlly/<tenantId>`), per PRD §5 Flow C.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { BlobStorePort } from '../../ports/types.ts';
import { mintToken } from '../../lib/ids.ts';
import { AppError } from '../../lib/errors.ts';
import { audit } from '../audit/log.ts';
import {
  getTenantFileUsage, insertFile, insertFileToken, type FileRow,
} from '../../db/repositories/files.ts';
import type { LaneRegistry } from '../delivery/lanes.ts';
import type { TenantLaneSettings } from '../delivery/lane.ts';

/**
 * AppSec L-3: the per-tenant upload quota. Both carry a machine-readable `code` a client can map
 * to a Hebrew string (`upload_quota_exceeded` / `upload_file_limit_exceeded`) rather than
 * rendering the English `message`, which is for logs and support, not the dashboard.
 */
export class UploadQuotaExceededError extends AppError {
  constructor(message: string, detail: Record<string, unknown> = {}) {
    super('upload_quota_exceeded', message, detail);
  }
}
export class UploadFileLimitExceededError extends AppError {
  constructor(message: string, detail: Record<string, unknown> = {}) {
    super('upload_file_limit_exceeded', message, detail);
  }
}

export type UploadInput = {
  tenantId: string;
  name: string;
  bytes: Buffer;
  contentType: string | null;
  createdBy?: string | null;
  tenant: TenantLaneSettings;
  /** An editor's upload: stored, and published by nobody but an owner (`approve.ts`). */
  waitsForOwner?: boolean;
};

export type UploadResult = {
  file: FileRow;
  /** `null` while the file waits for an owner: the address does not exist yet. */
  requestToken: string | null;
  /** UX §2.6's three-step narration, reported honestly: step 2 may be `failed` on a good upload. */
  steps: {
    stored: 'ok';
    publicLink: 'ok' | 'skipped_disabled' | 'failed' | 'waiting';
    requestAddress: 'ok' | 'waiting';
  };
  publicLinkError: string | null;
};

export type UploadDeps = {
  db: Db;
  clock: Clock;
  blobStore: BlobStorePort;
  lanes: LaneRegistry;
  /** AppSec L-3. Config, not per-tenant (no override column exists — see `config.ts`). */
  quota: { bytesQuota: number; maxFiles: number };
};

/** File names reach a provider and a `Content-Disposition` header; neither tolerates a newline. */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\r\n\t\0]/g, ' ').replace(/[/\\]/g, '-').trim();
  return (cleaned === '' ? 'file' : cleaned).slice(0, 200);
}

export async function uploadFile(deps: UploadDeps, input: UploadInput): Promise<UploadResult> {
  const name = sanitizeFileName(input.name);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');

  // 0. Refuse what is already over the limit before a byte is stored: refused bytes used to stay on the disk. The locked check
  // below still decides; only uploads racing each other over the line can leave one behind.
  const overLimit = (usage: { fileCount: number; bytesUsed: number }): void => {
    if (usage.fileCount >= deps.quota.maxFiles) {
      throw new UploadFileLimitExceededError(
        `tenant already has ${usage.fileCount} active files, at or above the ${deps.quota.maxFiles} limit`,
        { fileCount: usage.fileCount, maxFiles: deps.quota.maxFiles });
    }
    if (usage.bytesUsed + input.bytes.length > deps.quota.bytesQuota) {
      throw new UploadQuotaExceededError(
        `this upload (${input.bytes.length}B) would bring usage to ` +
        `${usage.bytesUsed + input.bytes.length}B, above the ${deps.quota.bytesQuota}B quota`,
        { bytesUsed: usage.bytesUsed, bytesQuota: deps.quota.bytesQuota, uploadBytes: input.bytes.length });
    }
  };
  overLimit(await deps.db.withTenant(input.tenantId, (tx) => getTenantFileUsage(tx, input.tenantId)));

  // 1. Our canonical bytes first. Content-addressed, so this is cheap and idempotent even for a
  // request that step 0+2 below goes on to reject — no `files` row is ever created for it, so it
  // costs nothing beyond the store write itself (unchanged from the original design's step 1).
  const blob = await deps.blobStore.put(input.bytes, { sha256 });

  // 0+2. AppSec L-3: the per-tenant quota AND the `files`/`file_request_tokens` rows it gates,
  // decided ATOMICALLY, inside one locked transaction.
  //
  // RT3-05 (docs/review/28-red-team-pass3.md): the PREVIOUS shape ran the quota's usage read as
  // an unlocked `SELECT sum(...)` in its own short transaction, with nothing held across the
  // later INSERT — a plain check-then-act race. Every one of N concurrent uploads observed the
  // SAME pre-race usage and ALL passed; the overshoot was `N × upload size`, not "at most one
  // upload's worth" as the old comment (wrongly) claimed, and N was chosen by the client, not the
  // quota.
  //
  // THE FIX, the same pattern `tenant/provision.ts` already uses for its own check-then-insert
  // race: a `pg_advisory_xact_lock` held for the transaction's lifetime (auto-released on
  // commit/rollback/crash), so every concurrent uploader for ONE tenant queues on the lock and
  // re-reads usage AFTER the previous holder committed — admission is decided against the real,
  // current count, never a snapshot every racer read before anyone else wrote.
  //
  // The lock key is PER-TENANT (`'swenlly.upload_quota:' || tenantId`), not global like
  // provisioning's: uploads are a per-request path with real concurrent traffic across tenants,
  // and tenants never contend with each other for this resource, so serializing only within a
  // tenant is both correct and cheap. Distinct from every other `hashtextextended` key in this
  // codebase (`swenlly.tenant_provisioning`, `swenlly.share:<fileId>`) and from `scripts/
  // migrate.ts`'s literal `pg_advisory_lock(4113007001)` — same single-bigint key space, no
  // collision (`docs/review/28-red-team-pass3.md`'s "Advisory-lock key collision" audit).
  const requestToken = input.waitsForOwner ? null : mintToken();
  const file = await deps.db.withTenant(input.tenantId, async (tx) => {
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('swenlly.upload_quota:' || $1::text, 0))`,
      [input.tenantId]);

    overLimit(await getTenantFileUsage(tx, input.tenantId));

    const row = await insertFile(tx, {
      tenantId: input.tenantId, name, sizeBytes: blob.sizeBytes, contentType: input.contentType,
      sha256: blob.sha256, blobKey: blob.key, createdBy: input.createdBy ?? null,
      waitingSince: input.waitsForOwner ? deps.clock.now() : null,
    });
    if (requestToken !== null) await insertFileToken(tx, { tenantId: input.tenantId, fileId: row.id, token: requestToken, purpose: 'button_b' });
    await audit(tx, {
      tenantId: input.tenantId, action: 'file.uploaded', decision: 'accepted', actorType: 'user',
      actorUserId: input.createdBy ?? null, fileId: row.id,
      detail: { name, sizeBytes: blob.sizeBytes, sha256: blob.sha256, ...(input.waitsForOwner ? { waitsForOwner: true } : {}) },
    });
    return row;
  });

  if (requestToken === null) return { file, requestToken, steps: { stored: 'ok', publicLink: 'waiting', requestAddress: 'waiting' }, publicLinkError: null };

  // 3. Best effort, and reported as such.
  const { publicLink, publicLinkError } = await preparePublicLink(deps, file, input.tenant);
  return { file, requestToken, steps: { stored: 'ok', publicLink, requestAddress: 'ok' }, publicLinkError };
}

/** The filtered-internet link, best effort: a file without one is still a good file. Used by the upload and by an owner's approval. */
export async function preparePublicLink(
  deps: Pick<UploadDeps, 'db' | 'lanes'>, file: FileRow, tenant: TenantLaneSettings,
): Promise<{ publicLink: 'ok' | 'skipped_disabled' | 'failed'; publicLinkError: string | null }> {
  let publicLink: 'ok' | 'skipped_disabled' | 'failed' = 'ok';
  let publicLinkError: string | null = null;
  const lane = deps.lanes.get('public-link');
  if (!lane.isEnabled(tenant)) {
    publicLink = 'skipped_disabled';
  } else {
    try {
      const prepared = await lane.prepare(file, tenant);
      if (!prepared.ok) {
        publicLink = 'failed';
        publicLinkError = prepared.reason;
      }
    } catch (err) {
      publicLink = 'failed';
      publicLinkError = err instanceof Error ? err.message : String(err);
    }
  }

  await deps.db.withTenant(file.tenantId, (tx) => audit(tx, {
    tenantId: file.tenantId, action: 'file.lane_prepared',
    decision: publicLink === 'ok' ? 'accepted' : 'noop',
    actorType: 'system', fileId: file.id,
    detail: { lane: 'public-link', outcome: publicLink, error: publicLinkError },
  }));
  return { publicLink, publicLinkError };
}
