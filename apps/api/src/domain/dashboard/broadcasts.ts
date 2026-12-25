/**
 * apps/api/src/domain/dashboard/broadcasts.ts — the list and the per-broadcast report (UX §2.5).
 *
 * READ-ONLY. Composing, linting and sending a broadcast belong to Phase 4 and to the backend
 * engineer building it in a parallel worktree; this file reads `broadcasts`,
 * `broadcast_recipients` and `v_broadcast_stats` and nothing else, so the two builds cannot
 * collide on a write path.
 *
 * Two design constraints from §2.5 that shape the shape of the data:
 *
 *  1. **We do not report opens or clicks, and the UI says so out loud.** There is therefore no
 *     `opened`/`clicked` field here — not zeroed, not nullable, absent. A nullable field would
 *     be an invitation to render "0 opens", which is a lie under a whitelist filter that blocks
 *     the pixel (§2.5: "it would have been lying to you").
 *
 *  2. **Paced sending is a first-class state, not an error** (decision F6: on the free tier a
 *     1,000-person send is a four-day operation). `sent`/`total` are always present so the
 *     progress line is honest; `nextWindowAt` and `estimatedCompletionAt` are `null` until the
 *     send scheduler that owns them exists — see the note on `PacedSend`. The client renders the
 *     progress WITHOUT an ETA rather than inventing one.
 */
import type { Tx } from '../../db/pool.ts';
import type { EmailDesign } from '../design/model.ts';
import { readVariants, type VariantResult } from './reports.ts';
import { LEFT_AFTER } from '../reports/service.ts';
import { handedOverCount } from '../broadcast/received.ts';
import { isResumablePause } from '../broadcast/audience.ts';

export type BroadcastStatus =
  | 'draft' | 'scheduled' | 'sending' | 'paused' | 'sent' | 'cancelled' | 'failed';

export type BroadcastOutcomes = {
  materialized: number;
  queued: number;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  skipped: number;
  /** Recipients who left ACTIVE after materialisation — AC-S4's cascade, made visible. */
  noLongerActive: number;
};

/**
 * F6's honest progress. `nextWindowAt` / `estimatedCompletionAt` have no column in the schema
 * (data model §2) and no scheduler yet, so they are `null` here rather than guessed. When Phase
 * 4 lands its pacing state this is the one place that changes, and the UI already renders both
 * the with-ETA and the without-ETA form — the without form is not a degraded fallback, it is the
 * correct rendering of "we do not know yet".
 */
export type PacedSend = {
  sent: number;
  total: number;
  nextWindowAt: string | null;
  /** The provider refused: we will try again, and no time is promised. */
  waitingOnLimit: boolean;
  estimatedCompletionAt: string | null;
};

export type BroadcastSummary = {
  id: string;
  subject: string;
  status: BroadcastStatus;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /**
   * H1 (`docs/design/13-orchestrator-decisions.md` Round 7): the persisted schedule time, so the
   * L9 60-second cancel countdown survives a page reload instead of depending on router state
   * the composer's own navigation happened to carry. `null` for a draft that was never scheduled,
   * or once the broadcast has left `scheduled` (the column itself is not cleared — see
   * `domain/broadcast/compose.ts` — but the client only reads this while `status==='scheduled'`).
   */
  scheduledAt: string | null;
  recipientCount: number;
  /** FT2-AC-1/AC-4: the draft was first written by the assistant (`broadcasts.ai_assisted`, set by a database trigger, never by a client). Survives owner edits. */
  aiAssisted: boolean;
  lintStatus: 'unchecked' | 'warn' | 'pass';
  /** Why the send job paused this broadcast, when the owner can clear it by reviewing again (migration 0327). */
  pausedReason: string | null;
  /** A paused send the owner can re-review and resume (audience reasons, `owner_inactive`). */
  resumable: boolean;
  /** People the message already left us for: the ONE definition shared with the pause email (`received.ts`). */
  alreadyReceived: number;
  /** Waiting out Shabbat or a festival until this moment. */
  heldUntil: string | null;
  /** This row is one message of an automation, not a broadcast of its own. */
  automationId: string | null;
  /** Recipients still queued. */
  remaining: number;
  outcomes: BroadcastOutcomes;
  paced: PacedSend;
};

