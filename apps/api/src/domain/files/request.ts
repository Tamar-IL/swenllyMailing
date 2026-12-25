/**
 * apps/api/src/domain/files/request.ts — the file-request action (PRD §5 Flow C steps 2-5;
 * AC-F2, AC-F3, AC-F7; decision A3).
 *
 * THREE INVARIANTS, and each one is a property of this file's SHAPE rather than of a reviewer's
 * attention:
 *
 *   1. **The file comes from the token, never from the body (AC-F2).** The only file lookup in
 *      this module is `findFileByRequestToken`, whose sole input is the token the ADDRESS
 *      carried. There is no code path — none — that reads a name, a subject or a body and
 *      resolves a file from it. A request to `+file-<tokenA>@` whose body says "send me file B"
 *      gets file A because nothing here can do anything else.
 *   2. **The file goes to the DMARC-verified `From`, and nowhere else (AC-F3).** `verifiedFrom`
 *      is the single address input of `handleFileRequest`, and it is threaded unchanged to the
 *      lane and to the reply. `Reply-To`, `Return-Path`, `Cc` and any address written in the body
 *      are never read. A forged request can only ever share the file back to the address in the
 *      verified `From` — which is the anti-theft property the whole flow exists for.
 *   3. **An unknown requester confirms first (A3).** Per-tenant `unknown_requester_policy`,
 *      default `confirm`. A confirmed subscriber or an allowlisted address is served at once; a
 *      genuinely unknown address gets a "reply כן to receive" mail. This closes the one hole the
 *      share-to-verified-From property does not: a **leaked or forwarded `+file-` token**. The
 *      schema backs it up — `file_requests_unknown_never_granted` makes a granted request with an
 *      `unknown` trust basis unrepresentable.
 *
 * The body IS read for exactly one thing: the word "שוב" (again), which UX §4.4 defines as the
 * recipient-side recovery path for a stripped attachment. It changes the LANE, never the file and
 * never the recipient, so it cannot weaken 1 or 2.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { Verdict } from '../../ports/types.ts';
import { mintToken } from '../../lib/ids.ts';
import { normalizeReply } from '../../lib/hebrew.ts';
import { audit } from '../audit/log.ts';
import { enqueueMail } from '../mail/send.ts';
import { rejectionCopy, type RejectionCase } from '../mail/templates.ts';
import { formatFileSize } from './buttons.ts';
import {
  findFileByRequestToken, hasGrantedFileRequest, isActiveSubscriber, isAllowlisted, type FileRow,
} from '../../db/repositories/files.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

/** The `requester_trust` enum. `unknown` is the only value the schema forbids on a grant. */
export type TrustBasis = 'allowlist' | 'subscriber' | 'confirmed' | 'policy_allow' | 'unknown';

/** UX §4.7: a rejection is rate-limited to ONE per sender per hour so a flood cannot amplify. */
const REJECTION_WINDOW_MS = 60 * 60 * 1000;
/** UX §4.6: "the request deletes itself within 24 hours". */
export const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * UX §4.4's "שוב" (again) recovery path, as a CLOSED SET on the normalized reply — the same
 * discipline `lib/hebrew.ts` applies to consent words, for the same reason: a matcher that
 * accepts "anything containing שוב" would fire on "שוב תודה על הקובץ".
 */
export const AGAIN_WORDS: ReadonlySet<string> = new Set([
  'שוב', 'שובבבקשה', 'שלחושוב', 'שלחשוב', 'לאקיבלתי', 'again',
]);

export type FileRequestInput = {
  tenant: TenantRow;
  /** The token from the `+file-<token>@` ADDRESS. The only file selector that exists. */
  token: string;
  /** The DMARC-verified `From`. The only address this flow will ever deliver to. */
  verifiedFrom: string;
  /** Read for the word "שוב" and for nothing else. Never for a file identity or an address. */
  body: string;
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  /** S-3, item 2: see `subscribe.ts`'s `SubscribeInput.operatorRelease`. Overrides only the auth
   *  gate that got this message here — the A3 trust ladder (`evaluateTrust` below) still runs
   *  completely unmodified, so an unknown requester still confirms first, exactly as it does for
   *  ordinary traffic. */
  operatorRelease?: { actorUserId: string } | null;
};

