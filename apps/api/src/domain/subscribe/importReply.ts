/**
 * domain/subscribe/importReply.ts — FT-2 B1/R5: what an IMPORTED, UNCONFIRMED person's reply means.
 *
 * Called at the TOP of `dispatch()`, inside its tenant transaction, BEFORE the intent switch. That
 * placement is the point: an imported person's replies must never reach `handleSubscribe`,
 * `handleConfirm`'s clarification branch or any other handler that could answer them with a mail.
 * Inbound mail from an imported person is read with ONE closed vocabulary:
 *
 *   כן                     -> confirm (the person's own DMARC-verified reply; owner_attestation
 *                             consent record completed by `handleConfirm`)
 *   לא ביקשתי              -> permanent tenant suppression `not_requested`, counted as a
 *                             false-attestation signal, platform HMAC block list, ZERO mail
 *   הסר / stop / unsub     -> permanent tenant suppression `import_declined`, ZERO mail
 *   anything else          -> ignored: no mail, an audit row
 *
 * RELEASE PATH ASYMMETRY. `operatorRelease` (a quarantined message an operator releases) may carry
 * an OBJECTION — suppressing someone is always safe and the objection still counts toward the halt
 * rule — but may NEVER confirm: a confirmation of an attestation row must be the person's own
 * verified "כן" (pin P4 refuses `operator_release` in the database as well), and an objection
 * from a released message does not touch the platform-wide block list (an operator, not the person,
 * vouched for the sender).
 */
import { yesFrom } from '../forms/limits.ts';
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { readReply } from '../../lib/hebrew.ts';
import { hmacCurrent, type ContactHmacRing } from '../../lib/contactHmac.ts';
import { revokeConsent } from '../consent/records.ts';
import { bumpAndEvaluate } from '../import/batches.ts';
import type { BreakerThresholds } from '../import/breaker.ts';
import type { Intent } from '../inbound/classify.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { Verdict } from '../../ports/types.ts';
import {
  findSubscriberByConfirmToken, findSubscriberByEmail, findSubscriberByUnsubToken, type SubscriberRow,
} from './subscribe.ts';
import { handleConfirm } from './confirm.ts';

export type ImportReplyDeps = {
  queue: Queue; thresholds: BreakerThresholds; hmac: ContactHmacRing; alertWindowSeconds: number;
};

export type ImportReplyInput = {
  tenant: TenantRow; intent: Intent; fromAddress: string; rawText: string; dmarc: Verdict;
  inboundMessageId: string | null; at: Date; consentRetentionYears: number;
  operatorRelease: { actorUserId: string } | null;
};

export type ImportReplyOutcome =
  | { handled: false }
  | { handled: true; detail: 'activated' | 'already_active' | 'suppressed' | 'unknown_token'
      | 'import_not_requested' | 'import_declined' | 'import_reply_ignored' | 'import_attestation_not_releasable' };

/** The batch an imported, still-unconfirmed subscriber belongs to; null for anyone else. */
async function importedUnconfirmedBatch(tx: Tx, tenantId: string, s: SubscriberRow): Promise<string | null> {
  if (s.status !== 'PENDING') return null;
  const r = await tx.query<{ import_batch_id: string | null }>(
    `SELECT c.import_batch_id FROM subscribers sub
       JOIN consent_records c ON c.tenant_id = sub.tenant_id AND c.subscriber_id = sub.id
      WHERE sub.tenant_id = $1 AND sub.id = $2 AND sub.source = 'import'
        AND c.request_kind = 'owner_attestation' AND c.state = 'pending' AND c.revoked_at IS NULL
      LIMIT 1`, [tenantId, s.id]);
  return r.rows[0]?.import_batch_id ?? null;
}

async function resolveSubscriber(tx: Tx, input: ImportReplyInput): Promise<SubscriberRow | null> {
  const { intent, tenant, fromAddress } = input;
  switch (intent.kind) {
    case 'confirm': return findSubscriberByConfirmToken(tx, tenant.id, intent.token);
    case 'unsubscribe': return intent.token
      ? findSubscriberByUnsubToken(tx, tenant.id, intent.token)
      : findSubscriberByEmail(tx, tenant.id, fromAddress);
    case 'subscribe': case 'unknown': return findSubscriberByEmail(tx, tenant.id, fromAddress);
    default: return null;                       // file requests are not this module's business
  }
}

