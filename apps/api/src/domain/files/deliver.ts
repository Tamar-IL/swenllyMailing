/**
 * apps/api/src/domain/files/deliver.ts — hand one file to one verified requester (PRD §5 Flow C
 * steps 3-5; AC-F3, AC-F4, AC-F5, AC-F7).
 *
 * This runs in a JOB, not in the inbound transaction, for three reasons that are all consequences
 * of the same fact — delivery talks to a third party:
 *
 *   - a provider round-trip must never hold a transaction that is also holding an inbound
 *     message hostage;
 *   - a `ShareQuotaExceededError` is a normal outcome that triggers rotation, and rotation needs
 *     its own transactions (architecture §4.2);
 *   - pacing is expressed as `jobs.run_after`, which only exists for a job.
 *
 * WHAT THIS FUNCTION MAY NOT DO, ever: pick a different recipient. `file_requests.requester_email`
 * was written from the DMARC-verified `From` and is the only address read here. There is no
 * parameter, header or body that can redirect it (AC-F3).
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../../jobs/queue.ts';
import { RateLimitedError } from '../../lib/errors.ts';
import { audit } from '../audit/log.ts';
import { enqueueMail } from '../mail/send.ts';
import { rejectionCopy } from '../mail/templates.ts';
import { formatFileSize } from './buttons.ts';
import { findFileById, type FileRow } from '../../db/repositories/files.ts';
import { PacedShare, type LaneRegistry } from '../delivery/lanes.ts';
import { LANE_DB_ID, type LaneId, type TenantLaneSettings } from '../delivery/lane.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export type DeliverFilePayload = {
  tenantId: string;
  fileRequestId: string;
  /** UX §4.4's "שוב": re-deliver through the other lane. Never changes the file or the address. */
  preferLane: LaneId | null;
};

export type DeliverDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  lanes: LaneRegistry;
  attachmentMaxBytes: number;
  softThreshold: number;
  pacePerMinute: number;
};

export type DeliverOutcome =
  | { kind: 'delivered'; laneId: LaneId; fileRequestId: string }
  | { kind: 'already_delivered'; fileRequestId: string }
  | { kind: 'denied'; reason: string; fileRequestId: string }
  | { kind: 'missing' };

type RequestRow = {
  id: string; file_id: string; requester_email: string; state: string;
  trust_basis: string; dmarc_result: string;
};

/** Per-tenant overrides resolved against the config defaults, once, at the top of the flow. */
export function laneSettingsFor(tenant: TenantRow, defaults: {
  attachmentMaxBytes: number;
}): TenantLaneSettings {
  return {
    tenantId: tenant.id,
    publicLinkEnabled: tenant.lanePublicLinkEnabled,
    privateShareEnabled: tenant.lanePrivateShareEnabled,
    attachmentEnabled: tenant.laneAttachmentEnabled,
    attachmentMaxBytes: tenant.attachmentMaxBytes ?? defaults.attachmentMaxBytes,
    fileStorage: tenant.fileStorage,
  };
}

export async function deliverFileRequest(
  deps: DeliverDeps, tenant: TenantRow, payload: DeliverFilePayload,
): Promise<DeliverOutcome> {
  const { db } = deps;
  const at = deps.clock.now();

  const loaded = await db.withTenant(tenant.id, async (tx) => {
    const r = await tx.query<RequestRow>(
      `SELECT id, file_id, requester_email::text AS requester_email, state::text AS state,
              trust_basis::text AS trust_basis, dmarc_result::text AS dmarc_result
         FROM file_requests WHERE tenant_id=$1 AND id=$2`,
      [tenant.id, payload.fileRequestId]);
    const request = r.rows[0];
    if (!request) return null;
    const file = await findFileById(tx, tenant.id, request.file_id);
    return { request, file };
  });

  if (!loaded) return { kind: 'missing' };
  const { request, file } = loaded;

  if (request.state === 'granted') return { kind: 'already_delivered', fileRequestId: request.id };
  if (request.state === 'denied' || request.state === 'dropped') {
    return { kind: 'denied', reason: request.state, fileRequestId: request.id };
  }
  // The schema refuses a granted request whose trust basis is still `unknown`; refusing here
  // makes the reason legible instead of surfacing later as a constraint violation.
  if (request.trust_basis === 'unknown') {
    return { kind: 'denied', reason: 'awaiting_confirmation', fileRequestId: request.id };
  }
  if (!file || file.status !== 'active') {
    return deny(deps, tenant, request, null, 'file_deleted', at);
  }

  const settings = laneSettingsFor(tenant, { attachmentMaxBytes: deps.attachmentMaxBytes });

  // Lane choice. `preferLane` only ever REORDERS the two lanes; it cannot enable a disabled one
  // and it cannot make a lane carry a file it refuses.
  let choice = deps.lanes.chooseFor(file, settings);
  if (payload.preferLane) {
    const preferred = deps.lanes.get(payload.preferLane);
    if (preferred.isEnabled(settings) && preferred.canCarry(file, settings)) {
      choice = { lane: preferred, reason: 'audience_preference' };
    }
  }
  if (!choice) return deny(deps, tenant, request, file, 'lane_unavailable', at);

  // The recipient: the DMARC-verified From, read from the row, and nothing else (AC-F3).
  const recipient = request.requester_email;

  let result;
  try {
    result = await choice.lane.deliver(file, recipient, settings, { fileRequestId: request.id });
  } catch (err) {
    if (err instanceof PacedShare) {
      // §4.2 pacing. Not a failure and not a message to anybody: the job comes back later, and
      // `jobs.run_after` is where "later" lives.
      throw new RateLimitedError('swenlly-share-pace', err.retryAfterMs, { fileRequestId: request.id });
    }
    throw err;
  }

  if (!result.ok) {
    // A lane that is disabled or cannot carry the file. Try the other one before giving up —
    // "the whole product still delivers" is the ADV3 requirement, not "the preferred lane works".
    const fallback = deps.lanes.chooseFor(file, settings);
    if (fallback && fallback.lane.id !== choice.lane.id) {
      const second = await fallback.lane.deliver(file, recipient, settings, { fileRequestId: request.id });
      if (second.ok) return complete(deps, tenant, request, file, fallback.lane.id, second.value, at);
    }
    return deny(deps, tenant, request, file, 'lane_unavailable', at);
  }

  return complete(deps, tenant, request, file, choice.lane.id, result.value, at);
}

