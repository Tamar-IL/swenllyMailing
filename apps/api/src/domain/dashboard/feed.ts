/**
 * apps/api/src/domain/dashboard/feed.ts — the activity feed (UX §2.1D, legibility mechanism L1).
 *
 * THE RULE THIS FILE EXISTS TO OBEY, from UX §2.1D verbatim:
 *
 *   > the feed API returns a TYPED EVENT, the client renders the sentence — do not send
 *   > pre-rendered prose from the server.
 *
 * So nothing below contains a Hebrew string. The server's job is to turn `audit_log` rows into a
 * closed set of event types with their parameters; the Hebrew sentence templates live in
 * `apps/web/src/i18n/he.ts` where a designer can read them next to each other. The payoff is
 * concrete rather than architectural: the sentence forms are shared by the feed, the subscriber
 * timeline and the self-test narration, and if the server rendered them, the same event would
 * arrive as three slightly different sentences.
 *
 * THE SECOND RULE, and the one a reviewer should check: **an unmapped audit action is not
 * rendered.** `audit_log.action` is a free-text column and other phases add to it; a feed that
 * fell back to printing the raw action would put `file_request.approved` — English, snake_case,
 * jargon — in front of a Hebrew-first, non-technical owner. Unknown actions are dropped from the
 * feed and stay in the audit trail, which is where an operator looks. That is a deliberate
 * information loss with a named owner: adding an event type here is how a new phase gets into
 * the feed, and the map below is the contract the broadcast and file engineers build against.
 */
import type { Tx } from '../../db/pool.ts';
import type { Verdict } from '../../ports/types.ts';
import type { MachineReplyTo } from '../tenant/senderIdentity.ts';

/**
 * QA-02: `detail.replyTo` on a `mail.sent` audit row is the `MachineReplyTo` slot the message was
 * ACTUALLY built with (`jobs/handlers/sendMail.ts`). Rows written before this fix carry no such
 * field — `findSentMessage` below treats that absence as "unknown", never as `bare`, so an old
 * row's echo says it cannot show a Reply-To rather than fabricating a plausible-looking wrong one.
 */
function parseMachineReplyTo(value: unknown): MachineReplyTo | null {
  if (typeof value !== 'object' || value === null) return null;
  const kind = (value as Record<string, unknown>)['kind'];
  if (kind === 'bare' || kind === 'owner') return { kind };
  if (kind === 'confirm' || kind === 'file' || kind === 'unsub') {
    const token = (value as Record<string, unknown>)['token'];
    return typeof token === 'string' && token !== '' ? { kind, token } : null;
  }
  return null;
}

/** The closed set. `apps/web/src/i18n/he.ts` must carry a sentence for every one of these. */
export type FeedEventType =
  | 'subscribe.requested'
  | 'subscribe.already_active'
  | 'subscribe.confirmed'
  | 'subscribe.expired'
  | 'subscribe.clarification_sent'
  /** The owner changed a person's name, a field or the private note. In the person's own timeline only. */
  | 'subscriber.edited'
  | 'unsubscribe'
  | 'inbound.quarantined'
  | 'inbound.rate_limited'
  | 'broadcast.sent'
  | 'broadcast.settled'
  | 'broadcast.cancelled'
  | 'broadcast.failed'
  | 'file.attached'
  | 'file.shared'
  /** Drive connection tier (architecture §3.4, orchestrator contract reconciliation): the SAME
   *  `file_share.granted` action, distinguished by `detail.degradedFrom` at read time — one event,
   *  one sentence, never folded into the ordinary `file.shared` line (UX's own "never silent"
   *  rule for a fallback). */
  | 'file.shared_fallback'
  | 'file.confirm_sent'
  | 'file.quarantined'
  | 'file.rate_limited'
  | 'file.copy_rotated'
  | 'file.approved'
  | 'file.rejected';

/** The §2.1D filter chips: `הכול · הרשמות · דיוורים · קבצים · חסימות`. */
export type FeedCategory = 'subscribe' | 'broadcast' | 'file' | 'blocked';

type Mapping = { type: FeedEventType; category: FeedCategory };

/**
 * audit action → feed event. This map IS the contract for phases 4–7: an action added to
 * `audit_log` without a row here is invisible to the owner, which is the failure mode PRD §10
 * risk 3 names. The right-hand side matches the sentence table in UX §2.1D one for one.
 */
