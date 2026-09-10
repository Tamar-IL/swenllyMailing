/**
 * apps/api/src/domain/files/confirmRequest.ts — the reply half of A3's confirm loop (UX §4.6).
 *
 * A pending file request is completed by replying **כן** from the SAME mailbox the request came
 * from. That is the whole security value of the step: `research/03` specifies a confirmation
 * LINK, which this audience's browsers cannot follow, and a reply preserves the property exactly
 * — an attacker who forged the `From` on the original request does not control that mailbox and
 * cannot send this reply. A leaked or forwarded `+file-` token therefore yields a confirmation
 * request, not a file.
 *
 * TWO RULES, both stricter than any document states, both stated so a reviewer can challenge
 * them rather than discover them:
 *
 *   - **The confirmation must come from the requester's own address.** Same property as AC-F3,
 *     applied to the confirmation; this mirrors decision B3 for subscriber confirmations.
 *   - **A non-affirmative reply confirms nobody and sends nothing.** D6's failure direction
 *     ("not subscribed" is the safe answer) applied here: "not sent" is the safe answer.
 *
 * ADDRESS GRAMMAR NOTE (escalated in the handoff, not decided silently): UX §4.6 writes the
 * confirmation Reply-To as `cust-<id>+file-<token>+confirm-<nonce>@`, a DOUBLE-slot local part
 * that the address grammar of architecture §11 — built in Phase 1 and unchanged here — cannot
 * parse. This module uses the grammar's existing single `+confirm-<nonce>@` slot instead, with
 * the nonce in `file_requests.confirm_token` (globally UNIQUE in the schema, which is exactly
 * what that column is for). The recipient experience is identical; only the address shape
 * differs, and it stays inside the architecture's five documented forms.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { Verdict } from '../../ports/types.ts';
import { readReply } from '../../lib/hebrew.ts';
import { audit } from '../audit/log.ts';
import { findFileById } from '../../db/repositories/files.ts';
import { AGAIN_WORDS, CONFIRM_TTL_MS, enqueueDelivery } from './request.ts';
import { normalizeReply } from '../../lib/hebrew.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export type FileConfirmInput = {
  tenant: TenantRow;
  token: string;
  fromAddress: string;
  rawText: string;
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  /** S-3, item 2: see `request.ts`'s `FileRequestInput.operatorRelease` — same contract, applied
   *  to the confirmation reply rather than the original request. */
  operatorRelease?: { actorUserId: string } | null;
};

export type FileConfirmOutcome =
  | { kind: 'not_a_file_request' }
  | { kind: 'confirmed'; fileRequestId: string }
  | { kind: 'already_resolved'; fileRequestId: string }
  | { kind: 'expired'; fileRequestId: string }
  | { kind: 'wrong_sender'; fileRequestId: string }
  | { kind: 'unreadable'; fileRequestId: string };

type PendingRow = {
  id: string; file_id: string; requester_email: string; state: string; created_at: Date;
};

/**
 * Try to read this `+confirm-<token>@` as a FILE-request confirmation. Returns
 * `not_a_file_request` — writing nothing at all — when the token belongs to a subscriber
 * confirmation instead, so the caller can fall through to `domain/subscribe/confirm.ts` without
 * an audit row saying a real token was dropped.
 */
