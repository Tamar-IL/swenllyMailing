/**
 * apps/api/src/domain/deliveryevents/events.ts — AC-B5, applying one delivery event.
 *
 * A provider event arrives carrying an address, a provider message id, and nothing else. It does
 * NOT carry a tenant, and it cannot be trusted to name one: everything that could is a
 * TENANT-class table the webhook path holds no GRANT on. So attribution is a lookup in our OWN
 * send log, and that is a security property, not a convenience:
 *
 *   **We never act on the address the provider names. We act on the address WE sent to.**
 *
 * The event's `email` field is attacker-influenced input the moment the shared webhook token
 * leaks. Resolving `provider_message_id -> outbound_sends` and then using THAT row's address
 * means the worst a forged event can do is change the state of a message we really sent, to the
 * person we really sent it to. A mismatch between the two addresses is recorded and the provider's
 * claim is discarded.
 *
 * THE ONE FALLBACK, and why it is bounded. Not every provider event carries a message id — the
 * golden Brevo fixture's `spam` event does not, and a complaint is the event we least want to
 * drop (A7: shared sending reputation). So an event with NO message id AT ALL is resolved by ADDRESS,
 * and only when every send we have ever made to that address belongs to ONE tenant. Two tenants
 * ⇒ we cannot attribute it, and we raise an anomaly instead of guessing. The failure direction of
 * the fallback is "stop sending to someone", which is the safe one.
 *
 * R21-2 (AS-02): an event that NAMES a message id we never issued is NOT that case. It is `unmatched`
 * (reason `unknown_message_id`) and never falls through to the address: SNS signing proves AWS signed
 * the message, not that SES sent it, so a foreign or invented id is exactly what a forged event
 * looks like. The only legitimate source of an unknown id is a webhook racing `recordSend`, which a
 * retry resolves; the handler counts these and alerts when they pile up.
 */
import type { Tx } from '../../db/pool.ts';
import type { DeliveryEvent } from '../../ports/types.ts';
import { audit } from '../audit/log.ts';
import { applyComplaint, applyHardBounce } from './suppression.ts';
import { bumpAndEvaluate, type HaltContext } from '../import/batches.ts';

/** What the send log knows about the message an event refers to. */
export type SendAttribution = {
  tenantId: string;
  email: string;
  broadcastId: string | null;
  broadcastRecipientId: string | null;
  subscriberId: string | null;
  /** FT-2 R2: the import batch an `import_invite` belongs to, read from the SEND LOG row (never
   *  from the event) so a late event after the subscriber's purge still resolves to its batch. */
  importBatchId?: string | null;
  templateId?: string | null;
  /** How we found it, for the audit trail — `message_id` is authoritative, `email` is the fallback. */
  via: 'message_id' | 'email';
};

export type ResolutionOutcome =
  | { kind: 'resolved'; attribution: SendAttribution }
  | { kind: 'unmatched'; /** `unknown_message_id`: the event named an id we never issued (R21-2). */ reason?: 'unknown_message_id' }
  | { kind: 'ambiguous'; tenantCount: number };

/**
 * Resolve an event to the tenant that caused it. Runs on the SYSTEM pool: `outbound_sends` is the
 * one place a pre-tenant path is allowed to look, and it is DUAL-class for exactly this reason.
 */
