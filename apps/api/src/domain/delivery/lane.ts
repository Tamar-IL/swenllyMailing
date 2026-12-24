/**
 * apps/api/src/domain/delivery/lane.ts — the domain's ONLY delivery contract (architecture §3.0,
 * decision ADV3, `docs/lessons.md` 2026-09-07 Advisor).
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE: **a raw provider URL is never a durable contract.**
 * The #1 external risk is NetFree de-whitelisting the Zoho public link. If a Zoho URL is threaded
 * through composer → broadcast → reply → dashboard, that risk becomes a rewrite. Behind this
 * interface it is a registry entry and a kill switch.
 *
 * Three consequences a reviewer can check by reading the call sites:
 *
 *   1. Nothing outside `adapters/**` and this directory ever names a provider. The two-button
 *      block (`domain/files/buttons.ts`) asks a lane for "a public-link line" and receives a URL
 *      plus a human label; it does not contain the string "Zoho" and cannot.
 *   2. Broadcast bodies and dashboard records store a **lane placeholder**
 *      (`{{swenlly:file:<fileId>:lane:<laneId>}}`, `placeholder.ts`), resolved to a concrete
 *      `DeliveryResult` at render/send time. Swapping the filtered-internet lane touches zero
 *      stored rows.
 *   3. Every lane has a kill switch — global (`LANE_*_ENABLED`) **and** per-tenant
 *      (`tenants.lane_*_enabled`). Either one off means off; neither can turn the other back on.
 *      `test/acceptance/AC-F1.two-buttons.test.ts` flips the public-link switch and asserts the
 *      product still delivers.
 *
 * `DeliveryResult` is the shape the architecture specifies, unchanged. `detail` is additive and
 * carries only what the audit trail needs (a permission id, a copy id) — never a second identity
 * for the file.
 */
import type { BlobRef } from '../../ports/types.ts';

/** Who a lane is FOR. Named for the person's situation, never for the technology (UX §3.1 rule 4). */
export type Audience = 'filtered-internet' | 'email-only' | 'any';

export type LaneId = 'public-link' | 'private-share' | 'attachment';

/** The `delivery_lane` enum in the schema uses snake_case; the domain uses the architecture's ids. */
export const LANE_DB_ID: Record<LaneId, 'public_link' | 'private_share' | 'attachment'> = {
  'public-link': 'public_link',
  'private-share': 'private_share',
  attachment: 'attachment',
};

/** The file, as a lane sees it. Deliberately not the whole `files` row. */
export type FileRecord = {
  id: string;
  tenantId: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  blobKey: string;
  contentType: string | null;
  /** Added by an editor, and no owner approved it yet: nothing that publishes it may run (`domain/files/approve.ts`). */
  waiting?: boolean;
};

/**
 * The per-tenant half of the kill switch, plus the per-tenant threshold overrides. NULL in a
 * column means "use the config default", so the resolution happens once, here, rather than at
 * every call site (data model §2).
 */
export type TenantLaneSettings = {
  tenantId: string;
  publicLinkEnabled: boolean;
  privateShareEnabled: boolean;
  attachmentEnabled: boolean;
  /** Effective attachment ceiling in bytes: tenant override, else config, else provider cap. */
  attachmentMaxBytes: number;
  /** What the message already carries besides the file: its pictures. They share the provider's one limit. */
  carriedBytes?: number;
  /** Drive connection tier (architecture §3.1) — the tenant's PREFERENCE, read once here like
   *  every other override. `central` (the default) is the pre-tier behaviour, unchanged. */
  fileStorage: 'central' | 'customer_drive';
};

/** What `prepare()` left behind: a provider-side artifact that `deliver()` can hand out. */
export type LaneArtifact =
  | { laneId: 'public-link'; url: string; linkId: string; externalId: string; storageAccountId: string }
  | { laneId: 'private-share'; copyId: string; externalId: string; storageAccountId: string }
  | { laneId: 'attachment'; blob: BlobRef };

export type DeliveryResult =
  | { kind: 'link'; renderAs: 'button'; label: string; href: string; laneId: string; detail?: Record<string, unknown> }
  | { kind: 'mailto'; renderAs: 'button'; label: string; href: string; laneId: string; detail?: Record<string, unknown> }
  | { kind: 'attachment'; renderAs: 'attachment'; blob: BlobRef; laneId: string; detail?: Record<string, unknown> };

/**
 * Why a lane refused. A refusal is a first-class result, never an exception and never a silent
 * fallthrough: the caller has to choose what the recipient is told (UX §3.1's "self-healing
 * across audiences" and the honest-unavailable state of architecture §3.0).
 */
export type LaneRefusal =
  | { ok: false; reason: 'disabled'; by: 'global' | 'tenant' }
  | { ok: false; reason: 'too_large'; limitBytes: number }
  | { ok: false; reason: 'not_provisioned' }
  /** R18-1: the provider refused to share with this one recipient (not an account condition). */
  | { ok: false; reason: 'recipient_refused' };

export type LaneOutcome<T> = { ok: true; value: T } | LaneRefusal;

export interface DeliveryLane {
  readonly id: LaneId;
  readonly audience: Audience;
  /** Global AND per-tenant. Either switch off means off. */
  isEnabled(tenant: TenantLaneSettings): boolean;
  /** Can this lane physically carry this file? (The attachment ceiling is the only case today.) */
  canCarry(file: FileRecord, tenant: TenantLaneSettings): boolean;
  /** Provision whatever the lane needs (an upload, a link). Idempotent per file. */
  prepare(file: FileRecord, tenant: TenantLaneSettings): Promise<LaneOutcome<LaneArtifact>>;
  /** Hand the file to one address. For `private-share` this is where the Sharing Engine runs. */
  deliver(file: FileRecord, to: string, tenant: TenantLaneSettings, ctx?: DeliverContext): Promise<LaneOutcome<DeliveryResult>>;
}

/** Optional per-delivery context: what the audit trail needs to join a grant to its request. */
export type DeliverContext = { fileRequestId?: string | null };

/** Why a lane was chosen, recorded on `file_requests.lane_id` and in the audit detail. */
export type LaneChoice = {
  lane: DeliveryLane;
  reason: 'size_under_threshold' | 'size_over_threshold' | 'only_enabled_lane' | 'audience_preference';
};
