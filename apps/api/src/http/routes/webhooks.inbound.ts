/**
 * apps/api/src/http/routes/webhooks.inbound.ts — AC-I3 (architecture §6.1).
 *
 * SYNCHRONOUS, and with NO SIDE EFFECTS until step 5:
 *
 *   1 raw body captured (cap 30 MB) BEFORE any parse            → over-cap: 413, no parse, no job
 *   2 unguessable path segment compared in constant time        → mismatch: 404
 *   3 signature verify HMAC-SHA256(timestamp+token)             → fail: 401, log, anomaly, stop
 *   4 freshness |now-timestamp| <= 300 s                        → fail: 401 (inside verify)
 *   5 replay: INSERT token INTO webhook_nonces (PK => once)     → dup: 200, no action
 *   6 INSERT inbound_messages (dedupe on provider_message_id)
 *   7 enqueue process_inbound — SAME TRANSACTION as 6
 *   8 return 200 fast
 *
 * Zero business logic lives here. Everything past step 7 happens in a job, where it is
 * retry-safe and idempotent, and where a slow provider cannot make Mailgun time us out.
 *
 * NEVER a 500 on attacker-controlled input. A 500 tells an attacker they moved the needle, and a
 * stack trace on a malformed multipart is a free fuzzing oracle. Every failure below is a
 * deliberate 401/404/413 with one log line and one anomaly row.
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServer } from '../server.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { emailFor } from '../../lib/logger.ts';
import { correlationId } from '../../lib/ids.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { InboundMailPort, RawRequest } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { raiseAnomaly } from '../../domain/audit/anomalies.ts';
import { isAutomated } from '../../domain/preferences/parse.ts';
import { claimNonce, insertInboundMessage } from '../../db/repositories/inbound.ts';

export type InboundWebhookDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  inboundMail: InboundMailPort;
  pathSecret: string;
  rawInboundTtlDays: number;
};

/** Constant-time compare for the unguessable path segment. Length mismatch is a mismatch. */
function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerInboundWebhook(app: AppServer, deps: InboundWebhookDeps): void {
  const handler = async (request: FastifyRequest, reply: FastifyReply) => {
    const requestId = correlationId();
    const log = deps.logger.child({ requestId, route: 'webhooks.inbound' });
    const at = deps.clock.now();

    const { secret } = request.params as { secret: string };
    if (!secretMatches(secret ?? '', deps.pathSecret)) {
      // 404, not 401: an attacker probing for the endpoint learns nothing about whether it exists.
      log.warn('webhook.path_secret_mismatch');
      return reply.code(404).send({ error: 'not found' });
    }

    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const raw: RawRequest = {
      headers: request.headers as Record<string, string | string[] | undefined>,
      rawBody,
      contentType: request.headers['content-type'] ?? null,
    };

    // ---- step 3+4: signature and freshness -------------------------------------------------
    const signature = deps.inboundMail.verifySignature(raw, { nowMs: deps.clock.epochMs() });
    if (!signature.ok) {
      await deps.db.withSystem(async (tx) => {
        await audit(tx, {
          tenantId: null, action: 'webhook.rejected', decision: 'denied', actorType: 'system',
          detail: { reason: signature.reason, bytes: rawBody.length },
        });
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'webhook.bad_signature', scopeKey: `reason:${signature.reason}`,
          severity: signature.reason === 'not_configured' ? 'critical' : 'warn',
          detail: { reason: signature.reason },
        }, at);
      });
      log.warn({ reason: signature.reason }, 'webhook.rejected');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    // ---- parse (still no side effects) ------------------------------------------------------
    let message;
    try {
      message = await deps.inboundMail.receive(raw);
    } catch (err) {
      // A body that verified but will not parse is a provider-shape surprise, not an attack —
      // but it is still answered as a 401 with no side effect, and recorded loudly enough to be
      // noticed, because a silently dropped inbound message is invisible to everyone.
      await deps.db.withSystem((tx) => raiseAnomaly(tx, {
        tenantId: null, kind: 'webhook.bad_signature', scopeKey: 'reason:unparseable',
        severity: 'critical', detail: { error: err instanceof Error ? err.message : String(err) },
      }, at));
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'webhook.unparseable');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    if (!message.nonce) {
      log.warn('webhook.no_nonce');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const purgeAfter = new Date(at.getTime() + deps.rawInboundTtlDays * 86_400_000);

    // ---- steps 5-7, atomically -------------------------------------------------------------
    // One transaction: if the insert or the enqueue fails, the nonce is released with it, so a
    // provider retry can still be processed. If it commits, the message is stored AND the job
    // that acts on it exists — there is no window in which one is true and the other is not.
    const result = await deps.db.withSystem(async (tx) => {
      const fresh = await claimNonce(tx, message.nonce!, at);
      if (!fresh) {
        await audit(tx, {
          tenantId: null, action: 'webhook.replayed', decision: 'dropped', actorType: 'system',
          detail: { recipient: message.recipient },
        });
        await raiseAnomaly(tx, {
          tenantId: null, kind: 'webhook.replay', scopeKey: `recipient:${message.recipient}`,
          severity: 'warn', detail: {},
        }, at);
        return { status: 'replay' as const };
      }

      const stored = await insertInboundMessage(tx, message, {
        provider: deps.inboundMail.provider,
        purgeAfter,
        automated: isAutomated(message.headers, message.from, message.subject),
      });

      if (stored.alreadySeen) {
        // Message-level idempotency, separate from the nonce: the provider retried with a fresh
        // signature triple. Acknowledge, do not re-dispatch.
        await audit(tx, {
          tenantId: null, action: 'inbound.received', decision: 'noop', actorType: 'system',
          inboundMessageId: stored.id, detail: { reason: 'duplicate_provider_message_id' },
        });
        return { status: 'duplicate' as const, id: stored.id };
      }

      await audit(tx, {
        tenantId: null, action: 'inbound.received', decision: 'accepted', actorType: 'inbound',
        actorEmail: message.from || null, dmarcResult: message.auth.dmarc, inboundMessageId: stored.id,
        detail: { recipient: message.recipient, authSource: message.auth.source },
      });
      await deps.queue.enqueue(tx, {
        kind: 'process_inbound',
        payload: { inboundMessageId: stored.id },
        idempotencyKey: `process_inbound:${stored.id}`,
      });
      return { status: 'accepted' as const, id: stored.id };
    });

    log.info({ status: result.status, ...(emailFor(message.from) ?? {}) }, 'webhook.received');
    // 200 in every one of these cases, including a replay: the provider must stop retrying, and
    // the correct response to a replay is the ABSENCE of an action, not an error code.
    return reply.code(200).send({ ok: true });
  };

  // Mailgun sends the raw email (`body-mime`) only to a URL that ENDS in `mime`. The bare path stays
  // for a route created before that; the live adapter never returns a `pass` for what it delivers.
  app.post('/hooks/inbound/:secret/mime', handler);
  app.post('/hooks/inbound/:secret', handler);
}
