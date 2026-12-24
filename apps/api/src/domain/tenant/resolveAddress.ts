/**
 * apps/api/src/domain/tenant/resolveAddress.ts — the inbound address grammar (architecture §11).
 *
 *   cust-<tenantSlug>@                     bare catch-all, low-trust keyword fallback
 *   cust-<tenantSlug>+subscribe@           subscribe intent
 *   cust-<tenantSlug>+confirm-<token>@     double-opt-in confirmation
 *   cust-<tenantSlug>+file-<token>@        file request
 *   cust-<tenantSlug>+unsub-<token>@       unsubscribe
 *   cust-<tenantSlug>+prefs@               "let me choose what I get"
 *   cust-<tenantSlug>+prefs-<token>@       the answer to the numbered list that was mailed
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
 *
 * AMENDMENT (2026-09-08, Trust & Safety, RT-02 — HIGH, `docs/review/22-red-team.md`). The `-`
 * (A13) fallback ranked its DASH reading above the BARE one: for `cust-shop-subscribe@`, a
 * *different* tenant's `shop`+`subscribe` intent outranked `shop-subscribe`'s own catch-all,
 * silently hijacking `shop-subscribe`'s inbound mail into `shop`'s tenant the moment `shop` also
 * existed. The fix is the parser's own stated principle, made literal: **a slug's exact match to
 * the WHOLE remainder is the most specific reading there is**, more specific than a fallback
 * split invented because the exact match might not resolve — so `bare` now ranks ABOVE `dash`.
 * `+` still ranks above both (unambiguous by construction). See `resolveAddress` below for the
 * second half: a message that parses to more than one EXISTING tenant within the same
 * confidence tier is dropped and audited rather than guessed at (migration `0060` reserves the
 * cheaply-enumerable, token-free intent word as a further, defence-in-depth measure — see that
 * file's header for why it does not reserve the `-subscribe` SUFFIX outright).
 *
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-05, `docs/review/23-red-team-pass2.md`). The
 * RT-02 fix above ranked tiers correctly but resolved them with a `continue` on an inactive
 * tenant: "try a lower-confidence tier below" is sound when the lower tier is a DIFFERENT reading
 * of the SAME tenant's address — it is not sound when the lower tier names a DIFFERENT tenant,
 * which is the only thing the `dash` tier ever does. So a SUSPENDED (or closed) tenant's own
 * `bare` catch-all fell through to a `dash` reading of an unrelated, active tenant's `subscribe`
 * intent, minting a consent record — the one artifact this product cannot un-write — in the
 * wrong tenant. `tenant_inactive` was already this function's own answer for the case; it was
 * simply unreachable whenever a lower tier happened to resolve. Fixed below: a tier that
 * resolves to exactly one tenant now RETURNS on that tenant's status, never falls through.
 *
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-06, `docs/review/23-red-team-pass2.md`).
 * "`bare` outranks `dash`, unconditionally" (RT-02's fix) is right when the bare-matching tenant
 * is the ESTABLISHED one. It is exactly backwards in the mirror case: register `<victim>-
 * subscribe` and the NEWCOMER's own bare reading now outranks the VICTIM's dash-form A13
 * address, capturing `cust-<victim>-subscribe@` — RT-02's own attack, reflected. The two
 * scenarios are structurally IDENTICAL at parse time (one address, two real tenants, one bare
 * reading and one dash reading); the only fact that tells them apart is which tenant existed
 * FIRST. `provision.ts`'s `assertNoSlugCollision` prevents the newcomer shape at REGISTRATION
 * time going forward; this is the runtime backstop for a colliding slug that reached the table
 * some other way (a pre-existing row, a bypassed insert, a future migration): when a `bare`
 * candidate and a `dash` candidate both resolve to two DIFFERENT existing tenants, the OLDER
 * tenant wins, because the newer registration is the one that should not have been allowed to
 * collide with it. When the older tenant wins via its `dash` reading, the strong ADDRESS-level
 * intent that reading carries (an unconditional `subscribe`/`confirm`/`file`/`unsub`, "the body
 * is irrelevant" per A13) is DOWNGRADED to that tenant's own `bare` treatment — the shape is
 * provably ambiguous, so the address no longer gets to assert a keyword-independent intent; a
 * reader's message is classified exactly as if they had written to the tenant's plain catch-all.
 */
import { TOKEN_PATTERN } from '../../lib/ids.ts';
import type { Tx } from '../../db/pool.ts';

