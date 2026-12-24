/**
 * apps/api/src/domain/inbound/pipeline.ts — the async half of the inbound path (architecture §2).
 *
 *   ① TENANT RESOLVE   unresolvable ──▶ DROP + audit                       (AC-I1)
 *   ①.5 PRE-AUTH METER  over limit ──▶ DROP + anomaly, no reply             (RT-04, see below)
 *   ② AUTH GATE        not a verified pass ──▶ QUARANTINE, zero side effects (AC-I2)
 *   ③ RATE GATE        over limit ──▶ DROP + anomaly, no reply              (AC-I4)
 *   ④ INTENT CLASSIFY  address-first; the body is low-trust
 *   ⑤ DISPATCH
 *
 * The ORDER is the security property, not an implementation detail. The gates come before
 * anything that can act, so there is no state of this program in which a spoofed message has
 * produced a side effect and is then rolled back.
 *
 * The pool boundary is the second security property. Stages ① to ④ run on the SYSTEM pool, which
 * holds no GRANT on `subscribers`, `files`, `consent_records` or any other tenant table — so the
 * pre-dispatch path is structurally incapable of touching tenant data. Only ⑤ opens
 * `withTenant()`, and only after the tenant has been resolved and the message authenticated.
 *
 * Every terminal outcome writes an audit row, including the ones that do nothing: "nothing
 * happened" is the outcome the owner needs to see (AC-D1) and the auditor needs proved (AC-I2).
 *
 * AMENDMENT (2026-09-08, Trust & Safety, RT-04 — MEDIUM, `docs/review/22-red-team.md`). ② must
 * stay before ③ — a spoofed message must never reach tenant data, full stop — but that left the
 * REFUSAL path with no meter of its own: `checkRate` (③) is only reached by a message that
 * already passed DMARC, so an attacker with no valid signature and no relationship to the tenant
 * sent the cheapest, and only unmetered, traffic on the platform, writing an unbounded number of
 * `inbound_quarantine`/`audit_log` rows and dashboard anomalies along the way. Stage ①.5 is a
 * cheap, PRE-auth meter (`rateGate.ts`'s `checkPreAuthRate`) keyed on the claimed sender's
 * domain, tenant-scoped — still before tenant data is touched, still before the auth gate — plus
 * a per-tenant-per-hour ceiling on the quarantine WRITE itself (`checkQuarantineCeiling`) for an
 * attacker who varies the domain too. Neither control trusts the message; both cap the platform's
 * own bookkeeping cost of refusing it.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-03 + RT2-07, `docs/review/23-red-team-pass2.md`).
 * Two of the RT-04 fix's own mechanisms above needed correcting once measured against traffic
 * they now governed, not just the attack they answered (`docs/lessons.md`):
 *
 *   RT2-03 — stage ①.5 shared ONE bucket between spoofed and genuine traffic (both keyed on the
 *   CLAIMED domain), so `RATE_LIMIT_TENANT + 1` spoofed messages naming a domain locked that
 *   domain's real senders out for the rest of the window. `checkPreAuthRate` exempted any message
 *   whose OWN claimed `dmarc` verdict was `pass` — SUPERSEDED by fix round 5, see below.
 *
 *   RT2-07 — the quarantine ceiling used to GATE the forensic write itself, so noise from
 *   throwaway domains could fill it before a targeted spoof arrived, leaving that one message
 *   with no record at all. Forensic writes (`quarantine()`, the `audit()` row) are no longer
 *   gated by the ceiling; the DASHBOARD anomaly is what stays bounded now, via
 *   `raiseQuarantineAnomaly`'s (tenant, hour) scope key rather than the attacker's own claimed
 *   sender — see `anomalies.ts` and `rateGate.ts`'s `checkQuarantineCeiling` amendment.
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-10, fix round 5, code-review-2 must-fix 2, `docs/review/26-code-review-2.md`).
 * RT2-03's "claimed `dmarc=pass` is exempt" design assumed a real pass costs an attacker
 * something — `authResults.ts`'s own RT2-02 residual says otherwise under the shipped default
 * (`INBOUND_AUTHRESULTS_VERIFIED=false`): a forged full-shape `authentication-results` FIELD is
 * byte-identical to a genuine one, so the exemption was spent by a forgery costing a few dozen
 * extra characters, reopening RT-04's unmetered flood for exactly that traffic. `checkPreAuthRate`
 * no longer takes or reads the claimed verdict at all — it is now a coarse, high, FIXED-HOUR
 * ceiling on ALL pre-auth traffic for a (claimed domain, tenant) pair, verified-looking or not.
 * See `rateGate.ts`'s `checkPreAuthRate` doc comment for the full reasoning and the accepted
 * tradeoff (a domain flooded above the ceiling is also degraded — the documented cost). SUPERSEDED
 * by the amendment directly below — that tradeoff turned out to be a weapon in THIS market.
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, RT3-04, `docs/review/28-red-team-pass3.md`; critic N-1, `docs/review/
 * 29-critic-final.md`). Stage ①.5 no longer DROPS anything. The previous ceiling was keyed on the
 * CLAIMED `From` domain — unverified here, and not owned by the attacker — and this product's
 * whole audience concentrates on a handful of consumer webmail domains (PRD §2), so 201 forged
 * messages naming `gmail.com` bought every genuine reader at that domain a one-hour, silent,
 * total inbound outage: no subscribes, no confirmations, no unsubscribes (D5), no file requests.
 * It was also invisible on the owner's own self-test screen (RT2-04 excludes `stage: 'pre_auth'`
 * rows from that narration, correctly, to stop a spoof painting "blocked" — but the same exclusion
 * hid a REAL outage once this stage started dropping genuine traffic too).
 *
 * `checkPreAuthRate` still counts every pre-auth message on the identical key — an attacker with
 * no valid signature is still the cheapest traffic on the platform and must not go unmetered — but
 * crossing `RATE_PREAUTH_DOMAIN_PER_HOUR` now only raises the `inbound.preauth_volume_high` alert
 * (one new class, additive) with the SAME window-dedupe every other alert uses. The message
 * proceeds to stage ② exactly like any other: a forged message still quarantines there (or is
 * refused earlier at stage ① if unresolvable) — nothing about the AUTH outcome changes, only
 * whether an over-threshold DOMAIN gets to silence real mail. RT-04's original forensic-growth
 * concern (an unmetered flood of noise) is closed elsewhere and does not need a drop here either:
 * RT2-07's quarantine ceiling already bounds the DASHBOARD anomaly (never the forensic write —
 * AC-I2 requires it complete), and `purge_after` bounds retention. Innocent-traffic guarantee this
 * now holds: 1,000 forged messages naming a domain cannot lock a genuine reader at that domain out
 * of subscribing, confirming, or unsubscribing even once — see `RT3-04.preauth-ceiling-domain-
 * lockout.test.ts`'s amended cases.
 * ---------------------------------------------------------------------------------------------
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { emailFor } from '../../lib/logger.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { raiseAnomaly, raiseQuarantineAnomaly } from '../audit/anomalies.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { loadInbound, quarantine, setInboundState } from '../../db/repositories/inbound.ts';
import { resolveAddress, type TenantRow } from '../tenant/resolveAddress.ts';
import { evaluateAuthGate } from './authGate.ts';
import { diagnoseQuarantine } from './diagnostics.ts';
import { checkPreAuthRate, checkQuarantineCeiling, checkRate, windowStart, type RateLimits } from './rateGate.ts';
import { classify, intentLabel, type Intent } from './classify.ts';
import { handleSubscribe, type SubscribeOutcome } from '../subscribe/subscribe.ts';
import { declineOpen, handleFormConfirm, type FormConfirmOutcome } from '../forms/confirm.ts';
import { handleConfirm, type ConfirmOutcome } from '../subscribe/confirm.ts';
import { handlePreferences, type PreferenceOutcome } from '../preferences/service.ts';
import { handleImportReply } from '../subscribe/importReply.ts';
import type { BreakerThresholds } from '../import/breaker.ts';
import type { ContactHmacRing } from '../../lib/contactHmac.ts';
import { recordReason } from '../subscribe/reason.ts';
import { sentTexts } from '../preferences/config.ts';
import { handleUnsubscribe, type UnsubscribeOutcome } from '../subscribe/unsubscribe.ts';
import { handleFileRequest, type FileRequestOutcome } from '../files/request.ts';
import { handleFileRequestConfirm, type FileConfirmOutcome } from '../files/confirmRequest.ts';

/**
 * Release-UI gap list, item 4: the exact enumeration `dispatch()` can return — and therefore what
 * `ReleaseOutcome.released.detail` (`domain/inbound/release.ts`) can hold — DERIVED from each
 * handler's own `*Outcome` union rather than hand-copied into a second list here. A handler that
 * grows a new `kind` cannot silently drift out of this type: TypeScript refuses to compile the
 * `return r.kind` (or `` `file_${fileConfirm.kind}` ``) below the moment it stops being assignable
 * to `DispatchDetail`, which is exactly the "doc and code cannot drift" property the frontend
 * engineer's gap report asked for — before this, the enumeration existed only as prose the
 * frontend had to reverse-engineer out of `pipeline.ts`/`domain/{subscribe,files}/*` by hand (see
 * `docs/32-api.md` §8). `apps/api/test/unit/dispatchDetail.test.ts` is the runtime half: an
 * exhaustive `Record<DispatchDetail, ...>` there fails to typecheck on ANY mismatch in either
 * direction, and a value from that same map must appear verbatim in the doc, or the test fails.
 *
 * The `file_` prefix mirrors the `case 'confirm'` branch below verbatim: a file-request
 * confirmation's outcome is distinguished from a subscriber confirmation's by that prefix, and
 * `not_a_file_request` never reaches a caller — it falls through to `ConfirmOutcome` instead,
 * unprefixed — so it is excluded here too.
 */