const ACTION_MAP: Record<string, Mapping> = {
  'subscribe.requested': { type: 'subscribe.requested', category: 'subscribe' },
  'subscribe.already_active': { type: 'subscribe.already_active', category: 'subscribe' },
  'subscribe.confirmed': { type: 'subscribe.confirmed', category: 'subscribe' },
  'subscribe.purged': { type: 'subscribe.expired', category: 'subscribe' },
  'subscribe.clarification_sent': { type: 'subscribe.clarification_sent', category: 'subscribe' },
  'unsubscribe.applied': { type: 'unsubscribe', category: 'subscribe' },
  'dashboard.subscriber_unsubscribed': { type: 'unsubscribe', category: 'subscribe' },
  'subscriber.edited': { type: 'subscriber.edited', category: 'subscribe' },
  'inbound.quarantined': { type: 'inbound.quarantined', category: 'blocked' },
  'inbound.rate_limited': { type: 'inbound.rate_limited', category: 'blocked' },
  // ---- Phase 4 (broadcast engineer) ----
  'broadcast.sent': { type: 'broadcast.sent', category: 'broadcast' },
  'broadcast.settled': { type: 'broadcast.settled', category: 'broadcast' },
  'broadcast.cancelled': { type: 'broadcast.cancelled', category: 'broadcast' },
  'broadcast.failed': { type: 'broadcast.failed', category: 'broadcast' },
  // ---- Phases 5–7 (file engineer) ----
  'file.attached': { type: 'file.attached', category: 'file' },
  'file_share.attached': { type: 'file.attached', category: 'file' },
  'file_share.granted': { type: 'file.shared', category: 'file' },
  'file.shared': { type: 'file.shared', category: 'file' },
  'file_request.confirm_sent': { type: 'file.confirm_sent', category: 'file' },
  'file_request.quarantined': { type: 'file.quarantined', category: 'blocked' },
  'file_request.rate_limited': { type: 'file.rate_limited', category: 'blocked' },
  'file_copy.rotated': { type: 'file.copy_rotated', category: 'file' },
  'file_request.approved': { type: 'file.approved', category: 'file' },
  'file_request.rejected': { type: 'file.rejected', category: 'file' },
};

export const FEED_ACTIONS = Object.keys(ACTION_MAP);

/**
 * Reverse of `ACTION_MAP`: every `audit_log.action` string that renders as a given typed event.
 * `domain/digest/read.ts` uses this to COUNT window events by an indexed `action = ANY(...)`
 * aggregate rather than paging `readFeed` (RT3-07, `docs/review/28-red-team-pass3.md`) — keeping
 * the lookup here, not duplicated on the digest side, is the same "one contract" reasoning this
 * file's own header states for the feed itself: an action added to `ACTION_MAP` needs no
 * companion change anywhere that counts by type.
 */
export function actionsForEventType(type: FeedEventType): string[] {
  return FEED_ACTIONS.filter((a) => ACTION_MAP[a]!.type === type);
}

/** A message the system sent on the owner's behalf, offered as the L3 verbatim-echo disclosure. */
export type SentMessageRef = {
  /** `audit_log.id` of the `mail.sent` row. `GET /api/activity/messages/:id` re-renders it. */
  auditId: string;
  template: string;
  to: string | null;
  at: string;
};

export type FeedEvent = {
  id: string;
  at: string;
  type: FeedEventType;
  category: FeedCategory;
  actorEmail: string | null;
  subscriberId: string | null;
  broadcastId: string | null;
  fileId: string | null;
  dmarc: Verdict | null;
  /** Event-specific parameters. The client's sentence template names the keys it needs. */
  detail: Record<string, unknown>;
  /** L3: what we sent in the owner's name as a consequence of this event. */
  sentMessages: SentMessageRef[];
};

export type FeedPage = { events: FeedEvent[]; nextCursor: string | null };

type Row = {
  id: string; occurred_at: Date; action: string; decision: string | null;
  actor_email: string | null; dmarc_result: string | null; subscriber_id: string | null;
  broadcast_id: string | null; file_id: string | null; detail: Record<string, unknown>;
};

/**
 * `id::text` because `audit_log.id` is a bigint and JSON has no 64-bit integer — but note that
 * the ORDER BY below is written `audit_log.id`, QUALIFIED, on purpose. SQL lets `ORDER BY id`
 * bind to the OUTPUT column, which here is the text cast, and a lexical sort over decimal ids
 * puts row 6 after row 17. That produced a feed in the wrong order AND silently broke the L3
 * disclosure attachment, which walks the page assuming it is chronological. Qualifying the
 * column is the fix; the comment is so nobody "simplifies" it back.
 */
const SELECT = `id::text AS id, occurred_at, action, decision, actor_email::text AS actor_email,
  dmarc_result::text AS dmarc_result, subscriber_id, broadcast_id, file_id, detail`;

/**
 * One page of the feed, newest first.
 *
 * `cursor` is the `audit_log.id` of the last row already shown. The column is a monotonic
 * IDENTITY, so paging on it is stable under concurrent inserts in a way that paging on
 * `occurred_at` is not — two events in the same millisecond would otherwise be skipped or
 * repeated as the owner scrolls.
 */