export type IntentSlot =
  | { kind: 'bare' }
  | { kind: 'subscribe' }
  | { kind: 'confirm'; token: string }
  | { kind: 'file'; token: string }
  | { kind: 'unsub'; token: string }
  | { kind: 'prefs'; token: string | null };

export type AddressCandidate = {
  slug: string;
  slot: IntentSlot;
  /** `plus` readings are unambiguous; `dash` readings are the A13 fallback; `bare` is last. */
  confidence: 'plus' | 'dash' | 'bare';
};

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const PREFIX = 'cust-';

/** Intents that carry a token, and the token's own grammar (26 chars of base32, §11). */
const TOKEN_INTENTS = { confirm: 'confirm', file: 'file', unsub: 'unsub', prefs: 'prefs' } as const;

function slotFor(rest: string): IntentSlot | null {
  const lower = rest.toLowerCase();
  if (lower === 'subscribe') return { kind: 'subscribe' };
  if (lower === 'prefs') return { kind: 'prefs', token: null };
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

  // 2. The bare catch-all, if the whole remainder is a legal slug. RT-02: ranked ABOVE the dash
  //    fallback — the address's OWN tenant, matched exactly, is the more specific reading, and
  //    must never be shadowed by a dash-split reading of a DIFFERENT tenant's intent address.
  if (SLUG_PATTERN.test(rest)) candidates.push({ slug: rest, slot: { kind: 'bare' }, confidence: 'bare' });

  // 3. `-` separator (A13), the fallback for a client that mangles plus-addressing. Every hyphen
  //    is a possible split point; try the rightmost intent reading first, since the intent
  //    suffix is the more specific match among dash readings.
  for (let i = rest.length - 1; i > 0; i--) {
    if (rest[i] !== '-') continue;
    const slug = rest.slice(0, i);
    const slot = slotFor(rest.slice(i + 1));
    if (SLUG_PATTERN.test(slug) && slot) candidates.push({ slug, slot, confidence: 'dash' });
  }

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
  /** Drive connection tier (architecture §3.1): the tenant's storage PREFERENCE. Default 'central'. */
  fileStorage: 'central' | 'customer_drive';
  pendingSubscriberTtlDays: number | null;
  /** A6: the attachment ceiling is CONFIG. NULL here means "use the config default". */
  attachmentMaxBytes: number | null;
  shareSoftThreshold: number | null;
  sharePacePerMinute: number | null;
  consentRetentionYears: number | null;
  settings: Record<string, unknown>;
  /** R20-6: set by the outbound breaker, cleared only by an operator. While set, this tenant's
   *  broadcasts wait; nobody else's do. */
  outboundPausedAt: Date | null;
  /** When an operator last cleared the pause; the breaker never measures from before it. */
  outboundResumedAt: Date | null;
  /** RT2-06: the age tiebreak below needs SOME ordering between two tenants that both resolve
   *  for one address; row-creation time is the only one available. Not otherwise used. */
  createdAt: Date;
};

const TENANT_COLUMNS = `id, slug::text AS slug, display_name, owner_email::text AS owner_email, status::text AS status,
  sending_domain,
  consent_mode::text AS consent_mode, unknown_requester_policy::text AS unknown_requester_policy,
  lane_public_link_enabled, lane_private_share_enabled, lane_attachment_enabled, file_storage::text AS file_storage,
  attachment_max_bytes, share_soft_threshold, share_pace_per_minute,
  pending_subscriber_ttl_days, consent_retention_years, settings, created_at,
  outbound_paused_at, outbound_resumed_at`;

