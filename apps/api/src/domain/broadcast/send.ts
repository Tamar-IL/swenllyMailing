/**
 * apps/api/src/domain/broadcast/send.ts — building and recording ONE broadcast message.
 *
 * The orchestration (claim → send → record, paced by the F6 window) lives in
 * `jobs/handlers/sendBroadcast.ts`, because that is where the provider port belongs. What lives
 * here is everything that can be reasoned about without a network: what the recipient actually
 * receives, and what we write down about it.
 *
 * THE SEND LOG. Every accepted message writes an `outbound_sends` row in the SAME transaction
 * that marks the recipient sent. PRD §5 Flow B step 3 asks for it by name ("per-tenant send log
 * written"), and AC-S4 is worded against it: "provable from the SEND LOG against the consent
 * log". So the row carries the consent record id that permitted the send — the evidence is
 * recorded with the act, not reconstructed afterwards from what happens to still be true.
 *
 * SENDER IDENTITY is architecture §11's broadcast row, unchanged: `From` = the owner's name at
 * `broadcast@<platform domain>` (or the tenant's own verified domain — A12's seam, read, never
 * provisioned), and `Reply-To` = the owner's own mailbox, which is the locked decision. The
 * unsubscribe path a recipient can actually use is the `+unsub-<token>@` address in the footer
 * (F1), never this header.
 */
import type { Tx } from '../../db/pool.ts';
import type { OutboundAttachment, OutboundInlinePicture, OutboundMessage } from '../../ports/types.ts';
import { picturesOf } from '../design/model.ts';
import type { MessagePicture } from '../pictures/service.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { broadcastSender } from '../tenant/senderIdentity.ts';
import { audit } from '../audit/log.ts';
import { broadcastSettings } from '../tenant/settings.ts';
import { readConfig } from '../preferences/config.ts';
import { renderBroadcastBody, renderFooter, unsubscribeHeaders } from './footer.ts';
import type { BroadcastRow, ComposeConfig } from './compose.ts';
import type { SendableRecipient } from './materialize.ts';
import { cidOf, type RenderContext, renderDesignHtml, renderDesignText, visibleBlocks } from '../design/render.ts';
import { type Person, personalise } from '../design/personalize.ts';

export type BuildInput = {
  tenant: TenantRow;
  /** Only what the message is built from: a test send builds one from a template, which has no row. */
  broadcast: Pick<BroadcastRow, 'id' | 'subject' | 'bodyText' | 'bodyHtml'> & Partial<Pick<BroadcastRow, 'design' | 'subjectB'>>;
  recipient: SendableRecipient;
  config: ComposeConfig;
  /** What every file block says right now (`resolveBroadcastPlaceholders`). A designed message renders from it. */
  files?: ReadonlyMap<string, string>;
  attachmentByFile?: ReadonlyMap<string, OutboundAttachment>;
  /** The bytes of the design's pictures (`loadMessagePictures`), by id. Required as soon as the design shows one. */
  pictures?: ReadonlyMap<string, MessagePicture>;
  /** A line above the content, in both parts (a test send's own notice). */
  notice?: string;
};

/**
 * The message one recipient receives. Pure, so every property AC-B3 and AC-B6 assert — the
 * per-recipient address, the consent date, both RFC 8058 headers, the identification line — is
 * testable without a provider, a database or a clock.
 */