export async function handleFileRequestConfirm(
  tx: Tx, queue: Queue, input: FileConfirmInput,
): Promise<FileConfirmOutcome> {
  const { tenant, at } = input;

  const found = await tx.query<PendingRow>(
    `SELECT id, file_id, requester_email::text AS requester_email, state::text AS state, created_at
       FROM file_requests WHERE tenant_id=$1 AND confirm_token=$2`,
    [tenant.id, input.token]);
  const request = found.rows[0];
  if (!request) return { kind: 'not_a_file_request' };

  const from = input.fromAddress.trim().toLowerCase();

  if (request.requester_email.toLowerCase() !== from) {
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.confirm_wrong_sender', decision: 'denied',
      actorType: 'inbound', actorEmail: from, dmarcResult: input.dmarc, trustBasis: 'unknown',
      fileId: request.file_id, subjectType: 'file_request', subjectId: request.id,
      inboundMessageId: input.inboundMessageId,
      detail: { reason: 'confirmation_from_a_different_address' },
    });
    return { kind: 'wrong_sender', fileRequestId: request.id };
  }

  if (request.state !== 'pending_confirmation') {
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.confirm_noop', decision: 'noop', actorType: 'inbound',
      actorEmail: from, dmarcResult: input.dmarc, fileId: request.file_id,
      subjectType: 'file_request', subjectId: request.id, inboundMessageId: input.inboundMessageId,
      detail: { reason: 'already_resolved', state: request.state },
    });
    return { kind: 'already_resolved', fileRequestId: request.id };
  }

  if (at.getTime() - request.created_at.getTime() > CONFIRM_TTL_MS) {
    await tx.query(
      `UPDATE file_requests SET state='denied', denial_reason='confirmation_expired', resolved_at=$3
        WHERE tenant_id=$1 AND id=$2`, [tenant.id, request.id, at]);
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.denied', decision: 'denied', actorType: 'inbound',
      actorEmail: from, dmarcResult: input.dmarc, trustBasis: 'unknown', fileId: request.file_id,
      subjectType: 'file_request', subjectId: request.id, inboundMessageId: input.inboundMessageId,
      detail: { reason: 'confirmation_expired' },
    });
    return { kind: 'expired', fileRequestId: request.id };
  }

  const reading = readReply(input.rawText);
  if (reading !== 'affirmative') {
    // Ambiguity never delivers, and it never mails again either: a second "we could not read
    // that" to a possibly-forged address is the amplification we refuse elsewhere.
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.confirm_unreadable', decision: 'noop',
      actorType: 'inbound', actorEmail: from, dmarcResult: input.dmarc, fileId: request.file_id,
      subjectType: 'file_request', subjectId: request.id, inboundMessageId: input.inboundMessageId,
      detail: { reading },
    });
    return { kind: 'unreadable', fileRequestId: request.id };
  }

  // The trust basis is UPGRADED before anything is granted. `file_requests_unknown_never_granted`
  // in the schema means a missed upgrade cannot become a silent delivery — it becomes a 23514.
  //
  // RT3-02 symmetry (`domain/consent/records.ts#confirmRecord`): a request whose ORIGINAL message
  // was genuine but whose CONFIRMATION reply is what gets released is upgraded to
  // `operator_release` here too — `auth_trust_basis` is a per-row fact about the row's evidence,
  // not about which half arrived first, and it must never regress from an already-released row.
  await tx.query(
    `UPDATE file_requests
        SET trust_basis = 'confirmed',
            auth_trust_basis = CASE WHEN $3::boolean THEN 'operator_release'::file_auth_trust_basis
                                     ELSE auth_trust_basis END,
            released_by_user_id = COALESCE(released_by_user_id, CASE WHEN $3::boolean THEN $4::uuid END),
            released_at = COALESCE(released_at, CASE WHEN $3::boolean THEN $5::timestamptz END)
      WHERE tenant_id=$1 AND id=$2`,
    [tenant.id, request.id, input.operatorRelease !== null && input.operatorRelease !== undefined,
     input.operatorRelease?.actorUserId ?? null, at]);

  // RT-06 amendment (2026-09-08): this used to ALSO call `addToAllowlist(tenant.id, from, ...)`
  // here — a TENANT-WIDE, non-expiring entry, so "the step never repeats for them" (UX §4.6)
  // was true for every file the tenant would ever own, not the one just confirmed. The trust
  // this confirmation earns is recorded on THIS row instead (`trust_basis='confirmed'` above,
  // `state='granted'` once delivery completes) and `evaluateTrust` reads it back scoped to
  // `file_id` — so the step still never repeats for THIS file, and costs a fresh confirmation
  // for every other one. See `domain/files/request.ts`.

  const file = await findFileById(tx, tenant.id, request.file_id);
  await audit(tx, {
    tenantId: tenant.id, action: 'file_request.confirmed', decision: 'granted', actorType: 'inbound',
    actorEmail: from, dmarcResult: input.dmarc, trustBasis: 'confirmed', fileId: request.file_id,
    subjectType: 'file_request', subjectId: request.id, inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease ? { actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: {
      fileName: file?.name ?? null,
      ...(input.operatorRelease ? { authBasis: 'operator_release' } : {}),
    },
  });

  await enqueueDelivery(queue, tx, {
    tenantId: tenant.id, fileRequestId: request.id,
    preferLane: AGAIN_WORDS.has(normalizeReply(input.rawText)) ? 'private-share' : null,
    at,
  });

  return { kind: 'confirmed', fileRequestId: request.id };
}