async function complete(
  deps: DeliverDeps, tenant: TenantRow, request: RequestRow, file: FileRow,
  laneId: LaneId, result: { kind: string; laneId: string; detail?: Record<string, unknown> },
  at: Date,
): Promise<DeliverOutcome> {
  const recipient = request.requester_email;

  await deps.db.withTenant(tenant.id, async (tx) => {
    await tx.query(
      `UPDATE file_requests SET state='granted', lane_id=$3::delivery_lane, resolved_at=$4
        WHERE tenant_id=$1 AND id=$2`,
      [tenant.id, request.id, LANE_DB_ID[laneId], at]);

    // AC-F7: sender, DMARC result, allowlist/confirm status, file, tenant, timestamp — one row,
    // and `v_file_recipients` answers "who has received this file" from the same facts.
    await audit(tx, {
      tenantId: tenant.id, action: 'file_share.granted', decision: 'granted', actorType: 'system',
      actorEmail: recipient, dmarcResult: request.dmarc_result as never,
      trustBasis: request.trust_basis, fileId: file.id,
      subjectType: 'file_request', subjectId: request.id,
      detail: { lane: laneId, ...(result.detail ?? {}) },
    });

    if (laneId === 'attachment') {
      await enqueueMail(tx, deps.queue, {
        templateId: 'file_delivery_attachment', to: recipient, tenantId: tenant.id,
        // UX §4.4: the same `+file-<token>@` address, so a reply of "שוב" reaches a machine.
        replyTo: { kind: 'file', token: await requestTokenFor(tx, tenant.id, request.id) },
        at: at.toISOString(),
        params: { fileName: file.name, fileSize: formatFileSize(file.sizeBytes), recipientEmail: recipient },
        attachment: {
          blobKey: file.blobKey, filename: file.name,
          contentType: file.contentType ?? 'application/octet-stream', sizeBytes: file.sizeBytes,
        },
      }, { idempotencyKey: `file_deliver:${request.id}` });
    } else {
      // UX §5.2's connected-owner variant: `ownerDriveEmail`, a THIRD field alongside the
      // existing label/url shape (`11-ux-flows.md §3.3`'s own note to backend-engineer) — unset
      // for the central/degraded-fallback case, and the template branch simply does not render.
      const ownerDriveEmail = result.detail?.['ownerDriveEmail'];
      await enqueueMail(tx, deps.queue, {
        templateId: 'file_delivery_private_share', to: recipient, tenantId: tenant.id,
        replyTo: { kind: 'file', token: await requestTokenFor(tx, tenant.id, request.id) },
        at: at.toISOString(),
        params: {
          fileName: file.name, fileSize: formatFileSize(file.sizeBytes), recipientEmail: recipient,
          ...(typeof ownerDriveEmail === 'string' ? { ownerDriveEmail } : {}),
        },
      }, { idempotencyKey: `file_deliver:${request.id}` });
    }
  });

  return { kind: 'delivered', laneId, fileRequestId: request.id };
}

/** The token the request arrived on, so the reply's `Reply-To` closes the same loop (UX §4.4). */
async function requestTokenFor(
  tx: { query: (t: string, v?: readonly unknown[]) => Promise<{ rows: { token: string }[] }> },
  tenantId: string, fileRequestId: string,
): Promise<string> {
  const r = await tx.query(
    `SELECT t.token FROM file_requests r
       JOIN file_request_tokens t ON t.tenant_id = r.tenant_id AND t.id = r.token_id
      WHERE r.tenant_id=$1 AND r.id=$2`, [tenantId, fileRequestId]);
  const token = r.rows[0]?.token;
  if (!token) throw new Error(`deliver_file: request ${fileRequestId} has no request token`);
  return token;
}

async function deny(
  deps: DeliverDeps, tenant: TenantRow, request: RequestRow, file: FileRow | null,
  reason: 'file_deleted' | 'lane_unavailable', at: Date,
): Promise<DeliverOutcome> {
  const recipient = request.requester_email;
  const copy = rejectionCopy(reason, tenant.displayName, tenant.ownerEmail);

  await deps.db.withTenant(tenant.id, async (tx) => {
    await tx.query(
      `UPDATE file_requests SET state='denied', denial_reason=$3, resolved_at=$4
        WHERE tenant_id=$1 AND id=$2`, [tenant.id, request.id, reason, at]);
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.denied', decision: 'denied', actorType: 'system',
      actorEmail: recipient, dmarcResult: request.dmarc_result as never,
      trustBasis: request.trust_basis, fileId: file?.id ?? null,
      subjectType: 'file_request', subjectId: request.id, detail: { reason },
    });
    // A refusal is still a reply to a VERIFIED sender, so it is safe to send (UX §4.7).
    await enqueueMail(tx, deps.queue, {
      templateId: 'file_request_rejected', to: recipient, tenantId: tenant.id,
      replyTo: { kind: 'owner' }, at: at.toISOString(),
      params: { reason: copy.reason, remedy: copy.remedy },
    }, { idempotencyKey: `file_reject_req:${request.id}` });
  });

  return { kind: 'denied', reason, fileRequestId: request.id };
}
