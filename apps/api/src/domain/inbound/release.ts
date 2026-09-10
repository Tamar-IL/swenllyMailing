/**
 * apps/api/src/domain/inbound/release.ts — S-3 (`docs/review/25-critic.md`), item 2: the
 * quarantine-release path.
 *
 * "There should be an observe-only bring-up mode and a quarantine-release path before the first
 * live route exists." This is the second half — see `diagnostics.ts` for the first.
 *
 * RECONCILING THIS WITH UX §2.8's OWN RULE. `domain/dashboard/inbound.ts`'s header calls out, as
 * security-load-bearing: *"A row quarantined for failed sender verification has no approve
 * action. None. Offering 'I know this address, let it through' would hand the owner a one-click
 * way to defeat AC-I2 under social pressure."* That rule is about a DIFFERENT, cheaper control
 * this file deliberately does NOT build: a plain "trust this address" toggle that silently treats
 * a claim as fact. What is built here differs in every way that rule is worried about:
 *
 *   - It is not silent. Every release writes its own audit row (`inbound.quarantine_released`)
 *     AND permanently marks every subscriber/consent/file-request row it produces
 *     (`trustBasis: 'operator_release'`, `actorUserId`) — distinguishable from a genuine
 *     DMARC-verified pass forever, exactly as the brief requires.
 *   - It overrides ONE gate, never the others. Tenant resolution, the rate gate, token lookup,
 *     the B2/RT-07 sender-binding check, and A3's confirm-unknown policy all run AGAIN, in full,
 *     completely unmodified — see the numbered steps below. An unknown file requester released
 *     from quarantine still has to reply "כן" before anything is shared; a token-sender mismatch
 *     is still refused; a rate-limited retry still comes back rate-limited.
 *   - It requires the raw body to still exist (checked below) and is individually reviewed per
 *     message, not toggled once for an address and forgotten.
 *
 * This is a deliberate, disclosed judgement call in the space the critic's S-3 finding opened and
 * the orchestrator's Round 9 response left for a follow-up: UX §2.8 was written before an
 * operator-side, individually-audited override with this shape existed as a design to react to.
 * Flagged for product-designer/critic review rather than assumed settled.
 *
 * THE FIVE STEPS, AND WHY NONE OF THEM IS SKIPPED:
 *
 *   1. Load the quarantine row SCOPED TO THE CALLER'S TENANT (`ctx.tenant()`, RLS) — a
 *      cross-tenant id is simply not found, the same AC-D2 property every other resource route
 *      relies on. Idempotency and disposition conflicts are decided here too.
 *   2. Require the raw body to still exist (`purged_at IS NULL`) — a purged message cannot be
 *      replayed and returns 409, never a silent partial replay from whatever text remains.
 *   3. RE-RUN tenant resolution (`resolveAddress`) — never trusted from the original ingest. A
 *      mismatch (the address no longer resolves the same way) refuses rather than proceeding on
 *      stale routing.
 *   4. RE-RUN the rate gate (`checkRate`) on the SAME scopes ordinary traffic uses — a
 *      rate-limited release comes back `rate_limited` and the row is left UNRELEASED so a later
 *      retry, once the window clears, is still possible.
 *   5. Classify and DISPATCH (`pipeline.ts`'s `dispatch`, reused verbatim, never reimplemented)
 *      with `operatorRelease` set. Every handler's OWN token lookup, sender-binding and A3 logic
 *      runs unmodified — this file never calls `handleSubscribe`/`handleFileRequest`/etc. itself.
 *
 * THE ONLY OVERRIDE is stage ② (the auth gate), and it is not even re-evaluated: the message's
 * `auth.dmarc` is forced to `'pass'` on an IN-MEMORY COPY before dispatch. `inbound_messages.dmarc`
 * itself is never mutated — the historical record of what the gate actually saw is untouched.
 *
 * CONCURRENCY AND FAILURE, stated plainly. The release marker is claimed with a compare-and-set
 * (`markQuarantineReleased`'s `WHERE released_at IS NULL AND dismissed_at IS NULL`) AFTER the rate
 * gate passes, so two concurrent release calls can each observe "not yet released", but only one
 * wins the UPDATE and proceeds to dispatch — the same race discipline `confirmRecord` (M3) already
 * applies to a double "כן". KNOWN RESIDUAL: dispatch runs in its OWN transaction, opened after the
 * marker is claimed in a separate one (`dispatch` — like the ordinary pipeline it is shared with —
 * always opens `withTenant()` itself); if dispatch throws, the row stays marked released with no
 * further effect. This is accepted rather than engineered around for a rare, manually-triggered,
 * individually-reviewed action: the message's stored text and the full audit trail (or absence of
 * one) remain available for an engineer to inspect and complete by hand, and retrying the same
 * release call reports `already_released` rather than silently reattempting dispatch — the
 * "idempotent: a second release is a no-op" contract holds either way.
 */
