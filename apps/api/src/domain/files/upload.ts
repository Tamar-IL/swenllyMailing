/**
 * apps/api/src/domain/files/upload.ts — upload a file and mint its two ways of being received
 * (PRD §5 Flow C "UPLOAD", UX §2.6, AC-F1).
 *
 * The order matters and is the reason this is not one big transaction:
 *
 *   1. **Bytes into OUR blob store first.** Content-addressed, so a re-upload of the same bytes
 *      is free. This copy is the system of record; Google and Zoho are delivery channels
 *      (architecture §3.1). Everything downstream can be re-provisioned from it.
 *   2. **`files` row + `file_request_tokens` row in ONE transaction.** A file that exists with no
 *      way to request it is a dead row in the dashboard; the token is minted with the file.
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
import { audit } from '../audit/log.ts';
import { insertFile, insertFileToken, type FileRow } from '../../db/repositories/files.ts';
import type { LaneRegistry } from '../delivery/lanes.ts';
import type { TenantLaneSettings } from '../delivery/lane.ts';

export type UploadInput = {
  tenantId: string;
  name: string;
  bytes: Buffer;
  contentType: string | null;
  createdBy?: string | null;
  tenant: TenantLaneSettings;
};

export type UploadResult = {
  file: FileRow;
  requestToken: string;
  /** UX §2.6's three-step narration, reported honestly: step 2 may be `failed` on a good upload. */
  steps: {
    stored: 'ok';
    publicLink: 'ok' | 'skipped_disabled' | 'failed';
    requestAddress: 'ok';
  };
  publicLinkError: string | null;
};

export type UploadDeps = {
  db: Db;
  clock: Clock;
  blobStore: BlobStorePort;
  lanes: LaneRegistry;
};

/** File names reach a provider and a `Content-Disposition` header; neither tolerates a newline. */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\r\n\t\0]/g, ' ').replace(/[/\\]/g, '-').trim();
  return (cleaned === '' ? 'file' : cleaned).slice(0, 200);
}

export async function uploadFile(deps: UploadDeps, input: UploadInput): Promise<UploadResult> {
  const name = sanitizeFileName(input.name);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');

  // 1. Our canonical bytes.
  const blob = await deps.blobStore.put(input.bytes, { sha256 });

  // 2. The file and its request token, together or not at all.
  const requestToken = mintToken();
  const file = await deps.db.withTenant(input.tenantId, async (tx) => {
    const row = await insertFile(tx, {
      tenantId: input.tenantId, name, sizeBytes: blob.sizeBytes, contentType: input.contentType,
      sha256: blob.sha256, blobKey: blob.key, createdBy: input.createdBy ?? null,
    });
    await insertFileToken(tx, { tenantId: input.tenantId, fileId: row.id, token: requestToken, purpose: 'button_b' });
    await audit(tx, {
      tenantId: input.tenantId, action: 'file.uploaded', decision: 'accepted', actorType: 'user',
      actorUserId: input.createdBy ?? null, fileId: row.id,
      detail: { name, sizeBytes: blob.sizeBytes, sha256: blob.sha256 },
    });
    return row;
  });

  // 3. Best effort, and reported as such.
  let publicLink: UploadResult['steps']['publicLink'] = 'ok';
  let publicLinkError: string | null = null;
  const lane = deps.lanes.get('public-link');
  if (!lane.isEnabled(input.tenant)) {
    publicLink = 'skipped_disabled';
  } else {
    try {
      const prepared = await lane.prepare(file, input.tenant);
      if (!prepared.ok) {
        publicLink = 'failed';
        publicLinkError = prepared.reason;
      }
    } catch (err) {
      publicLink = 'failed';
      publicLinkError = err instanceof Error ? err.message : String(err);
    }
  }

  await deps.db.withTenant(input.tenantId, (tx) => audit(tx, {
    tenantId: input.tenantId, action: 'file.lane_prepared',
    decision: publicLink === 'ok' ? 'accepted' : 'noop',
    actorType: 'system', fileId: file.id,
    detail: { lane: 'public-link', outcome: publicLink, error: publicLinkError },
  }));

  return {
    file, requestToken,
    steps: { stored: 'ok', publicLink, requestAddress: 'ok' },
    publicLinkError,
  };
}
