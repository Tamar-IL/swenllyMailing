/**
 * apps/api/src/domain/delivery/lanes.ts — the three lanes and the registry (architecture §3.0,
 * decision ADV3).
 *
 * All three lanes exist in the MVP, each with a kill switch, and the registry is the ONLY place
 * that knows which provider backs which audience. Turning the filtered-internet lane off is a
 * config change (`LANE_PUBLIC_LINK_ENABLED=false`, or `tenants.lane_public_link_enabled=false`),
 * not a code change and not a data migration — which is the whole point, because the #1 external
 * risk in this product is a filter vendor de-whitelisting the public-link host.
 *
 * `chooseFor` is the lane-selection policy in one function, so "which lane did we pick and why"
 * is a single readable decision that the audit trail records verbatim:
 *
 *   file fits the attachment ceiling  → attachment lane      (A6: the ceiling is CONFIG)
 *   file does not                     → private-share lane
 *   whichever of those is disabled    → fall through to the other, then to an honest refusal
 *
 * The attachment ceiling is `min(tenant override ?? config, outbound.senderCapabilities())`.
 * A6 exists because "~20 MB" in the PRD is above real provider limits once base64 inflates it by
 * a third; honouring the tilde is engineering, not a scope change.
 */
import type { Clock } from '../../lib/clock.ts';
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { BlobStorePort, OutboundMailPort, PrivateSharePort, PublicLinkPort } from '../../ports/types.ts';
import {
  findActivePublicLink, findActiveStorageAccount, insertPublicLink,
} from '../../db/repositories/files.ts';
import { grantShare, tenantFolder, type SharingConfig } from '../sharing/engine.ts';
import type {
  DeliverContext, DeliveryLane, DeliveryResult, FileRecord, LaneArtifact, LaneChoice, LaneId,
  LaneOutcome, LaneRefusal, TenantLaneSettings,
} from './lane.ts';

export type GlobalLaneSwitches = { publicLink: boolean; privateShare: boolean; attachment: boolean };

export type LaneDeps = {
  db: Db;
  clock: Clock;
  publicLink: PublicLinkPort;
  privateShare: PrivateSharePort;
  blobStore: BlobStorePort;
  outboundMail: OutboundMailPort;
  /** The GLOBAL half of the kill switch (`LANE_*_ENABLED`). The tenant half arrives per call. */
  lanes: GlobalLaneSwitches;
  sharing: SharingConfig;
  /** RT5-06: threaded straight through to `grantShare`'s own `SharingDeps.queue` — see that
   *  type's doc comment for why the Sharing Engine now needs a queue at all. */
  queue: Queue;
  alertWindowSeconds: number;
  logger?: import('../../lib/logger.ts').Logger;
};

/** UX §3.1 rule 4: labels name the person's situation, never the vendor or the technology. */
export const AUDIENCE_LABEL = {
  'filtered-internet': 'למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק)',
  'email-only': 'למי שיש מייל בלבד',
} as const;

const disabled = (by: 'global' | 'tenant'): LaneRefusal => ({ ok: false, reason: 'disabled', by });

// ---------------------------------------------------------------------------------------------
// Lane 1 — public link (filtered-internet). One artifact per file, reused forever.
// ---------------------------------------------------------------------------------------------