export type StatsRow = {
  broadcast_id: string; subject: string; status: string; started_at: Date | null;
  completed_at: Date | null; scheduled_at: Date | null; recipient_count: number; created_at: Date;
  lint_status: string; paused_reason: string | null; ai_assisted: boolean; held_until: Date | null; automation_id: string | null;
  materialized: string; queued: string; sent: string; delivered: string; bounced: string;
  complained: string; skipped: string; no_longer_active: string;
};

const n = (v: string | number | null | undefined): number => Number(v ?? 0);

/** The summary columns, shared by the list and the report so the two can never disagree. */
export const SUMMARY_COLUMNS = `
  v.broadcast_id, v.subject, v.status::text AS status, v.started_at, v.completed_at,
  b.scheduled_at,
  v.recipient_count, b.created_at, b.lint_status::text AS lint_status, b.paused_reason, b.ai_assisted, b.held_until, b.automation_id,
  v.materialized::text AS materialized, v.queued::text AS queued, v.sent::text AS sent,
  v.delivered::text AS delivered, v.bounced::text AS bounced, v.complained::text AS complained,
  v.skipped::text AS skipped, v.no_longer_active::text AS no_longer_active`;

const SUMMARY_FROM = `
  FROM v_broadcast_stats v
  JOIN broadcasts b ON b.tenant_id = v.tenant_id AND b.id = v.broadcast_id`;

export const toSummary = (r: StatsRow): BroadcastSummary => ({
  id: r.broadcast_id,
  subject: r.subject,
  status: r.status as BroadcastStatus,
  createdAt: r.created_at.toISOString(),
  startedAt: r.started_at?.toISOString() ?? null,
  completedAt: r.completed_at?.toISOString() ?? null,
  scheduledAt: r.scheduled_at?.toISOString() ?? null,
  recipientCount: r.recipient_count,
  aiAssisted: r.ai_assisted,
  lintStatus: r.lint_status as BroadcastSummary['lintStatus'],
  pausedReason: r.paused_reason,
  resumable: r.status === 'paused' && isResumablePause(r.paused_reason),
  alreadyReceived: handedOverCount({ sent: n(r.sent), bounced: n(r.bounced), complained: n(r.complained) }),
  heldUntil: r.held_until?.toISOString() ?? null, automationId: r.automation_id,
  remaining: n(r.queued),
  outcomes: {
    materialized: n(r.materialized), queued: n(r.queued), sent: n(r.sent),
    // Whoever complained had it in front of them (the reports' rule).
    delivered: n(r.delivered) + n(r.complained), bounced: n(r.bounced), complained: n(r.complained),
    skipped: n(r.skipped), noLongerActive: n(r.no_longer_active),
  },
  paced: {
    // "Already received" = the message left us (sent, delivered, bounced or complained): ONE definition, shared
    // with the pause email and the cancel result (`broadcast/received.ts`). The view's own `sent` is sent+delivered
    // only, so a pause whose first recipients all bounced would have read "nothing was sent". `total` is the materialised list, not the tenant's
    // subscriber count: a person who unsubscribed after materialisation is still in the list and
    // still in the denominator, and pretending otherwise would make the bar move backwards.
    sent: handedOverCount({ sent: n(r.sent), bounced: n(r.bounced), complained: n(r.complained) }), total: Math.max(n(r.materialized), r.recipient_count),
    nextWindowAt: null, estimatedCompletionAt: null, waitingOnLimit: false,
  },
});

/**
 * The view's numbers for the rows of `b` and for those only. A plain join lets the planner aggregate every recipient the business
 * ever had before it looks at the page (measured: 5,000 mailings read for 21 rows); LATERAL with OFFSET 0 is asked once per row.
 */
export const STATS_OF_B = `JOIN LATERAL (SELECT * FROM v_broadcast_stats s WHERE s.tenant_id = b.tenant_id AND s.broadcast_id = b.id OFFSET 0) v ON true`;