export async function resolveAttribution(
  tx: Tx, provider: string, event: DeliveryEvent,
): Promise<ResolutionOutcome> {
  if (event.providerMessageId) {
    const r = await tx.query<{
      tenant_id: string; email: string; broadcast_id: string | null;
      broadcast_recipient_id: string | null; subscriber_id: string | null;
      import_batch_id: string | null; template_id: string | null;
    }>(
      `SELECT tenant_id, email::text AS email, broadcast_id, broadcast_recipient_id, subscriber_id,
              import_batch_id, template_id
         FROM outbound_sends WHERE provider = $1 AND provider_message_id = $2`,
      [provider, event.providerMessageId]);
    const row = r.rows[0];
    if (row) {
      return {
        kind: 'resolved',
        attribution: {
          tenantId: row.tenant_id, email: row.email, broadcastId: row.broadcast_id,
          broadcastRecipientId: row.broadcast_recipient_id, subscriberId: row.subscriber_id,
          importBatchId: row.import_batch_id, templateId: row.template_id,
          via: 'message_id',
        },
      };
    }
    // R21-2: a named-but-unknown id never reaches the address fallback.
    return { kind: 'unmatched', reason: 'unknown_message_id' };
  }

  if (!event.email) return { kind: 'unmatched' };

  // The bounded fallback. `DISTINCT tenant_id` first: two tenants means we stop, rather than
  // suppressing an address for whichever of them happens to sort first.
  const tenants = await tx.query<{ tenant_id: string }>(
    `SELECT DISTINCT tenant_id FROM outbound_sends WHERE email = $1::citext LIMIT 2`, [event.email]);
  if (tenants.rows.length === 0) return { kind: 'unmatched' };
  if (tenants.rows.length > 1) return { kind: 'ambiguous', tenantCount: tenants.rows.length };

  const latest = await tx.query<{
    tenant_id: string; email: string; broadcast_id: string | null;
    broadcast_recipient_id: string | null; subscriber_id: string | null;
    import_batch_id: string | null; template_id: string | null;
  }>(
    `SELECT tenant_id, email::text AS email, broadcast_id, broadcast_recipient_id, subscriber_id,
            import_batch_id, template_id
       FROM outbound_sends WHERE email = $1::citext ORDER BY sent_at DESC LIMIT 1`, [event.email]);
  const row = latest.rows[0];
  if (!row) return { kind: 'unmatched' };
  return {
    kind: 'resolved',
    attribution: {
      tenantId: row.tenant_id, email: row.email, broadcastId: row.broadcast_id,
      broadcastRecipientId: row.broadcast_recipient_id, subscriberId: row.subscriber_id,
      importBatchId: row.import_batch_id, templateId: row.template_id,
      via: 'email',
    },
  };
}

export type ApplyInput = {
  provider: string;
  event: DeliveryEvent;
  attribution: SendAttribution;
  at: Date;
  bounceSuppressionDays: number;
  /** FT-2 R2: what the import breaker needs. Absent only in callers that cannot see an import send. */
  imports?: Omit<HaltContext, 'at'>;
};

export type ApplyOutcome =
  | { kind: 'applied'; eventId: string; recipientStatus: string | null }
  | { kind: 'duplicate' };

/**
 * Record the event and act on it, inside ONE tenant transaction. Idempotent on the provider's own
 * event id — webhooks retry, and a retried complaint must not look like a second complaint.
 */
