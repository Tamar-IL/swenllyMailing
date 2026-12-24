/**
 * apps/api/src/domain/dashboard/subscribers.ts — the list, the detail, the consent certificate,
 * and F1's one-click "mark as removed".
 *
 * Three things in here are load-bearing beyond "read some rows":
 *
 *  1. **The TTL countdown is data, not decoration.** `pending_expires_at` is returned on every
 *     PENDING row so §2.2 can render `יימחק בעוד 4 ימים אם לא יאשר`. AC-S5 deletes those rows;
 *     showing the deadline turns a silent data loss into a stated promise. Never compute the
 *     remaining days on the server — the client renders it against its own clock so it stays
 *     correct on a screen left open.
 *
 *  2. **The consent certificate reads ONE view.** `v_consent_proof` carries the two raw texts as
 *     of migration 0030 (decision B1), so there is a single `security_invoker` read path for the
 *     evidence object rather than a view for half the fields and a table for the half that
 *     matters legally.
 *
 *  3. **`markUnsubscribed` is F1's third leg and it must do the FULL unsubscribe.** A recipient
 *     who replies "הסר" to a broadcast lands in the OWNER's mailbox, not ours, so this control is
 *     in practice the primary unsubscribe path in the product (UX §8 concern 5). Doing only half
 *     of it — flipping the status without the suppression, or without revoking consent, or
 *     without the acknowledgement mail — would leave a person who asked to be removed reachable
 *     by the next broadcast. So it performs exactly the same four writes as the inbound path in
 *     `domain/subscribe/unsubscribe.ts`, and the audit row differs only in naming a human actor.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { revokeConsent } from '../consent/records.ts';
import { enqueueMail } from '../mail/send.ts';

export type SubscriberStatus = 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED';
export const SUBSCRIBER_STATUSES: readonly SubscriberStatus[] =
  ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED'];

export type SubscriberRow = {
  id: string;
  email: string;
  /**
   * Always `null` today, and deliberately so — UX §8 concern 11: the only name we could have
   * comes from an attacker-controllable `From` display name, so we never invent one. The field
   * exists because the column in §2.2 exists; the client renders `—`.
   */
  name: string | null;
  status: SubscriberStatus;
  source: string;
  isTest: boolean;
  activatedAt: string | null;
  unsubscribedAt: string | null;
  pendingExpiresAt: string | null;
  createdAt: string;
  /** §2.2's `הודעה אחרונה` column: the outcome of the most recent broadcast addressed to them. */
  lastMessage: { status: string; at: string } | null;
};

export type SubscriberPage = { rows: SubscriberRow[]; nextCursor: string | null; total: number };

type RawRow = {
  id: string; email: string; status: string; source: string; is_test: boolean;
  activated_at: Date | null; unsubscribed_at: Date | null; pending_expires_at: Date | null;
  created_at: Date; last_status: string | null; last_at: Date | null;
};

const toRow = (r: RawRow): SubscriberRow => ({
  id: r.id,
  email: r.email,
  name: null,
  status: r.status as SubscriberStatus,
  source: r.source,
  isTest: r.is_test,
  activatedAt: r.activated_at?.toISOString() ?? null,
  unsubscribedAt: r.unsubscribed_at?.toISOString() ?? null,
  pendingExpiresAt: r.pending_expires_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
  lastMessage: r.last_status && r.last_at ? { status: r.last_status, at: r.last_at.toISOString() } : null,
});

/**
 * The list behind §2.2's status tabs.
 *
 * `search` is a substring match on the address, and it is deliberately generous: §2.2 requires
 * that an owner can paste an address straight out of a "הסר" reply into the box and reach the
 * `סמן כמוסר` button. `LIKE` with escaped wildcards, not a regex — `%` and `_` typed by a user
 * must be literal characters, and `citext` makes it case-insensitive without `lower()` defeating
 * the index.
 */