function publicLinkLane(deps: LaneDeps): DeliveryLane {
  return {
    id: 'public-link',
    audience: 'filtered-internet',

    isEnabled: (t) => deps.lanes.publicLink && t.publicLinkEnabled,
    // One link, unlimited openers; no per-recipient cost at all. A file that waits for the owner is not published.
    canCarry: (file) => file.waiting !== true,

    async prepare(file, tenant): Promise<LaneOutcome<LaneArtifact>> {
      if (!deps.lanes.publicLink) return disabled('global');
      if (!tenant.publicLinkEnabled) return disabled('tenant');
      if (file.waiting) return { ok: false, reason: 'not_provisioned' };

      const existing = await deps.db.withTenant(file.tenantId, (tx) => findActivePublicLink(tx, file.tenantId, file.id));
      if (existing?.url && existing.linkId) {
        return { ok: true, value: {
          laneId: 'public-link', url: existing.url, linkId: existing.linkId,
          externalId: existing.externalId, storageAccountId: existing.storageAccountId,
        } };
      }

      const account = await deps.db.withTenant(file.tenantId,
        (tx) => findActiveStorageAccount(tx, 'zoho_workdrive', 'public_link'));
      if (!account) return { ok: false, reason: 'not_provisioned' };

      // The BlobRef is a HANDLE, not the bytes: the adapter resolves it through the blob store it
      // was composed with, so a 300 MB upload never sits in this function's memory.
      const sizeBytes = await deps.blobStore.size({ key: file.blobKey });
      const ref = await deps.publicLink.upload({
        blob: { key: file.blobKey, sizeBytes, sha256: file.sha256 },
        name: file.name,
        folder: tenantFolder(file.tenantId),
        account: { id: account.id, rootFolderId: account.rootFolderId },
      });
      const link = await deps.publicLink.createPublicLink(ref, { allowDownload: true });

      // `public_links_one_active` is a partial unique index, so a concurrent second prepare loses
      // the race with 23505 rather than producing two live links for one file.
      const row = await deps.db.withTenant(file.tenantId, (tx) => insertPublicLink(tx, {
        tenantId: file.tenantId, fileId: file.id, storageAccountId: account.id,
        externalId: ref.externalId, linkId: link.linkId, url: link.url,
      }));
      return { ok: true, value: {
        laneId: 'public-link', url: row.url!, linkId: row.linkId!,
        externalId: row.externalId, storageAccountId: row.storageAccountId,
      } };
    },

    async deliver(file, _to, tenant): Promise<LaneOutcome<DeliveryResult>> {
      const artifact = await this.prepare(file, tenant);
      if (!artifact.ok) return artifact;
      if (artifact.value.laneId !== 'public-link') return { ok: false, reason: 'not_provisioned' };
      return { ok: true, value: {
        kind: 'link', renderAs: 'button', laneId: 'public-link',
        label: AUDIENCE_LABEL['filtered-internet'], href: artifact.value.url,
      } };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Lane 2 — private share (email-only). This is the lane the Sharing Engine stands behind.
// ---------------------------------------------------------------------------------------------

function privateShareLane(deps: LaneDeps): DeliveryLane {
  return {
    id: 'private-share',
    audience: 'email-only',

    isEnabled: (t) => deps.lanes.privateShare && t.privateShareEnabled,
    canCarry: () => true,     // no size ceiling of its own; that is the attachment lane's problem

    async prepare(file, tenant): Promise<LaneOutcome<LaneArtifact>> {
      if (!deps.lanes.privateShare) return disabled('global');
      if (!tenant.privateShareEnabled) return disabled('tenant');
      // Provisioning the first copy is the Sharing Engine's `first_copy` intent, and it happens
      // on the first grant. Preparing eagerly would create a Drive object for a file nobody has
      // asked for — a real cost against a central account with finite quota.
      return { ok: false, reason: 'not_provisioned' };
    },

    async deliver(file, to, tenant, ctx?: DeliverContext): Promise<LaneOutcome<DeliveryResult>> {
      if (!deps.lanes.privateShare) return disabled('global');
      if (!tenant.privateShareEnabled) return disabled('tenant');

      const outcome = await grantShare(
        {
          db: deps.db, clock: deps.clock, privateShare: deps.privateShare, blobStore: deps.blobStore,
          config: deps.sharing, queue: deps.queue, alertWindowSeconds: deps.alertWindowSeconds,
          ...(deps.logger ? { logger: deps.logger } : {}),
        },
        {
          tenantId: file.tenantId, file, requesterEmail: to, fileRequestId: ctx?.fileRequestId ?? null,
          fileStorage: tenant.fileStorage,
        },
      );

      if (outcome.kind === 'no_storage_account') return { ok: false, reason: 'not_provisioned' };
      if (outcome.kind === 'recipient_refused') return { ok: false, reason: 'recipient_refused' };
      if (outcome.kind === 'paced') {
        // Not a refusal: the job layer must come back, not tell the recipient anything.
        throw new PacedShare(outcome.retryAfterMs);
      }
      return { ok: true, value: {
        kind: 'link', renderAs: 'button', laneId: 'private-share',
        label: AUDIENCE_LABEL['email-only'],
        // The href is the provider's own open URL. UX §4.5 is explicit that our message does NOT
        // print it: the link the recipient follows lives inside Google's own notification, on a
        // domain this audience can open by definition. It is carried here for the audit trail.
        href: outcome.openUrl,
        detail: {
          copyId: outcome.copyId, permissionId: outcome.permissionId, rotations: outcome.rotations,
          // Drive connection tier (architecture §3.3/§3.4): which store actually served this
          // grant, and whether the tenant's own preference was degraded this time.
          storageKind: outcome.storageKind,
          ...(outcome.degradedFrom ? { degradedFrom: outcome.degradedFrom } : {}),
          ...(outcome.ownerDriveEmail ? { ownerDriveEmail: outcome.ownerDriveEmail } : {}),
        },
      } };
    },
  };
}

/**
 * Thrown when the Sharing Engine paces a grant. It is a control-flow signal to the job layer,
 * never a message to a recipient — hence a distinct class rather than a `LaneRefusal`, which
 * callers are expected to turn into recipient-facing text.
 */
export class PacedShare extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`share paced; retry in ${retryAfterMs}ms`);
    this.name = 'PacedShare';
  }
}