export type FileRequestOutcome =
  | { kind: 'queued'; fileRequestId: string; trustBasis: TrustBasis }
  | { kind: 'confirmation_queued'; fileRequestId: string }
  | { kind: 'confirmation_pending'; fileRequestId: string }
  | { kind: 'rejected'; reason: RejectionCase }
  | { kind: 'rejection_suppressed'; reason: RejectionCase };

export async function handleFileRequest(
  tx: Tx, queue: Queue, input: FileRequestInput,
): Promise<FileRequestOutcome> {
  const { tenant, at } = input;
  const requester = input.verifiedFrom.trim().toLowerCase();

  // ---- (1) THE ONLY FILE LOOKUP. Token in, file out. -----------------------------------------
  const found = await findFileByRequestToken(tx, tenant.id, input.token);
  if (!found) return reject(tx, queue, input, 'token_unknown', null);
  const { token, file } = found;

  if (token.state !== 'active') return reject(tx, queue, input, 'token_revoked', file);
  if (token.expiresAt && token.expiresAt.getTime() <= at.getTime()) {
    return reject(tx, queue, input, 'token_expired', file);
  }
  if (file.status !== 'active') return reject(tx, queue, input, 'file_deleted', file);

  // ---- (2) TRUST (A3) ------------------------------------------------------------------------
  const trust = await evaluateTrust(tx, tenant, requester, file.id);

  // UX §4.4: "שוב" re-delivers through the private-share lane instead of the attachment lane.
  // The body decides the LANE. It cannot decide the file (1) or the recipient (2).
  const again = AGAIN_WORDS.has(normalizeReply(input.body));

  if (trust === 'unknown') {
    return requestConfirmation(tx, queue, input, file, token.id, requester);
  }

  // ---- (3) RECORD THE DECISION AND HAND OFF TO THE DELIVERY JOB ------------------------------
  // RT3-02 (AI red team, pass 3), migration 0162: `dmarc_result` is now the message's REAL verdict
  // even on a release (`release.ts` no longer forces `pass`) — `auth_trust_basis` is what makes a
  // non-`pass` value representable, never a rewritten `dmarc_result`.
  const request = await tx.query<{ id: string }>(
    `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, inbound_message_id,
        dmarc_result, trust_basis, state, auth_trust_basis, released_by_user_id, released_at, created_at)
     VALUES ($1,$2,$3,$4::citext,$5,$6::auth_verdict,$7::requester_trust,'pending_confirmation',
             $8::file_auth_trust_basis,$9,$10,$11)
     RETURNING id`,
    [tenant.id, file.id, token.id, requester, input.inboundMessageId, input.dmarc, trust,
     input.operatorRelease ? 'operator_release' : 'dmarc_verified',
     input.operatorRelease?.actorUserId ?? null, input.operatorRelease ? at : null, at]);
  const fileRequestId = request.rows[0]!.id;

  await audit(tx, {
    tenantId: tenant.id, action: 'file_request.received', decision: 'accepted', actorType: 'inbound',
    actorEmail: requester, dmarcResult: input.dmarc,
    // `trust` (the A3 ladder's own answer) is preserved as the audit's `trustBasis` — it is not
    // overwritten by the auth-gate override, which is a SEPARATE fact recorded in `detail` below.
    trustBasis: trust, fileId: file.id,
    subjectType: 'file_request', subjectId: fileRequestId, inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease ? { actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: {
      tokenId: token.id, again,
      ...(input.operatorRelease ? { authBasis: 'operator_release' } : {}),
    },
  });

  await enqueueDelivery(queue, tx, {
    tenantId: tenant.id, fileRequestId, preferLane: again ? 'private-share' : null, at,
  });

  return { kind: 'queued', fileRequestId, trustBasis: trust };
}

/**
 * A3's ladder, strongest basis first.
 *
 * RT-06 (2026-09-08): `confirmed` is checked FIRST and is scoped to `fileId` — a prior GRANTED
 * request for this exact file, never a tenant-wide credential. Confirming a file-request is
 * consent about ONE named file (`file_request_confirm` interpolates `fileName`); it must cost
 * the attacker one round trip per file, same as it costs a genuine reader one round trip per
 * file, and it must never read as `allowlist` for a file the address was never sent and never
 * confirmed anything about. `policy_allow` exists only when the tenant has explicitly been moved
 * off the default — it is recorded as its own basis rather than being laundered into
 * `subscriber`, so the audit trail says exactly why a stranger was served.
 */
export async function evaluateTrust(
  tx: Tx, tenant: TenantRow, requester: string, fileId: string,
): Promise<TrustBasis> {
  if (await hasGrantedFileRequest(tx, tenant.id, fileId, requester)) return 'confirmed';
  if (await isAllowlisted(tx, tenant.id, requester)) return 'allowlist';
  if (await isActiveSubscriber(tx, tenant.id, requester)) return 'subscriber';
  if (tenant.unknownRequesterPolicy === 'allow') return 'policy_allow';
  return 'unknown';
}

/** The delivery job. Kept here so every enqueue of it carries the same payload shape. */
export async function enqueueDelivery(
  queue: Queue, tx: Tx,
  input: { tenantId: string; fileRequestId: string; preferLane: 'private-share' | 'attachment' | null; at: Date },
): Promise<void> {
  await queue.enqueue(tx, {
    kind: 'deliver_file',
    tenantId: input.tenantId,
    payload: { tenantId: input.tenantId, fileRequestId: input.fileRequestId, preferLane: input.preferLane },
    // One delivery job per request row. The grant itself is idempotent by `file_shares_once`, so
    // this key is an efficiency, not the safety property.
    idempotencyKey: `deliver_file:${input.fileRequestId}`,
    maxAttempts: 12,   // pacing (§4.2) consumes attempts; a burst must not exhaust them
  });
}

// ---------------------------------------------------------------------------------------------
// A3's confirm loop (UX §4.6)
// ---------------------------------------------------------------------------------------------

async function requestConfirmation(
  tx: Tx, queue: Queue, input: FileRequestInput, file: FileRow, tokenId: string, requester: string,
): Promise<FileRequestOutcome> {
  const { tenant, at } = input;

  // One live pending request per (tenant, file, requester): a person who mails three times has
  // asked once, and three confirmation mails to a possibly-forged address is amplification.
  const live = await tx.query<{ id: string }>(
    `SELECT id FROM file_requests
      WHERE tenant_id=$1 AND file_id=$2 AND requester_email=$3::citext
        AND state='pending_confirmation' AND created_at > $4
      ORDER BY created_at DESC LIMIT 1`,
    [tenant.id, file.id, requester, new Date(at.getTime() - CONFIRM_TTL_MS)]);

  if (live.rows[0]) {
    await audit(tx, {
      tenantId: tenant.id, action: 'file_request.confirm_pending', decision: 'noop', actorType: 'inbound',
      actorEmail: requester, dmarcResult: input.dmarc, trustBasis: 'unknown', fileId: file.id,
      subjectType: 'file_request', subjectId: live.rows[0].id, inboundMessageId: input.inboundMessageId,
      detail: { reason: 'confirmation_already_sent' },
    });
    return { kind: 'confirmation_pending', fileRequestId: live.rows[0].id };
  }

  const confirmToken = mintToken();
  const created = await tx.query<{ id: string }>(
    `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, inbound_message_id,
        dmarc_result, trust_basis, state, confirm_token, auth_trust_basis, released_by_user_id,
        released_at, created_at)
     VALUES ($1,$2,$3,$4::citext,$5,$6::auth_verdict,'unknown','pending_confirmation',$7,
             $8::file_auth_trust_basis,$9,$10,$11)
     RETURNING id`,
    [tenant.id, file.id, tokenId, requester, input.inboundMessageId, input.dmarc, confirmToken,
     input.operatorRelease ? 'operator_release' : 'dmarc_verified',
     input.operatorRelease?.actorUserId ?? null, input.operatorRelease ? at : null, at]);
  const fileRequestId = created.rows[0]!.id;

  await enqueueMail(tx, queue, {
    templateId: 'file_request_confirm',
    to: requester,
    tenantId: tenant.id,
    // The reply is a COMMAND, so it goes to a machine address (UX §4.0 rule 9 / decision A2).
    replyTo: { kind: 'confirm', token: confirmToken },
    at: at.toISOString(),
    params: { fileName: file.name, fileSize: formatFileSize(file.sizeBytes) },
  }, { idempotencyKey: `file_confirm:${fileRequestId}` });

  await audit(tx, {
    tenantId: tenant.id, action: 'file_request.confirm_sent', decision: 'denied', actorType: 'inbound',
    actorEmail: requester, dmarcResult: input.dmarc, trustBasis: 'unknown', fileId: file.id,
    subjectType: 'file_request', subjectId: fileRequestId, inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease ? { actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: {
      policy: tenant.unknownRequesterPolicy,
      ...(input.operatorRelease ? { authBasis: 'operator_release' } : {}),
    },
  });

  return { kind: 'confirmation_queued', fileRequestId };
}

// ---------------------------------------------------------------------------------------------
// Refusals (UX §4.7)
// ---------------------------------------------------------------------------------------------

/**
 * A refusal is only ever mailed to a sender we VERIFIED. A DMARC failure never reaches this
 * module at all — the auth gate quarantines it upstream and sends nothing, because replying
 * would mail a stranger whose address was forged and would leak the file's existence.
 */
async function reject(
  tx: Tx, queue: Queue, input: FileRequestInput, reason: RejectionCase, file: FileRow | null,
): Promise<FileRequestOutcome> {
  const { tenant, at } = input;
  const requester = input.verifiedFrom.trim().toLowerCase();

  const recent = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log
      WHERE tenant_id=$1 AND action='file_request.rejected' AND actor_email=$2::citext
        AND occurred_at > $3`,
    [tenant.id, requester, new Date(at.getTime() - REJECTION_WINDOW_MS)]);
  const suppressed = Number(recent.rows[0]?.n ?? '0') > 0;

  await audit(tx, {
    tenantId: tenant.id,
    action: suppressed ? 'file_request.rejection_suppressed' : 'file_request.rejected',
    decision: 'denied', actorType: 'inbound', actorEmail: requester, dmarcResult: input.dmarc,
    fileId: file?.id ?? null, inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease ? { actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: { reason, ...(input.operatorRelease ? { authBasis: 'operator_release' } : {}) },
  });

  if (suppressed) return { kind: 'rejection_suppressed', reason };

  const copy = rejectionCopy(reason, tenant.displayName, tenant.ownerEmail);
  await enqueueMail(tx, queue, {
    templateId: 'file_request_rejected',
    to: requester,
    tenantId: tenant.id,
    replyTo: { kind: 'owner' },
    at: at.toISOString(),
    params: { reason: copy.reason, remedy: copy.remedy },
  }, { idempotencyKey: `file_reject:${tenant.id}:${requester}:${Math.floor(at.getTime() / REJECTION_WINDOW_MS)}` });

  return { kind: 'rejected', reason };
}

/** Exported for the delivery job, which refuses with the same copy and the same rate limit. */
export const rejectRequest = reject;
