/**
 * apps/api/src/domain/alerts/alerts.ts — S-3 (`docs/review/25-critic.md`): "the most likely
 * week-one production failure is silent, has no signal, and has no recovery path."
 *
 * This module answers the SIGNAL half (`domain/inbound/release.ts` and
 * `domain/inbound/diagnostics.ts` answer the RECOVERY half). Eight anomaly classes, every one
 * raised through this one chokepoint, so "one alert per (class, tenant, window), never a storm"
 * is a property this module guarantees rather than something every call site has to reimplement:
 *
 *   - inbound.quarantine_rate_high          — a tenant's quarantine rate crossed a threshold this
 *                                              hour (`pipeline.ts` stage ②, via `checkQuarantineCeiling`'s count)
 *   - inbound.authresults_unverified_volume — quarantines are piling up BECAUSE the C-1 interlock
 *                                              is off — the exact silent failure S-3 names, not a
 *                                              generic flood (`pipeline.ts` stage ②)
 *   - inbound.preauth_volume_high           — fix round 6A, RT3-04: a (claimed domain, tenant)
 *                                              pair's PRE-AUTH message volume crossed
 *                                              `RATE_PREAUTH_DOMAIN_PER_HOUR` this hour
 *                                              (`pipeline.ts` stage ①.5, via `checkPreAuthRate`'s
 *                                              count). This stage no longer DROPS anything — this
 *                                              alert is now the only signal a flood at this stage
 *                                              produces, so it must not be optional in practice.
 *   - inbound.rate_ceiling_reached          — the platform-wide rate-gate circuit breaker tripped
 *                                              (`pipeline.ts` stage ③)
 *   - provider.permanent_error              — an adapter gave up on a lane for good (`jobs/worker.ts`)
 *   - canary.failed                         — the parallel engineer's lane-canary job calls
 *                                              `raiseCanaryFailureAlertStandalone` below; this
 *                                              export IS the hook, so that job need not know
 *                                              anything about dedupe, the queue's idempotency
 *                                              contract, or how an operator is actually reached
 *   - jobs.reaper_reclaimed                 — E2's lease reaper took a job back from a dead worker
 *                                              (`jobs/worker.ts`'s `sweep()`)
 *   - worker.healthz_db_failure             — the worker's own tick could not reach the database
 *                                              (`jobs/worker.ts`'s `tick()` catch)
 *
 * DEDUPE IS NOT A NEW MECHANISM. `raiseOperatorAlert*` enqueues job kind `send_operator_alert`
 * with idempotency key `window-alert:<class>:<tenantId|platform>:<floor(at/windowSeconds)>` —
 * `window-*` is migration 0100's OWN generalised contract ("any idempotency key prefixed
 * `window-` is claimed FOREVER for its kind"), so a second call in the same window is a plain
 * `enqueue()` no-op: `queue.enqueue`/`enqueueStandalone` return `null`, nothing else happens, and
 * there is no separate "already alerted" branch to test. `jobs/handlers/sendOperatorAlert.ts` is
 * what actually writes the audit row and sends the mail/webhook — once per window, at-least-once
 * like every other job in this system (`domain/mail/send.ts`'s own stated delivery semantics).
 *
 * WHEN NEITHER `OPERATOR_ALERT_EMAIL` NOR `OPERATOR_ALERT_WEBHOOK_URL` IS SET: the job still runs
 * and still writes the audit row (`alert.raised`) — detection and the audit trail never depend on
 * delivery being configured. Only the SEND step is skipped. `config.ts`'s `productionWarnings`
 * says so loudly, once, at boot.
 *
 * TWO ENTRY POINTS, matching `jobs/queue.ts`'s own `enqueue` / `enqueueStandalone` split and for
 * the identical reason: a call site already inside a transaction (`pipeline.ts`, which raises an
 * alert in the SAME transaction as the quarantine row it is about) must not open a second
 * connection; a call site with no transaction at all (`worker.ts`'s tick/sweep loop, and the
 * lane-canary job's own hook) has no `Tx` to give.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';

export type AlertClass =
  | 'inbound.quarantine_rate_high'
  | 'inbound.authresults_unverified_volume'
  /** RT3-04 (fix round 6A): added additively, per `CLAUDE.md`'s ownership split — trust-safety
   *  may add this one member; every other change to this file/enum is backend-owned. */
  | 'inbound.preauth_volume_high'
  | 'inbound.rate_ceiling_reached'
  // Stage ①.5 (RT3-04, `docs/design/13-orchestrator-decisions.md` Round 11): once the pre-auth
  // ceiling stops DROPPING mail and keeps only counting it (trust-safety's fix, `domain/inbound/
  // rateGate.ts`), a domain hitting the counting threshold has no other signal at all — this
  // class is that signal. COORDINATION SEAM (critic final pass S-3 gap 1,
  // `docs/review/29-critic-final.md`): added here, under this exact name, by the backend engineer
  // in fix round 6B so that whichever engineer's `raiseOperatorAlert*` call lands second is a
  // no-op merge, not a rename. Not yet raised from anywhere — `ALERT_PREAUTH_VOLUME_THRESHOLD`
  // below is the config seam for the caller trust-safety wires into `domain/inbound/pipeline.ts`.
  | 'provider.permanent_error'
  | 'canary.failed'
  | 'jobs.reaper_reclaimed'
  | 'jobs.dead'                     // a job nobody will retry
  | 'broadcast.stalled'             // a mailing with no job, restarted; or waiting on the provider for a day
  | 'automation.failing'            // one automation cannot be moved on; the others go on
  | 'worker.healthz_db_failure'
  // Drive connection tier (architecture §2.5/§3.4).
  | 'integration.drive_unavailable'   // a delivery fell back off a customer's dead/absent Drive
  | 'integration.revoke_failed'       // disconnect's revoke-at-Google retry budget exhausted
  // RT6-04/R15-4 (`docs/review/35-red-team-drive-pass2.md`, `docs/design/13-…md` Round 15): the
  // PLATFORM's own central Drive account — the fallback for every tenant, including every tenant
  // that never connected a Drive at all — had no signal of its own when it failed. Raised from
  // `domain/sharing/engine.ts`'s `rotate`/`grantShare` catches, scoped to the REQUESTING tenant
  // (see `raiseCentralDriveAlert`'s own doc comment for why this cannot be `tenantId: null`).
  | 'integration.central_drive_unavailable'
  // R18-2: `about.get` was refused for scope under `drive.file`, so the quota probe cannot clear a
  // full customer Drive; the operator has the audited manual clearer (runbook §2a). Once per
  // (account, window).
  | 'integration.quota_probe_unavailable'
  // R19-1: one customer account refused >=3 distinct recipients inside 24 h (injected clock). Detail
  // carries `{ count }` only, never an address. Once per (account, window); the account is NOT degraded.
  | 'integration.drive_sharing_refusals'
  // R20-5 (SES): the provider paused sending for the whole account; every broadcast is halted.
  // CRITICAL — it needs a human today. Once per window; the operator-alert EMAIL travels over the
  // very provider that is paused, so `jobs/handlers/sendOperatorAlert.ts` enqueues the webhook
  // leg even when the email leg fails.
  | 'outbound.provider_suspended'
  // R20-6 (SES): one tenant's rolling hard-bounce or complaint rate crossed the breaker.
  | 'outbound.tenant_breaker'
  | 'outbound.other_mail_trouble'
  // R21-2 (AS-02): delivery events naming a provider message id we never issued, at a rate that is
  // not a webhook-races-send blip. Once per window; carries counts only, never an address or an id.
  | 'delivery.unmatched_event'
  // R21-6: the SNS signing-certificate host has been failing; complaints/bounces are being 503'd
  // and SNS's retry budget is finite. Once per window.
  | 'outbound.sns_cert_unavailable'
  // Sign-up forms: one closed itself (few answers, objections, bounces, complaints); an account or the platform met its daily ceiling.
  | 'forms.auto_paused'
  | 'forms.ceiling_reached'
  // Invitations by API: close to the account's daily ceiling; stopped because of how they were received.
  | 'api.invites_near_limit'
  | 'api.invites_paused'
  // FT-2 Phase 1a: an import tripped its halt rule (bounces or objections); the owner is told too.
  | 'import.halted'
  // FT-2: a tenant on a trial committed-import request that needs a human approval.
  | 'import.awaiting_trial_approval'
  // The same wait, met in a broadcast or in adding one address: an owner cannot go on until somebody approves the account.
  | 'account.awaiting_trial_approval'
  // FT-2: fewer than IMPORT_LOW_CONFIRM_FLAG_PCT of an import's invites confirmed after 7 days.
  | 'import.low_confirmation'
  // FT-2: a mail to an imported, unconfirmed person was refused by the enqueueMail interlock. A
  // template other than the invite reached such a person, which is a bug, never traffic.
  | 'import.interlock_refused';