export type DispatchDetail =
  | SubscribeOutcome['kind']
  | ConfirmOutcome['kind']
  | UnsubscribeOutcome['kind']
  | FileRequestOutcome['kind']
  | `file_${Exclude<FileConfirmOutcome['kind'], 'not_a_file_request'>}`
  // A reply to the mail a sign-up form sent (`domain/forms/confirm.ts`).
  | `form_${Exclude<FormConfirmOutcome['kind'], 'not_a_form'>}`
  | PreferenceOutcome
  | 'unknown_intent'
  /** One word on why they left, from somebody already removed (`domain/subscribe/reason.ts`). */
  | 'unsubscribe_reason'
  // FT-2: an imported, unconfirmed person's reply (`domain/subscribe/importReply.ts`).
  | 'import_not_requested' | 'import_declined' | 'import_reply_ignored' | 'import_attestation_not_releasable';

export type PipelineConfig = {
  platformMailDomain: string;
  rate: RateLimits;
  quarantineAuditCeiling: number;
  pendingSubscriberTtlDays: number;
  consentRetentionYears: number;
  /** C-1: see `authGate.ts`'s file header and `config.ts`'s `INBOUND_AUTHRESULTS_VERIFIED`. */
  authresultsVerified: boolean;
  /** S-3, item 1: recorded on every quarantine row's diagnostic so an operator can compare what a
   *  message actually carried against what this deployment trusts — see `diagnostics.ts`. */
  authservId: string;
  /** S-3 (`docs/review/25-critic.md`): operator alerting thresholds for stages ② and ③ below —
   *  see `domain/alerts/alerts.ts`. */
  alertQuarantineRateThreshold: number;
  alertWindowSeconds: number;
  /** FT-2: the halt thresholds and the contact HMAC keyring `handleImportReply` needs. */
  imports: { thresholds: BreakerThresholds; hmac: ContactHmacRing };
};

