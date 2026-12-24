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
 *     (`trustBasis`/`authTrustBasis: 'operator_release'`, `actorUserId`, `releasedAt`) —
 *     distinguishable from a genuine DMARC-verified pass forever, exactly as the brief requires.
 *     RT3-02 (AI red team, pass 3, `docs/review/28-red-team-pass3.md`) FOUND THIS CLAIM FALSE: an
 *     earlier version of this file forced `auth.dmarc = 'pass'` before dispatch, and that forced
 *     value — not a marker — was what reached `consent_records.request_dmarc` and
 *     `file_requests.dmarc_result`, both of which had no trust-basis column at all. The fix
 *     (migrations 0161/0162): this file no longer touches `auth.dmarc` — the message's REAL
 *     verdict reaches every handler unmodified — and `trust_basis`/`auth_trust_basis` on those two
 *     tables is the ONLY thing that makes a released row's evidence CHECK pass. See
 *     `domain/consent/records.ts` and `domain/files/request.ts` for where it is set.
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
 * THE ONLY OVERRIDE is stage ② (the auth gate), and it is not even re-evaluated: the message is
 * dispatched with its auth verdict UNCHANGED — `evaluateAuthGate` is simply never called again for
 * it. RT3-02's fix (see above): this file used to also force `auth.dmarc = 'pass'` on an in-memory
 * copy, which is what leaked the override into `consent_records`/`file_requests` as if it were a
 * real pass. It does not any more — the real (possibly `fail`) verdict is what every downstream
 * handler sees and records; `trust_basis`/`auth_trust_basis = 'operator_release'` is what makes
 * that representable. `inbound_messages.dmarc` itself was never mutated either way — the
 * historical record of what the gate actually saw has always been untouched.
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
import { sentTexts } from '../preferences/config.ts';
import { resolveAddress } from '../tenant/resolveAddress.ts';
import { checkRate, type RateLimits } from './rateGate.ts';
import { classify, intentLabel } from './classify.ts';
import { dispatch, type DispatchDetail, type PipelineDeps } from './pipeline.ts';
import {
  findQuarantineById, isRawBodyPurged, loadInbound, markQuarantineDismissed, markQuarantineReleased,
  recordReleaseOutcome,
} from '../../db/repositories/inbound.ts';

