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

/** Who released a row, resolved (not a bare uuid) — release-UI gap list item 2. Joined via
 *  `db/policies/rls.sql`'s `tenant_member_read` policy on `users`, which refuses to resolve a
 *  foreign tenant's account even if `released_by` somehow named one (defense in depth: an
 *  ordinary release can only ever write an id from the caller's own tenant in the first place). */
export type ReleasedByUser = { userId: string; displayName: string; email: string };

/**
 * RT3-03 (AI red team, pass 3): `id` stays `inbound_messages.id` for backward compatibility with
 * every other consumer of `InboundRow` (the "all" tab reuses the same shape) — `quarantineId` is
 * the NEW, additive field, and it is `inbound_quarantine.id`, the id `POST
 * /api/inbound/quarantine/:id/release|dismiss` actually resolves. Before this field existed, the
 * only id a client could read off this row (`id`) was the WRONG one for those two routes — every
 * such call was a 404, for every row, always (RT3-03). See `docs/32-api.md` §8 for the documented
 * contract: release/dismiss take `quarantineId`, never `id`.
 *
 * Gap list item 1: `releasedAt`/`dismissedAt`/`releasedBy`/`releaseOutcome` are additive — before
 * this, `listQuarantine` never filtered a disposed row out of the list, but the disposition
 * itself was nowhere in the response, so `apps/web/src/pages/Inbound.tsx` could only show it for
 * the rest of the session that just performed the action, never on a reload. `releaseOutcome` is
 * `null` until a release records one (migration 0180) — including the documented residual where
 * dispatch throws after the row is already marked released.
 */
export type QuarantineRow = InboundRow & {
  quarantineId: string; reason: string; quarantinedAt: string;
  releasedAt: string | null;
  dismissedAt: string | null;
  releasedBy: ReleasedByUser | null;
  releaseOutcome: { intent: string; detail: string } | null;
};

