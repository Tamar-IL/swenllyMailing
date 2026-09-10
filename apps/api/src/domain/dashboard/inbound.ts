/**
 * apps/api/src/domain/dashboard/inbound.ts — the inbound log, quarantine, and the approval
 * queue (UX §2.8).
 *
 * This screen exists because AC-I2 and AC-I4 require blocked things to be VISIBLE. An owner who
 * cannot see the mail we refused will conclude we are losing their subscribers, and will start
 * asking us to turn the gates off.
 *
 * THE SECURITY-LOAD-BEARING RULE, from §2.8, enforced here rather than in the UI:
 *
 *   > A row quarantined for **failed sender verification has no approve action**. None.
 *
 * `listQuarantine` therefore returns rows with no approval affordance at all, and `approve`
 * refuses anything that is not a `file_requests` row in `pending_confirmation` — a table whose
 * own CHECK constraint makes `dmarc_result = 'pass'` a precondition of existing. So the approve
 * path is structurally incapable of admitting a message that failed sender verification: there
 * is no row for it to act on. Offering the owner "I know this address, let it through" would
 * hand them a one-click way to defeat AC-I2 under social pressure, and putting that decision
 * behind a UI conditional rather than a schema one would make it a code review away from
 * returning.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';

export type InboundRow = {
  id: string;
  receivedAt: string;
  /** The address as PRESENTED. §2.8 labels the column `מכתובת (כפי שהוצגה)` for a reason. */
  fromAddress: string | null;
  /** Which of our addresses it arrived at — the intent is in the local part. */
  recipient: string;
  subject: string | null;
  intent: string | null;
  status: 'received' | 'processing' | 'processed' | 'quarantined' | 'dropped';
  dmarc: string;
  /** True once the short-TTL purge has nulled the body (A4). The UI says so rather than showing blank. */
  bodyPurged: boolean;
};

type RawInbound = {
  id: string; received_at: Date; from_address: string | null; recipient: string;
  subject: string | null; intent: string | null; status: string; dmarc: string;
  purged_at: Date | null;
};

const toInbound = (r: RawInbound): InboundRow => ({
  id: r.id,
  receivedAt: r.received_at.toISOString(),
  fromAddress: r.from_address,
  recipient: r.recipient,
  subject: r.subject,
  intent: r.intent,
  status: r.status as InboundRow['status'],
  dmarc: r.dmarc,
  bodyPurged: r.purged_at !== null,
});

const INBOUND_COLUMNS = `id, received_at, from_address::text AS from_address, recipient, subject,
  intent, status::text AS status, dmarc::text AS dmarc, purged_at`;

