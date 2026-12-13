/**
 * apps/api/src/domain/mail/send.ts — outbound as a job, never as a side effect of a request.
 *
 * Every message this system sends is enqueued inside the transaction that decided to send it
 * (the outbox pattern, architecture §1). That is what makes "subscriber activated but welcome
 * never queued" unrepresentable: either both commit or neither does.
 *
 * The payload carries the template id, its parameters and the INSTANT the triggering event
 * happened — not the rendered text. Two reasons: a retry must render the same date the recipient
 * would have seen originally, and the `jobs` table must not become an unretained second copy of
 * the message body.
 *
 * DELIVERY SEMANTICS, stated honestly: at-least-once. If the provider accepts a message and the
 * process dies before the job is marked done, the retry sends it again. For a confirmation or a
 * welcome that is a duplicate mail, not a wrong state — every state transition behind it is
 * idempotent. Exactly-once would need a provider-side idempotency key, which neither Brevo's
 * documented API nor this phase provides.
 */
import type { Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../../jobs/queue.ts';
import { renderTemplate, type TemplateId, type TemplateParams } from './templates.ts';
import type { DigestContent } from '../digest/compose.ts';
import { systemSender, type MachineReplyTo } from '../tenant/senderIdentity.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { OutboundMessage } from '../../ports/types.ts';

export type SendMailPayload = {
  templateId: TemplateId;
  to: string;
  tenantId: string;
  replyTo: MachineReplyTo;
  at: string;
  params: {
    ownerWelcomeText?: string | null;
    pendingTtlDays?: number;
    fileName?: string;
    fileSize?: string;
    recipientEmail?: string;
    /** UX §5.2 — set only for a private-share delivery that actually landed on the customer's
     *  own connected Drive; unset for the central account (default) and the degraded-fallback case. */
    ownerDriveEmail?: string;
    reason?: string;
    remedy?: string;
    /** D9 — see `templates.ts`'s `TemplateParams.digest` and `jobs/handlers/digest.ts`'s header
     *  for why this is the one payload that carries already-rendered content, not raw facts. */
    digest?: DigestContent;
  };
  /**
   * The attachment lane (AC-F4). A BLOB KEY, never the bytes: the same rule that keeps rendered
   * text out of `jobs` keeps the file out of it too, so the queue never becomes a second,
   * unretained copy of a customer's document. `sendMailHandler` resolves it at send time.
   */
  attachment?: {
    blobKey: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  } | null;
  /**
   * Carried onto the `mail.sent` / `mail.failed` audit row so the dashboard timeline can join a
   * delivery back to the person it was about. The DECISION to send is audited by the domain, in
   * the same transaction as the enqueue — never here — so "send exactly one clarification"
   * cannot be defeated by two replies arriving before the first job runs.
   */
  auditSubscriberId?: string | null;
};

export async function enqueueMail(
  tx: Tx, queue: Queue, payload: SendMailPayload, opts: { idempotencyKey?: string | null } = {},
): Promise<string | null> {
  return queue.enqueue(tx, {
    kind: 'send_mail',
    tenantId: payload.tenantId,
    payload: payload as unknown as Record<string, unknown>,
    idempotencyKey: opts.idempotencyKey ?? null,
  });
}

/** Build the wire message. Pure, so the template rules can be asserted without a provider. */
export function buildOutbound(
  tenant: TenantRow, platformDomain: string, payload: SendMailPayload, clock: Clock,
): OutboundMessage {
  const at = Number.isNaN(Date.parse(payload.at)) ? clock.now() : new Date(payload.at);
  const params: TemplateParams = {
    ownerName: tenant.displayName,
    ownerContact: tenant.ownerEmail,
    ownerWelcomeText: payload.params.ownerWelcomeText ?? null,
    at,
    ...(payload.params.pendingTtlDays !== undefined ? { pendingTtlDays: payload.params.pendingTtlDays } : {}),
    ...(payload.params.fileName !== undefined ? { fileName: payload.params.fileName } : {}),
    ...(payload.params.fileSize !== undefined ? { fileSize: payload.params.fileSize } : {}),
    ...(payload.params.recipientEmail !== undefined ? { recipientEmail: payload.params.recipientEmail } : {}),
    ...(payload.params.ownerDriveEmail !== undefined ? { ownerDriveEmail: payload.params.ownerDriveEmail } : {}),
    ...(payload.params.reason !== undefined ? { reason: payload.params.reason } : {}),
    ...(payload.params.remedy !== undefined ? { remedy: payload.params.remedy } : {}),
    ...(payload.params.digest !== undefined ? { digest: payload.params.digest } : {}),
  };
  const rendered = renderTemplate(payload.templateId, params);
  const identity = systemSender(tenant, platformDomain, payload.replyTo);

  return {
    to: payload.to,
    fromName: identity.fromName,
    fromAddress: identity.fromAddress,
    replyTo: identity.replyTo,
    subject: rendered.subject,
    textBody: rendered.textBody,
    tag: `${payload.templateId}:${tenant.slug}`,
  };
}