export async function readFeed(
  tx: Tx,
  opts: { category?: FeedCategory | null; cursor?: string | null; limit?: number } = {},
): Promise<FeedPage> {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 200);
  const actions = opts.category
    ? FEED_ACTIONS.filter((a) => ACTION_MAP[a]!.category === opts.category)
    : FEED_ACTIONS;
  if (actions.length === 0) return { events: [], nextCursor: null };

  const r = await tx.query<Row>(
    `SELECT ${SELECT} FROM audit_log
      WHERE action = ANY($1::text[])
        -- One bulk action on 2,000 people is one line of the history tab, not 2,000 lines here. An edit of a person's
        -- details is news in their own timeline only.
        AND action <> 'subscriber.edited' AND NOT (action = 'dashboard.subscriber_unsubscribed' AND detail ? 'bulk')
        -- A "noop" is a decision the system took that changed nothing (a duplicate delivery, an
        -- already-unsubscribed address). It belongs in the audit trail; putting it in the feed
        -- would tell the owner something happened when nothing did.
        AND (decision IS NULL OR decision <> 'noop')
        AND ($2::bigint IS NULL OR audit_log.id < $2::bigint)
      ORDER BY audit_log.id DESC
      LIMIT $3`,
    [actions, opts.cursor ?? null, limit + 1],
  );

  const rows = r.rows.slice(0, limit);
  const nextCursor = r.rows.length > limit ? (rows[rows.length - 1]?.id ?? null) : null;
  if (rows.length === 0) return { events: [], nextCursor: null };

  const events: FeedEvent[] = rows.map((row) => {
    const mapping = ACTION_MAP[row.action]!;
    // Drive connection tier: the one place a single audit ACTION renders as two DIFFERENT feed
    // types, decided by `detail` rather than by the action string alone — see `FeedEventType`'s
    // own doc comment on `file.shared_fallback`.
    const type: FeedEventType = row.action === 'file_share.granted' && row.detail?.['degradedFrom'] === 'customer_drive'
      ? 'file.shared_fallback' : mapping.type;
    return {
      id: row.id,
      at: row.occurred_at.toISOString(),
      type,
      category: mapping.category,
      actorEmail: row.actor_email,
      subscriberId: row.subscriber_id,
      broadcastId: row.broadcast_id,
      fileId: row.file_id,
      dmarc: (row.dmarc_result as Verdict | null) ?? null,
      detail: row.detail ?? {},
      sentMessages: [],
    };
  });

  await attachSentMessages(tx, events);
  await attachMailState(tx, events);
  return { events, nextCursor };
}

/**
 * L3, the verbatim echo: hang each `mail.sent` row on the event that caused it.
 *
 * The join is "the newest displayed event, at or before the send, about the same person". There
 * is no causal foreign key between a decision and the mail it triggered — `send_mail` is
 * enqueued in the deciding transaction but audited when the job RUNS — so this is a heuristic,
 * and it is stated as one rather than dressed up as a join. It is bounded to the page's own time
 * range and it can only ever mis-attach a message to a neighbouring event about the SAME
 * subscriber or the same address, never to a different person's. Getting it wrong shows the
 * owner a real message we really sent under an adjacent sentence; getting it absent would hide
 * a message we sent in their name, which is the worse failure.
 */
async function attachSentMessages(tx: Tx, events: FeedEvent[]): Promise<void> {
  const oldest = events[events.length - 1]!.at;
  const newest = events[0]!.at;

  const r = await tx.query<{
    id: string; occurred_at: Date; actor_email: string | null; subscriber_id: string | null;
    detail: Record<string, unknown>;
  }>(
    `SELECT id::text AS id, occurred_at, actor_email::text AS actor_email, subscriber_id, detail
       FROM audit_log
      WHERE action = 'mail.sent'
        AND occurred_at >= $1::timestamptz
        -- a generous tail: a paced or retried job can land well after the decision
        AND occurred_at <= $2::timestamptz + interval '1 hour'
      ORDER BY occurred_at`,
    [oldest, newest],
  );

  // Oldest-first over the events makes "the newest event at or before this send" a linear scan.
  const ordered = [...events].reverse();
  for (const mail of r.rows) {
    const template = typeof mail.detail?.['template'] === 'string' ? mail.detail['template'] as string : null;
    if (!template) continue;
    let match: FeedEvent | null = null;
    for (const ev of ordered) {
      if (new Date(ev.at) > mail.occurred_at) break;
      const sameSubscriber = mail.subscriber_id !== null && ev.subscriberId === mail.subscriber_id;
      const sameAddress = mail.subscriber_id === null && mail.actor_email !== null
        && ev.actorEmail?.toLowerCase() === mail.actor_email.toLowerCase();
      if (sameSubscriber || sameAddress) match = ev;
    }
    if (!match) continue;
    match.sentMessages.push({
      auditId: mail.id, template, to: mail.actor_email, at: mail.occurred_at.toISOString(),
    });
  }
}