export async function listBroadcasts(
  tx: Tx, opts: { limit?: number; cursor?: string | null } = {},
): Promise<{ rows: BroadcastSummary[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  // Performance review, Fix 1 (`docs/review/27-performance.md`): `v_broadcast_stats` carries no
  // WHERE of its own, so the ORIGINAL shape here — filter/sort/limit on `broadcasts`' own
  // `created_at`/`id`, joined straight to the view — never got pushed into the view's
  // `GROUP BY`: the planner aggregated EVERY `broadcast_recipients` row for the whole tenant
  // before the LIMIT ever applied (measured: 252.0ms at 227k rows for a 50-row page). THE FIX:
  // pick the keyset PAGE of broadcast ids first (cheap — `broadcasts_by_tenant (tenant_id,
  // created_at DESC)` serves it, and `broadcasts` itself is tiny regardless), then join
  // `v_broadcast_stats` to only that page — the aggregate now only ever runs over the ≤`limit+1`
  // rows this call actually returns. Keyset semantics (the cursor, the tie-break, the off-by-one
  // `limit+1` "is there a next page" probe) are UNCHANGED — only the JOIN order moved.
  const r = await tx.query<StatsRow>(
    `WITH page AS (
       SELECT id, created_at FROM broadcasts
        WHERE automation_id IS NULL AND NOT is_self_test AND ($1::timestamptz IS NULL OR created_at < $1::timestamptz)
        ORDER BY created_at DESC, id DESC LIMIT $2
     )
     SELECT ${SUMMARY_COLUMNS}
       FROM page p
       JOIN broadcasts b ON b.id = p.id
       ${STATS_OF_B}
      ORDER BY p.created_at DESC, p.id DESC`,
    [opts.cursor ?? null, limit + 1]);
  const rows = r.rows.slice(0, limit).map(toSummary);
  return {
    rows,
    nextCursor: r.rows.length > limit ? (rows[rows.length - 1]?.createdAt ?? null) : null,
  };
}

export type FailedRecipient = {
  email: string;
  status: string;
  /** The provider's own words, when we have them, so support can act on a real reason. */
  reason: string | null;
  at: string | null;
};

export type BroadcastReport = BroadcastSummary & {
  bodyText: string;
  bodyHtml: string | null;
  design: EmailDesign | null;
  subjectB: string | null;
  /** The two subjects side by side, once sent. */
  variants: VariantResult[];
  hasAdvertisingLabel: boolean;
  hasSenderIdentification: boolean;
  hasOptoutInstructions: boolean;
  lintFindings: unknown[];
  /** §2.5.4 `מי לא קיבל` — one row per failure, with a reason in plain terms. */
  failures: FailedRecipient[];
  /** §2.5.6 `הסרות בעקבות הדיוור הזה`. */
  unsubscribes: { email: string; at: string }[];
  /** All of them; the list stops at 500. */
  unsubscribesTotal: number;
  /** People held out by their own choice (`domain/preferences/`): when the list was made, and at their turn. */
  held: { choice: number; pause: number };
  /** The two lists above were left out: this person may read the figures and not who is behind them. */
  peopleHidden?: true;
  /** The numbers of a message that is a draft again, without its words. */
  wordsHidden?: true;
};

/** The report for somebody who may not see subscribers. A provider's reason can quote an address, so it goes with the row. */
export const withoutPeople = (r: BroadcastReport): BroadcastReport => ({ ...r, failures: [], unsubscribes: [], peopleHidden: true });
/** The report for somebody who does not write this message. A finding of the check can quote the text, so the findings go too. */
export const withoutWords = (r: BroadcastReport): BroadcastReport =>
  ({ ...r, subject: '', bodyText: '', bodyHtml: null, design: null, subjectB: null, variants: [], lintFindings: [], wordsHidden: true });

async function readHeld(tx: Tx, id: string): Promise<BroadcastReport['held']> {
  const r = await tx.query<{ choice: string; pause: string }>(
    `SELECT (b.held_by_choice + (SELECT count(*) FROM broadcast_recipients r WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id AND r.skip_reason = 'reader_choice'))::text AS choice,
            (b.held_by_pause + (SELECT count(*) FROM broadcast_recipients r WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id AND r.skip_reason = 'reader_pause'))::text AS pause
       FROM broadcasts b WHERE b.id = $1`, [id]);
  return { choice: n(r.rows[0]?.choice), pause: n(r.rows[0]?.pause) };
}

export async function readBroadcastReport(tx: Tx, id: string): Promise<BroadcastReport | null> {
  const r = await tx.query<StatsRow & {
    body_text: string; body_html: string | null; design: EmailDesign | null; subject_b: string | null; lint_findings: unknown[];
    has_advertising_label: boolean; has_sender_identification: boolean; has_optout_instructions: boolean;
    next_window_at: Date | null; estimated_completion_at: Date | null; waiting_reason: string | null;
  }>(
    `SELECT ${SUMMARY_COLUMNS}, b.next_window_at, b.estimated_completion_at, b.waiting_reason,
            b.body_text, b.body_html, b.design, b.subject_b, b.lint_findings,
            b.has_advertising_label, b.has_sender_identification, b.has_optout_instructions
       ${SUMMARY_FROM}
      WHERE v.broadcast_id = $1`,
    [id]);
  const row = r.rows[0];
  if (!row) return null;

  const failures = await tx.query<{ email: string; status: string; reason: string | null; at: Date | null }>(
    `SELECT br.email::text AS email, br.status::text AS status,
            coalesce(br.skip_reason, de.reason) AS reason,
            coalesce(br.failed_at, br.sent_at, br.queued_at) AS at
       FROM broadcast_recipients br
       LEFT JOIN LATERAL (
         SELECT reason FROM delivery_events e
          WHERE e.tenant_id = br.tenant_id AND e.broadcast_recipient_id = br.id
            AND e.event_type IN ('hard_bounce','soft_bounce','complaint','blocked')
          ORDER BY e.occurred_at DESC LIMIT 1
       ) de ON true
      WHERE br.broadcast_id = $1
        AND br.status IN ('bounced','complained','failed','skipped')
      ORDER BY br.failed_at DESC NULLS LAST, br.email
      LIMIT 500`,
    [id]);

  // Attributed by TIME, not by a foreign key: an unsubscribe arrives as its own inbound message and carries no broadcast id.
  // The same people the reports and the campaigns list count, so the list here is as long as the number there.
  const unsubs = await tx.query<{ email: string; at: Date; total: string }>(
    `SELECT s.email::text AS email, s.unsubscribed_at AS at, count(*) OVER ()::text AS total
       FROM subscribers s
       JOIN broadcast_recipients br ON br.tenant_id = s.tenant_id AND br.subscriber_id = s.id
      WHERE br.broadcast_id = $1 AND ${LEFT_AFTER}
      ORDER BY s.unsubscribed_at DESC LIMIT 500`, [id]);

  const summary = toSummary(row);
  const sending = row.status === 'sending';
  return {
    ...summary,
    // When the next batch leaves and when it should end, as the send job last wrote them.
    paced: { ...summary.paced, waitingOnLimit: sending && row.waiting_reason === 'refused', nextWindowAt: sending ? row.next_window_at?.toISOString() ?? null : null,
      estimatedCompletionAt: sending ? row.estimated_completion_at?.toISOString() ?? null : null },
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    design: row.design, subjectB: row.subject_b,
    variants: row.subject_b === null ? [] : await readVariants(tx, id),
    hasAdvertisingLabel: row.has_advertising_label,
    hasSenderIdentification: row.has_sender_identification,
    hasOptoutInstructions: row.has_optout_instructions,
    lintFindings: Array.isArray(row.lint_findings) ? row.lint_findings : [],
    failures: failures.rows.map((f) => ({
      email: f.email, status: f.status, reason: f.reason,
      at: f.at?.toISOString() ?? null,
    })),
    unsubscribes: unsubs.rows.map((u) => ({ email: u.email, at: u.at.toISOString() })),
    unsubscribesTotal: Number(unsubs.rows[0]?.total ?? 0),
    held: await readHeld(tx, id),
  };
}