export type ReleaseOutcome =
  | { kind: 'not_found' }
  | { kind: 'already_released'; releasedAt: string }
  | { kind: 'already_dismissed' }
  | { kind: 'body_purged' }
  | { kind: 'address_no_longer_resolves' }
  | { kind: 'rate_limited'; scopes: string[] }
  // Gap list item 4: `detail` is the typed union `dispatch()` actually returns, not a bare
  // `string` a client had to reverse-engineer out of the handler source — see `pipeline.ts`.
  | { kind: 'released'; intent: string; detail: DispatchDetail };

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

  // RT3-02 fix: NO override of `auth` at all any more — the message's REAL verdict (whatever
  // quarantined it) is what reaches the rate gate and dispatch below. `inbound_messages.dmarc` was
  // never written to either way — see the module header.

  // ---- 4. Rate gate, RE-RUN on the SAME scopes ordinary traffic uses -------------------------
  const rate = await db.withSystem((tx) => checkRate(tx, {
    senderEmail: message.fromAddress, tenantId: tenant.id,
    fileId: resolution.slot.kind === 'file' ? resolution.slot.token : null,
  }, config.rate, at));
  if (!rate.allowed) {
    await db.withSystem((tx) => audit(tx, {
      tenantId: tenant.id, action: 'inbound.rate_limited', decision: 'dropped', actorType: 'user',
      actorUserId, actorEmail, dmarcResult: message.auth.dmarc, inboundMessageId: message.id,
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
        actorType: 'user', actorUserId, actorEmail, dmarcResult: message.auth.dmarc,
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
  const body = message.strippedText ?? message.textBody ?? '';
  const intent = classify(resolution.slot, body, message.subject, sentTexts(tenant));
  const detail = await dispatch(
    { db, queue, clock, logger: pipeline.logger, config },
    { tenant, intent, message, body, at, operatorRelease: { actorUserId } },
  );
  const intentWord = intentLabel(intent);

  // Gap list item 1 (migration 0180): persist the outcome dispatch just produced, so a later
  // `GET /api/inbound` reload shows the SAME disposition this response is about to return — a
  // separate statement from the compare-and-set above by necessity: dispatch had not run yet
  // when that one claimed the row. If this throws (or the process dies before it runs), the row
  // is left `released_at IS NOT NULL` with no outcome recorded — the documented residual above.
  await db.withTenant(tenantId, (tx) => recordReleaseOutcome(tx, quarantineId, intentWord, detail));

  return { kind: 'released', intent: intentWord, detail };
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

// ---------------------------------------------------------------------------------------------
// RT3-03 (AI red team, pass 3) / critic §7(a)6, S-3 gap 3: bulk release.
//
// "Log in as the customer and curl one id at a time" does not survive the failure it was built
// for (a wrong `MAILGUN_INBOUND_AUTHSERV_ID` quarantining EVERY message for hours or days). This
// is the bulk form: release every eligible row in a window, optionally narrowed to one PROVIDER-
// VERIFIED sender domain, capped, and — same as a single release — EACH ROW is individually
// loaded, re-checked and audited by `releaseQuarantine` itself. Bulk changes nothing about what a
// release overrides: it is the single-release path called in a loop, never a second code path
// with its own rules.
//
// ---------------------------------------------------------------------------------------------
// AMENDMENT (RT4-01 rule 3, AI red team, pass 4, CRITICAL, `docs/review/31-red-team-pass4.md`;
// Round 12, binding, `docs/design/13-orchestrator-decisions.md`).
//
// THE DEFECT THIS CLOSES. The eligibility predicate used to be `would_have_been = 'pass'` — the
// bring-up diagnostic's classification, computed by ASKING THE GATE THE HYPOTHETICAL "if the
// interlock were on" QUESTION (`diagnostics.ts#diagnoseQuarantine`, always evaluated with
// `authresultsVerified: true` regardless of the deployment's real setting). Under the SHIPPED
// DEFAULT (`INBOUND_AUTHRESULTS_VERIFIED=false`), that hypothetical reads `pass` for the one
// forgery `authResults.ts` names as its own residual: a full-shape `authentication-results` FIELD
// carrying our own public, documented authserv-id — about eighty characters, and the ONLY
// predicate this endpoint selected on. `senderDomain`'s narrowing was `inbound_messages.
// from_domain`, the CLAIMED domain, never verified either. An operator draining a backlog with
// this call drained exactly whatever an attacker had forged, sender-domain filter included.
//
// THE FIX, two parts. (1) Bulk release now REFUSES outright (`{ kind: 'blocked', reason:
// 'bulk_requires_verified_authresults' }`, mapped to `409` by the route) while
// `INBOUND_AUTHRESULTS_VERIFIED` is false — the one window `would_have_been = 'pass'` could ever
// mean "the attacker's own forged text", closed at the door rather than filtered around. Before
// verification, an operator has only the single-release path: one row, individually reviewed, one
// confirmation still required downstream (rule 1). (2) Once verified, `would_have_been = 'pass'`
// is provably UNREACHABLE on any row that is actually sitting in `inbound_quarantine`: the
// diagnostic's hypothetical and the REAL gate call `evaluateAuthGate` with the IDENTICAL three
// arguments when `authresultsVerified` is true, so a row that got quarantined (`!gate.ok`) can
// never also read `hypothetical.ok`. The eligibility predicate is therefore rebuilt on TWO
// conditions together, both read off the REAL, stored evidence, never a hypothetical:
//
//   observed_authserv_id_source = 'provider_field' (migration 0160; RT4-04's shared
//   `isProviderTrustedAuthSource`) — the PROVIDER'S OWN channel, never a value derived from
//   sender-claimed text; AND
//   q.dmarc = 'pass' — the message's REAL, provider-attested verdict genuinely read a pass. A
//   provider-sourced field can HONESTLY report `fail` (a genuine DMARC failure the provider
//   itself evaluated) — that is real evidence of an actual problem, not a near-miss, and must
//   stay excluded exactly like RT3-03's own original "innocent-traffic" case demanded. Without
//   this second condition, `observed_authserv_id_source = 'provider_field'` alone would have bulk-
//   released a genuine forgery/failure the provider correctly flagged, on the sole basis that the
//   CHANNEL was trustworthy — trustworthy evidence of a real failure is still a failure.
//
// Together these recover exactly the genuinely-recoverable case once verified: a message the
// provider itself stamped a PASS on, that still quarantined for some OTHER structural reason —
// `dmarc_not_aligned` (a domain misalignment) or `dmarc_domain_unknown` (no `header.from` to
// align against) are the only two `authGate.ts` reasons that leave `auth.dmarc = 'pass'` on the
// stored row; `authresults_incomplete`/`authresults_injection_suspected` already downgrade the
// stored verdict away from `pass` at the adapter, so they are excluded by the SAME condition
// without a third clause. `senderDomain` is rebound from the claimed `from_domain` to
// `dmarc_from_domain` — the domain the PROVIDER's own field evaluated (`header.from=`), never the
// attacker-chosen `From:` header.
// ---------------------------------------------------------------------------------------------

/** Hard cap on one bulk-release call — a deliberate ceiling, not a pagination default: the whole
 *  point of S-3 gap 3 is a bring-up mistake affecting up to a day's traffic, and an operator who
 *  needs more than this many releases in one call almost certainly has a bigger problem than the
 *  UI should paper over silently. */
export const BULK_RELEASE_CAP = 200;

export type BulkReleaseInput = {
  tenantId: string; actorUserId: string; actorEmail: string; at: Date;
  /** How far back to look, in hours — same unit as the diagnostic endpoint's own `hours` query
   *  param, so an operator reads one number off `GET /api/inbound/diagnostics` and reuses it. */
  windowHours: number;
  /** Optional: narrow to one PROVIDER-VERIFIED sender domain (`dmarc_from_domain`, case-
   *  insensitive) — never the claimed `From:` header. `null`/omitted releases every eligible row
   *  in the window regardless of domain. */
  senderDomain?: string | null;
};

export type BulkReleaseRow = { quarantineId: string; outcome: ReleaseOutcome };

export type BulkReleaseResult = {
  /** How many eligible rows were found — may exceed `rows.length` when the cap was hit. */
  eligible: number;
  /** Capped by `BULK_RELEASE_CAP`. One entry per row actually attempted, in the order attempted. */
  rows: BulkReleaseRow[];
  capped: boolean;
};

/** RT4-01 rule 3: the pre-verification refusal, and the ordinary result, in one closed union so
 *  the route (and every caller) is forced to handle both. */
export type BulkReleaseOutcome =
  | { kind: 'blocked'; reason: 'bulk_requires_verified_authresults' }
  | ({ kind: 'ok' } & BulkReleaseResult);

/**
 * Find every quarantine row in `tenantId`'s window whose authserv-id evidence is PROVIDER-SOURCED
 * (`observed_authserv_id_source = 'provider_field'` — RT4-01 rule 3's rebuilt predicate; see this
 * file's module-level amendment above for why `would_have_been = 'pass'` no longer applies), that
 * is not yet released or dismissed, oldest first — so a genuinely stuck backlog drains in arrival
 * order, not newest-first.
 */
async function findBulkReleaseCandidates(
  db: Db, input: { tenantId: string; since: Date; senderDomain: string | null; limit: number },
): Promise<string[]> {
  return db.withTenant(input.tenantId, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `SELECT q.id FROM inbound_quarantine q
         JOIN inbound_messages m ON m.id = q.inbound_message_id
        WHERE q.tenant_id = $1 AND q.observed_authserv_id_source = 'provider_field'
          AND q.dmarc = 'pass'
          AND q.created_at >= $2 AND q.released_at IS NULL AND q.dismissed_at IS NULL
          AND ($3::text IS NULL OR m.dmarc_from_domain = $3)
        ORDER BY q.created_at ASC
        LIMIT $4`,
      [input.tenantId, input.since, input.senderDomain, input.limit]);
    return r.rows.map((row) => row.id);
  });
}

export async function bulkReleaseQuarantine(
  pipeline: PipelineDeps, input: BulkReleaseInput,
): Promise<BulkReleaseOutcome> {
  const { db, config } = pipeline;
  // RT4-01 rule 3: the one check that matters most, first, before anything else runs — a bulk
  // drain of an attacker-forged backlog is exactly the shape this closes at the door.
  if (!config.authresultsVerified) {
    return { kind: 'blocked', reason: 'bulk_requires_verified_authresults' };
  }
  const since = new Date(input.at.getTime() - Math.min(Math.max(input.windowHours, 1), 24 * 30) * 3_600_000);
  const senderDomain = input.senderDomain?.trim().toLowerCase() || null;

  // Ask for one MORE than the cap so `capped` can be computed without a second COUNT query.
  const candidates = await findBulkReleaseCandidates(
    db, { tenantId: input.tenantId, since, senderDomain, limit: BULK_RELEASE_CAP + 1 });
  const capped = candidates.length > BULK_RELEASE_CAP;
  const attempted = capped ? candidates.slice(0, BULK_RELEASE_CAP) : candidates;

  // Sequential, deliberately: each release re-runs the rate gate on shared scopes (tenant,
  // sender), and a bulk operator action is not the place to race itself against its own budget.
  const rows: BulkReleaseRow[] = [];
  for (const quarantineId of attempted) {
    const outcome = await releaseQuarantine(pipeline, {
      tenantId: input.tenantId, quarantineId,
      actorUserId: input.actorUserId, actorEmail: input.actorEmail, at: input.at,
    });
    rows.push({ quarantineId, outcome });
  }

  return { kind: 'ok', eligible: candidates.length, rows, capped };
}