export type PipelineDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  config: PipelineConfig;
};

export type PipelineOutcome =
  | { kind: 'dropped'; reason: string }
  | { kind: 'quarantined'; reason: string }
  | { kind: 'rate_limited'; scopes: string[] }
  | { kind: 'processed'; intent: string; detail: string }
  | { kind: 'missing' };

export async function processInbound(deps: PipelineDeps, inboundMessageId: string): Promise<PipelineOutcome> {
  const { db, clock, config } = deps;
  const at = clock.now();

  const message = await db.withSystem((tx) => loadInbound(tx, inboundMessageId));
  if (!message) return { kind: 'missing' };

  const log = deps.logger.child({ inboundMessageId, ...(emailFor(message.fromAddress) ?? {}) });

  // ---- ① TENANT RESOLVE -----------------------------------------------------------------
  const resolution = await db.withSystem((tx) => resolveAddress(tx, message.recipient, config.platformMailDomain));
  // A suspended or closed business takes nothing in, except a request to leave: that one is honoured in every status.
  const leaving = !resolution.ok && resolution.reason === 'tenant_inactive'
    && classify(resolution.slot, message.strippedText ?? message.textBody ?? '', message.subject, sentTexts(resolution.tenant)).kind === 'unsubscribe';
  const found = resolution.ok || (resolution.reason === 'tenant_inactive' && leaving) ? resolution : null;
  if (found === null) {
    const reason = resolution.ok ? 'tenant_inactive' : resolution.reason;
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'dropped' });
      await audit(tx, {
        tenantId: null, action: 'inbound.dropped', decision: 'dropped', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc,
        inboundMessageId, detail: { reason, recipient: message.recipient },
      });
      await raiseAnomaly(tx, {
        tenantId: null, kind: 'inbound.unresolvable', scopeKey: `recipient:${message.recipient}`,
        severity: 'info', detail: { reason },
      }, at);
    });
    log.info({ reason }, 'inbound.dropped');
    return { kind: 'dropped', reason };
  }

  const tenant = found.tenant;
  const tenantLog = log.child({ tenantId: tenant.id });

  // ---- ①.5 PRE-AUTH METER (RT-04; must-fix 2 superseded RT2-03; RT3-04 removed the drop) ---
  // Still before the auth gate, still on the SYSTEM pool — this does not trust the message any
  // more than the tenant resolve above did. RT3-04 (fix round 6A): this stage COUNTS only, never
  // drops — see the file header's amendment for the full reasoning. Crossing the threshold pages
  // an operator; the message still proceeds to the real auth gate below either way.
  const preAuth = await db.withSystem((tx) => checkPreAuthRate(
    tx, { senderDomain: message.fromDomain, tenantId: tenant.id },
    config.rate, at));
  if (preAuth.thresholdBreached) {
    await db.withSystem((tx) => raiseOperatorAlert(tx, deps.queue, {
      class: 'inbound.preauth_volume_high', tenantId: tenant.id,
      subject: `pre-auth inbound volume for one claimed domain crossed ${preAuth.limit}/hour`,
      // RT4-06 (fix round 7B): `hourlyCount`, not `count` — `alerts.ts#readWindowCount` reads
      // `detail.hourlyCount`/`detail.threshold` by convention for every count-based alert (see
      // its own comment); this call site wrote `count` and the escalation silently never fired.
      // Smaller diff than renaming the reader, and `hourlyCount` is the name the sibling classes
      // twelve lines below (`inbound.quarantine_rate_high` / `inbound.authresults_unverified_volume`)
      // already use for the identical value, so this now matches the convention instead of being
      // the one call site that drifted from it.
      detail: { key: preAuth.key, hourlyCount: preAuth.count, threshold: preAuth.limit },
    }, at, config.alertWindowSeconds));
    tenantLog.warn({ stage: 'pre_auth', count: preAuth.count }, 'inbound.preauth_volume_high');
  }

  // ---- ② AUTH GATE ----------------------------------------------------------------------
  const gate = evaluateAuthGate(message.auth, message.fromDomain, config.authresultsVerified);
  if (!gate.ok) {
    // RT2-07: `checkQuarantineCeiling`'s count is now purely INFORMATIONAL (folded into the
    // anomaly's detail below) — it no longer gates whether the forensic rows get written. See
    // that function's amendment for why: a ceiling that drops the write is a ceiling an attacker
    // can flip to blind the owner to the ONE quarantine that mattered.
    const ceiling = await db.withSystem((tx) => checkQuarantineCeiling(tx, tenant.id, config.quarantineAuditCeiling, at));
    // RT2-07: the anomaly collapses on (tenant, fixed hour) — nothing the attacker chooses —
    // rather than the claimed sender, so varying the forged `From` can no longer buy a fresh
    // dashboard row.
    const anomalyScopeKey = `tenant:${tenant.id}|window:${windowStart(at, 3600).toISOString()}`;
    // S-3, item 1: computed once per quarantined message, regardless of the REAL interlock value
    // (`diagnoseQuarantine` always asks the hypothetical "if the interlock were on" question).
    const diagnostic = diagnoseQuarantine(message.auth, message.fromDomain, config.authservId);
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'quarantined', tenantId: tenant.id });
      // RT2-07: forensic evidence is NEVER suppressed — AC-I2 requires every quarantined message
      // to stay visible, whatever volume an attacker sends this hour.
      await quarantine(tx, {
        inboundMessageId, tenantId: tenant.id, fromAddress: message.fromAddress,
        auth: message.auth, reason: `${gate.reason}: ${gate.detail}`, diagnostic,
      });
      await audit(tx, {
        tenantId: tenant.id, action: 'inbound.quarantined', decision: 'quarantined', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc,
        inboundMessageId, detail: { reason: gate.reason, detail: gate.detail, authSource: message.auth.source },
      });
      await raiseQuarantineAnomaly(tx, {
        tenantId: tenant.id, scopeKey: anomalyScopeKey, claimedSender: message.fromAddress,
        severity: 'warn',
        extraDetail: { reason: gate.reason, dmarc: message.auth.dmarc, hourlyCount: ceiling.count },
      }, at);

      // S-3, item 3: two related but distinct alert classes over the SAME hourly count.
      // `authresults_unverified` while the interlock is off is the exact silent failure S-3
      // names — every message quarantining this way is not evidence of an attack, it is evidence
      // the interlock has not been flipped yet (or was flipped with a wrong authserv-id) — so it
      // gets its OWN class rather than being folded into ordinary flood noise. Anything else
      // (a genuine DMARC failure, ambiguity, an incomplete shape) is the ordinary flood signal.
      const alertClass = gate.reason === 'authresults_unverified' && !config.authresultsVerified
        ? 'inbound.authresults_unverified_volume' as const
        : 'inbound.quarantine_rate_high' as const;
      if (ceiling.count >= config.alertQuarantineRateThreshold) {
        await raiseOperatorAlert(tx, deps.queue, {
          class: alertClass, tenantId: tenant.id,
          subject: alertClass === 'inbound.authresults_unverified_volume'
            ? 'quarantines are piling up because INBOUND_AUTHRESULTS_VERIFIED is false — see the '
              + 'bring-up diagnostic before assuming this is an attack'
            : `tenant quarantine rate crossed ${config.alertQuarantineRateThreshold}/hour`,
          detail: { hourlyCount: ceiling.count, threshold: config.alertQuarantineRateThreshold, reason: gate.reason },
        }, at, config.alertWindowSeconds);
      }
    });
    // NO MAIL IS SENT. The purported sender is the victim of the spoof, not its author.
    tenantLog.warn({ reason: gate.reason, dmarc: message.auth.dmarc }, 'inbound.quarantined');
    return { kind: 'quarantined', reason: gate.reason };
  }

  // ---- ③ RATE GATE ----------------------------------------------------------------------
  // Runs before classification so a bombing run is dropped cheaply, and keyed so that tenant A
  // being over limit cannot consume tenant B's budget (AC-I4).
  const rate = await db.withSystem((tx) => checkRate(tx, {
    senderEmail: message.fromAddress,
    tenantId: tenant.id,
    // The per-file limit is scoped on the request TOKEN, and it STAYS there. Phase 6 could not
    // resolve it to `file:<fileId>` as Phase 1 hoped: the rate gate runs on the SYSTEM pool,
    // which holds no GRANT on `file_request_tokens` at all — that absence is the structural
    // reason the pre-resolution path cannot touch tenant data (§5), and widening it to make a
    // counter prettier would be a bad trade. The token maps 1:1 to a file, so the scope is
    // correct today; the residual gap (a file with SEVERAL live tokens gets one bucket per
    // token) is in the handoff note. Nothing in the MVP mints a second token for a file.
    fileId: found.slot.kind === 'file' ? found.slot.token : null,
  }, config.rate, at));

  if (!rate.allowed) {
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'dropped', tenantId: tenant.id });
      await audit(tx, {
        tenantId: tenant.id, action: 'inbound.rate_limited', decision: 'dropped', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc, inboundMessageId,
        detail: { breached: rate.breached.map((b) => ({ scope: b.name, count: b.count, limit: b.limit })) },
      });
      await raiseAnomaly(tx, {
        tenantId: tenant.id, kind: 'inbound.rate_limited',
        scopeKey: rate.breached[0]?.key ?? 'unknown', severity: 'warn',
        detail: { scopes: rate.breached.map((b) => b.name) },
      }, at);

      // S-3, item 3: the PLATFORM-wide circuit breaker, not an ordinary per-tenant rate limit —
      // a `platform:` breach means the whole deployment's rate gate is under pressure, which is a
      // platform-level condition (tenantId: null) even though this particular message belonged
      // to one tenant.
      if (rate.breached.some((b) => b.name === 'platform')) {
        await raiseOperatorAlert(tx, deps.queue, {
          class: 'inbound.rate_ceiling_reached', tenantId: null,
          subject: 'the platform-wide inbound rate ceiling was reached',
          detail: { breached: rate.breached.map((b) => ({ scope: b.name, count: b.count, limit: b.limit })) },
        }, at, config.alertWindowSeconds);
      }
    });
    // No bounce and no auto-reply: the address on a bombing run is usually forged.
    tenantLog.warn({ scopes: rate.breached.map((b) => b.name) }, 'inbound.rate_limited');
    return { kind: 'rate_limited', scopes: rate.breached.map((b) => b.name) };
  }

  // ---- ④ INTENT CLASSIFY ----------------------------------------------------------------
  const body = message.strippedText ?? message.textBody ?? '';
  const intent = classify(found.slot, body, message.subject, sentTexts(tenant));

  // ---- ⑤ DISPATCH -----------------------------------------------------------------------
  const detail = await dispatch(deps, { tenant, intent, message, body, at });

  await db.withSystem((tx) => setInboundState(tx, inboundMessageId, {
    status: 'processed', tenantId: tenant.id, intent: intentLabel(intent),
  }));
  tenantLog.info({ intent: intentLabel(intent), detail }, 'inbound.processed');
  return { kind: 'processed', intent: intentLabel(intent), detail };
}

