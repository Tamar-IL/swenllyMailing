/**
 * apps/api/src/jobs/handlers/sendOperatorAlert.ts — S-3's send step.
 *
 * Deliberately mirrors `sendDashboardMailHandler`: platform-to-human mail, sent on the system
 * pool with no `withTenant()` to open (an alert can be platform-wide — `tenantId` is nullable).
 * Two differences from that file, both load-bearing:
 *
 *   1. THE AUDIT ROW IS UNCONDITIONAL. Even with both `OPERATOR_ALERT_EMAIL` and
 *      `OPERATOR_ALERT_WEBHOOK_URL` unset, this handler still writes `alert.raised` — "when
 *      unset, alerts are only audit rows" (S-3). Detection never depends on delivery.
 *   2. A configured webhook is enqueued as its OWN job (`post_operator_webhook`), never called
 *      inline from here: a webhook receiver being down must retry independently and must never
 *      re-send the operator email (`domain/alerts/alerts.ts`'s module header).
 *
 * Plain text, wrapped at 72 columns — the same `wrap72` the recipient-facing templates use
 * (`domain/mail/templates.ts`) — and a machine `Reply-To` (`alerts@<platform domain>`, never the
 * owner's or a subscriber's address): this mail is platform-to-operator, nobody is meant to reply
 * to it by hand, and a human reply landing in an unmonitored mailbox is a worse outcome than no
 * Reply-To convention at all.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord, Queue } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { OutboundMailPort } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { wrap72 } from '../../domain/mail/templates.ts';
import type { AlertClass } from '../../domain/alerts/alerts.ts';

export type SendOperatorAlertPayload = {
  class: AlertClass;
  tenantId: string | null;
  subject: string;
  detail: Record<string, unknown>;
  at: string;
};

/** Pure rendering, exported so a test can assert the shape without a provider. */
export function renderOperatorAlert(
  payload: Pick<SendOperatorAlertPayload, 'class' | 'tenantId' | 'subject' | 'detail'>,
): { subject: string; textBody: string } {
  const detailLines = Object.entries(payload.detail)
    .flatMap(([k, v]) => wrap72(`  ${k}: ${JSON.stringify(v)}`));
  const lines = [
    `class: ${payload.class}`,
    `tenant: ${payload.tenantId ?? '(platform-wide)'}`,
    '',
    ...wrap72(payload.subject),
    ...(detailLines.length > 0 ? ['', 'detail:', ...detailLines] : []),
  ];
  return { subject: `[Swenlly alert] ${payload.class}`, textBody: lines.join('\n') };
}

export function sendOperatorAlertHandler(deps: {
  db: Db;
  queue: Queue;
  outboundMail: OutboundMailPort;
  platformMailDomain: string;
  operatorEmail: string | null;
  webhookConfigured: boolean;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendOperatorAlertPayload;
    if (!payload?.class || !payload.subject) {
      throw new Error('send_operator_alert: payload must carry class and subject');
    }

    const rendered = renderOperatorAlert(payload);

    // Unconditional: this is the "audit rows only" guarantee when nothing is configured to send.
    await deps.db.withSystem((tx) => audit(tx, {
      tenantId: payload.tenantId, action: 'alert.raised', decision: 'accepted', actorType: 'system',
      detail: { class: payload.class, subject: payload.subject, ...payload.detail },
    }));

    // The email leg runs over the active outbound provider, which is exactly what a provider-wide
    // pause (R20-5) has disabled: an email failure must not stop the webhook leg from being
    // enqueued. The failure is re-thrown AFTER the webhook is queued, so the job still retries the
    // email; the webhook's own idempotency key makes that retry a no-op for the webhook.
    let emailError: unknown = null;
    if (deps.operatorEmail) {
      try {
        await deps.outboundMail.send({
          to: deps.operatorEmail,
          fromName: 'Swenlly Alerts',
          fromAddress: `no-reply@${deps.platformMailDomain}`,
          replyTo: `alerts@${deps.platformMailDomain}`,
          subject: rendered.subject,
          textBody: rendered.textBody,
          tag: `alert:${payload.class}`,
          meter: { tenantId: null, mailing: false },
        });
      } catch (err) { emailError = err; }
    }

    if (deps.webhookConfigured) {
      await deps.queue.enqueueStandalone({
        kind: 'post_operator_webhook',
        tenantId: payload.tenantId,
        payload: {
          class: payload.class, tenantId: payload.tenantId, subject: payload.subject,
          detail: payload.detail, at: payload.at,
        },
        // Ties the webhook attempt to the alert job that raised it — the ENCLOSING alert is
        // already deduped per (class, tenant, window) by `send_operator_alert`'s own idempotency
        // key, so this one only needs to be unique per alert job, not independently windowed.
        idempotencyKey: `operator-webhook:${job.id}`,
        maxAttempts: 8,
      });
    }
    if (emailError !== null) throw emailError;
  };
}