// ---------------------------------------------------------------------------------------------
// Lane 3 — attachment. The only lane with a size ceiling, and the ceiling is CONFIG (A6).
// ---------------------------------------------------------------------------------------------

function attachmentLane(deps: LaneDeps): DeliveryLane {
  return {
    id: 'attachment',
    audience: 'any',

    isEnabled: (t) => deps.lanes.attachment && t.attachmentEnabled,

    canCarry(file, tenant) {
      return file.sizeBytes <= effectiveAttachmentLimit(deps, tenant);
    },

    async prepare(file, tenant): Promise<LaneOutcome<LaneArtifact>> {
      if (!deps.lanes.attachment) return disabled('global');
      if (!tenant.attachmentEnabled) return disabled('tenant');
      const limit = effectiveAttachmentLimit(deps, tenant);
      if (file.sizeBytes > limit) return { ok: false, reason: 'too_large', limitBytes: limit };
      const bytes = await deps.blobStore.size({ key: file.blobKey });
      return { ok: true, value: { laneId: 'attachment', blob: { key: file.blobKey, sizeBytes: bytes, sha256: file.sha256 } } };
    },

    async deliver(file, _to, tenant): Promise<LaneOutcome<DeliveryResult>> {
      const artifact = await this.prepare(file, tenant);
      if (!artifact.ok) return artifact;
      if (artifact.value.laneId !== 'attachment') return { ok: false, reason: 'not_provisioned' };
      return { ok: true, value: {
        kind: 'attachment', renderAs: 'attachment', laneId: 'attachment', blob: artifact.value.blob,
      } };
    },
  };
}

/**
 * A6, in one expression: the tenant override or the config default, never allowed to exceed what
 * the ESP will actually accept. Reconciling against `senderCapabilities()` here is what stops a
 * 20 MB "limit" from turning into a `PayloadTooLargeError` at send time.
 */
export function effectiveAttachmentLimit(deps: LaneDeps, tenant: TenantLaneSettings): number {
  return Math.min(tenant.attachmentMaxBytes, deps.outboundMail.senderCapabilities().maxAttachmentBytes - (tenant.carriedBytes ?? 0));
}

// ---------------------------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------------------------

export type LaneRegistry = {
  get: (id: LaneId) => DeliveryLane;
  all: () => DeliveryLane[];
  enabled: (tenant: TenantLaneSettings) => DeliveryLane[];
  /** The lane an email-only file REQUEST should use, and why. `null` = nothing can carry it. */
  chooseFor: (file: FileRecord, tenant: TenantLaneSettings) => LaneChoice | null;
  /** The lane a BROADCAST's filtered-internet line should use, and why. */
  chooseForBroadcast: (file: FileRecord, tenant: TenantLaneSettings) => LaneChoice | null;
};

export function createLaneRegistry(deps: LaneDeps): LaneRegistry {
  const lanes: Record<LaneId, DeliveryLane> = {
    'public-link': publicLinkLane(deps),
    'private-share': privateShareLane(deps),
    attachment: attachmentLane(deps),
  };

  const usable = (lane: DeliveryLane, file: FileRecord, tenant: TenantLaneSettings): boolean =>
    lane.isEnabled(tenant) && lane.canCarry(file, tenant);

  return {
    get: (id) => lanes[id],
    all: () => Object.values(lanes),
    enabled: (tenant) => Object.values(lanes).filter((l) => l.isEnabled(tenant)),

    chooseFor(file, tenant) {
      const fits = file.sizeBytes <= effectiveAttachmentLimit(deps, tenant);
      // PRD Flow C step 3: small files attach, large files go private-share. Then degrade.
      const order: [DeliveryLane, LaneChoice['reason']][] = fits
        ? [[lanes.attachment, 'size_under_threshold'], [lanes['private-share'], 'only_enabled_lane']]
        : [[lanes['private-share'], 'size_over_threshold'], [lanes.attachment, 'only_enabled_lane']];
      for (const [lane, reason] of order) if (usable(lane, file, tenant)) return { lane, reason };
      return null;
    },

    chooseForBroadcast(file, tenant) {
      // The filtered-internet line prefers the public link. With that lane killed (the ADV3
      // scenario), it degrades to the attachment lane where the file fits — and to nothing at
      // all where it does not, which the block renders as an honest unavailable line.
      if (usable(lanes['public-link'], file, tenant)) {
        return { lane: lanes['public-link'], reason: 'audience_preference' };
      }
      if (usable(lanes.attachment, file, tenant)) {
        return { lane: lanes.attachment, reason: 'size_under_threshold' };
      }
      return null;
    },
  };
}
