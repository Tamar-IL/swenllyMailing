/**
 * apps/api/src/domain/tenant/resolveAddress.ts — the inbound address grammar (architecture §11).
 *
 *   cust-<tenantSlug>@                     bare catch-all, low-trust keyword fallback
 *   cust-<tenantSlug>+subscribe@           subscribe intent
 *   cust-<tenantSlug>+confirm-<token>@     double-opt-in confirmation
 *   cust-<tenantSlug>+file-<token>@        file request
 *   cust-<tenantSlug>+unsub-<token>@       unsubscribe
 *
 * Parsed case-insensitively, with `+` AND `-` both accepted as the separator (decision A13: a
 * client that mangles plus-addressing must still route). Anything else -> drop, audit, no reply
 * (AC-I1).
 *
 * THE AMBIGUITY, and why it is resolved against the database rather than by a regex.
 * `tenants.slug` may itself contain hyphens (`^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$`), so
 * `cust-my-shop-subscribe@` is grammatically both "slug `my-shop`, intent subscribe" and "slug
 * `my-shop-subscribe`, bare". A regex cannot break that tie; only the tenant table can. So the
 * parser produces the CANDIDATE readings, in descending confidence, and the resolver takes the
 * first whose slug exists. `+` readings always outrank `-` readings, because `+` cannot appear
 * inside a slug and is therefore unambiguous.
 *
 * Nothing here trusts the message. The local part is the ONLY input, which is what makes AC-F2
 * ("the file is chosen only from the address, never from the body") a property of the parser and
 * not of a reviewer's discipline.
 */
import { TOKEN_PATTERN } from '../../lib/ids.ts';
import type { Tx } from '../../db/pool.ts';

export type IntentSlot =
  | { kind: 'bare' }
  | { kind: 'subscribe' }
  | { kind: 'confirm'; token: string }
  | { kind: 'file'; token: string }
  | { kind: 'unsub'; token: string };

export type AddressCandidate = {
  slug: string;
  slot: IntentSlot;
  /** `plus` readings are unambiguous; `dash` readings are the A13 fallback; `bare` is last. */
  confidence: 'plus' | 'dash' | 'bare';
};

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const PREFIX = 'cust-';

/** Intents that carry a token, and the token's own grammar (26 chars of base32, §11). */
const TOKEN_INTENTS = { confirm: 'confirm', file: 'file', unsub: 'unsub' } as const;

function slotFor(rest: string): IntentSlot | null {
  const lower = rest.toLowerCase();
  if (lower === 'subscribe') return { kind: 'subscribe' };
  for (const key of Object.values(TOKEN_INTENTS)) {
    if (!lower.startsWith(`${key}-`)) continue;
    const token = lower.slice(key.length + 1);
    if (!TOKEN_PATTERN.test(token)) return null;   // a malformed token is not this intent at all
    return { kind: key, token } as IntentSlot;
  }
  return null;
}

/**
 * Parse a local part into candidate readings, best first. Returns `[]` for anything that is not
 * of the form `cust-<something>`.
 */
export function parseLocalPart(localPart: string): AddressCandidate[] {
  const lower = localPart.trim().toLowerCase();
  if (!lower.startsWith(PREFIX)) return [];
  const rest = lower.slice(PREFIX.length);
  if (rest.length === 0) return [];

  const candidates: AddressCandidate[] = [];

  // 1. `+` separator — unambiguous, because a slug cannot contain `+`.
  const plus = rest.indexOf('+');
  if (plus !== -1) {
    const slug = rest.slice(0, plus);
    const slot = slotFor(rest.slice(plus + 1));
    if (SLUG_PATTERN.test(slug) && slot) candidates.push({ slug, slot, confidence: 'plus' });
    // A `+` that does not yield a known intent is NOT silently downgraded to the bare address:
    // `cust-shop+nonsense@` must not act as `cust-shop@`. It produces no candidate and is
    // dropped by AC-I1, which is the fail-closed direction.
    return candidates;
  }

  // 2. `-` separator (A13). Every hyphen is a possible split point; try the rightmost intent
  //    reading first, since the intent suffix is the more specific match.
  for (let i = rest.length - 1; i > 0; i--) {
    if (rest[i] !== '-') continue;
    const slug = rest.slice(0, i);
    const slot = slotFor(rest.slice(i + 1));
    if (SLUG_PATTERN.test(slug) && slot) candidates.push({ slug, slot, confidence: 'dash' });
  }

  // 3. The bare catch-all, if the whole remainder is a legal slug.
  if (SLUG_PATTERN.test(rest)) candidates.push({ slug: rest, slot: { kind: 'bare' }, confidence: 'bare' });

  return candidates;
}

