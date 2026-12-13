/**
 * apps/api/src/http/routes/webhooks.delivery.ts — the Brevo delivery-event webhook (AC-B5).
 *
 * Built to the same shape as `webhooks.inbound.ts`, because the threat model is the same one: an
 * unauthenticated POST from the public internet that, if believed, changes a subscriber's state.
 *
 *   1  unguessable path segment, compared in constant time     → mismatch: 404
 *   2  shared-secret verification via the outbound PORT        → fail: 401, audit, anomaly, stop
 *   3  parse into our closed event vocabulary (unknown → drop) → nothing parseable: 200, no action
 *   4  enqueue one apply job per event, idempotent on the provider's own event id
 *   5  return 200 fast
 *
 * ZERO BUSINESS LOGIC, and zero side effects before step 2 succeeds. The route cannot suppress an
 * address, cannot touch a subscriber, and does not even know which tenant an event belongs to —
 * it has no GRANT that would let it find out. That is the point: an attacker who defeats this
 * route reaches a job queue, not a subscriber list.
 *
 * A 404 rather than a 401 on a bad path, for the same reason as the inbound route: an attacker
 * probing for the endpoint learns nothing about whether it exists.
 *
 * ROUTED BY PROVIDER (R20-4). `/hooks/delivery/:provider/:secret` dispatches to a registry of every
 * CONFIGURED outbound adapter, not only the active one: a Brevo complaint that arrives hours after
 * the switch to SES must still be verified (by Brevo's own check), attributed (the send log is
 * keyed by provider) and applied. Refusing it with a 401 because Brevo is no longer "the" provider
 * would drop a consent event. The registry is built in `composition.ts`; this route has no opinion
 * about which providers exist. `/hooks/delivery/:secret` stays as an alias for `brevo` so the URL
 * already pasted into Brevo's dashboard keeps working. Each adapter verifies with ITS OWN scheme —
 * the trust rule applies at every entrance — and a provider with no registered adapter is the same
 * 404 as a wrong secret.
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServer } from '../server.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { correlationId } from '../../lib/ids.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { OutboundMailPort, RawRequest } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { raiseAnomaly } from '../../domain/audit/anomalies.ts';
import { raiseOperatorAlertStandalone } from '../../domain/alerts/alerts.ts';

export type DeliveryWebhookDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  /** Every configured adapter, keyed by its URL segment (`brevo`, `ses`). */
  providers: Readonly<Record<string, OutboundMailPort>>;
  pathSecret: string;
  /** The operator-alert dedupe window; R21-6's certificate-outage alert is once per window. */
  alertWindowSeconds: number;
};

