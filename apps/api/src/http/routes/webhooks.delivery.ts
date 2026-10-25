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

export type DeliveryWebhookDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  outboundMail: OutboundMailPort;
  pathSecret: string;
};

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerDeliveryWebhook(app: AppServer, deps: DeliveryWebhookDeps): void {
  app.post('/hooks/delivery/:secret', async (request: FastifyRequest, reply: FastifyReply) => {
    const requestId = correlationId();
    const log = deps.logger.child({ requestId, route: 'webhooks.delivery' });
    const at = deps.clock.now();

    const { secret } = request.params as { secret: string };
    if (!secretMatches(secret ?? '', deps.pathSecret)) {
      log.warn('delivery_webhook.path_secret_mismatch');
      return reply.code(404).send({ error: 'not found' });
    }

    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const raw: RawRequest = {
      headers: request.headers as Record<string, string | string[] | undefined>,
      rawBody,
      contentType: request.headers['content-type'] ?? null,
    };

    const signature = deps.outboundMail.verifyEventSignature(raw);
    if (!signature.ok) {
      await deps.db.withSystem(async (tx) => {
        await audit(tx, {
          tenantId: null, action: 'webhook.rejected', decision: 'denied', actorType: 'system',
          detail: { hook: 'delivery', reason: signature.reason, bytes: rawBody.length },
        });
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'webhook.bad_signature', scopeKey: `delivery:${signature.reason}`,
          severity: signature.reason === 'not_configured' ? 'critical' : 'warn',
          detail: { hook: 'delivery', reason: signature.reason },
        }, at);
      });
      log.warn({ reason: signature.reason }, 'delivery_webhook.rejected');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    // The adapter drops events it cannot map rather than guessing at them, so an empty result is
    // a legitimate outcome (a batch of `opened` events, say) and not an error.
    let events;
    try {
      events = deps.outboundMail.parseEvent(raw);
    } catch (err) {
      await deps.db.withSystem((tx) => raiseAnomaly(tx, {
        tenantId: null, kind: 'webhook.bad_signature', scopeKey: 'delivery:unparseable',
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
        // a duplicate that beats the job-level key still cannot apply twice.
        const jobId = await deps.queue.enqueue(tx, {
          kind: 'apply_delivery_event',
          payload: {
            provider: deps.outboundMail.provider,
            event: {
              providerEventId: event.providerEventId,
              type: event.type,
              email: event.email,
              occurredAt: event.occurredAt.toISOString(),
              providerMessageId: event.providerMessageId,
              reason: event.reason,
            },
          },
          idempotencyKey: `delivery_event:${deps.outboundMail.provider}:${event.providerEventId}`,
        });
        if (jobId) enqueued++;
      }
    });

    log.info({ received: events.length, enqueued }, 'delivery_webhook.received');
    return reply.code(200).send({ ok: true, received: events.length });
  });
}