export type AlertSpec = {
  class: AlertClass;
  /** `null` for a platform-wide condition — no single tenant is the subject. */
  tenantId: string | null;
  /** One line. Never a raw subscriber/requester address (`lib/ids.ts`'s own rule for what may
   *  reach a log line applies here too) — a tenant id, a lane name, a job kind, a hashed sender. */
  subject: string;
  detail: Record<string, unknown>;
  /**
   * R16-5 (red-team O-2): overrides the tenant slot of the dedupe key, for a condition that is
   * about a PLATFORM resource but must be raised from inside a tenant transaction (the row stays
   * tenant-scoped; only the key changes), e.g. `account:<storage account id>`. Omitted, the key is
   * per (class, tenant, window) exactly as before.
   */
  dedupeScope?: string;
};

export type RaiseResult = { raised: boolean };

/** `window-alert:<class>:<dedupeScope|tenantId|platform>:<floor(at/windowSeconds)>` — see the module header. */
export function alertWindowKey(
  spec: Pick<AlertSpec, 'class' | 'tenantId' | 'dedupeScope'>, at: Date, windowSeconds: number,
): string {
  const windowIndex = Math.floor(at.getTime() / (windowSeconds * 1000));
  return `window-alert:${spec.class}:${spec.dedupeScope ?? spec.tenantId ?? 'platform'}:${windowIndex}`;
}