export type TenantRow = {
  id: string;
  slug: string;
  displayName: string;
  ownerEmail: string;
  status: 'active' | 'suspended' | 'closed';
  /** A12: the own-domain SEAM. Read here; nothing in the MVP provisions it. */
  sendingDomain: string | null;
  consentMode: 'double_opt_in' | 'single_opt_in';
  unknownRequesterPolicy: 'confirm' | 'allow';
  /** ADV3, the PER-TENANT half of the lane kill switch. The global half lives in config; either
   *  one being false means the lane is off, and neither can turn the other back on. */
  lanePublicLinkEnabled: boolean;
  lanePrivateShareEnabled: boolean;
  laneAttachmentEnabled: boolean;
  pendingSubscriberTtlDays: number | null;
  /** A6: the attachment ceiling is CONFIG. NULL here means "use the config default". */
  attachmentMaxBytes: number | null;
  shareSoftThreshold: number | null;
  sharePacePerMinute: number | null;
  consentRetentionYears: number | null;
  settings: Record<string, unknown>;
};

const TENANT_COLUMNS = `id, slug::text AS slug, display_name, owner_email::text AS owner_email, status::text AS status,
  sending_domain,
  consent_mode::text AS consent_mode, unknown_requester_policy::text AS unknown_requester_policy,
  lane_public_link_enabled, lane_private_share_enabled, lane_attachment_enabled,
  attachment_max_bytes, share_soft_threshold, share_pace_per_minute,
  pending_subscriber_ttl_days, consent_retention_years, settings`;

type RawTenant = {
  id: string; slug: string; display_name: string; owner_email: string; status: string;
  sending_domain: string | null;
  consent_mode: string; unknown_requester_policy: string;
  lane_public_link_enabled: boolean; lane_private_share_enabled: boolean; lane_attachment_enabled: boolean;
  attachment_max_bytes: string | null; share_soft_threshold: number | null; share_pace_per_minute: number | null;
  pending_subscriber_ttl_days: number | null; consent_retention_years: number | null;
  settings: Record<string, unknown>;
};

const toTenant = (r: RawTenant): TenantRow => ({
  id: r.id, slug: r.slug, displayName: r.display_name, ownerEmail: r.owner_email,
  status: r.status as TenantRow['status'],
  sendingDomain: r.sending_domain,
  consentMode: r.consent_mode as TenantRow['consentMode'],
  unknownRequesterPolicy: r.unknown_requester_policy as TenantRow['unknownRequesterPolicy'],
  lanePublicLinkEnabled: r.lane_public_link_enabled,
  lanePrivateShareEnabled: r.lane_private_share_enabled,
  laneAttachmentEnabled: r.lane_attachment_enabled,
  attachmentMaxBytes: r.attachment_max_bytes === null ? null : Number(r.attachment_max_bytes),
  shareSoftThreshold: r.share_soft_threshold,
  sharePacePerMinute: r.share_pace_per_minute,
  pendingSubscriberTtlDays: r.pending_subscriber_ttl_days,
  consentRetentionYears: r.consent_retention_years,
  settings: r.settings ?? {},
});

/** Look a tenant up by slug. Runs on the SYSTEM pool: no tenant is known yet, by definition. */
export async function findTenantBySlug(tx: Tx, slug: string): Promise<TenantRow | null> {
  const r = await tx.query<RawTenant>(
    `SELECT ${TENANT_COLUMNS} FROM tenants WHERE slug = $1::citext`, [slug]);
  const row = r.rows[0];
  return row ? toTenant(row) : null;
}

export async function findTenantById(tx: Tx, id: string): Promise<TenantRow | null> {
  const r = await tx.query<RawTenant>(`SELECT ${TENANT_COLUMNS} FROM tenants WHERE id = $1`, [id]);
  const row = r.rows[0];
  return row ? toTenant(row) : null;
}

export type Resolution =
  | { ok: true; tenant: TenantRow; slot: IntentSlot; candidate: AddressCandidate }
  | { ok: false; reason: 'not_our_domain' | 'unparseable' | 'unknown_tenant' | 'tenant_inactive' };

/**
 * Resolve a full recipient address to a tenant and an intent slot.
 * `platformDomain` is checked first: a message routed to us for a domain we do not own is not
 * ours to act on, whatever its local part says.
 */
export async function resolveAddress(
  tx: Tx, recipient: string, platformDomain: string,
): Promise<Resolution> {
  const at = recipient.lastIndexOf('@');
  if (at <= 0) return { ok: false, reason: 'unparseable' };
  const domain = recipient.slice(at + 1).trim().toLowerCase();
  if (domain !== platformDomain.trim().toLowerCase()) return { ok: false, reason: 'not_our_domain' };

  const candidates = parseLocalPart(recipient.slice(0, at));
  if (candidates.length === 0) return { ok: false, reason: 'unparseable' };

  let sawTenant = false;
  for (const candidate of candidates) {
    const tenant = await findTenantBySlug(tx, candidate.slug);
    if (!tenant) continue;
    sawTenant = true;
    if (tenant.status !== 'active') continue;
    return { ok: true, tenant, slot: candidate.slot, candidate };
  }
  return { ok: false, reason: sawTenant ? 'tenant_inactive' : 'unknown_tenant' };
}