import type { Db } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { resolveAddress } from '../tenant/resolveAddress.ts';
import { checkRate, type RateLimits } from './rateGate.ts';
import { classify, intentLabel } from './classify.ts';
import { dispatch, type PipelineDeps } from './pipeline.ts';
import {
  findQuarantineById, isRawBodyPurged, loadInbound, markQuarantineDismissed, markQuarantineReleased,
} from '../../db/repositories/inbound.ts';

export type ReleaseOutcome =
  | { kind: 'not_found' }
  | { kind: 'already_released'; releasedAt: string }
  | { kind: 'already_dismissed' }
  | { kind: 'body_purged' }
  | { kind: 'address_no_longer_resolves' }
  | { kind: 'rate_limited'; scopes: string[] }
  | { kind: 'released'; intent: string; detail: string };

export type DismissOutcome =
  | { kind: 'not_found' }
  | { kind: 'already_released' }
  | { kind: 'already_dismissed' }
  | { kind: 'dismissed' };

export type ReleaseInput = {
  tenantId: string; quarantineId: string; actorUserId: string; actorEmail: string; at: Date;
};

/**
 * `pipeline` is the app's own `PipelineDeps` object (the same one `processInbound` runs on) — see
 * the module header: stage ⑤ is `dispatch`, reused verbatim, never reimplemented. This function
 * additionally needs `RateLimits` for stage ④, which `PipelineDeps.config.rate` already carries.
 */