/**
 * RT3-09(a) (`docs/review/28-red-team-pass3.md`; `docs/design/13-orchestrator-decisions.md`
 * Round 11): "the attacker chooses the number the operator is paged with." Dedupe on
 * `window-alert:<class>:<tenant>:<window>` correctly gives one alert per window — but the FIRST
 * crossing wins, and its `detail` is a snapshot of that first crossing: 30x more traffic in the
 * same window produced no further signal and no correction, because `queue.enqueue`'s idempotency
 * index makes every later call in the window a plain no-op (by design, for every OTHER alert
 * class — this file's own module header: "one alert per window, never a storm").
 *
 * THE FIX. Two designs were on the table:
 *
 *   (a) `UPDATE jobs SET payload = … WHERE idempotency_key = … AND state = 'queued'` on the
 *       deduped row. Rejected: by the time enough traffic exists to justify a correction, the
 *       FIRST alert's job has very likely already been claimed and sent — this codebase's own job
 *       model deliberately never re-delivers a completed job (`sendOperatorAlert.ts`'s header: "a
 *       webhook receiver being down must retry independently and must never re-send the operator
 *       email" is the closely-related rule for the sibling webhook path). Updating a payload
 *       nobody will re-read produces no operator-VISIBLE signal, which is exactly what RT3-09
 *       asked for ("30 more messages … visible to the operator").
 *   (b) **A SECOND alert row, at an order-of-magnitude escalation** — chosen. A distinct,
 *       independently-deduped idempotency key (`…:x<N>`, same `window-` prefix, so it is claimed
 *       FOREVER by migration 0100's own generalised rule, same as the primary key) is raised once
 *       the running count reaches `ESCALATION_MULTIPLE × threshold` in the SAME window. This
 *       genuinely re-pages the operator with the CURRENT count at the moment of that crossing —
 *       not the stale first-crossing number — and needs no new queue-table semantics: it is the
 *       existing `enqueue`'s own idempotency contract, called a second time with a second key.
 *
 * SCOPE, so a caller need not know about escalation to keep working: `detail.hourlyCount` and
 * `detail.threshold`, read here by CONVENTION (not a schema — `AlertSpec['detail']` stays opaque
 * `Record<string, unknown>` to every other class), are the two field names every count-based
 * alert this codebase raises already uses (`pipeline.ts`'s `inbound.quarantine_rate_high` /
 * `inbound.authresults_unverified_volume` call). A class whose `detail` carries neither field
 * (`canary.failed`, `provider.permanent_error`, …) is simply never escalated — correct, since
 * "10× the threshold" has no meaning for a boolean/one-shot condition.
 */