export async function listInbound(tx: Tx, limit = 100): Promise<InboundRow[]> {
  const r = await tx.query<RawInbound>(
    `SELECT ${INBOUND_COLUMNS} FROM inbound_messages
      ORDER BY received_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
  return r.rows.map(toInbound);
}

export type QuarantineRow = InboundRow & { reason: string; quarantinedAt: string };

export async function listQuarantine(tx: Tx, limit = 100): Promise<QuarantineRow[]> {
  const r = await tx.query<RawInbound & { reason: string; created_at: Date }>(
    `SELECT m.id, m.received_at, m.from_address::text AS from_address, m.recipient, m.subject,
            m.intent, m.status::text AS status, m.dmarc::text AS dmarc, m.purged_at,
            q.reason, q.created_at
       FROM inbound_quarantine q
       JOIN inbound_messages m ON m.id = q.inbound_message_id
      ORDER BY q.created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
  return r.rows.map((row) => ({
    ...toInbound(row), reason: row.reason, quarantinedAt: row.created_at.toISOString(),
  }));
}

/**
 * §2.8's footnote counter, and an honest one.
 *
 * `AC-I3` webhook rejections (a bad signature, a replay) are counted with `tenant_id = NULL` —
 * they never resolved to a tenant, which is precisely why they are safe. A per-tenant number for
 * them would be invented. What CAN be counted per tenant is what §2.8's own sentence describes:
 * messages that reached this tenant and were refused — dropped by the rate gate or by an
 * unhandled intent. That is the number returned here, and the UI's caption says exactly that.
 */
export async function readInboundFootnote(
  tx: Tx, now: Date,
): Promise<{ droppedAtEntry: number; windowDays: number }> {
  const windowDays = 30;
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM inbound_messages
      WHERE status = 'dropped' AND received_at >= $1`,
    [new Date(now.getTime() - windowDays * 86_400_000)]);
  return { droppedAtEntry: Number(r.rows[0]?.n ?? 0), windowDays };
}

// ---------------------------------------------------------------------------------------------
// S-3, item 1: the observe-only bring-up diagnostic (`domain/inbound/diagnostics.ts` computes it
// at quarantine time; this reads it back, aggregated, so an operator can validate
// MAILGUN_INBOUND_AUTHSERV_ID against real traffic BEFORE flipping INBOUND_AUTHRESULTS_VERIFIED).
//
// TENANT-SCOPED ONLY. The brief asks for "a platform-level variant on the system role if one
// exists — otherwise tenant-scoped only": this codebase's auth model has exactly two roles,
// `owner` and `member` (`domain/auth/identity.ts`), both scoped to one tenant — there is no
// platform-operator session anywhere in the dashboard auth path. Building a system-role variant
// would mean inventing that role from nothing, which is a product decision (who gets it, how they
// authenticate) this backend task is not the place to make silently. Flagged for the founder.
// ---------------------------------------------------------------------------------------------

export type QuarantineDiagnosticSummary = {
  windowHours: number;
  total: number;
  /** Keyed by `WouldHaveBeen | 'unknown'` — `'unknown'` covers rows from before this feature
   *  shipped, which carry no diagnostic at all. */
  counts: Record<string, number>;
  /** Distinct authserv-ids observed on quarantined messages in the window — compare against
   *  `configuredAuthservId` before trusting `MAILGUN_INBOUND_AUTHSERV_ID` in production. */
  observedAuthservIds: string[];
  configuredAuthservId: string;
};

export async function summarizeQuarantineDiagnostics(
  tx: Tx, windowHours: number, now: Date, configuredAuthservId: string,
): Promise<QuarantineDiagnosticSummary> {
  const since = new Date(now.getTime() - Math.min(Math.max(windowHours, 1), 24 * 30) * 3_600_000);

  const counted = await tx.query<{ would_have_been: string | null; n: string }>(
    `SELECT would_have_been, count(*)::text AS n FROM inbound_quarantine
      WHERE created_at >= $1 GROUP BY would_have_been`, [since]);
  const authservIds = await tx.query<{ observed_authserv_id: string }>(
    `SELECT DISTINCT observed_authserv_id FROM inbound_quarantine
      WHERE created_at >= $1 AND observed_authserv_id IS NOT NULL
      ORDER BY observed_authserv_id`, [since]);

  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of counted.rows) {
    const n = Number(row.n);
    counts[row.would_have_been ?? 'unknown'] = n;
    total += n;
  }

  return {
    windowHours, total, counts,
    observedAuthservIds: authservIds.rows.map((r) => r.observed_authserv_id),
    configuredAuthservId,
  };
}

// ---------------------------------------------------------------------------------------------
// The approval queue (tab 2) — A3's allowlist-or-confirm, with a human in the loop
// ---------------------------------------------------------------------------------------------

export type ApprovalRow = {
  id: string;
  requestedAt: string;
  requesterEmail: string;
  fileId: string;
  fileName: string;
  /** Always `pass`: the table's CHECK makes a non-verified request unrepresentable (AC-I2/AC-F3). */
  dmarc: string;
  trustBasis: string;
};

export async function listApprovals(tx: Tx, limit = 100): Promise<ApprovalRow[]> {
  const r = await tx.query<{
    id: string; created_at: Date; requester_email: string; file_id: string; file_name: string;
    dmarc_result: string; trust_basis: string;
  }>(
    `SELECT r.id, r.created_at, r.requester_email::text AS requester_email, r.file_id,
            f.name AS file_name, r.dmarc_result::text AS dmarc_result,
            r.trust_basis::text AS trust_basis
       FROM file_requests r
       JOIN files f ON f.tenant_id = r.tenant_id AND f.id = r.file_id
      WHERE r.state = 'pending_confirmation' AND r.trust_basis = 'unknown'
      ORDER BY r.created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
  return r.rows.map((row) => ({
    id: row.id,
    requestedAt: row.created_at.toISOString(),
    requesterEmail: row.requester_email,
    fileId: row.file_id,
    fileName: row.file_name,
    dmarc: row.dmarc_result,
    trustBasis: row.trust_basis,
  }));
}

/**
 * The seam for actually sending the file once the owner approves.
 *
 * Delivery is Phase 6's (`domain/filerequest/`), built by another engineer in a parallel
 * worktree, so this module does not reach into it. Approving therefore does two things it fully
 * owns — upgrades the trust basis and, optionally, remembers the address — and then calls this
 * hook if one is wired. **When no hook is wired the request stays `pending_confirmation` and the
 * result says `approved_awaiting_delivery`, which is what the UI renders.** That is the "partial
 * success is shown as partial" rule of §2.6 applied to a phase boundary: telling the owner
 * "sent" when nothing was sent is the single failure mode this product cannot afford.
 */
export type FileDeliveryHook = (
  tx: Tx, request: { id: string; fileId: string; requesterEmail: string; tenantId: string },
) => Promise<{ delivered: boolean }>;

export type ApprovalResult =
  | { kind: 'approved'; delivered: boolean }
  | { kind: 'rejected' }
  | { kind: 'not_found' };

export async function approveRequest(
  tx: Tx,
  input: {
    tenantId: string; requestId: string; remember: boolean;
    actorUserId: string; actorEmail: string; at: Date;
  },
  deliver?: FileDeliveryHook,
): Promise<ApprovalResult> {
  const r = await tx.query<{ id: string; file_id: string; requester_email: string }>(
    `SELECT id, file_id, requester_email::text AS requester_email FROM file_requests
      WHERE id = $1 AND state = 'pending_confirmation'`, [input.requestId]);
  const request = r.rows[0];
  if (!request) return { kind: 'not_found' };

  // A3: an approved requester is `confirmed` — the owner vouched for them, which is the same
  // trust level a reply-"כן" produces. `allowlist` is stronger and is only reached by the
  // explicit "remember this address" tick, so a one-off approval cannot silently become standing
  // permission.
  const trustBasis = input.remember ? 'allowlist' : 'confirmed';
  await tx.query(
    `UPDATE file_requests SET trust_basis = $2::requester_trust WHERE id = $1`,
    [request.id, trustBasis]);

  if (input.remember) {
    await tx.query(
      `INSERT INTO requester_allowlist (tenant_id, email, note, created_by)
       VALUES ($1,$2::citext,$3,$4) ON CONFLICT (tenant_id, email) DO NOTHING`,
      [input.tenantId, request.requester_email, 'approved from the dashboard queue', input.actorUserId]);
  }

  const outcome = deliver
    ? await deliver(tx, {
      id: request.id, fileId: request.file_id,
      requesterEmail: request.requester_email, tenantId: input.tenantId,
    })
    : { delivered: false };

  await audit(tx, {
    tenantId: input.tenantId, action: 'file_request.approved',
    decision: outcome.delivered ? 'granted' : 'accepted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    trustBasis, fileId: request.file_id, subjectType: 'file_request', subjectId: request.id,
    detail: { requester: request.requester_email, remembered: input.remember, delivered: outcome.delivered },
  });

  return { kind: 'approved', delivered: outcome.delivered };
}

export async function rejectRequest(
  tx: Tx,
  input: { tenantId: string; requestId: string; actorUserId: string; actorEmail: string; at: Date },
): Promise<ApprovalResult> {
  const r = await tx.query<{ id: string; file_id: string; requester_email: string }>(
    `UPDATE file_requests
        SET state = 'denied', denial_reason = 'rejected by the owner', resolved_at = $2
      WHERE id = $1 AND state = 'pending_confirmation'
      RETURNING id, file_id, requester_email::text AS requester_email`,
    [input.requestId, input.at]);
  const request = r.rows[0];
  if (!request) return { kind: 'not_found' };

  await audit(tx, {
    tenantId: input.tenantId, action: 'file_request.rejected', decision: 'denied',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    fileId: request.file_id, subjectType: 'file_request', subjectId: request.id,
    detail: { requester: request.requester_email },
  });
  return { kind: 'rejected' };
}