/** The mail each of these events speaks of. */
const MAIL_OF: Partial<Record<FeedEventType, string>> = {
  'subscribe.requested': 'subscribe_confirmation', 'subscribe.confirmed': 'welcome', unsubscribe: 'unsubscribe_ack',
  'file.confirm_sent': 'file_request_confirm', 'subscribe.clarification_sent': 'confirm_clarification',
};

/**
 * Mails that have NOT left: `waiting` (queued, or the provider said wait) or `failed` (given up), by `template address`.
 * The decision is audited when it is taken, so without this the screen would say "sent" about a mail still in the queue.
 */
export async function unsentMail(tx: Tx, addresses: readonly string[]): Promise<Map<string, 'waiting' | 'failed'>> {
  const out = new Map<string, 'waiting' | 'failed'>();
  if (addresses.length === 0) return out;
  const r = await tx.query<{ template: string; to: string; state: string }>(
    `SELECT payload ->> 'templateId' AS template, lower(payload ->> 'to') AS to, state::text AS state FROM jobs
      WHERE kind = 'send_mail' AND state IN ('queued', 'running', 'dead') AND lower(payload ->> 'to') = ANY($1::text[])
      ORDER BY (state = 'dead') DESC`, [addresses.map((a) => a.toLowerCase())]);
  for (const j of r.rows) out.set(`${j.template} ${j.to}`, j.state === 'dead' ? 'failed' : 'waiting');
  return out;
}

/** Marks the NEWEST event of each address and kind whose mail has not left. */
async function attachMailState(tx: Tx, events: FeedEvent[]): Promise<void> {
  const unsent = await unsentMail(tx, events.flatMap((e) => (e.actorEmail && MAIL_OF[e.type] ? [e.actorEmail] : [])));
  for (const e of events) {
    const template = MAIL_OF[e.type];
    if (!template || !e.actorEmail || e.sentMessages.some((m) => m.template === template)) continue;
    const key = `${template} ${e.actorEmail.toLowerCase()}`;
    const state = unsent.get(key);
    if (state) { e.detail = { ...e.detail, mailState: state }; unsent.delete(key); }
  }
}

/** The per-subscriber timeline of UX §2.3 region 3 — the same event vocabulary, one person. */
export async function readSubscriberTimeline(
  tx: Tx, subscriberId: string, limit = 100,
): Promise<FeedEvent[]> {
  const r = await tx.query<Row>(
    `SELECT ${SELECT} FROM audit_log
      WHERE subscriber_id = $1
        AND action = ANY($2::text[])
        AND (decision IS NULL OR decision <> 'noop')
      ORDER BY audit_log.id DESC LIMIT $3`,
    [subscriberId, FEED_ACTIONS, Math.min(Math.max(limit, 1), 500)],
  );
  const events = r.rows.map((row) => {
    const mapping = ACTION_MAP[row.action]!;
    return {
      id: row.id, at: row.occurred_at.toISOString(), type: mapping.type, category: mapping.category,
      actorEmail: row.actor_email, subscriberId: row.subscriber_id, broadcastId: row.broadcast_id,
      fileId: row.file_id, dmarc: (row.dmarc_result as Verdict | null) ?? null,
      detail: row.detail ?? {}, sentMessages: [] as SentMessageRef[],
    };
  });
  if (events.length > 0) { await attachSentMessages(tx, events); await attachMailState(tx, events); }
  return events;
}

/** Look one `mail.sent` row up so the L3 disclosure can re-render exactly that message. */
export async function findSentMessage(
  tx: Tx, auditId: string,
): Promise<{
  template: string; to: string | null; at: Date; subscriberId: string | null;
  /** QA-02: the real slot the message was sent with, or `null` for a pre-fix row that never
   *  recorded one — the caller must NOT default that to `bare`, only report unavailability. */
  replyTo: MachineReplyTo | null;
} | null> {
  if (!/^\d{1,19}$/.test(auditId)) return null;
  const r = await tx.query<{
    occurred_at: Date; actor_email: string | null; subscriber_id: string | null;
    detail: Record<string, unknown>;
  }>(
    `SELECT occurred_at, actor_email::text AS actor_email, subscriber_id, detail
       FROM audit_log WHERE id = $1::bigint AND action = 'mail.sent'`,
    [auditId],
  );
  const row = r.rows[0];
  const template = typeof row?.detail?.['template'] === 'string' ? row.detail['template'] as string : null;
  if (!row || !template) return null;
  return {
    template, to: row.actor_email, at: row.occurred_at, subscriberId: row.subscriber_id,
    replyTo: parseMachineReplyTo(row.detail['replyTo']),
  };
}
