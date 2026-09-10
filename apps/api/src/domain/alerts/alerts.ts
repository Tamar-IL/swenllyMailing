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
  | 'provider.permanent_error'
  | 'canary.failed'
  | 'jobs.reaper_reclaimed'
  | 'worker.healthz_db_failure';

export type AlertSpec = {
  class: AlertClass;
  /** `null` for a platform-wide condition — no single tenant is the subject. */
  tenantId: string | null;
  /** One line. Never a raw subscriber/requester address (`lib/ids.ts`'s own rule for what may
   *  reach a log line applies here too) — a tenant id, a lane name, a job kind, a hashed sender. */
  subject: string;
  detail: Record<string, unknown>;
};

export type RaiseResult = { raised: boolean };

/** `window-alert:<class>:<tenantId|platform>:<floor(at/windowSeconds)>` — see the module header. */
export function alertWindowKey(
  spec: Pick<AlertSpec, 'class' | 'tenantId'>, at: Date, windowSeconds: number,
): string {
  const windowIndex = Math.floor(at.getTime() / (windowSeconds * 1000));
  return `window-alert:${spec.class}:${spec.tenantId ?? 'platform'}:${windowIndex}`;
}

/** Raise from inside an existing transaction (e.g. `pipeline.ts`'s quarantine stage). */
export async function raiseOperatorAlert(
  tx: Tx, queue: Queue, spec: AlertSpec, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  const id = await queue.enqueue(tx, {
    kind: 'send_operator_alert',
    tenantId: spec.tenantId,
    payload: {
      class: spec.class, tenantId: spec.tenantId, subject: spec.subject,
      detail: spec.detail, at: at.toISOString(),
    },
    idempotencyKey: alertWindowKey(spec, at, windowSeconds),
  });
  return { raised: id !== null };
}

/** Raise with no transaction in hand (`jobs/worker.ts`'s loop; the lane-canary hook below). */
export async function raiseOperatorAlertStandalone(
  queue: Queue, spec: AlertSpec, at: Date, windowSeconds: number,
): Promise<RaiseResult> {
  const id = await queue.enqueueStandalone({
    kind: 'send_operator_alert',
    tenantId: spec.tenantId,
    payload: {
      class: spec.class, tenantId: spec.tenantId, subject: spec.subject,
      detail: spec.detail, at: at.toISOString(),
    },
    idempotencyKey: alertWindowKey(spec, at, windowSeconds),
  });
  return { raised: id !== null };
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
