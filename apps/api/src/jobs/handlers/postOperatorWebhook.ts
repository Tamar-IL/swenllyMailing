/**
 * apps/api/src/jobs/handlers/postOperatorWebhook.ts — S-3's optional webhook sink.
 *
 * Thin by design: one JSON POST, HMAC-signed so the receiver can verify Swenlly sent it, retried
 * through the ordinary job-queue backoff on any failure (a network error or a non-2xx status) —
 * exactly like every other outbound call in this system, never fired inline from the code that
 * raised the alert (see `domain/alerts/alerts.ts`'s module header for why that split matters).
 *
 * The signing secret is a CONFIG value threaded in by closure, never read from the job's own
 * `payload` — the same reasoning `sendDashboardMailHandler` applies to a reset code: a `jobs` row
 * is durable, and nothing this handler must not outlive belongs in it.
 */
import { createHmac } from 'node:crypto';
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Clock } from '../../lib/clock.ts';
import { TransientError } from '../../lib/errors.ts';
import { correlationId } from '../../lib/ids.ts';
import type { AlertClass } from '../../domain/alerts/alerts.ts';

export type PostOperatorWebhookPayload = {
  class: AlertClass;
  tenantId: string | null;
  subject: string;
  detail: Record<string, unknown>;
  at: string;
};

/**
 * RT3-09(c) (`docs/review/28-red-team-pass3.md`): the PREVIOUS signature was `HMAC(secret,
 * body)` — no signed timestamp, no nonce — so a captured POST verified forever. The platform's
 * OWN inbound webhook contract (§6.1) binds timestamp + token + body and documents a skew
 * tolerance (`docs/32-api.md`'s "Operator alert webhook" section); this outbound alert webhook
 * now signs the SAME triple, over `${timestamp}.${nonce}.${body}`, with both sent as headers so
 * a receiver can reject a stale request outright and, if it chooses to track nonces, reject an
 * exact replay too — the same defense this codebase already requires of every webhook SENDER
 * that talks to it, applied to the one webhook this platform itself sends.
 */
export function signWebhookBody(body: string, secret: string, timestamp: string, nonce: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${nonce}.${body}`, 'utf8').digest('hex')}`;
}

export function postOperatorWebhookHandler(deps: {
  webhookUrl: string;
  webhookSecret: string;
  /** One clock (CLAUDE.md §3): the signed timestamp comes from the injected clock, never a
   *  second `Date.now()` — the same discipline every retention sweep in this codebase follows. */
  clock: Clock;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as PostOperatorWebhookPayload;
    const body = JSON.stringify({
      class: payload.class, tenantId: payload.tenantId, subject: payload.subject,
      detail: payload.detail, occurredAt: payload.at,
    });
    const timestamp = String(Math.floor(deps.clock.epochMs() / 1000));
    // Not secret, only needs to be unique per POST — the same contract `lib/ids.ts#correlationId`
    // already states for itself.
    const nonce = correlationId();
    const signature = signWebhookBody(body, deps.webhookSecret, timestamp, nonce);

    let res: Response;
    try {
      res = await fetch(deps.webhookUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-swenlly-signature': signature,
          'x-swenlly-timestamp': timestamp,
          'x-swenlly-nonce': nonce,
        },
        body,
      });
    } catch (err) {
      // A network failure is transient by definition here — there is no "permanent" reading of
      // "could not connect" the way there is for, say, a 4xx from a real API.
      throw new TransientError('operator_webhook', err instanceof Error ? err.message : String(err));
    }
    if (!res.ok) {
      throw new TransientError('operator_webhook', `webhook receiver returned HTTP ${res.status}`);
    }
  };
}