export async function handleImportReply(
  tx: Tx, deps: ImportReplyDeps, input: ImportReplyInput,
): Promise<ImportReplyOutcome> {
  const { tenant, at, fromAddress } = input;
  const subscriber = await resolveSubscriber(tx, input);
  if (!subscriber) return { handled: false };
  // A trust rule at every entrance: a token names a row, never the person writing. A mismatched
  // sender falls through to the ordinary handler, which audits it and acts on nothing.
  const tokenIntent = input.intent.kind === 'confirm' || (input.intent.kind === 'unsubscribe' && input.intent.token !== null);
  if (tokenIntent && subscriber.email.toLowerCase() !== fromAddress.trim().toLowerCase()) return { handled: false };
  const batchId = await importedUnconfirmedBatch(tx, tenant.id, subscriber);
  if (batchId === null) return { handled: false };
  // From must be the person themselves for the address-keyed intents too (resolved BY From above).

  const reading = input.intent.kind === 'unsubscribe' ? 'unsubscribe' : readReply(input.rawText);
  const base = {
    tenantId: tenant.id, subscriberId: subscriber.id, actorEmail: subscriber.email,
    dmarcResult: input.dmarc, inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease ? { trustBasis: 'operator_release', actorUserId: input.operatorRelease.actorUserId } : {}),
  };

  if (reading === 'affirmative') {
    if (input.operatorRelease) {
      await audit(tx, { ...base, action: 'import.reply_ignored', decision: 'denied', actorType: 'inbound',
        detail: { reason: 'attestation_not_releasable' } });
      return { handled: true, detail: 'import_attestation_not_releasable' };
    }
    const r = await handleConfirm(tx, deps.queue, {
      tenant, token: subscriber.confirmToken ?? '', fromAddress, rawText: input.rawText,
      dmarc: input.dmarc, inboundMessageId: input.inboundMessageId, at, operatorRelease: null,
      consentRetentionYears: input.consentRetentionYears,
    });
    if (r.kind === 'activated') {
      await audit(tx, { ...base, action: 'import.confirmed', decision: 'granted', actorType: 'inbound',
        subjectType: 'import_batch', subjectId: batchId, detail: {} });
      await bumpAndEvaluate(tx, { ...deps, at }, tenant.id, batchId, 'confirmed');
      // A "yes" to an invitation a program sent earns the account room, like a "yes" to its form. Hashes only: the counters are the platform's.
      const byApi = await tx.query(`SELECT 1 FROM import_batches WHERE tenant_id = $1 AND id = $2 AND via_api`, [tenant.id, batchId]);
      if ((byApi.rowCount ?? 0) > 0) await deps.queue.enqueue(tx, { kind: 'credit_form_yes', tenantId: tenant.id, payload: yesFrom(subscriber.email, null), idempotencyKey: `form-yes:${batchId}` });
    }
    return { handled: true, detail: r.kind === 'activated' || r.kind === 'already_active' || r.kind === 'suppressed'
      ? r.kind : 'unknown_token' };
  }

  if (reading === 'not_requested' || reading === 'unsubscribe') {
    const notRequested = reading === 'not_requested';
    const applied = await tx.query(
      `UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = $3
        WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`, [tenant.id, subscriber.id, tx.now?.() ?? null]);
    if ((applied.rowCount ?? 0) === 0) return { handled: true, detail: 'import_reply_ignored' };   // lost a race
    await tx.query(
      `INSERT INTO suppressions (tenant_id, email, reason, permanent, source, detail)
       VALUES ($1, $2::citext, $3::suppression_reason, true, 'inbound:import_reply', $4::jsonb)
       ON CONFLICT (tenant_id, email) DO UPDATE
         SET reason = EXCLUDED.reason, permanent = true, expires_at = NULL
       WHERE NOT suppressions.permanent OR suppressions.reason IN ('unsubscribe')`,
      [tenant.id, subscriber.email, notRequested ? 'not_requested' : 'import_declined',
       JSON.stringify({ inboundMessageId: input.inboundMessageId, importBatchId: batchId })]);
    await revokeConsent(tx, tenant.id, subscriber.id, at, notRequested ? 'not_requested' : 'import_declined');
    await audit(tx, { ...base, action: notRequested ? 'import.not_requested' : 'import.declined',
      decision: 'granted', actorType: 'inbound', subjectType: 'import_batch', subjectId: batchId,
      detail: { released: input.operatorRelease !== null } });
    // The platform-wide HMAC block list is only fed by the person's OWN verified word. A released
    // (operator-vouched) message suppresses for the tenant and counts toward the halt, nothing more.
    if (notRequested && !input.operatorRelease) {
      const h = hmacCurrent(deps.hmac, subscriber.email);
      await tx.query(`SELECT record_import_objection($1::bytea, $2, $3::timestamptz)`, [h.hmac, h.keyId, at]);
    }
    await bumpAndEvaluate(tx, { ...deps, at }, tenant.id, batchId, notRequested ? 'not_requested' : 'declined');
    return { handled: true, detail: notRequested ? 'import_not_requested' : 'import_declined' };
  }

  // subscribe / unreadable / empty: silence. No clarification mail to an imported person (B1).
  if (input.intent.kind === 'unknown') return { handled: false };
  await audit(tx, { ...base, action: 'import.reply_ignored', decision: 'noop', actorType: 'inbound',
    subjectType: 'import_batch', subjectId: batchId, detail: { reading } });
  return { handled: true, detail: 'import_reply_ignored' };
}
