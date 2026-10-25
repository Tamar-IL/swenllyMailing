/**
 * apps/api/src/jobs/handlers/sendMail.ts — render and hand one message to the ESP.
 *
 * The handler re-renders from the template id and the recorded instant rather than carrying
 * rendered text through the queue, so `jobs` never becomes a second, unretained copy of a
 * message body (the same rule the logger obeys).
 *
 * A provider failure is re-thrown so the worker can apply the provider's own `retryAfter` or an
 * exponential backoff. `mail.failed` is audited on the way out, so a message that never reached
 * anybody is visible in the trail rather than only in a log line.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { BlobStorePort, OutboundMailPort } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { buildOutbound, type SendMailPayload } from '../../domain/mail/send.ts';
import { assertTemplateRules } from '../../domain/mail/templates.ts';

export function sendMailHandler(deps: {
  db: Db; clock: Clock; outboundMail: OutboundMailPort; platformMailDomain: string;
  /**
   * The attachment lane (AC-F4) resolves its blob key here, at send time. Optional so a
   * deployment without a blob store still boots; a payload that asks for an attachment then
   * fails loudly rather than sending a message with the attachment silently missing.
   */
  blobStore?: BlobStorePort;
  /** Refuse to send a message that breaks the §4.0 rules. Off only if a template must ship broken. */
  enforceTemplateRules?: boolean;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendMailPayload;
    if (!payload?.templateId || !payload.to || !payload.tenantId) {
      throw new Error('send_mail: payload must carry templateId, to and tenantId');
    }

    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, payload.tenantId));
    if (!tenant) throw new Error(`send_mail: tenant ${payload.tenantId} no longer exists`);

    const message = buildOutbound(tenant, deps.platformMailDomain, payload, deps.clock);

    if (payload.attachment) {
      if (!deps.blobStore) {
        throw new Error('send_mail: this payload carries an attachment but no blob store is composed');
      }
      // Fetched here rather than carried through `jobs`: the queue holds a key, not a document.
      const content = await deps.blobStore.get({ key: payload.attachment.blobKey });
      message.attachments = [{
        filename: payload.attachment.filename,
        contentType: payload.attachment.contentType,
        content,
      }];
    }

    if (deps.enforceTemplateRules !== false) {
      const problems = assertTemplateRules({ subject: message.subject, textBody: message.textBody });
      if (problems.length > 0) {
        throw new Error(`send_mail: ${payload.templateId} violates the UX §4.0 rules: ${problems.join('; ')}`);
      }
    }

    try {
      const { providerMessageId } = await deps.outboundMail.send(message);
      await deps.db.withSystem(async (tx) => {
        // Phase 4: system mail lands in the SEND LOG too, and not for symmetry. A hard bounce or
        // a complaint on a confirmation mail arrives at the delivery webhook carrying nothing but
        // an address and a provider message id; without a row here it is unattributable, and the
        // dead mailbox keeps being mailed. AC-B5's "suppresses the address from future sends"
        // means all sends, not only the marketing ones.
        await tx.query(
          `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class,
              template_id, subscriber_id, email, sent_at)
           VALUES ($1,$2,$3,'system',$4,$5,$6::citext,$7)
           ON CONFLICT (provider, provider_message_id) DO NOTHING`,
          [tenant.id, deps.outboundMail.provider, providerMessageId, payload.templateId,
           payload.auditSubscriberId ?? null, payload.to, deps.clock.now()]);
        await audit(tx, {
          tenantId: tenant.id, action: 'mail.sent', decision: 'accepted', actorType: 'system',
          actorEmail: payload.to, subscriberId: payload.auditSubscriberId ?? null,
          // QA-02 (`docs/review/24-qa.md` §2): the L3 "verbatim echo" (`GET
          // /api/activity/messages/:id`) re-renders this exact message from its template id, and
          // used to hardcode `replyTo: { kind: 'bare' }` regardless of what was actually sent.
          // Persisting the REAL `MachineReplyTo` slot here — the same value `buildOutbound` above
          // was given — lets the echo reconstruct the true Reply-To instead of assuming one.
          detail: { template: payload.templateId, providerMessageId, replyTo: payload.replyTo },
        });
      });
    } catch (err) {
      await deps.db.withSystem((tx) => audit(tx, {
        tenantId: tenant.id, action: 'mail.failed', decision: 'denied', actorType: 'system',
        actorEmail: payload.to, subscriberId: payload.auditSubscriberId ?? null,
        detail: { template: payload.templateId, error: err instanceof Error ? err.message : String(err) },
      }));
      throw err;
    }
  };
}
