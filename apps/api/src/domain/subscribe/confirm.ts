/**
 * apps/api/src/domain/subscribe/confirm.ts — AC-S2 and AC-S3 (PRD Flow A steps 5-6).
 *
 * Decision D6 is implemented here, exactly: NORMALIZE, then match a small CLOSED SET; on no
 * match send ONE clarification and leave the subscriber PENDING. Ambiguity never activates
 * anyone, because the safe failure direction at ₪1,000 a message is "not subscribed".
 *
 * One rule that is stricter than any document states, and is stated here so a reviewer can
 * challenge it rather than discover it: **the confirmation must come from the subscriber's own
 * address.** A `+confirm-<token>@` address is unguessable, but a token can be forwarded or
 * leaked, and a confirmation is the consent record itself — so a DMARC-verified message from
 * someone ELSE carrying the token does not confirm anyone. It is dropped like an unknown token.
 * This is the same property as AC-F3 ("share only to the verified From") applied to consent.
 *
 * "Send the clarification once" is transactional: the audit row that records the decision is
 * written in the SAME transaction as the job that sends the mail, so two replies processed back
 * to back cannot both slip past the check.
 *
 * RT4-01 rules 1/2 (AI red team, pass 4, CRITICAL; Round 12, binding,
 * `docs/design/13-orchestrator-decisions.md`): a GENUINE (non-`operatorRelease`) "כן" reply to a
 * subscribe request that was only unblocked by an OPERATOR RELEASE does not upgrade that tainted
 * row — it writes its own, independent, fully `dmarc_verified` record via `recordVerifiedConfirmation`. See that function's own doc comment for why a fresh row, not an in-place
 * update, is the only way to make a genuine confirmation actually sendable without ever storing a
 * laundered pass. This is the "the confirmation leg writes its own dmarc_verified record" half of
 * the decision; `subscribe.ts`'s `!input.operatorRelease` guard is the "release never activates"
 * half.
 */
import type { Tx } from '../../db/pool.ts';
import { readReply } from '../../lib/hebrew.ts';
import { audit } from '../audit/log.ts';
import { confirmRecord, findLiveConsent, recordVerifiedConfirmation } from '../consent/records.ts';
import { enqueueMail } from '../mail/send.ts';
import { findSubscriberByConfirmToken, hasPermanentSuppression, ownerWelcomeText } from './subscribe.ts';
import { noticeNewSubscriber } from '../mail/ownerNotices.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { Verdict } from '../../ports/types.ts';

export type ConfirmInput = {
  tenant: TenantRow;
  token: string;
  fromAddress: string;
  rawText: string;
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  /** RT4-01: needed only for the `recordVerifiedConfirmation` branch above — same value
   *  `dispatch()` (`pipeline.ts`) already computes for `handleSubscribe`'s own retention. */
  consentRetentionYears: number;
  /** S-3, item 2: see `subscribe.ts`'s `SubscribeInput.operatorRelease` — same contract, applied
   *  to the confirmation half of the consent record. */
  operatorRelease?: { actorUserId: string } | null;
};

export type ConfirmOutcome =
  | { kind: 'activated'; subscriberId: string }
  | { kind: 'already_active'; subscriberId: string }
  | { kind: 'clarification_queued'; subscriberId: string }
  | { kind: 'clarification_suppressed'; subscriberId: string }
  | { kind: 'unknown_token' }
  | { kind: 'wrong_sender' }
  | { kind: 'suppressed' };

