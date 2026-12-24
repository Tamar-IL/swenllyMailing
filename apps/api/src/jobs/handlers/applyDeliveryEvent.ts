/**
 * apps/api/src/jobs/handlers/applyDeliveryEvent.ts — AC-B5, the async half of the delivery
 * webhook (architecture §2: "signature/token verify → normalize → enqueue delivery-event apply").
 *
 * The route does the verification and nothing else. Everything with a side effect happens here,
 * in a job, where it is retry-safe and where a slow database cannot make the provider time us out
 * and re-deliver. Attribution (`resolveAttribution`) runs on the SYSTEM pool because the tenant is
 * not known yet; the application runs inside `withTenant`, which is the first moment it is.
 */
import { measureTenant } from '../../domain/broadcast/outboundGate.ts';
import { noticeTrouble, TROUBLE } from '../../domain/mail/ownerNotices.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../queue.ts';
import { raiseOperatorAlert } from '../../domain/alerts/alerts.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { emailFor } from '../../lib/logger.ts';
import { audit } from '../../domain/audit/log.ts';
import { raiseAnomaly } from '../../domain/audit/anomalies.ts';
import { applyDeliveryEvent, resolveAttribution } from '../../domain/deliveryevents/events.ts';
import type { BreakerThresholds } from '../../domain/import/breaker.ts';
import type { DeliveryEvent, DeliveryEventType } from '../../ports/types.ts';

export type ApplyDeliveryEventPayload = {
  provider: string;
  event: {
    providerEventId: string;
    type: DeliveryEventType;
    email: string;
    occurredAt: string;
    providerMessageId: string | null;
    reason: string | null;
  };
};

/**
 * R21-2: unknown-message-id events in one alert window before the operator is paged. A genuine SES
 * event always names an id we issued; the only benign source is a webhook racing `recordSend`, so a
 * handful per window is noise and more is a forgery attempt or a broken send log.
 */
export const UNKNOWN_ID_ALERT_THRESHOLD = 5;

export function applyDeliveryEventHandler(deps: {
  db: Db; clock: Clock; logger: Logger; bounceSuppressionDays: number;
  queue: Queue; alertWindowSeconds: number;
  /** FT-2 R2: the breaker thresholds, so an `import_invite` bounce/complaint can halt its batch. */
  breaker: BreakerThresholds;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as ApplyDeliveryEventPayload;
    if (!payload?.event?.providerEventId || !payload.provider) {
      throw new Error('apply_delivery_event: payload must carry a provider and a normalized event');
    }
    const at = deps.clock.now();
    const event: DeliveryEvent = {
      providerEventId: payload.event.providerEventId,
      type: payload.event.type,
      email: payload.event.email,
      occurredAt: new Date(payload.event.occurredAt),
      providerMessageId: payload.event.providerMessageId,
      reason: payload.event.reason,
    };
    const log = deps.logger.child({ jobKind: 'apply_delivery_event', ...(emailFor(event.email) ?? {}) });

    const resolution = await deps.db.withSystem((tx) => resolveAttribution(tx, payload.provider, event));

    if (resolution.kind !== 'resolved') {
      // We will not guess at a tenant. An unattributable event changes nothing and becomes a
      // dashboard anomaly, because a bounce or complaint we could not act on is an operational
      // fact somebody has to be able to see — the alternative is a silently shrinking list or a
      // silently growing complaint rate.
      await deps.db.withSystem(async (tx) => {
        await audit(tx, {
          tenantId: null, action: 'delivery.unmatched', decision: 'dropped', actorType: 'system',
          detail: {
            provider: payload.provider, type: event.type,
            reason: resolution.kind === 'unmatched' && resolution.reason ? resolution.reason : resolution.kind,
            ...(resolution.kind === 'ambiguous' ? { tenantCount: resolution.tenantCount } : {}),
          },
        });
        const reason = resolution.kind === 'unmatched' && resolution.reason ? resolution.reason : resolution.kind;
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'delivery.unattributable',
          scopeKey: `reason:${reason}:${event.type}`,
          severity: event.type === 'complaint' || event.type === 'hard_bounce' ? 'warn' : 'info',
          detail: { provider: payload.provider, type: event.type },
        }, at);
        if (resolution.kind === 'unmatched' && resolution.reason === 'unknown_message_id') {
          // The count includes the row just written; the window is the alert window, on the
          // injected clock (`at`), the same one `audit` stamped the rows with.
          const since = new Date(at.getTime() - deps.alertWindowSeconds * 1000);
          const n = await tx.query<{ n: string }>(
            `SELECT count(*)::text AS n FROM audit_log
              WHERE action = 'delivery.unmatched' AND detail->>'reason' = 'unknown_message_id'
                AND occurred_at >= $1::timestamptz`, [since]);
          const hourlyCount = Number(n.rows[0]?.n ?? '0');
          if (hourlyCount >= UNKNOWN_ID_ALERT_THRESHOLD) {
            await raiseOperatorAlert(tx, deps.queue, {
              class: 'delivery.unmatched_event', tenantId: null,
              subject: `${payload.provider} delivery events naming unknown message ids: ${hourlyCount} in the window`,
              detail: { provider: payload.provider, hourlyCount, threshold: UNKNOWN_ID_ALERT_THRESHOLD },
            }, at, deps.alertWindowSeconds);
          }
        }
      });
      log.warn({ type: event.type, reason: resolution.kind === 'unmatched' ? (resolution.reason ?? 'unmatched') : resolution.kind }, 'delivery.unmatched');
      return;
    }

    const outcome = await deps.db.withTenant(resolution.attribution.tenantId, (tx) =>
      applyDeliveryEvent(tx, {
        provider: payload.provider,
        event,
        attribution: resolution.attribution,
        at,
        bounceSuppressionDays: deps.bounceSuppressionDays,
        imports: { queue: deps.queue, thresholds: deps.breaker, alertWindowSeconds: deps.alertWindowSeconds },
      }));

    // The owner hears about a bad run of bounces or complaints while it can still be mended, before the breaker stops them.
    if (outcome.kind === 'applied' && (event.type === 'hard_bounce' || event.type === 'complaint')) {
      const tenantId = resolution.attribution.tenantId;
      await deps.db.withTenant(tenantId, async (tx) => {
        const tenant = await findTenantById(tx, tenantId);
        if (!tenant || tenant.outboundPausedAt !== null) return;
        const m = await measureTenant(tx, tenantId, at, tenant.outboundResumedAt);
        await noticeTrouble(tx, deps.queue, tenant, m, at);
        // Mail that is not a mailing is measured apart and stops nothing below the sample, so the operator hears of it.
        const other = m.other!;
        if (other.hardBounces >= TROUBLE.minBounces) {
          await raiseOperatorAlert(tx, deps.queue, {
            class: 'outbound.other_mail_trouble', tenantId,
            subject: `bounces on confirmations and invitations of tenant ${tenant.slug}`,
            detail: { slug: tenant.slug, sends: other.sends, hardBounces: other.hardBounces },
          }, at, deps.alertWindowSeconds);
        }
      });
    }

    log.info({
      tenantId: resolution.attribution.tenantId, type: event.type, outcome: outcome.kind,
    }, 'delivery.applied');
  };
}
