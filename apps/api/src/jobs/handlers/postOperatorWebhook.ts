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
import { TransientError } from '../../lib/errors.ts';
import type { AlertClass } from '../../domain/alerts/alerts.ts';

export type PostOperatorWebhookPayload = {
  class: AlertClass;
  tenantId: string | null;
  subject: string;
  detail: Record<string, unknown>;
  at: string;
};

/** `sha256=<hex hmac>` — exported so a test (or a receiver's own docs) can compute it independently. */
export function signWebhookBody(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

export function postOperatorWebhookHandler(deps: {
  webhookUrl: string;
  webhookSecret: string;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as PostOperatorWebhookPayload;
    const body = JSON.stringify({
      class: payload.class, tenantId: payload.tenantId, subject: payload.subject,
      detail: payload.detail, occurredAt: payload.at,
    });
    const signature = signWebhookBody(body, deps.webhookSecret);

    let res: Response;
    try {
      res = await fetch(deps.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-swenlly-signature': signature },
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
