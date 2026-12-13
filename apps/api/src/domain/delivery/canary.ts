/**
 * apps/api/src/domain/delivery/canary.ts — S-6 (critic, `docs/review/25-critic.md`) / advisor
 * memo §5 (`docs/design/12-advisor-memo.md`): "the delivery lane is pluggable" is architectural
 * readiness, not a fallback, until something exercises each lane END TO END on a schedule and
 * says so out loud.
 *
 * Scheduled exactly like the retention purges — job kind `lane_canary`, `jobs/worker.ts`'s
 * window-keyed scheduler (that file's header explains why a scheduler cannot itself be a queued
 * job). Every run is independent per lane; a failure in one lane never blocks another's canary.
 *
 * WHAT EACH LANE'S CANARY EXERCISES, and what it can verify IN-PROCESS (memo §5):
 *
 *   public-link    Upload a FRESH canary blob and mint a FRESH public link — never a cached one
 *                  ("the canary catches [a host/domain change] only if it uses a freshly
 *                  generated link every run," memo §5). Fetch it back through
 *                  `CANARY_FETCH_PROXY_URL` (representing the filtered-egress path) or directly
 *                  when unset, and assert the CONTENT HASH matches — not merely a 2xx, because
 *                  "a filter block page returns 200" (memo §5's central warning) — plus a
 *                  throughput floor (`research/06 §7.2`).
 *
 *   private-share  Upload, grant `CANARY_RECIPIENT_EMAIL` a viewer permission, and read back
 *                  what `addViewer` itself returned. `PrivateSharePort` has no "list/get
 *                  permissions" call — the grant response IS the only visibility this port
 *                  offers — so "read back the permission" means asserting that response is
 *                  well-formed (a non-empty `permissionId`/`openUrl`) rather than trusting a
 *                  truthy object. That is also exactly the failure shape `research/06 §6`'s open
 *                  question names (`shareCapSilent` in the fakes: accepted but non-functional).
 *
 *   attachment     Send a small canary attachment to `CANARY_RECIPIENT_EMAIL` and assert the ESP
 *                  (fake or real) accepted it (`providerMessageId` returned; no throw).
 *
 * A lane whose GLOBAL kill switch is off is SKIPPED, not failed — there is no tenant here to
 * carry a tenant-level override; a platform canary only ever sees the global half. An operator
 * who deliberately turned a lane off should never be paged about it being "unhealthy".
 *
 * THE ALERT SEAM (do not build alerting here). `reportCanaryFailure` does exactly one thing
 * today: write an anomaly row. It is the documented, stable seam the parallel `alerts` engineer
 * (`domain/alerts/*`) wires a real page/notification onto — this module must never call out to a
 * notification channel directly. Signature note: the brief names this seam
 * `reportCanaryFailure(kind, detail)`; it is written here as `(tx, at, kind, detail)` because a
 * function that writes a database row needs a transaction and a clock — every OTHER write in
 * this module already threads both through, and a two-argument version would just be a stub
 * that cannot actually persist anything. `kind`/`detail` are the two arguments the brief names;
 * `tx`/`at` are the minimum extra a real implementation needs.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type {
  BlobStorePort, OutboundMailPort, PrivateSharePort, PublicLinkPort,
} from '../../ports/types.ts';
import { findActiveStorageAccount } from '../../db/repositories/files.ts';
import { audit } from '../audit/log.ts';
import { raiseAnomaly } from '../audit/anomalies.ts';
import { PermanentError } from '../../lib/errors.ts';
import type { GlobalLaneSwitches } from './lanes.ts';
import type { LaneId } from './lane.ts';

export type CanaryFetchResult = { status: number; bytes: Buffer; elapsedMs: number };
export type CanaryFetch = (url: string) => Promise<CanaryFetchResult>;

/** The public-link providers this canary has ever been wired to fetch a link back from. Also the
 *  default for `CANARY_FETCH_ALLOWED_HOSTS` (`config.ts`). */
export const DEFAULT_CANARY_ALLOWED_HOSTS: readonly string[] = ['workdrive.zoho.com', 'drive.google.com'];
const DEFAULT_CANARY_TIMEOUT_MS = 10_000;
const DEFAULT_CANARY_MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MiB

export type CanaryFetchOptions = {
  /** RT3-10 residual (`docs/review/28-red-team-pass3.md`): checked against whichever host `fetch`
   *  is ACTUALLY called against — the proxy's own host when `proxyUrl` is set, otherwise the
   *  target URL's host directly. Case-insensitive, exact hostname match (no wildcards/subdomain
   *  matching — a canary has exactly two providers to talk to, not an open-ended list). */
  allowedHosts?: readonly string[];
  timeoutMs?: number;
  maxBodyBytes?: number;
};