export function buildBroadcastMessage(input: BuildInput): OutboundMessage {
  const { tenant, broadcast, recipient, config } = input;
  const settings = broadcastSettings(tenant);
  const identity = broadcastSender(tenant, config.platformMailDomain);

  const footerInput = {
    ownerName: tenant.displayName,
    ownerContact: settings.senderIdentification,
    tenantSlug: tenant.slug,
    platformMailDomain: config.platformMailDomain,
    unsubscribeToken: recipient.unsubscribeToken,
    consentAt: recipient.consentAt,
    consentMode: tenant.consentMode,
    extraText: settings.unsubscribeExtraText,
    preferences: readConfig(tenant).enabled,
  };

  const person: Person = { name: recipient.displayName ?? null, ...(recipient.fields ? { fields: recipient.fields } : {}) };
  const footer = renderFooter(footerInput);
  // One line, whatever a merge field resolved to: a subject is a header.
  const rawSubject = recipient.subjectVariant === 'b' && broadcast.subjectB ? broadcast.subjectB : broadcast.subject;
  const subject = personalise(rawSubject, person).replace(/\s+/g, ' ').trim();
  const notice = input.notice ? `${input.notice}\n\n` : '';

  let parts: { textBody: string; htmlBody?: string; attachments?: OutboundAttachment[]; inlinePictures?: OutboundInlinePicture[] };
  if (broadcast.design) {
    // Both parts from the same blocks for the same person: they cannot disagree about what was said.
    const ctx: RenderContext = {
      person, groupIds: recipient.groupIds === null ? null : new Set(recipient.groupIds ?? []), replyAddress: identity.replyTo, brandName: tenant.displayName,
      ...(input.files ? { files: input.files } : {}),
    };
    // By the name in the approved block: renaming the file later does not change a message that was already approved.
    const shownFiles = new Map(visibleBlocks(broadcast.design, ctx.groupIds).flatMap((b) => (b.type === 'file' ? [[b.fileId, b.name] as const] : [])));
    const attachments = [...(input.attachmentByFile ?? new Map<string, OutboundAttachment>())].flatMap(([id, a]) => { const name = shownFiles.get(id); return name === undefined ? [] : [{ ...a, filename: name }]; });
    // Only what THIS reader's blocks show, each picture once however often it appears.
    const shownPictures = picturesOf(broadcast.design, visibleBlocks(broadcast.design, ctx.groupIds)).filter((p) => p !== broadcast.design!.logo || tenant.displayName.trim() !== '');
    const inlinePictures = shownPictures.map((p, i): OutboundInlinePicture => {
      const bytes = input.pictures?.get(p.pictureId);
      if (!bytes) throw new Error(`picture ${p.pictureId} was not loaded for this message`);
      return { cid: cidOf(p.pictureId), filename: `picture-${i + 1}.${p.kind === 'png' ? 'png' : 'jpg'}`, contentType: bytes.contentType, content: bytes.content };
    });
    parts = {
      ...(inlinePictures.length > 0 ? { inlinePictures } : {}),
      textBody: renderBroadcastBody(`${notice}${renderDesignText(broadcast.design, ctx)}`, footer),
      htmlBody: renderDesignHtml({ design: broadcast.design, ctx, footerText: footer, subject, ...(input.notice ? { noticeText: input.notice } : {}) }),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  } else {
    const attachments = [...(input.attachmentByFile?.values() ?? [])];
    parts = {
      textBody: renderBroadcastBody(`${notice}${personalise(broadcast.bodyText, person)}`, footer),
      ...(broadcast.bodyHtml ? { htmlBody: renderBroadcastBody(broadcast.bodyHtml, footer) } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  return {
    to: recipient.email,
    fromName: identity.fromName,
    fromAddress: identity.fromAddress,
    replyTo: identity.replyTo,
    subject,
    meter: { tenantId: tenant.id, mailing: true },
    ...parts,
    headers: unsubscribeHeaders({ ...footerInput, appBaseUrl: config.appBaseUrl }),
    // Our own handle. Brevo echoes tags on delivery events where it can; the send log is what we
    // actually resolve against, so this is a debugging aid and never an authority.
    tag: `broadcast:${tenant.slug}:${broadcast.id}`,
  };
}

export type RecordSendInput = {
  tenantId: string;
  broadcastId: string;
  recipient: SendableRecipient;
  provider: string;
  providerMessageId: string;
  at: Date;
};

/**
 * Mark one recipient sent and write the send-log row, atomically.
 *
 * The `broadcast_recipients_guard_send` trigger re-checks `subscriber_is_active` on the way to
 * `sent`, so a person who unsubscribed while the provider call was in flight makes this
 * transaction RAISE rather than record a send that should not have happened. The caller treats
 * that as the send having been wasted, not as the record being optional.
 */
export async function recordSend(tx: Tx, input: RecordSendInput): Promise<void> {
  await tx.query(
    `UPDATE broadcast_recipients
        SET status = 'sent', sent_at = $3, provider_message_id = $4
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.recipient.id, input.at, input.providerMessageId]);

  await tx.query(
    `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class,
        broadcast_id, broadcast_recipient_id, subscriber_id, email, consent_record_id, sent_at)
     VALUES ($1,$2,$3,'broadcast',$4,$5,$6,$7::citext,$8,$9)
     ON CONFLICT (provider, provider_message_id) DO NOTHING`,
    [input.tenantId, input.provider, input.providerMessageId, input.broadcastId,
     input.recipient.id, input.recipient.subscriberId, input.recipient.email,
     input.recipient.consentRecordId, input.at]);

  await tx.query(
    `UPDATE subscribers SET last_sent_at = $3 WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.recipient.subscriberId, input.at]);
}

export type RecordFailureInput = {
  tenantId: string;
  broadcastId: string;
  recipient: SendableRecipient;
  reason: string;
  /** Retryable failures go back on the queue; permanent ones stop at this recipient. */
  retryable: boolean;
  at: Date;
  maxAttempts: number;
};

/**
 * One recipient the provider refused. A retryable refusal returns the row to `queued` so the
 * paced loop picks it up again; a permanent one marks it `failed` with the reason, which is what
 * UX §2.5's "מי לא קיבל" column reads. Either way the broadcast keeps going: one dead address
 * must not stop a thousand good ones.
 */
export async function recordSendFailure(tx: Tx, input: RecordFailureInput): Promise<void> {
  const exhausted = input.recipient.sendAttempts >= input.maxAttempts;
  if (input.retryable && !exhausted) {
    await tx.query(
      `UPDATE broadcast_recipients SET status = 'queued', sending_at = NULL, skip_reason = $3
        WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, input.recipient.id, input.reason.slice(0, 500)]);
    return;
  }
  await tx.query(
    `UPDATE broadcast_recipients
        SET status = 'failed', failed_at = $3, skip_reason = $4
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.recipient.id, input.at, input.reason.slice(0, 500)]);

  await audit(tx, {
    tenantId: input.tenantId, action: 'broadcast.recipient_failed', decision: 'denied',
    actorType: 'system', actorEmail: input.recipient.email, broadcastId: input.broadcastId,
    subscriberId: input.recipient.subscriberId,
    detail: { reason: input.reason.slice(0, 500), attempts: input.recipient.sendAttempts, retryable: input.retryable },
  });
}

/** Broadcast messages this tenant has sent inside the F6 window. The pacing counter. */
export async function sentInWindow(tx: Tx, tenantId: string, windowStart: Date): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM outbound_sends
      WHERE tenant_id = $1 AND message_class = 'broadcast' AND sent_at >= $2`,
    [tenantId, windowStart]);
  return Number(r.rows[0]?.n ?? '0');
}

/** Persist the pacing state UX §2.5's list and report render. */
export async function recordPaceState(
  tx: Tx, tenantId: string, broadcastId: string,
  state: { cap: number; nextWindowAt: Date | null; estimatedCompletionAt: Date | null },
): Promise<void> {
  await tx.query(
    `UPDATE broadcasts SET daily_cap = $3, next_window_at = $4, estimated_completion_at = $5
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, broadcastId, state.cap > 0 ? state.cap : null, state.nextWindowAt, state.estimatedCompletionAt]);
}