export async function listSubscribers(
  tx: Tx,
  opts: { status?: SubscriberStatus | null; search?: string | null; cursor?: string | null; limit?: number } = {},
): Promise<SubscriberPage> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const search = opts.search?.trim()
    ? `%${opts.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    : null;

  const total = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscribers
      WHERE is_test = false
        AND ($1::text IS NULL OR status = $1::subscriber_status)
        AND ($2::text IS NULL OR email::text ILIKE $2 ESCAPE '\\')`,
    [opts.status ?? null, search]);

  const r = await tx.query<RawRow>(
    `SELECT s.id, s.email::text AS email, s.status::text AS status, s.source::text AS source,
            s.is_test, s.activated_at, s.unsubscribed_at, s.pending_expires_at, s.created_at,
            last.status::text AS last_status, last.at AS last_at
       FROM subscribers s
       LEFT JOIN LATERAL (
         SELECT br.status,
                coalesce(br.delivered_at, br.failed_at, br.sent_at, br.queued_at) AS at
           FROM broadcast_recipients br
          WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id
          ORDER BY br.queued_at DESC LIMIT 1
       ) last ON true
      WHERE s.is_test = false
        AND ($1::text IS NULL OR s.status = $1::subscriber_status)
        AND ($2::text IS NULL OR s.email::text ILIKE $2 ESCAPE '\\')
        AND ($3::timestamptz IS NULL OR s.created_at < $3::timestamptz)
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT $4`,
    [opts.status ?? null, search, opts.cursor ?? null, limit + 1]);

  const rows = r.rows.slice(0, limit).map(toRow);
  const nextCursor = r.rows.length > limit ? (rows[rows.length - 1]?.createdAt ?? null) : null;
  return { rows, nextCursor, total: Number(total.rows[0]?.n ?? '0') };
}

export async function findSubscriber(tx: Tx, id: string): Promise<SubscriberRow | null> {
  const r = await tx.query<RawRow>(
    `SELECT s.id, s.email::text AS email, s.status::text AS status, s.source::text AS source,
            s.is_test, s.activated_at, s.unsubscribed_at, s.pending_expires_at, s.created_at,
            NULL::text AS last_status, NULL::timestamptz AS last_at
       FROM subscribers s WHERE s.id = $1`, [id]);
  const row = r.rows[0];
  return row ? toRow(row) : null;
}

// ---------------------------------------------------------------------------------------------
// The consent certificate (UX §2.3, AC-S3)
// ---------------------------------------------------------------------------------------------

export type ConsentProof = {
  subscriberId: string;
  email: string;
  status: SubscriberStatus;
  consentRecordId: string | null;
  /** The mode in force WHEN THEY JOINED, not the tenant's mode today. */
  mode: 'double_opt_in' | 'single_opt_in' | null;
  state: 'pending' | 'confirmed' | 'revoked' | null;
  requestedAt: string | null;
  requestFromAddress: string | null;
  requestDmarc: string | null;
  requestRawText: string | null;
  confirmedAt: string | null;
  confirmationFromAddress: string | null;
  confirmationDmarc: string | null;
  confirmationRawText: string | null;
  retainUntil: string | null;
  /**
   * RT3-02 (AI red team, pass 3), migration 0161: `'dmarc_verified'` (the ordinary path) or
   * `'operator_release'`. The certificate screen must render THIS, and `releasedByUserId`/
   * `releasedAt` below, INSTEAD OF a verified badge whenever it is `'operator_release'` — a
   * released record is an audited override, never a DMARC pass, however `requestDmarc` reads.
   */
  trustBasis: 'dmarc_verified' | 'operator_release';
  /**
   * FT-2 M10: `'owner_attestation'` means the REQUEST leg is the OWNER'S statement (the exact
   * attestation text is in `requestRawText`), not a message the person sent. The certificate must
   * render it as "the owner stated ..." and never with a verified-request badge: `requestDmarc` is
   * `'absent'` by constraint. The CONFIRMATION leg of such a record is still the person's own
   * DMARC-verified "כן". `consentBasis` is the owner's stated basis (paper form, ...).
   */
  requestKind: 'inbound_email' | 'owner_attestation';
  consentBasis: string | null;
  releasedByUserId: string | null;
  releasedAt: string | null;
  /** Gap list item 2: `releasedByUserId` resolved to a name — `null` until a release ever touches
   *  this record. The certificate (`components/evidence.tsx`'s `ReleaseNotice`) renders this
   *  instead of the bare uuid it used to be limited to. */
  releasedBy: { userId: string; displayName: string; email: string } | null;
  /**
   * §5.2: "if proof is missing, the UI's only suggestion is removal — never send anyway".
   * Computed here so every surface agrees on what "complete" means.
   */
  complete: boolean;
};

