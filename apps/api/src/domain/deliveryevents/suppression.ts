/**
 * apps/api/src/domain/deliveryevents/suppression.ts — AC-B5 and decision A7.
 *
 * Two events, two DIFFERENT answers, and the difference is the whole module:
 *
 *   **Hard bounce** — the mailbox does not exist, or refused us permanently. The subscriber moves
 *   to `BOUNCED` and the address is suppressed. The suppression is NOT permanent: a mailbox can
 *   come back, and `suppressions.permanent` is the flag the `subscribers_guard_status` trigger
 *   uses to refuse a later activation outright. Making a bounce permanent would mean a person who
 *   later emails us from that very address, passes DMARC and replies "כן" could never be
 *   subscribed again — punishing them for their mail server's bad week. The durable stop is the
 *   `BOUNCED` status plus the rule that `BOUNCED → ACTIVE` is not a legal transition: coming back
 *   costs a fresh confirmation, which is exactly right.
 *
 *   **Complaint** — the recipient pressed "this is spam". A7: **UNSUBSCRIBED immediately and
 *   suppressed PERMANENTLY**, stricter than the PRD, justified by the shared-sending-reputation
 *   risk that the platform-domain model creates (`research/06 §5.4`). One tenant's complaints
 *   degrade every tenant's delivery, so a complaint is not a preference to be re-litigated by a
 *   later sign-up. The schema already refuses a non-permanent complaint suppression
 *   (`suppressions_complaint_is_permanent`), and `subscribers_guard_status` refuses to activate
 *   an address a permanent suppression covers — so A7 survives this file being wrong.
 *
 * Both paths are IDEMPOTENT. A webhook that is delivered twice, or an address that bounces on
 * two broadcasts, must not produce two state changes or two audit rows that read as two events.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { revokeConsent } from '../consent/records.ts';

export type SuppressionInput = {
  tenantId: string;
  email: string;
  subscriberId: string | null;
  at: Date;
  /** `delivery_events.id`, so the suppression points at the evidence for it. */
  sourceEventId: string | null;
  reasonDetail: string | null;
};

export type SuppressionOutcome = { applied: boolean; subscriberStatus: string | null };

/**
 * AC-B5: "a hard bounce suppresses the address from future sends."
 * Reversible by construction — see the header.
 */
export async function applyHardBounce(
  tx: Tx, input: SuppressionInput & { suppressForDays: number },
): Promise<SuppressionOutcome> {
  const expiresAt = new Date(input.at.getTime() + input.suppressForDays * 86_400_000);

  await tx.query(
    `INSERT INTO suppressions (tenant_id, email, reason, permanent, expires_at, source, source_event_id, detail, created_at)
     VALUES ($1,$2::citext,'hard_bounce',false,$3,'delivery_webhook',$4,$5::jsonb,$6)
     ON CONFLICT (tenant_id, email) DO UPDATE
       SET expires_at = CASE WHEN suppressions.permanent THEN suppressions.expires_at
                             ELSE GREATEST(COALESCE(suppressions.expires_at, $3), $3) END,
           -- A complaint outranks a bounce and is never downgraded to one (A7).
           reason = CASE WHEN suppressions.permanent THEN suppressions.reason
                         ELSE 'hard_bounce'::suppression_reason END,
           source_event_id = COALESCE(excluded.source_event_id, suppressions.source_event_id)`,
    [input.tenantId, input.email, expiresAt, input.sourceEventId,
     JSON.stringify({ reason: input.reasonDetail }), input.at]);

  const status = input.subscriberId
    ? await moveSubscriber(tx, input.tenantId, input.subscriberId, 'BOUNCED')
    : null;

  await audit(tx, {
    tenantId: input.tenantId, action: 'suppression.applied', decision: 'accepted', actorType: 'system',
    actorEmail: input.email, subscriberId: input.subscriberId,
    detail: {
      reason: 'hard_bounce', permanent: false, expiresAt: expiresAt.toISOString(),
      providerReason: input.reasonDetail, subscriberStatus: status,
    },
  });

  return { applied: true, subscriberStatus: status };
}

/** A7: complaint → UNSUBSCRIBED immediately + PERMANENT suppression. */
export async function applyComplaint(tx: Tx, input: SuppressionInput): Promise<SuppressionOutcome> {
  const status = input.subscriberId
    ? await moveSubscriber(tx, input.tenantId, input.subscriberId, 'UNSUBSCRIBED')
    : null;

  await tx.query(
    `INSERT INTO suppressions (tenant_id, email, reason, permanent, source, source_event_id, detail, created_at)
     VALUES ($1,$2::citext,'complaint',true,'delivery_webhook',$3,$4::jsonb,$5)
     ON CONFLICT (tenant_id, email) DO UPDATE
       SET reason = 'complaint', permanent = true, expires_at = NULL,
           source_event_id = COALESCE(excluded.source_event_id, suppressions.source_event_id)`,
    [input.tenantId, input.email, input.sourceEventId, JSON.stringify({ reason: input.reasonDetail }), input.at]);

  // A complaint IS a withdrawal of consent, so the consent record is revoked exactly as an
  // inbound "הסר" would revoke it. The record itself is retained (AC-S3 / F4): the proof that
  // consent once existed is what defends the send that provoked the complaint.
  if (input.subscriberId) {
    await revokeConsent(tx, input.tenantId, input.subscriberId, input.at, 'complaint');
  }

  await audit(tx, {
    tenantId: input.tenantId, action: 'suppression.applied', decision: 'accepted', actorType: 'system',
    actorEmail: input.email, subscriberId: input.subscriberId,
    detail: { reason: 'complaint', permanent: true, providerReason: input.reasonDetail, subscriberStatus: status },
  });

  return { applied: true, subscriberStatus: status };
}

/**
 * Move a subscriber into `BOUNCED` or `UNSUBSCRIBED`, idempotently.
 *
 * Every transition into either state is legal from every other state in
 * `subscribers_guard_status` (`PENDING|ACTIVE|UNSUBSCRIBED → BOUNCED`, `PENDING|ACTIVE|BOUNCED →
 * UNSUBSCRIBED`), so the only case to exclude is the one that is already there — which the
 * trigger would treat as a no-op anyway, but which would still burn an `updated_at`. Re-reading
 * the row afterwards is what makes the audit line say what the subscriber's state actually IS
 * rather than what we asked for.
 */
async function moveSubscriber(
  tx: Tx, tenantId: string, subscriberId: string, to: 'BOUNCED' | 'UNSUBSCRIBED',
): Promise<string | null> {
  await tx.query(
    `UPDATE subscribers SET status = $3::subscriber_status,
            unsubscribed_at = CASE WHEN $3 = 'UNSUBSCRIBED' THEN $4::timestamptz ELSE unsubscribed_at END,
            bounced_at = CASE WHEN $3 = 'BOUNCED' THEN $4::timestamptz ELSE bounced_at END
      WHERE tenant_id = $1 AND id = $2 AND status <> $3::subscriber_status`,
    [tenantId, subscriberId, to, tx.now?.() ?? null]);
  const current = await tx.query<{ status: string }>(
    `SELECT status::text AS status FROM subscribers WHERE tenant_id=$1 AND id=$2`, [tenantId, subscriberId]);
  return current.rows[0]?.status ?? null;
}