export async function releaseQuarantine(
  pipeline: PipelineDeps, input: ReleaseInput,
): Promise<ReleaseOutcome> {
  const { db, queue, clock, config } = pipeline;
  const { tenantId, quarantineId, actorUserId, actorEmail, at } = input;

  // ---- 1. Load, tenant-scoped, and decide any disposition conflict --------------------------
  const quarantine = await db.withTenant(tenantId, (tx) => findQuarantineById(tx, quarantineId));
  if (!quarantine) return { kind: 'not_found' };
  // Defense in depth (unreachable by construction): the quarantine row and its message are
  // ALWAYS written together by `pipeline.ts`'s one call site — CLAUDE.md §3 treats an unverified
  // assumption a control rests on as a blocker, not a note, so this is checked rather than assumed.
  if (quarantine.tenantId !== tenantId) return { kind: 'not_found' };
  if (quarantine.releasedAt) return { kind: 'already_released', releasedAt: quarantine.releasedAt.toISOString() };
  if (quarantine.dismissedAt) return { kind: 'already_dismissed' };

  const message = await db.withTenant(tenantId, (tx) => loadInbound(tx, quarantine.inboundMessageId));
  if (!message || message.tenantId !== tenantId) return { kind: 'not_found' };

  // ---- 2. The raw body must still exist ------------------------------------------------------
  const purged = await db.withTenant(tenantId, (tx) => isRawBodyPurged(tx, quarantine.inboundMessageId));
  if (purged) return { kind: 'body_purged' };

  // ---- 3. Tenant resolution, RE-RUN, never trusted from the original ingest ------------------
  const resolution = await db.withSystem((tx) => resolveAddress(tx, message.recipient, config.platformMailDomain));
  if (!resolution.ok || resolution.tenant.id !== tenantId) return { kind: 'address_no_longer_resolves' };
  const tenant = resolution.tenant;

  // The ONLY override: an in-memory copy with `dmarc` forced to `pass`. `inbound_messages.dmarc`
  // is never written to — see the module header.
  const overriddenMessage = { ...message, auth: { ...message.auth, dmarc: 'pass' as const } };

  // ---- 4. Rate gate, RE-RUN on the SAME scopes ordinary traffic uses -------------------------
  const rate = await db.withSystem((tx) => checkRate(tx, {
    senderEmail: overriddenMessage.fromAddress, tenantId: tenant.id,
    fileId: resolution.slot.kind === 'file' ? resolution.slot.token : null,
  }, config.rate, at));
  if (!rate.allowed) {
    await db.withSystem((tx) => audit(tx, {
      tenantId: tenant.id, action: 'inbound.rate_limited', decision: 'dropped', actorType: 'user',
      actorUserId, actorEmail, dmarcResult: 'pass', inboundMessageId: message.id,
      detail: {
        breached: rate.breached.map((b) => ({ scope: b.name, count: b.count, limit: b.limit })),
        releaseAttempt: true, quarantineId,
      },
    }));
    // The row is left UNRELEASED — a later retry, once the window clears, is still possible.
    return { kind: 'rate_limited', scopes: rate.breached.map((b) => b.name) };
  }

  // ---- Claim the release (compare-and-set) ---------------------------------------------------
  const won = await db.withTenant(tenantId, async (tx) => {
    const claimed = await markQuarantineReleased(tx, quarantineId, actorUserId, at);
    if (claimed) {
      await audit(tx, {
        tenantId: tenant.id, action: 'inbound.quarantine_released', decision: 'accepted',
        actorType: 'user', actorUserId, actorEmail, dmarcResult: 'pass',
        inboundMessageId: message.id, trustBasis: 'operator_release',
        detail: { quarantineId, originalReason: quarantine.reason },
      });
    }
    return claimed;
  });
  if (!won) {
    // Someone else's release or dismiss won the race in the window between step 1's read and
    // here — re-read to report which, rather than a generic conflict.
    const now = await db.withTenant(tenantId, (tx) => findQuarantineById(tx, quarantineId));
    if (now?.dismissedAt) return { kind: 'already_dismissed' };
    return { kind: 'already_released', releasedAt: now?.releasedAt?.toISOString() ?? at.toISOString() };
  }

  // ---- 5. Classify + dispatch. Token lookup, sender-binding and A3 are entirely inside these
  // handlers, untouched — this file never calls them directly. ---------------------------------
  const body = overriddenMessage.strippedText ?? overriddenMessage.textBody ?? '';
  const intent = classify(resolution.slot, body);
  const detail = await dispatch(
    { db, queue, clock, logger: pipeline.logger, config },
    { tenant, intent, message: overriddenMessage, body, at, operatorRelease: { actorUserId } },
  );

  return { kind: 'released', intent: intentLabel(intent), detail };
}

/** The other disposition: close the row with no action at all. */
export async function dismissQuarantine(
  db: Db,
  input: { tenantId: string; quarantineId: string; actorUserId: string; actorEmail: string; at: Date },
): Promise<DismissOutcome> {
  const { tenantId, quarantineId, actorUserId, actorEmail, at } = input;
  const quarantine = await db.withTenant(tenantId, (tx) => findQuarantineById(tx, quarantineId));
  if (!quarantine || quarantine.tenantId !== tenantId) return { kind: 'not_found' };
  if (quarantine.releasedAt) return { kind: 'already_released' };
  if (quarantine.dismissedAt) return { kind: 'already_dismissed' };

  const won = await db.withTenant(tenantId, async (tx) => {
    const claimed = await markQuarantineDismissed(tx, quarantineId, actorUserId, at);
    if (claimed) {
      await audit(tx, {
        tenantId, action: 'inbound.quarantine_dismissed', decision: 'noop', actorType: 'user',
        actorUserId, actorEmail, detail: { quarantineId, originalReason: quarantine.reason },
      });
    }
    return claimed;
  });
  if (!won) {
    const now = await db.withTenant(tenantId, (tx) => findQuarantineById(tx, quarantineId));
    return now?.releasedAt ? { kind: 'already_released' } : { kind: 'already_dismissed' };
  }
  return { kind: 'dismissed' };
}