type RawTenant = {
  id: string; slug: string; display_name: string; owner_email: string; status: string;
  sending_domain: string | null;
  consent_mode: string; unknown_requester_policy: string;
  lane_public_link_enabled: boolean; lane_private_share_enabled: boolean; lane_attachment_enabled: boolean;
  file_storage: string;
  attachment_max_bytes: string | null; share_soft_threshold: number | null; share_pace_per_minute: number | null;
  pending_subscriber_ttl_days: number | null; consent_retention_years: number | null;
  settings: Record<string, unknown>;
  created_at: Date;
  outbound_paused_at: Date | null; outbound_resumed_at: Date | null;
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
  fileStorage: r.file_storage === 'customer_drive' ? 'customer_drive' : 'central',
  attachmentMaxBytes: r.attachment_max_bytes === null ? null : Number(r.attachment_max_bytes),
  shareSoftThreshold: r.share_soft_threshold,
  sharePacePerMinute: r.share_pace_per_minute,
  pendingSubscriberTtlDays: r.pending_subscriber_ttl_days,
  consentRetentionYears: r.consent_retention_years,
  settings: r.settings ?? {},
  outboundPausedAt: r.outbound_paused_at, outboundResumedAt: r.outbound_resumed_at,
  createdAt: r.created_at,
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
  | { ok: false; reason: 'not_our_domain' | 'unparseable' | 'unknown_tenant' | 'ambiguous' }
  /** Suspended or closed. Named, because a request to LEAVE is still honoured (`pipeline.ts`); nothing else is. */
  | { ok: false; reason: 'tenant_inactive'; tenant: TenantRow; slot: IntentSlot; candidate: AddressCandidate };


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

  // `+` is unambiguous by construction (a slug cannot contain `+`) and `parseLocalPart` never
  // emits it alongside a `bare`/`dash` reading of the same local part — resolved on its own,
  // exactly as always.
  const plusCandidate = candidates.find((c) => c.confidence === 'plus');
  if (plusCandidate) {
    const tenant = await findTenantBySlug(tx, plusCandidate.slug);
    if (!tenant) return { ok: false, reason: 'unknown_tenant' };
    // RT2-05: decided on this tenant's status, whatever it is — there is no lower tier to fall to.
    if (tenant.status !== 'active') return { ok: false, reason: 'tenant_inactive', tenant, slot: plusCandidate.slot, candidate: plusCandidate };
    return { ok: true, tenant, slot: plusCandidate.slot, candidate: plusCandidate };
  }

  // ---- bare vs. dash (RT-02, RT2-05, RT2-06) ----------------------------------------------
  const bareCandidate = candidates.find((c) => c.confidence === 'bare') ?? null;
  const bareTenant = bareCandidate ? await findTenantBySlug(tx, bareCandidate.slug) : null;

  const dashCandidates = candidates.filter((c) => c.confidence === 'dash');
  const dashResolved: { candidate: AddressCandidate; tenant: TenantRow }[] = [];
  for (const candidate of dashCandidates) {
    const tenant = await findTenantBySlug(tx, candidate.slug);
    if (tenant) dashResolved.push({ candidate, tenant });
  }

  if (bareTenant) {
    // RT2-06: a SINGLE, clean dash resolution is the only signal worth comparing the bare
    // tenant's age against — two or more distinct dash tenants existing at once (a coincidence
    // this shape does not need to defend against) leaves bare's own resolution as the answer,
    // exactly as RT-02's fix already established.
    const singleDash = dashResolved.length === 1 ? dashResolved[0]! : null;
    if (singleDash && singleDash.tenant.createdAt < bareTenant.createdAt) {
      // The OLDER tenant is reached through `dash` here — its address-level intent is
      // DOWNGRADED to a `bare` reading (see the file amendment): this shape is provably
      // ambiguous, so it no longer gets to assert an unconditional, body-independent intent.
      const downgraded: AddressCandidate = { slug: singleDash.candidate.slug, slot: { kind: 'bare' }, confidence: 'dash' };
      if (singleDash.tenant.status !== 'active') return { ok: false, reason: 'tenant_inactive', tenant: singleDash.tenant, slot: downgraded.slot, candidate: downgraded };
      return { ok: true, tenant: singleDash.tenant, slot: downgraded.slot, candidate: downgraded };
    }
    // RT2-05: decided on the bare tenant's status, whatever it is — never fall through to dash.
    if (bareTenant.status !== 'active') return { ok: false, reason: 'tenant_inactive', tenant: bareTenant, slot: bareCandidate!.slot, candidate: bareCandidate! };
    return { ok: true, tenant: bareTenant, slot: bareCandidate!.slot, candidate: bareCandidate! };
  }

  // No bare reading exists at all: resolve `dash` alone, exactly as before RT2-06.
  if (dashResolved.length > 1) return { ok: false, reason: 'ambiguous' };
  const dashPick = dashResolved[0];
  if (dashPick) {
    if (dashPick.tenant.status !== 'active') return { ok: false, reason: 'tenant_inactive', tenant: dashPick.tenant, slot: dashPick.candidate.slot, candidate: dashPick.candidate };
    return { ok: true, tenant: dashPick.tenant, slot: dashPick.candidate.slot, candidate: dashPick.candidate };
  }
  return { ok: false, reason: 'unknown_tenant' };
}