export async function readConsentProof(tx: Tx, subscriberId: string): Promise<ConsentProof | null> {
  const r = await tx.query<{
    subscriber_id: string; email: string; status: string; consent_record_id: string | null;
    mode: string | null; consent_state: string | null; requested_at: Date | null;
    request_from_address: string | null; request_dmarc: string | null; request_raw_text: string | null;
    confirmed_at: Date | null; confirmation_from_address: string | null;
    confirmation_dmarc: string | null; confirmation_raw_text: string | null; retain_until: Date | null;
    trust_basis: string | null; released_by_user_id: string | null; released_at: Date | null;
    request_kind: string | null; consent_basis: string | null;
    released_by_display_name: string | null; released_by_email: string | null;
  }>(
    `SELECT v.subscriber_id, v.email::text AS email, v.status::text AS status, v.consent_record_id,
            v.mode::text AS mode, v.consent_state::text AS consent_state, v.requested_at,
            v.request_from_address::text AS request_from_address, v.request_dmarc::text AS request_dmarc,
            v.request_raw_text, v.confirmed_at,
            v.confirmation_from_address::text AS confirmation_from_address,
            v.confirmation_dmarc::text AS confirmation_dmarc, v.confirmation_raw_text, v.retain_until,
            v.trust_basis::text AS trust_basis, v.released_by_user_id, v.released_at,
            v.request_kind::text AS request_kind, v.consent_basis::text AS consent_basis,
            ub.display_name AS released_by_display_name, ub.email::text AS released_by_email
       FROM v_consent_proof v
       LEFT JOIN users ub ON ub.id = v.released_by_user_id
      WHERE v.subscriber_id = $1`,
    [subscriberId]);
  const row = r.rows[0];
  if (!row) return null;

  const singleOptIn = row.mode === 'single_opt_in';
  // `v_consent_proof` LEFT JOINs consent_records (migration 0181, QA2-01: a LATERAL pick of the
  // live confirmed row, or else the most recent non-revoked one — a pending, possibly released,
  // request is visible too, not gated on `state = 'confirmed'` alone) — so a subscriber with NO
  // consent_records row at ALL (never requested, or its one row was revoked) carries
  // `trust_basis: null`. Default to the ordinary value rather than a third state the UI would
  // have to special-case; `complete` is already `false` in that case regardless.
  const trustBasis = (row.trust_basis as ConsentProof['trustBasis'] | null) ?? 'dmarc_verified';
  const releasedByOperator = trustBasis === 'operator_release';
  return {
    subscriberId: row.subscriber_id,
    email: row.email,
    status: row.status as SubscriberStatus,
    consentRecordId: row.consent_record_id,
    mode: (row.mode as ConsentProof['mode']) ?? null,
    state: (row.consent_state as ConsentProof['state']) ?? null,
    requestedAt: row.requested_at?.toISOString() ?? null,
    requestFromAddress: row.request_from_address,
    requestDmarc: row.request_dmarc,
    requestRawText: row.request_raw_text,
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    confirmationFromAddress: row.confirmation_from_address,
    confirmationDmarc: row.confirmation_dmarc,
    confirmationRawText: row.confirmation_raw_text,
    retainUntil: row.retain_until?.toISOString() ?? null,
    trustBasis,
    requestKind: row.request_kind === 'owner_attestation' ? 'owner_attestation' : 'inbound_email',
    consentBasis: row.consent_basis,
    releasedByUserId: row.released_by_user_id,
    releasedAt: row.released_at?.toISOString() ?? null,
    releasedBy: row.released_by_user_id
      ? {
        userId: row.released_by_user_id,
        displayName: row.released_by_display_name ?? '',
        email: row.released_by_email ?? '',
      }
      : null,
    // RT3-02 fix: an `operator_release` row satisfies the evidence requirement through the
    // OVERRIDE, never by a forged `pass` — `requestDmarc`/`confirmationDmarc` keep reporting the
    // REAL verdict (e.g. `fail`) and `complete` is true only because the release itself is
    // recorded (`releasedByOperator`), which is exactly the fact the certificate must show
    // instead of a verified badge. Under single opt-in there IS no confirmation half and its
    // absence is not a gap; under double opt-in a missing confirmation text means the evidence
    // AC-S3 names is incomplete.
    complete: row.consent_state === 'confirmed'
      && row.request_raw_text !== null
      && (row.request_dmarc === 'pass' || releasedByOperator || row.request_kind === 'owner_attestation')
      && (singleOptIn
        || (row.confirmation_raw_text !== null && (row.confirmation_dmarc === 'pass' || releasedByOperator))),
  };
}

