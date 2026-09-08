/**
 * apps/api/src/jobs/handlers/applyDeliveryEvent.ts — AC-B5, the async half of the delivery
 * webhook (architecture §2: "signature/token verify → normalize → enqueue delivery-event apply").
 *
 * The route does the verification and nothing else. Everything with a side effect happens here,
 * in a job, where it is retry-safe and where a slow database cannot make the provider time us out
 * and re-deliver. Attribution (`resolveAttribution`) runs on the SYSTEM pool because the tenant is
 * not known yet; the application runs inside `withTenant`, which is the first moment it is.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { emailFor } from '../../lib/logger.ts';
import { audit } from '../../domain/audit/log.ts';
import { raiseAnomaly } from '../../domain/audit/anomalies.ts';
import { applyDeliveryEvent, resolveAttribution } from '../../domain/deliveryevents/events.ts';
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

export function applyDeliveryEventHandler(deps: {
  db: Db; clock: Clock; logger: Logger; bounceSuppressionDays: number;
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
            provider: payload.provider, type: event.type, reason: resolution.kind,
            ...(resolution.kind === 'ambiguous' ? { tenantCount: resolution.tenantCount } : {}),
          },
        });
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'delivery.unattributable',
          scopeKey: `reason:${resolution.kind}:${event.type}`,
          severity: event.type === 'complaint' || event.type === 'hard_bounce' ? 'warn' : 'info',
          detail: { provider: payload.provider, type: event.type },
        }, at);
      });
      log.warn({ type: event.type, reason: resolution.kind }, 'delivery.unmatched');
      return;
    }

    const outcome = await deps.db.withTenant(resolution.attribution.tenantId, (tx) =>
      applyDeliveryEvent(tx, {
        provider: payload.provider,
        event,
        attribution: resolution.attribution,
        at,
        bounceSuppressionDays: deps.bounceSuppressionDays,
      }));

    log.info({
      tenantId: resolution.attribution.tenantId, type: event.type, outcome: outcome.kind,
    }, 'delivery.applied');
  };
}