export async function handleConfirm(tx: Tx, queue: Queue, input: ConfirmInput): Promise<ConfirmOutcome> {
  const { tenant, at } = input;
  const subscriber = await findSubscriberByConfirmToken(tx, tenant.id, input.token);

  if (!subscriber) {
    // An unresolvable token is the AC-I1 shape: drop, audit, no reply. A reply would confirm to
    // a stranger that a token is (or is not) live.
    await audit(tx, {
      tenantId: tenant.id, action: 'inbound.dropped', decision: 'dropped', actorType: 'inbound',
      actorEmail: input.fromAddress, dmarcResult: input.dmarc, inboundMessageId: input.inboundMessageId,
      detail: { reason: 'confirm_token_not_found' },
    });
    return { kind: 'unknown_token' };
  }

  if (subscriber.email.toLowerCase() !== input.fromAddress.toLowerCase()) {
    await audit(tx, {
      tenantId: tenant.id, action: 'inbound.dropped', decision: 'dropped', actorType: 'inbound',
      actorEmail: input.fromAddress, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId,
      detail: { reason: 'confirmation_from_a_different_address' },
    });
    return { kind: 'wrong_sender' };
  }

  if (subscriber.status === 'ACTIVE') {
    // Idempotent: a second "כן" must not produce a second welcome.
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.confirmed', decision: 'noop', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'already_active' },
    });
    return { kind: 'already_active', subscriberId: subscriber.id };
  }

  if (await hasPermanentSuppression(tx, tenant.id, subscriber.email)) {
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.suppressed', decision: 'denied', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'permanent_suppression' },
    });
    return { kind: 'suppressed' };
  }

  if (readReply(input.rawText) !== 'affirmative') {
    return sendClarificationOnce(tx, queue, input, subscriber.id);
  }

  const consent = await findLiveConsent(tx, tenant.id, subscriber.id);
  if (!consent || consent.state !== 'pending') {
    // No pending record to complete. The database would refuse the activation anyway
    // (`23514`), so refusing here makes the reason legible instead of surfacing as a constraint.
    await audit(tx, {
      tenantId: tenant.id, action: 'inbound.dropped', decision: 'dropped', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'no_pending_consent_record' },
    });
    return { kind: 'unknown_token' };
  }

  // RT4-01 rules 1/2: a GENUINE (non-release) "כן" reply to a request whose only live consent
  // record is itself an operator override writes its OWN, independent `dmarc_verified` record —
  // see `recordVerifiedConfirmation`'s own doc comment for why an in-place update of the tainted
  // row can never be made honestly sendable. `input.dmarc === 'pass'` is defensive, not load-
  // bearing: the caller guarantees it (only a message that genuinely passed the REAL auth gate
  // reaches this function without `operatorRelease` set), but a fresh, fully-verified record is
  // written ONLY when that guarantee actually held for THIS message — otherwise this falls through
  // to the ordinary `confirmRecord` path below, whose CASE logic leaves `trust_basis` exactly as
  // tainted as it already was, which is the safe direction.
  const supersedesRelease = consent.trustBasis === 'operator_release'
    && !input.operatorRelease && input.dmarc === 'pass';

  // `confirmedConsentId` is the row the audit trail below names — `consent.id` (the row this call
  // read) for the ordinary path, but the FRESH row `recordVerifiedConfirmation` just inserted when
  // this confirmation superseded a release, since that (and not the still-`pending`, still-tainted
  // original) is the record that now actually carries the evidence.
  const confirmedConsentId = supersedesRelease
    ? await recordVerifiedConfirmation(tx, {
        tenantId: tenant.id, subscriberId: subscriber.id, email: subscriber.email, confirmedAt: at,
        fromAddress: input.fromAddress, rawText: input.rawText,
        inboundMessageId: input.inboundMessageId, retentionYears: input.consentRetentionYears,
      })
    : (await confirmRecord(tx, {
        tenantId: tenant.id, consentId: consent.id, confirmedAt: at,
        fromAddress: input.fromAddress, dmarc: input.dmarc, rawText: input.rawText,
        inboundMessageId: input.inboundMessageId, operatorRelease: input.operatorRelease ?? null,
      })) ? consent.id : null;

  if (confirmedConsentId === null) {
    // Code review M3: two concurrent "כן" replies both read this consent record as `pending`
    // before either committed. Someone else's confirmation won the race on the row lock; this
    // one must take the SAME path as `subscriber.status === 'ACTIVE'` above — no second welcome,
    // no second granted audit pair. The subscriber's own status will already be (or is about to
    // be, by the winner's still-in-flight transaction) ACTIVE; either way this call did nothing.
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.confirmed', decision: 'noop', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'lost_confirm_race' },
    });
    return { kind: 'already_active', subscriberId: subscriber.id };
  }

  await activate(tx, tenant.id, subscriber);

  const releaseAnnotation = input.operatorRelease
    ? { trustBasis: 'operator_release' as const, actorUserId: input.operatorRelease.actorUserId }
    : {};
  await audit(tx, {
    tenantId: tenant.id, action: 'subscribe.confirmed', decision: 'granted', actorType: 'inbound',
    actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
    inboundMessageId: input.inboundMessageId, ...releaseAnnotation, detail: { mode: 'double_opt_in' },
  });
  await audit(tx, {
    tenantId: tenant.id, action: 'consent.recorded', decision: 'granted', actorType: 'system',
    actorEmail: subscriber.email, subscriberId: subscriber.id, subjectType: 'consent_record',
    subjectId: confirmedConsentId, ...releaseAnnotation,
  });

  await sendWelcome(tx, queue, tenant, subscriber, at);

  return { kind: 'activated', subscriberId: subscriber.id };
}