/** R21-6: consecutive `unavailable` verdicts (a failed certificate fetch) before the operator is paged. */
export const CERT_UNAVAILABLE_ALERT_COUNT = 3;

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerDeliveryWebhook(app: AppServer, deps: DeliveryWebhookDeps): void {
  // R21-6: a failed certificate fetch is a quiet 503, and SNS's retry budget is finite, so a
  // sustained outage silently drops complaints. Count CONSECUTIVE `unavailable` verdicts per
  // provider on the injected clock; a run older than the window starts again. In-process state is
  // enough: the alert is deduped per window by the queue's idempotency key, and each process that
  // sees the outage may raise it (the key makes the second a no-op).
  const unavailableRun = new Map<string, { count: number; firstAtMs: number }>();
  const noteVerification = async (provider: string, unavailable: boolean, at: Date): Promise<void> => {
    if (!unavailable) { unavailableRun.delete(provider); return; }
    const windowMs = deps.alertWindowSeconds * 1000;
    const prior = unavailableRun.get(provider);
    const run = prior && at.getTime() - prior.firstAtMs < windowMs
      ? { count: prior.count + 1, firstAtMs: prior.firstAtMs }
      : { count: 1, firstAtMs: at.getTime() };
    unavailableRun.set(provider, run);
    if (run.count >= CERT_UNAVAILABLE_ALERT_COUNT) {
      await raiseOperatorAlertStandalone(deps.queue, {
        class: 'outbound.sns_cert_unavailable', tenantId: null,
        subject: `${provider}: the SNS signing certificate could not be fetched ${run.count} times in a row; delivery events are being refused with 503`,
        detail: { provider, consecutive: run.count },
      }, at, deps.alertWindowSeconds);
    }
  };
  const handler = (alias: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    const requestId = correlationId();
    const log = deps.logger.child({ requestId, route: 'webhooks.delivery' });
    const at = deps.clock.now();

    const params = request.params as { secret: string; provider?: string };
    if (!secretMatches(params.secret ?? '', deps.pathSecret)) {
      log.warn('delivery_webhook.path_secret_mismatch');
      return reply.code(404).send({ error: 'not found' });
    }
    const key = alias ? 'brevo' : (params.provider ?? '');
    const adapter = Object.hasOwn(deps.providers, key) ? deps.providers[key] : undefined;
    if (!adapter) {
      log.warn({ provider: key.slice(0, 32) }, 'delivery_webhook.unknown_provider');
      return reply.code(404).send({ error: 'not found' });
    }

    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const raw: RawRequest = {
      headers: request.headers as Record<string, string | string[] | undefined>,
      rawBody,
      contentType: request.headers['content-type'] ?? null,
    };

    const signature = await adapter.verifyEventSignature(raw);
    // `mismatch` and `ok` both prove a certificate was obtained; anything else says nothing about it.
    if (signature.ok || signature.reason === 'mismatch') await noteVerification(adapter.provider, false, at);
    if (!signature.ok) {
      // Not the sender's fault (a certificate fetch failed): say so, so the provider retries.
      // Nothing was believed, so there is nothing to audit as an attack.
      if (signature.reason === 'unavailable') {
        log.warn({ provider: adapter.provider }, 'delivery_webhook.verification_unavailable');
        await noteVerification(adapter.provider, true, at);
        return reply.code(503).send({ error: 'try again' });
      }
      await deps.db.withSystem(async (tx) => {
        await audit(tx, {
          tenantId: null, action: 'webhook.rejected', decision: 'denied', actorType: 'system',
          detail: { hook: 'delivery', provider: adapter.provider, reason: signature.reason, bytes: rawBody.length },
        });
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'webhook.bad_signature', scopeKey: `delivery:${adapter.provider}:${signature.reason}`,
          severity: signature.reason === 'not_configured' ? 'critical' : 'warn',
          detail: { hook: 'delivery', provider: adapter.provider, reason: signature.reason },
        }, at);
      });
      log.warn({ provider: adapter.provider, reason: signature.reason }, 'delivery_webhook.rejected');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    // A verified control message (SNS SubscriptionConfirmation) is acted on by the adapter, which
    // owns the host allowlist for the URL it fetches; it carries no delivery events.
    if (adapter.handleControlMessage) {
      try {
        const control = await adapter.handleControlMessage(raw);
        if (control.handled) {
          log.info({ provider: adapter.provider }, 'delivery_webhook.control_message');
          return reply.code(200).send({ ok: true, control: true });
        }
      } catch (err) {
        log.warn({ provider: adapter.provider, err: err instanceof Error ? err.message : String(err) },
          'delivery_webhook.control_failed');
        return reply.code(503).send({ error: 'try again' });
      }
    }

    // The adapter drops events it cannot map rather than guessing at them, so an empty result is
    // a legitimate outcome (a batch of `opened` events, say) and not an error.
    let events;
    try {
      events = adapter.parseEvent(raw);
    } catch (err) {
      await deps.db.withSystem((tx) => raiseAnomaly(tx, {
        tenantId: null, kind: 'webhook.bad_signature', scopeKey: `delivery:${adapter.provider}:unparseable`,
        severity: 'critical', detail: { error: err instanceof Error ? err.message : String(err) },
      }, at));
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'delivery_webhook.unparseable');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    let enqueued = 0;
    await deps.db.withSystem(async (tx) => {
      for (const event of events) {
        // Idempotent on the provider's OWN event id: webhooks retry, and a retried complaint must
        // not become a second complaint. `delivery_events` has the same unique key underneath, so
        // a duplicate that beats the job-level key still cannot apply twice. The provider is part
        // of the key AND of the payload: the send log and `delivery_events` are keyed by it, so an
        // event is always resolved against the provider that sent the message.
        const jobId = await deps.queue.enqueue(tx, {
          kind: 'apply_delivery_event',
          payload: {
            provider: adapter.provider,
            event: {
              providerEventId: event.providerEventId,
              type: event.type,
              email: event.email,
              occurredAt: event.occurredAt.toISOString(),
              providerMessageId: event.providerMessageId,
              reason: event.reason,
            },
          },
          idempotencyKey: `delivery_event:${adapter.provider}:${event.providerEventId}`,
        });
        if (jobId) enqueued++;
      }
    });

    log.info({ provider: adapter.provider, received: events.length, enqueued }, 'delivery_webhook.received');
    return reply.code(200).send({ ok: true, received: events.length });
  };

  app.post('/hooks/delivery/:secret', handler(true));
  app.post('/hooks/delivery/:provider/:secret', handler(false));
}