export async function listQuarantine(tx: Tx, limit = 100): Promise<QuarantineRow[]> {
  const r = await tx.query<RawInbound & {
    quarantine_id: string; reason: string; created_at: Date;
    released_at: Date | null; dismissed_at: Date | null;
    release_intent: string | null; release_detail: string | null;
    released_by_user_id: string | null; released_by_display_name: string | null;
    released_by_email: string | null;
  }>(
    `SELECT m.id, m.received_at, m.from_address::text AS from_address, m.recipient, m.subject,
            m.intent, m.status::text AS status, m.dmarc::text AS dmarc, m.purged_at,
            q.id AS quarantine_id, q.reason, q.created_at,
            q.released_at, q.dismissed_at, q.release_intent, q.release_detail,
            ub.id AS released_by_user_id, ub.display_name AS released_by_display_name,
            ub.email::text AS released_by_email
       FROM inbound_quarantine q
       JOIN inbound_messages m ON m.id = q.inbound_message_id
       LEFT JOIN users ub ON ub.id = q.released_by
      ORDER BY q.created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
  return r.rows.map((row) => ({
    ...toInbound(row), quarantineId: row.quarantine_id, reason: row.reason,
    quarantinedAt: row.created_at.toISOString(),
    releasedAt: row.released_at?.toISOString() ?? null,
    dismissedAt: row.dismissed_at?.toISOString() ?? null,
    releasedBy: row.released_by_user_id
      ? {
        userId: row.released_by_user_id,
        displayName: row.released_by_display_name ?? '',
        email: row.released_by_email ?? '',
      }
      : null,
    releaseOutcome: row.release_intent !== null && row.release_detail !== null
      ? { intent: row.release_intent, detail: row.release_detail }
      : null,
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

/**
 * RT3-01 (AI red team, pass 3) / critic N-2: per-id provenance, never a bare string list an
 * operator could mistake for a recommendation. `source` names the channel
 * (`domain/inbound/diagnostics.ts#AuthservIdSource`); `messageCount` and `distinctSenderDomains`
 * let an operator tell "one message from one domain" from "a campaign"; `headerCorroborated` is
 * true only when EVERY `provider_field` message carrying this id was also accompanied by an
 * agreeing header — false (the common case while it has never happened even once) is the N-2
 * alarm: a field-only pass with no corroborating header ever is exactly the shape this codebase
 * cannot otherwise tell apart from a sender who copied the field verbatim.
 */
export type AuthservIdProvenance = {
  authservId: string;
  source: 'provider_field' | 'provider_header';
  messageCount: number;
  distinctSenderDomains: number;
  headerCorroborated: boolean;
};

/** The untrusted mirror of `AuthservIdProvenance`, for ids read back out of REJECTED sender text —
 *  never a `headerCorroborated` field, because "corroboration" is meaningless for a claim this
 *  codebase never trusted in the first place. */
export type ClaimedAuthservId = {
  authservId: string;
  messageCount: number;
  distinctSenderDomains: number;
};

export type QuarantineDiagnosticSummary = {
  windowHours: number;
  total: number;
  /** RT4-01 rule 3 (fix round 7A): the deployment's REAL `INBOUND_AUTHRESULTS_VERIFIED` — so the
   *  dashboard can state the bulk-release button's precondition instead of only failing after the
   *  operator tries it. `POST /api/inbound/quarantine/release` refuses (`409`) while this is
   *  `false`, independent of anything computed below. */
  authresultsVerified: boolean;
  /** Keyed by `WouldHaveBeen | 'unknown'` — `'unknown'` covers rows from before this feature
   *  shipped, which carry no diagnostic at all. */
  counts: Record<string, number>;
  /**
   * RT3-01/N-2 fix: PROVIDER-SOURCED ids only (`observed_authserv_id_source` in
   * `('provider_field','provider_header')`) — the only channel corroborated by a checkable claim
   * of origin. Compare against `configuredAuthservId` before trusting
   * `MAILGUN_INBOUND_AUTHSERV_ID` in production; even then, see `docs/30-runbook.md` §2 step 4 for
   * the live verification this list cannot substitute for.
   */
  observedAuthservIds: AuthservIdProvenance[];
  /**
   * RT3-01/N-2: ids read back out of a REJECTED, sender-authored claim — an unauthenticated
   * stranger's own header text, verbatim. Never provider evidence. The runbook says explicitly
   * never to configure `MAILGUN_INBOUND_AUTHSERV_ID` from a value in this bucket.
   */
  claimedBySendersUntrusted: ClaimedAuthservId[];
  configuredAuthservId: string;
};

export async function summarizeQuarantineDiagnostics(
  tx: Tx, windowHours: number, now: Date, configuredAuthservId: string, authresultsVerified: boolean,
): Promise<QuarantineDiagnosticSummary> {
  const since = new Date(now.getTime() - Math.min(Math.max(windowHours, 1), 24 * 30) * 3_600_000);

  const counted = await tx.query<{ would_have_been: string | null; n: string }>(
    `SELECT would_have_been, count(*)::text AS n FROM inbound_quarantine
      WHERE created_at >= $1 GROUP BY would_have_been`, [since]);

  // RT3-01/N-2: grouped by (id, source) — the DISTINCT sender-domain count and the "was a header
  // EVER seen alongside this id" alarm both need the underlying messages, not just the id string.
  const provenance = await tx.query<{
    observed_authserv_id: string; observed_authserv_id_source: string;
    n: string; domains: string; corroborated: boolean;
  }>(
    `SELECT q.observed_authserv_id, q.observed_authserv_id_source,
            count(*)::text AS n,
            count(DISTINCT m.from_domain)::text AS domains,
            bool_and(q.observed_authserv_header_corroborated
                     OR q.observed_authserv_id_source <> 'provider_field') AS corroborated
       FROM inbound_quarantine q
       JOIN inbound_messages m ON m.id = q.inbound_message_id
      WHERE q.created_at >= $1 AND q.observed_authserv_id IS NOT NULL
      GROUP BY q.observed_authserv_id, q.observed_authserv_id_source
      ORDER BY q.observed_authserv_id_source, q.observed_authserv_id`, [since]);

  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of counted.rows) {
    const n = Number(row.n);
    counts[row.would_have_been ?? 'unknown'] = n;
    total += n;
  }

  const observedAuthservIds: AuthservIdProvenance[] = [];
  const claimedBySendersUntrusted: ClaimedAuthservId[] = [];
  for (const row of provenance.rows) {
    if (row.observed_authserv_id_source === 'sender_claimed') {
      claimedBySendersUntrusted.push({
        authservId: row.observed_authserv_id,
        messageCount: Number(row.n), distinctSenderDomains: Number(row.domains),
      });
    } else {
      observedAuthservIds.push({
        authservId: row.observed_authserv_id,
        source: row.observed_authserv_id_source as 'provider_field' | 'provider_header',
        messageCount: Number(row.n), distinctSenderDomains: Number(row.domains),
        // `bool_and` above is vacuously true for `provider_header` rows (the OR short-circuits) —
        // corroboration by a header is only a meaningful question for a `provider_field` reading.
        headerCorroborated: row.observed_authserv_id_source === 'provider_field' && row.corroborated,
      });
    }
  }

  return {
    windowHours, total, counts, observedAuthservIds, claimedBySendersUntrusted, configuredAuthservId,
    authresultsVerified,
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
  /**
   * RT3-02 (AI red team, pass 3): NOT always `pass` any more. The table's CHECK
   * (`file_requests_dmarc_result_check`, migration 0162) still makes a non-verified request
   * unrepresentable UNLESS `authTrustBasis === 'operator_release'` — an operator-released row
   * carries its REAL dmarc result (e.g. `fail`) here, never a laundered `pass`.
   */
  dmarc: string;
  trustBasis: string;
  /** RT3-02: `'dmarc_verified'` (the ordinary path) or `'operator_release'` — migration 0162's
   *  `auth_trust_basis`. Render this, not the `dmarc` column alone, as the AC-F7 ledger's
   *  verification badge: an `operator_release` row is an audited override, never a DMARC pass. */
  authTrustBasis: 'dmarc_verified' | 'operator_release';
  releasedByUserId: string | null;
  releasedAt: string | null;
  /** Gap list item 2: `releasedByUserId` resolved to a name, via the same tenant-scoped `users`
   *  join `listQuarantine`/`readConsentProof` use — `null` until a release ever touches this row. */
  releasedBy: ReleasedByUser | null;
};

export async function listApprovals(tx: Tx, limit = 100): Promise<ApprovalRow[]> {
  const r = await tx.query<{
    id: string; created_at: Date; requester_email: string; file_id: string; file_name: string;
    dmarc_result: string; trust_basis: string; auth_trust_basis: string;
    released_by_user_id: string | null; released_at: Date | null;
    released_by_display_name: string | null; released_by_email: string | null;
  }>(
    `SELECT r.id, r.created_at, r.requester_email::text AS requester_email, r.file_id,
            f.name AS file_name, r.dmarc_result::text AS dmarc_result,
            r.trust_basis::text AS trust_basis, r.auth_trust_basis::text AS auth_trust_basis,
            r.released_by_user_id, r.released_at,
            ub.display_name AS released_by_display_name, ub.email::text AS released_by_email
       FROM file_requests r
       JOIN files f ON f.tenant_id = r.tenant_id AND f.id = r.file_id
       LEFT JOIN users ub ON ub.id = r.released_by_user_id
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
    authTrustBasis: row.auth_trust_basis as ApprovalRow['authTrustBasis'],
    releasedByUserId: row.released_by_user_id,
    releasedAt: row.released_at?.toISOString() ?? null,
    releasedBy: row.released_by_user_id
      ? {
        userId: row.released_by_user_id,
        displayName: row.released_by_display_name ?? '',
        email: row.released_by_email ?? '',
      }
      : null,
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