/** The two writes of a joining, for a mailed request and for a form (`domain/forms/confirm.ts`): the consent record is already confirmed. */
export async function activate(tx: Tx, tenantId: string, subscriber: { id: string; email: string }): Promise<void> {
  // A previous unsubscribe leaves a NON-permanent suppression row (see unsubscribe.ts), and so
  // does a hard bounce (Phase 4, `deliveryevents/suppression.ts`). Either must go now, or the
  // broadcast materialisation would silently skip someone who just re-consented — and in the
  // bounce case the DMARC-verified reply we are reading IS the evidence that the mailbox works
  // again. A PERMANENT row (a complaint, A7) is deliberately not touched.
  await tx.query(
    `DELETE FROM suppressions
      WHERE tenant_id=$1 AND email=$2::citext AND NOT permanent
        AND reason IN ('unsubscribe','hard_bounce')`,
    [tenantId, subscriber.email]);

  // The database re-checks everything: a live confirmed consent record, and no permanent
  // suppression. If either is missing this raises, and the whole transaction — activation,
  // audit and welcome job — rolls back together.
  // One clock, and THIS joining: the trigger's own default would keep the date of an earlier one.
  await tx.query(`UPDATE subscribers SET status='ACTIVE', activated_at=$3 WHERE tenant_id=$1 AND id=$2`, [tenantId, subscriber.id, tx.now?.() ?? null]);
}

export async function sendWelcome(tx: Tx, queue: Queue, tenant: TenantRow, subscriber: { id: string; email: string; isTest?: boolean }, at: Date): Promise<void> {
  await enqueueMail(tx, queue, {
    templateId: 'welcome', to: subscriber.email, tenantId: tenant.id, replyTo: { kind: 'owner' },
    at: at.toISOString(), params: { ownerWelcomeText: ownerWelcomeText(tenant) },
  }, { idempotencyKey: `welcome:${subscriber.id}` });

  await audit(tx, {
    tenantId: tenant.id, action: 'subscribe.welcome_sent', decision: 'accepted', actorType: 'system',
    actorEmail: subscriber.email, subscriberId: subscriber.id,
  });
  if (!subscriber.isTest) await noticeNewSubscriber(tx, queue, tenant, tx.now?.() ?? at);
}

/**
 * D6: "send ONE 'we could not read that' clarification mail and the subscriber remains PENDING".
 *
 * Nice-to-have 4b (`docs/review/26-code-review-2.md`): "once" is decided by the ROWCOUNT of an
 * `INSERT ... ON CONFLICT DO NOTHING` into `subscribe_clarification_sent` (migration 0150), not
 * by counting `audit_log` rows first and writing second — the same two-step shape as the RACY
 * version of every OTHER "once" guarantee in this codebase (`docs/lessons.md`'s C-2 follow-up
 * row: a partial index scoped to live rows only enforces "not already pending", never "once,
 * ever"). A genuine race between two near-simultaneous ambiguous replies for the SAME subscriber
 * now has exactly one winner — the loser's `rowCount === 0` branch below — mirroring the
 * `WHERE state='pending'`/`WHERE status <> 'UNSUBSCRIBED'` rowcount guards already used elsewhere
 * in this file's neighbours (`consent/records.ts#confirmRecord`, `unsubscribe.ts`).
 */
async function sendClarificationOnce(
  tx: Tx, queue: Queue, input: ConfirmInput, subscriberId: string,
): Promise<ConfirmOutcome> {
  const won = await tx.query(
    `INSERT INTO subscribe_clarification_sent (tenant_id, subscriber_id, sent_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, subscriber_id) DO NOTHING`,
    [input.tenant.id, subscriberId, input.at]);

  if ((won.rowCount ?? 0) === 0) {
    await audit(tx, {
      tenantId: input.tenant.id, action: 'subscribe.clarification_suppressed', decision: 'noop',
      actorType: 'system', actorEmail: input.fromAddress, subscriberId,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'already_clarified_once' },
    });
    return { kind: 'clarification_suppressed', subscriberId };
  }

  await enqueueMail(tx, queue, {
    templateId: 'confirm_clarification', to: input.fromAddress, tenantId: input.tenant.id,
    replyTo: { kind: 'confirm', token: input.token }, at: input.at.toISOString(), params: {},
  }, { idempotencyKey: `clarify:${subscriberId}` });

  await audit(tx, {
    tenantId: input.tenant.id, action: 'subscribe.clarification_sent', decision: 'accepted',
    actorType: 'system', actorEmail: input.fromAddress, subscriberId,
    inboundMessageId: input.inboundMessageId,
    detail: { reading: readReply(input.rawText) },
  });

  return { kind: 'clarification_queued', subscriberId };
}