/** Read the response body up to `maxBytes`, refusing (not silently truncating) anything larger —
 *  a truncated body would just fail the canary's own hash check downstream with a confusing
 *  `hash_mismatch`, while refusing outright names the real reason. */
async function readBoundedBody(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new PermanentError('canary', `response body exceeded the ${maxBytes}-byte cap`, { maxBytes });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * The production fetch: Node's global `fetch`, rerouted through `CANARY_FETCH_PROXY_URL` when
 * one is configured (memo §5's egress-path representation) — `<proxyUrl>?url=<encoded target>`,
 * a thin contract rather than a specific proxy's own API. Tests inject a deterministic
 * `CanaryFetch` instead (see `test/unit/laneCanary.test.ts`): there is no real filtered-internet
 * egress to dial from a test run, and `fetch`ing the fakes' own placeholder URLs
 * (`https://workdrive.fake/...`) would only prove Node's DNS resolver fails predictably.
 *
 * RT3-10 residual, blind SSRF (`docs/review/28-red-team-pass3.md`): global `fetch` used to run
 * with no host allowlist, no timeout and no response-size cap, following redirects. The bytes
 * were never stored (only a length and a hash mismatch), so there was no exfiltration channel —
 * but the request was made and the memory was spent, on a target this platform does not fully
 * control (a public-link URL a third party returned, or a proxy's own redirect). THE FIX: a host
 * allowlist checked before the network call (`CANARY_FETCH_ALLOWED_HOSTS`, default the Zoho/
 * Drive public hosts this canary has ever talked to), an `AbortSignal`-driven timeout, and a
 * body-size cap enforced while streaming rather than after buffering the whole response.
 *
 * RT3-10(2): the target URL is now composed with `new URL` + `searchParams.set`, not string
 * concatenation — a `CANARY_FETCH_PROXY_URL` that already carries a query (the normal shape for
 * an authenticated egress proxy, e.g. `https://egress/fetch?token=…`) used to produce a second
 * `?`, silently losing the `url` parameter into the previous one's value.
 */
export function createDefaultCanaryFetch(proxyUrl: string | null, options: CanaryFetchOptions = {}): CanaryFetch {
  const allowedHosts = new Set(
    (options.allowedHosts ?? DEFAULT_CANARY_ALLOWED_HOSTS).map((h) => h.toLowerCase()));
  const timeoutMs = options.timeoutMs ?? DEFAULT_CANARY_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_CANARY_MAX_BODY_BYTES;

  return async (url: string) => {
    const target = new URL(proxyUrl ?? url);
    if (proxyUrl) target.searchParams.set('url', url);

    if (!allowedHosts.has(target.hostname.toLowerCase())) {
      throw new PermanentError(
        'canary', `refusing to fetch a host outside CANARY_FETCH_ALLOWED_HOSTS: ${target.hostname}`,
        { host: target.hostname, allowedHosts: [...allowedHosts] });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const res = await fetch(target, { signal: controller.signal });
      const bytes = await readBoundedBody(res, maxBodyBytes);
      return { status: res.status, bytes, elapsedMs: Date.now() - startedAt };
    } finally {
      clearTimeout(timer);
    }
  };
}

export type CanaryDeps = {
  db: Db;
  clock: Clock;
  logger: Logger;
  publicLink: PublicLinkPort;
  privateShare: PrivateSharePort;
  outboundMail: OutboundMailPort;
  blobStore: BlobStorePort;
  platformMailDomain: string;
  /** The GLOBAL kill switches only — see the file header on why there is no tenant half here. */
  lanes: GlobalLaneSwitches;
  recipientEmail: string;
  throughputFloorKBps: number;
  fetch: CanaryFetch;
};

export type LaneCanaryOutcome =
  | { status: 'healthy'; latencyMs: number; throughputKBps: number | null; detail: Record<string, unknown> }
  | { status: 'failed'; detail: Record<string, unknown> }
  | { status: 'skipped'; detail: Record<string, unknown> };

export type LaneCanaryResult = { laneId: LaneId; outcome: LaneCanaryOutcome };

/**
 * S-6/memo §5: write an anomaly for a failed canary. See the file header for why this is
 * `(tx, at, laneId, detail)` rather than the brief's bare `(kind, detail)`.
 */
export async function reportCanaryFailure(
  tx: Tx, at: Date, laneId: LaneId, detail: Record<string, unknown> = {},
): Promise<void> {
  await raiseAnomaly(tx, {
    tenantId: null, kind: 'delivery.lane_canary_failed', scopeKey: `lane:${laneId}`,
    severity: 'critical', detail: { laneId, ...detail },
  }, at);
}

/** Fresh, unique bytes every call — memo §5's "never a cached artifact" rule made structural: a
 *  canary that could pass by fetching yesterday's link proves nothing about today. */
function canaryPayload(laneId: LaneId, now: Date): { bytes: Buffer; sha256: string } {
  const nonce = randomBytes(16).toString('hex');
  const bytes = Buffer.from(`swenlly-canary:${laneId}:${now.toISOString()}:${nonce}\n`, 'utf8');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function canaryPublicLink(deps: CanaryDeps, now: Date): Promise<LaneCanaryOutcome> {
  const account = await deps.db.withSystem((tx) => findActiveStorageAccount(tx, 'zoho_workdrive', 'public_link'));
  if (!account) return { status: 'failed', detail: { reason: 'not_provisioned' } };

  const { bytes, sha256 } = canaryPayload('public-link', now);
  const blob = await deps.blobStore.put(bytes, { sha256 });

  let url: string; let linkId: string;
  try {
    const ref = await deps.publicLink.upload({
      blob, name: `canary-${now.getTime()}.txt`, folder: 'swenlly/_canary',
      account: { id: account.id, rootFolderId: account.rootFolderId },
    });
    const link = await deps.publicLink.createPublicLink(ref, { allowDownload: true });
    url = link.url; linkId = link.linkId;
  } catch (err) {
    await deps.blobStore.delete(blob).catch(() => {});
    return { status: 'failed', detail: { reason: 'provider_error', error: String(err) } };
  }

  try {
    const fetched = await deps.fetch(url);
    if (fetched.status !== 200) {
      return { status: 'failed', detail: { reason: 'bad_status', httpStatus: fetched.status, url } };
    }
    const gotSha256 = createHash('sha256').update(fetched.bytes).digest('hex');
    // Memo §5's central warning: a filter BLOCK PAGE returns 200. The content hash — not the
    // status code — is what actually proves the recipient's byte stream is OURS.
    if (gotSha256 !== sha256) {
      return {
        status: 'failed',
        detail: {
          reason: 'hash_mismatch', expectedSha256: sha256, gotSha256, url,
          bytesReceived: fetched.bytes.length,
        },
      };
    }
    const throughputKBps = fetched.elapsedMs > 0
      ? (fetched.bytes.length / 1024) / (fetched.elapsedMs / 1000)
      : null;
    if (throughputKBps !== null && throughputKBps < deps.throughputFloorKBps) {
      return {
        status: 'failed',
        detail: { reason: 'throughput_floor', throughputKBps, floorKBps: deps.throughputFloorKBps, url },
      };
    }
    return { status: 'healthy', latencyMs: fetched.elapsedMs, throughputKBps, detail: { url, sha256 } };
  } finally {
    await deps.publicLink.revokeLink(linkId).catch(() => {});
    await deps.blobStore.delete(blob).catch(() => {});
  }
}

async function canaryPrivateShare(deps: CanaryDeps, now: Date): Promise<LaneCanaryOutcome> {
  const account = await deps.db.withSystem((tx) => findActiveStorageAccount(tx, 'gdrive', 'private_share'));
  if (!account) return { status: 'failed', detail: { reason: 'not_provisioned' } };

  const { bytes, sha256 } = canaryPayload('private-share', now);
  const blob = await deps.blobStore.put(bytes, { sha256 });
  const startedAt = deps.clock.epochMs();
  try {
    const ref = await deps.privateShare.upload({
      blob, name: `canary-${now.getTime()}.txt`, folder: 'swenlly/_canary',
      account: { id: account.id, rootFolderId: account.rootFolderId },
    });
    const grant = await deps.privateShare.addViewer(ref, deps.recipientEmail);
    const latencyMs = deps.clock.epochMs() - startedAt;

    // "Read back the permission": assert the grant response is well-formed rather than trusting
    // a truthy object — see the file header on why this is the honest limit of "verified
    // in-process" for a port with no separate read-back call.
    if (!grant.permissionId || !grant.openUrl) {
      await deps.privateShare.delete(ref).catch(() => {});
      return { status: 'failed', detail: { reason: 'malformed_grant', grant } };
    }

    await deps.privateShare.revokeViewer(ref, grant.permissionId).catch(() => {});
    await deps.privateShare.delete(ref).catch(() => {});
    return { status: 'healthy', latencyMs, throughputKBps: null, detail: { permissionId: grant.permissionId } };
  } catch (err) {
    return { status: 'failed', detail: { reason: 'provider_error', error: String(err) } };
  } finally {
    await deps.blobStore.delete(blob).catch(() => {});
  }
}

async function canaryAttachment(deps: CanaryDeps, now: Date): Promise<LaneCanaryOutcome> {
  const { bytes } = canaryPayload('attachment', now);
  const startedAt = deps.clock.epochMs();
  try {
    const { providerMessageId } = await deps.outboundMail.send({
      to: deps.recipientEmail,
      // Platform-to-operator mail, not a tenant broadcast — same identity `sendDashboardMail.ts`
      // uses for the same reason (this message is FROM Swenlly, not from any tenant).
      fromName: 'Swenlly', fromAddress: `no-reply@${deps.platformMailDomain}`,
      replyTo: `support@${deps.platformMailDomain}`,
      subject: `Swenlly delivery-lane canary — ${now.toISOString()}`,
      textBody: 'Automated delivery-lane canary. No action needed.',
      attachments: [{ filename: 'canary.txt', contentType: 'text/plain', content: bytes }],
      tag: `lane-canary:attachment:${now.getTime()}`,
    });
    const latencyMs = deps.clock.epochMs() - startedAt;
    if (!providerMessageId) return { status: 'failed', detail: { reason: 'no_provider_message_id' } };
    return { status: 'healthy', latencyMs, throughputKBps: null, detail: { providerMessageId } };
  } catch (err) {
    return { status: 'failed', detail: { reason: 'provider_error', error: String(err) } };
  }
}

const LANE_RUNNERS: Record<LaneId, (deps: CanaryDeps, now: Date) => Promise<LaneCanaryOutcome>> = {
  'public-link': canaryPublicLink,
  'private-share': canaryPrivateShare,
  attachment: canaryAttachment,
};

const isGloballyEnabled = (deps: CanaryDeps, laneId: LaneId): boolean => {
  if (laneId === 'public-link') return deps.lanes.publicLink;
  if (laneId === 'private-share') return deps.lanes.privateShare;
  return deps.lanes.attachment;
};

/**
 * Run all three lane canaries. Each records a `lane_health` row (migration 0120) and a
 * `delivery.lane_canary_checked` audit row; a failure additionally calls `reportCanaryFailure`.
 * This is the ONLY export `jobs/handlers/laneCanary.ts` calls.
 */
export async function runLaneCanaries(deps: CanaryDeps): Promise<LaneCanaryResult[]> {
  const now = deps.clock.now();
  const results: LaneCanaryResult[] = [];

  for (const laneId of Object.keys(LANE_RUNNERS) as LaneId[]) {
    const outcome: LaneCanaryOutcome = isGloballyEnabled(deps, laneId)
      ? await LANE_RUNNERS[laneId](deps, now)
      : { status: 'skipped', detail: { reason: 'lane_disabled' } };

    results.push({ laneId, outcome });

    await deps.db.withSystem(async (tx) => {
      await tx.query(
        `INSERT INTO lane_health (lane_id, status, checked_at, latency_ms, throughput_kbps, detail)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [
          laneId, outcome.status, now,
          outcome.status === 'healthy' ? outcome.latencyMs : null,
          outcome.status === 'healthy' ? outcome.throughputKBps : null,
          JSON.stringify(outcome.detail),
        ],
      );
      await audit(tx, {
        tenantId: null, action: 'delivery.lane_canary_checked',
        decision: outcome.status === 'healthy' ? 'accepted' : outcome.status === 'skipped' ? 'noop' : 'denied',
        actorType: 'system', subjectType: 'lane', detail: { laneId, ...outcome.detail },
      });
      if (outcome.status === 'failed') {
        await reportCanaryFailure(tx, now, laneId, outcome.detail);
        deps.logger.warn({ laneId, detail: outcome.detail }, 'delivery.lane_canary_failed');
      }
    });
  }

  return results;
}

/** `/healthz`'s additive worker field, and anything else that wants "is lane X healthy right
 *  now" without re-running the canary: the latest row per lane. System-scoped — `lane_health` is
 *  GLOBAL class (migration 0120), no tenant context needed or accepted. */
export type LaneHealthSnapshot = {
  laneId: string; status: 'healthy' | 'failed' | 'skipped'; checkedAt: string;
  latencyMs: number | null; throughputKBps: number | null;
};

export async function readLatestLaneHealth(db: Db): Promise<LaneHealthSnapshot[]> {
  const rows = await db.withSystem((tx) => tx.query<{
    lane_id: string; status: string; checked_at: Date; latency_ms: number | null; throughput_kbps: number | null;
  }>(
    `SELECT DISTINCT ON (lane_id) lane_id, status::text AS status, checked_at, latency_ms, throughput_kbps
       FROM lane_health ORDER BY lane_id, checked_at DESC`));
  return rows.rows.map((r) => ({
    laneId: r.lane_id, status: r.status as LaneHealthSnapshot['status'],
    checkedAt: r.checked_at.toISOString(), latencyMs: r.latency_ms, throughputKBps: r.throughput_kbps,
  }));
}