export type DispatchInput = {
  tenant: TenantRow;
  intent: Intent;
  message: NonNullable<Awaited<ReturnType<typeof loadInbound>>>;
  body: string;
  at: Date;
  /**
   * S-3, item 2 (`domain/inbound/release.ts`): set only when this dispatch is an OPERATOR-RELEASED
   * quarantined message, never by the ordinary pipeline call site above. Threaded to every handler
   * below so the resulting subscribe/confirm/file-request row can be marked distinguishable from a
   * genuine DMARC-verified one forever — see each handler's own `operatorRelease` doc comment. This
   * overrides the AUTH GATE ONLY: every handler below still runs its OWN sender-binding (B2/RT-07),
   * token-lookup, and A3 confirm-unknown checks completely unmodified.
   */
  operatorRelease?: { actorUserId: string } | null;
};

/** Exported for `domain/inbound/release.ts`, which reuses stages ③④⑤ verbatim for a release. */
export async function dispatch(deps: PipelineDeps, input: DispatchInput): Promise<DispatchDetail> {
  const { db, queue, config } = deps;
  const { tenant, intent, message, body, at } = input;
  // Normalized to `null` (never `undefined`) once here: `exactOptionalPropertyTypes` treats an
  // explicit `undefined` differently from an absent key, and every handler below declares this
  // field as `{ actorUserId: string } | null` — never `| undefined` — for exactly that reason.
  const operatorRelease = input.operatorRelease ?? null;
  const from = message.fromAddress ?? '';

  // Per-tenant overrides fall back to the config default; NULL in the column means "use the
  // config default", which is why the columns are nullable rather than defaulted (data model §2).
  const ttlDays = tenant.pendingSubscriberTtlDays ?? config.pendingSubscriberTtlDays;
  const retentionYears = tenant.consentRetentionYears ?? config.consentRetentionYears;

  return db.withTenant(tenant.id, async (tx): Promise<DispatchDetail> => {
    // FT-2 B1: an imported, unconfirmed person's reply is read HERE, before the intent switch, so no
    // other handler can answer them. Every dispatch passes this line — the ordinary pipeline AND
    // `release.ts` (operatorRelease), which is why the release asymmetry lives inside the handler.
    const imported = await handleImportReply(tx, {
      queue, thresholds: config.imports.thresholds, hmac: config.imports.hmac,
      alertWindowSeconds: config.alertWindowSeconds,
    }, {
      tenant, intent: intent.kind === 'preferences' ? intent.otherwise : intent, fromAddress: from, rawText: body, dmarc: message.auth.dmarc,
      inboundMessageId: message.id, at, consentRetentionYears: retentionYears, operatorRelease,
    });
    if (imported.handled) return imported.detail;

    let act = intent;
    if (act.kind === 'preferences') {
      const done = await handlePreferences(tx, queue, {
        tenant, token: act.token, fromAddress: from, subject: message.subject, body, headers: message.headers,
        dmarc: message.auth.dmarc, inboundMessageId: message.id, at, released: operatorRelease !== null,
      });
      if (done !== null) return done;
      act = act.otherwise;
    }

    switch (act.kind) {
      case 'subscribe': {
        const r = await handleSubscribe(tx, queue, {
          tenant, email: from, rawText: body, dmarc: message.auth.dmarc,
          inboundMessageId: message.id, at, pendingTtlDays: ttlDays,
          consentRetentionYears: retentionYears, source: act.source, operatorRelease,
          platformMailDomain: config.platformMailDomain,
        });
        return r.kind;
      }
      case 'confirm': {
        // A `+confirm-<token>@` carries EITHER a subscriber's confirmation token or a file
        // request's (decision A3 / UX §4.6). Both are 128-bit random and globally unique, so the
        // two namespaces cannot collide; the file lookup runs first only so that a file
        // confirmation does not first write a "token not found" row on the subscriber path.
        const fileConfirm = await handleFileRequestConfirm(tx, queue, {
          tenant, token: act.token, fromAddress: from, rawText: body,
          dmarc: message.auth.dmarc, inboundMessageId: message.id, at, operatorRelease,
        });
        if (fileConfirm.kind !== 'not_a_file_request') return `file_${fileConfirm.kind}`;
        // The third namespace, for the same reason before the subscriber's own.
        const formConfirm = await handleFormConfirm(tx, queue, {
          tenant, token: act.token, fromAddress: from, rawText: body, dmarc: message.auth.dmarc, inboundMessageId: message.id, at,
          operatorRelease, consentRetentionYears: retentionYears, pendingTtlDays: ttlDays,
        });
        if (formConfirm.kind !== 'not_a_form') return `form_${formConfirm.kind}`;

        const r = await handleConfirm(tx, queue, {
          tenant, token: act.token, fromAddress: from, rawText: body,
          dmarc: message.auth.dmarc, inboundMessageId: message.id, at, operatorRelease,
          // RT4-01: `recordVerifiedConfirmation`'s retention, same value `handleSubscribe` above
          // already computes from the identical per-tenant-override-or-config rule.
          consentRetentionYears: retentionYears,
        });
        return r.kind;
      }
      case 'unsubscribe': {
        const r = await handleUnsubscribe(tx, queue, {
          tenant, token: act.token, fromAddress: from, dmarc: message.auth.dmarc,
          inboundMessageId: message.id, at, source: act.source, operatorRelease,
        });
        // "הסר" from somebody a form asked a question: no form asks them again.
        await declineOpen(tx, tenant.id, from, at);
        return r.kind;
      }
      case 'file': {
        // AC-F2 and AC-F3, at the one call site where they could be broken: the file comes from
        // `act.token` (which came from the ADDRESS) and the recipient comes from
        // `message.fromAddress` (which the auth gate above verified). Neither the body nor any
        // header is passed as a file or as an address — `body` is handed over only so the
        // "שוב" recovery path of UX §4.4 can pick the other LANE.
        const r = await handleFileRequest(tx, queue, {
          tenant, token: act.token, verifiedFrom: from, body,
          dmarc: message.auth.dmarc, inboundMessageId: message.id, at, operatorRelease,
        });
        return r.kind;
      }
      // Unreachable: replaced by `otherwise` above, which is never itself this.
      case 'preferences':
      case 'unknown': {
        // Only a genuine, verified reply is an answer: an operator's release unblocks a message, it does not vouch for its sender.
        if (!operatorRelease && await recordReason(tx, { tenant, verifiedFrom: from, body, inboundMessageId: message.id, at })) return 'unsubscribe_reason';
        await audit(tx, {
          tenantId: tenant.id, action: 'inbound.unhandled', decision: 'noop', actorType: 'inbound',
          actorEmail: from, dmarcResult: message.auth.dmarc, inboundMessageId: message.id,
          ...(operatorRelease ? { trustBasis: 'operator_release', actorUserId: operatorRelease.actorUserId } : {}),
          detail: { reason: 'no readable intent on the bare address' },
        });
        return 'unknown_intent';
      }
    }
  });
}