const ESCALATION_MULTIPLE = 10;

function readWindowCount(detail: Record<string, unknown>): { count: number; threshold: number } | null {
  const count = detail['hourlyCount'];
  const threshold = detail['threshold'];
  if (typeof count !== 'number' || typeof threshold !== 'number' || threshold <= 0) return null;
  return { count, threshold };
}

/** Shared by both entry points below: the primary enqueue, plus the escalation enqueue when the
 *  convention fields say this call just crossed `ESCALATION_MULTIPLE × threshold`. */
async function enqueueAlertAndEscalation(
  doEnqueue: (idempotencyKey: string) => Promise<string | null>,
  spec: AlertSpec, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  const primaryId = await doEnqueue(alertWindowKey(spec, at, windowSeconds));
  let raised = primaryId !== null;

  const windowCount = readWindowCount(spec.detail);
  if (windowCount && windowCount.count >= windowCount.threshold * ESCALATION_MULTIPLE) {
    const escalatedId = await doEnqueue(`${alertWindowKey(spec, at, windowSeconds)}:x${ESCALATION_MULTIPLE}`);
    raised = raised || escalatedId !== null;
  }
  return { raised };
}

/** Raise from inside an existing transaction (e.g. `pipeline.ts`'s quarantine stage). */
export async function raiseOperatorAlert(
  tx: Tx, queue: Queue, spec: AlertSpec, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  return enqueueAlertAndEscalation(
    (idempotencyKey) => queue.enqueue(tx, {
      kind: 'send_operator_alert',
      tenantId: spec.tenantId,
      payload: {
        class: spec.class, tenantId: spec.tenantId, subject: spec.subject,
        detail: spec.detail, at: at.toISOString(),
      },
      idempotencyKey,
    }),
    spec, at, windowSeconds);
}

/** An owner met "waiting for our approval": whoever approves accounts hears about it, once in a window for the account. */
export const raiseApprovalWait = (tx: Tx, queue: Queue, tenantId: string, what: 'broadcast' | 'manual_add' | 'automation', at: Date, windowSeconds: number): Promise<RaiseResult> =>
  raiseOperatorAlert(tx, queue, { class: 'account.awaiting_trial_approval', tenantId,
    subject: `trial tenant ${tenantId} is waiting for approval (scripts/billing.ts approve-trial)`, detail: { what } }, at, windowSeconds);

/** Raise with no transaction in hand (`jobs/worker.ts`'s loop; the lane-canary hook below). */
export async function raiseOperatorAlertStandalone(
  queue: Queue, spec: AlertSpec, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  return enqueueAlertAndEscalation(
    (idempotencyKey) => queue.enqueueStandalone({
      kind: 'send_operator_alert',
      tenantId: spec.tenantId,
      payload: {
        class: spec.class, tenantId: spec.tenantId, subject: spec.subject,
        detail: spec.detail, at: at.toISOString(),
      },
      idempotencyKey,
    }),
    spec, at, windowSeconds);
}

/**
 * THE CANARY HOOK. Built for the parallel engineer's lane-canary job (see the module header) —
 * call this on a canary failure and every other concern (dedupe, the queue, delivery) is handled.
 * `detail` should name the lane and the failure reason (e.g. `{ lane: 'public_link', reason:
 * err.message }`); never include a customer's file name or a recipient address.
 */
export function raiseCanaryFailureAlert(
  queue: Queue, detail: Record<string, unknown>, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  return raiseOperatorAlertStandalone(
    queue, { class: 'canary.failed', tenantId: null, subject: 'the delivery-lane canary failed', detail },
    at, windowSeconds);
}