export async function applyDeliveryEvent(tx: Tx, input: ApplyInput): Promise<ApplyOutcome> {
  const { event, at } = input;
  // The send log records a subscriber id when it has one, which system mail (a confirmation, a
  // welcome) often does not. Inside `withTenant` we finally can look the person up by address —
  // and we must, or a hard bounce on a confirmation would suppress the address while leaving the
  // subscriber row ACTIVE, which is the "silently wrong success" shape this product is built
  // against. The lookup is tenant-scoped by RLS, so it cannot reach another tenant's list.
  const attribution: SendAttribution = input.attribution.subscriberId
    ? input.attribution
    : { ...input.attribution, subscriberId: await findSubscriberIdByEmail(tx, input.attribution) };

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO delivery_events (tenant_id, provider, provider_event_id, provider_message_id,
        event_type, email, broadcast_id, broadcast_recipient_id, occurred_at, received_at, reason, raw)
     VALUES ($1,$2,$3,$4,$5::delivery_event_type,$6::citext,$7,$8,$9,$10,$11,$12::jsonb)
     ON CONFLICT (provider, provider_event_id) DO NOTHING
     RETURNING id`,
    [attribution.tenantId, input.provider, event.providerEventId, event.providerMessageId,
     event.type, attribution.email, attribution.broadcastId, attribution.broadcastRecipientId,
     event.occurredAt, at, event.reason,
     JSON.stringify({
       via: attribution.via,
       // Recorded, never acted on. If the provider named a different address than the one we sent
       // to, that is a fact worth keeping and not a reason to touch the address it named.
       ...(event.email && event.email.toLowerCase() !== attribution.email.toLowerCase()
         ? { providerClaimedEmail: event.email }
         : {}),
     })]);

  const eventId = inserted.rows[0]?.id;
  if (!eventId) return { kind: 'duplicate' };

  const recipientStatus = attribution.broadcastRecipientId
    ? await updateRecipient(tx, attribution, event.type)
    : null;

  if (event.type === 'hard_bounce') {
    await applyHardBounce(tx, {
      tenantId: attribution.tenantId, email: attribution.email,
      subscriberId: attribution.subscriberId, at, sourceEventId: eventId,
      reasonDetail: event.reason, suppressForDays: input.bounceSuppressionDays,
    });
  } else if (event.type === 'complaint') {
    await applyComplaint(tx, {
      tenantId: attribution.tenantId, email: attribution.email,
      subscriberId: attribution.subscriberId, at, sourceEventId: eventId, reasonDetail: event.reason,
    });
  }

  // R2: the delivery path feeds the import breaker. Only events about an `import_invite` count, and
  // the batch comes from the send-log row. A retried event never reaches here (duplicate above).
  if (attribution.importBatchId && attribution.templateId === 'import_invite'
      && (event.type === 'hard_bounce' || event.type === 'complaint')) {
    if (!input.imports) throw new Error('applyDeliveryEvent: an import_invite event arrived with no breaker context');
    await bumpAndEvaluate(tx, { ...input.imports, at }, attribution.tenantId, attribution.importBatchId,
      event.type === 'hard_bounce' ? 'bounces' : 'complaints');
  }

  await audit(tx, {
    tenantId: attribution.tenantId, action: 'delivery.recorded', decision: 'accepted',
    actorType: 'system', actorEmail: attribution.email,
    subscriberId: attribution.subscriberId, broadcastId: attribution.broadcastId,
    subjectType: 'delivery_event', subjectId: eventId,
    detail: { type: event.type, via: attribution.via, reason: event.reason, recipientStatus },
  });

  return { kind: 'applied', eventId, recipientStatus };
}

async function findSubscriberIdByEmail(tx: Tx, attribution: SendAttribution): Promise<string | null> {
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM subscribers WHERE tenant_id = $1 AND email = $2::citext`,
    [attribution.tenantId, attribution.email]);
  return r.rows[0]?.id ?? null;
}

/** How each provider event maps onto the recipient row the report reads. */
const RECIPIENT_STATUS: Partial<Record<DeliveryEvent['type'], string>> = {
  delivered: 'delivered',
  hard_bounce: 'bounced',
  complaint: 'complained',
  blocked: 'failed',
  // `soft_bounce`, `deferred` and `unsubscribed` deliberately leave the row alone: a soft bounce
  // is the provider still trying, and an `unsubscribed` event is about the LIST, not this message.
};

async function updateRecipient(
  tx: Tx, attribution: SendAttribution, type: DeliveryEvent['type'],
): Promise<string | null> {
  const next = RECIPIENT_STATUS[type];
  if (!next) return null;

  // `delivered` is one of the three statuses `broadcast_recipients_guard_send` refuses for a
  // subscriber who is no longer ACTIVE — and a late `delivered` arriving after the same person
  // bounced or complained is exactly that case. Skipping it here keeps a webhook from failing on
  // a constraint whose purpose (never claim we lawfully delivered to a non-subscriber) is served.
  const r = await tx.query<{ status: string }>(
    `UPDATE broadcast_recipients
        SET status = $3::recipient_status,
            delivered_at = CASE WHEN $3 = 'delivered' THEN now() ELSE delivered_at END,
            failed_at    = CASE WHEN $3 IN ('bounced','failed') THEN now() ELSE failed_at END
      WHERE tenant_id = $1 AND id = $2
        AND status IN ('sending','sent','delivered')
        AND ($3 <> 'delivered' OR subscriber_is_active)
      RETURNING status::text AS status`,
    [attribution.tenantId, attribution.broadcastRecipientId, next]);
  return r.rows[0]?.status ?? null;
}