// ---------------------------------------------------------------------------------------------
// F1 — "סמן כמוסר · ביקש/ה להסיר"
// ---------------------------------------------------------------------------------------------

export type MarkUnsubscribedResult =
  | { kind: 'unsubscribed' }
  | { kind: 'already_unsubscribed' }
  | { kind: 'not_found' };

/**
 * The dashboard half of decision F1. Mirrors `domain/subscribe/unsubscribe.ts` write for write:
 * status, a REVERSIBLE suppression, consent revocation, and one acknowledgement mail.
 *
 * `permanent = false` on the suppression is not a detail. It is what keeps §4.3's promise —
 * "if this was a mistake, reply הצטרפות" — true: a permanent row would make the
 * `subscribers_guard_status` trigger refuse a genuine later re-opt-in, and the copy would be a
 * lie the schema enforced.
 */
export async function markUnsubscribed(
  tx: Tx, queue: Queue,
  input: { tenantId: string; subscriberId: string; actorUserId: string; actorEmail: string; at: Date },
): Promise<MarkUnsubscribedResult> {
  const r = await tx.query<{ id: string; email: string; status: string }>(
    `SELECT id, email::text AS email, status::text AS status FROM subscribers WHERE id = $1`,
    [input.subscriberId]);
  const subscriber = r.rows[0];
  // RLS already made another tenant's id invisible; this is the same 404 for "no such row".
  if (!subscriber) return { kind: 'not_found' };

  if (subscriber.status === 'UNSUBSCRIBED') {
    await audit(tx, {
      tenantId: input.tenantId, action: 'dashboard.subscriber_unsubscribed', decision: 'noop',
      actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
      subscriberId: subscriber.id, detail: { reason: 'already_unsubscribed', subject: subscriber.email },
    });
    return { kind: 'already_unsubscribed' };
  }

  // Code review M3 (same class, applied here): the plain status check above can pass for two
  // concurrent callers before either commits (e.g. a dashboard double-click racing the inbound
  // "הסר" path for the same subscriber). The WHERE-guard's rowcount is what actually decides the
  // race; the loser must take the "already unsubscribed" path, not re-run the suppression insert,
  // the revoke, and a second acknowledgement enqueue past the day-scoped idempotency key.
  const applied = await tx.query(
    `UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = $2 WHERE id = $1 AND status <> 'UNSUBSCRIBED'`,
    [subscriber.id, tx.now?.() ?? null]);
  if ((applied.rowCount ?? 0) === 0) {
    await audit(tx, {
      tenantId: input.tenantId, action: 'dashboard.subscriber_unsubscribed', decision: 'noop',
      actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
      subscriberId: subscriber.id, detail: { reason: 'lost_unsubscribe_race', subject: subscriber.email },
    });
    return { kind: 'already_unsubscribed' };
  }

  await tx.query(
    `INSERT INTO suppressions (tenant_id, email, reason, permanent, source, detail)
     VALUES ($1,$2::citext,'unsubscribe',false,'dashboard',$3::jsonb)
     ON CONFLICT (tenant_id, email) DO UPDATE
       SET reason = CASE WHEN suppressions.permanent
                         THEN suppressions.reason ELSE 'unsubscribe'::suppression_reason END`,
    [input.tenantId, subscriber.email, JSON.stringify({ actorUserId: input.actorUserId })]);

  await revokeConsent(tx, input.tenantId, subscriber.id, input.at, 'unsubscribe');

  // §2.2: "נשלח אליו אישור הסרה" — the dialog promises it, so the write path must send it. The
  // idempotency key is per day, matching the inbound path, so a double-click cannot double-mail.
  await enqueueMail(tx, queue, {
    templateId: 'unsubscribe_ack', to: subscriber.email, tenantId: input.tenantId,
    replyTo: { kind: 'bare' }, at: input.at.toISOString(), params: {},
    auditSubscriberId: subscriber.id,
  }, { idempotencyKey: `unsub-ack:${subscriber.id}:${input.at.toISOString().slice(0, 10)}` });

  await audit(tx, {
    tenantId: input.tenantId, action: 'dashboard.subscriber_unsubscribed', decision: 'granted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail,
    subscriberId: subscriber.id, detail: { subject: subscriber.email, source: 'dashboard' },
  });

  return { kind: 'unsubscribed' };
}
