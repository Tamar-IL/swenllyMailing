/**
 * apps/api/src/domain/dashboard/home.ts — everything the Home screen answers in one glance.
 *
 * UX §2.1 asks Home one question — *"is the thing working, and did anything happen?"* — and the
 * four things below are the four ways this file answers it:
 *
 *   counters      the four tiles (§2.1C), each with the number its LABEL claims and no other
 *   heartbeat     L7: when did we last successfully process something for this tenant
 *   actionStrip   the conditional cards (§2.1B), only the true ones
 *   checklist     the first-run three steps (§2.1A), each with its own live state
 *
 * The one rule that recurs: **a counter must mean exactly what its Hebrew label says.** The
 * `ממתינים לאישור` tile's subtitle ("they will not receive a broadcast") is AC-S4 stated as a
 * promise in the UI, so its number has to be the count of rows the send path will actually skip
 * — which is why the counts come from `v_subscriber_counts`, the view that already excludes
 * D12's `is_test` rows, rather than from a `count(*)` written here that would drift from it.
 */
import { stripAdvertisingLabel } from '../templates/templatesPure.ts';
import type { Tx } from '../../db/pool.ts';
import { STATS_OF_B } from './broadcasts.ts';
import { addDays, dayOf } from '../reports/period.ts';
import { countMailings } from '../reports/service.ts';

export type SubscriberCounters = {
  active: number;
  pending: number;
  unsubscribed: number;
  bounced: number;
  total: number;
};

export type HomeCounters = SubscriberCounters & {
  /** Among `pending`: people an import added whose invitation did not leave yet. */
  notInvited: number;
  /** Mailings that went out in the last 30 days: the number the reports open with (`countMailings`). */
  broadcastsSent30d: number;
  /** File deliveries granted in the window (AC-F7's ledger, counted). */
  filesSent30d: number;
};

export type Heartbeat = {
  /** The most recent inbound message we processed for this tenant, or null if there never was one. */
  lastInboundAt: string | null;
  /** When this answer was computed. The UI shows "checked N minutes ago" against it. */
  checkedAt: string;
  /**
   * §4.14's three states, decided on the server so the header, the quiet card and the self-test
   * cannot disagree about what "listening" means.
   */
  state: 'listening' | 'stale' | 'unknown';
};

export type ActionStripCard = {
  kind: 'sending_stopped' | 'broadcast_paused' | 'quarantine' | 'approvals' | 'bounces' | 'broadcast_failed' | 'rate_limited' | 'files_waiting'
    /** For owners: a draft an editor called ready. For editors: a draft that came back. */
    | 'drafts_ready' | 'drafts_returned';
  severity: 'warn' | 'danger';
  count: number;
  /** When the latest thing it is about happened: what the bell compares with "already seen" (`notices.ts`). */
  latestAt: string;
  /** Set only for `broadcast_failed` and `broadcast_paused`, so the card can link to the right report. */
  broadcastId?: string;
  subject?: string;
  /** `sending_stopped` only: what stopped it. `count` is then how many people or addresses. */
  cause?: 'complaint' | 'bounce';
};

export type ChecklistState = {
  addressReady: boolean;
  /** Step 2: has an inbound message from the owner's own address ever been processed? */
  selfTestPassed: boolean;
  selfTestAt: string | null;
  firstBroadcastSent: boolean;
  complete: boolean;
};

const num = (v: string | number | null | undefined): number => Number(v ?? 0);

/**
 * Hard-bounce suppressions created in `[since, until)`. Extracted so `readActionStrip`'s bounce
 * card below and the daily digest (D9, `domain/digest/read.ts`) read the identical predicate with
 * two different windows — the digest's 24h window and the action strip's 7-day one must never be
 * able to disagree about what counts as "a bounce" for the same reason `v_subscriber_counts`
 * exists at all (see this file's header).
 */
export async function countHardBounces(tx: Tx, since: Date, until: Date): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM suppressions
      WHERE reason = 'hard_bounce' AND created_at >= $1 AND created_at < $2`, [since, until]);
  return num(r.rows[0]?.n);
}

/**
 * Subscriber counts by consent status, from the view (test rows already excluded).
 *
 * A status with no rows is absent from a `GROUP BY`, so every key is seeded to zero first: an
 * empty tab must render `0` and its empty-state sentence, never `undefined` or a missing tab.
 */
export async function readSubscriberCounters(tx: Tx): Promise<SubscriberCounters> {
  const r = await tx.query<{ status: string; subscriber_count: string }>(
    `SELECT status::text AS status, subscriber_count FROM v_subscriber_counts`);
  const counts: SubscriberCounters = { active: 0, pending: 0, unsubscribed: 0, bounced: 0, total: 0 };
  for (const row of r.rows) {
    const n = num(row.subscriber_count);
    counts.total += n;
    if (row.status === 'ACTIVE') counts.active = n;
    else if (row.status === 'PENDING') counts.pending = n;
    else if (row.status === 'UNSUBSCRIBED') counts.unsubscribed = n;
    else if (row.status === 'BOUNCED') counts.bounced = n;
  }
  return counts;
}

export async function readHomeCounters(tx: Tx, tenantId: string, now: Date): Promise<HomeCounters> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const subscribers = await readSubscriberCounters(tx);

  // "Files sent" is a count of GRANTS, not of requests: a denied or still-pending request did
  // not send anybody a file, and the tile's sub-line ("by email request, in the last 30 days")
  // promises deliveries.
  const f = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_shares
      WHERE granted_at >= $1 AND revoked_at IS NULL`, [since]);

  const waiting = subscribers.pending === 0 ? null : (await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscribers WHERE status = 'PENDING' AND NOT is_test AND invite_due_at IS NOT NULL`)).rows[0];

  return {
    ...subscribers,
    notInvited: num(waiting?.n),
    broadcastsSent30d: await countMailings(tx, tenantId, { from: addDays(dayOf(now), -29), to: dayOf(now) }),
    filesSent30d: num(f.rows[0]?.n),
  };
}

/**
 * L7 — the heartbeat. §4.14's thresholds: under 10 minutes is "listening", 10–60 is "stale",
 * and no answer at all is "unknown".
 *
 * A tenant that has never received anything reads as `unknown`, not as `stale`: on day zero
 * nothing is wrong, and the Home checklist (step 2) is the screen that says so. Telling a brand
 * new customer their system looks stale would be the first thing they see and it would be false.
 */
export async function readHeartbeat(tx: Tx, now: Date): Promise<Heartbeat> {
  const r = await tx.query<{ last: Date | null }>(
    `SELECT max(received_at) AS last FROM inbound_messages
      WHERE status IN ('processed', 'quarantined')`);
  const last = r.rows[0]?.last ?? null;
  const ageMs = last ? now.getTime() - last.getTime() : null;
  const state: Heartbeat['state'] =
    ageMs === null ? 'unknown' : ageMs < 600_000 ? 'listening' : ageMs < 3_600_000 ? 'stale' : 'unknown';
  return { lastInboundAt: last?.toISOString() ?? null, checkedAt: now.toISOString(), state };
}

/**
 * §2.1B — the action strip. Only true conditions are returned, in severity order, and each is
 * one fact plus one place to go. Nothing here is a metric: every card is something the owner has
 * to decide about.
 */
export async function readActionStrip(tx: Tx, now: Date): Promise<ActionStripCard[]> {
  const cards: ActionStripCard[] = [];
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);

  const stopped = (await tx.query<{ at: Date; reason: string }>(`SELECT outbound_paused_at AS at, outbound_paused_reason AS reason FROM tenants WHERE id = app_current_tenant() AND outbound_paused_at IS NOT NULL`)).rows[0];
  // The number in the breaker's own reason, "(1/299)", so the card says what happened and not "too many".
  if (stopped) cards.push({
    kind: 'sending_stopped', severity: 'danger', count: Number(/\((\d+)\//.exec(stopped.reason)?.[1] ?? 1), latestAt: stopped.at.toISOString(),
    cause: stopped.reason.startsWith('complaint') ? 'complaint' : 'bounce',
  });

  // The job stopped a message and it waits for its owner. Nothing else on this screen says so.
  const paused = (await tx.query<{ id: string; subject: string; at: Date | null; n: string }>(
    `SELECT b.id, b.subject, count(*) OVER ()::text AS n,
            coalesce((SELECT max(a.occurred_at) FROM audit_log a WHERE a.tenant_id = b.tenant_id AND a.broadcast_id = b.id AND a.action = 'broadcast.send_refused'), b.scheduled_at, b.created_at) AS at
       FROM broadcasts b WHERE b.status = 'paused' AND b.automation_id IS NULL AND NOT b.is_self_test ORDER BY 4 DESC LIMIT 1`)).rows[0];
  if (paused) cards.push({ kind: 'broadcast_paused', severity: 'danger', count: num(paused.n), broadcastId: paused.id, subject: paused.subject, latestAt: at(paused.at, now) });

  const quarantined = await tx.query<{ n: string; at: Date | null }>(
    `SELECT count(*)::text AS n, max(created_at) AS at FROM inbound_quarantine WHERE created_at >= $1`, [dayAgo]);
  if (num(quarantined.rows[0]?.n) > 0) {
    cards.push({ kind: 'quarantine', severity: 'warn', count: num(quarantined.rows[0]?.n), latestAt: at(quarantined.rows[0]?.at, now) });
  }

  const approvals = await tx.query<{ n: string; at: Date | null }>(
    `SELECT count(*)::text AS n, max(created_at) AS at FROM file_requests
      WHERE state = 'pending_confirmation' AND trust_basis = 'unknown'`);
  if (num(approvals.rows[0]?.n) > 0) {
    cards.push({ kind: 'approvals', severity: 'warn', count: num(approvals.rows[0]?.n), latestAt: at(approvals.rows[0]?.at, now) });
  }

  const waiting = await tx.query<{ n: string; at: Date | null }>(
    `SELECT count(*)::text AS n, max(waiting_since) AS at FROM files WHERE waiting_since IS NOT NULL AND status = 'active' AND archived_at IS NULL`);
  if (num(waiting.rows[0]?.n) > 0) cards.push({ kind: 'files_waiting', severity: 'warn', count: num(waiting.rows[0]?.n), latestAt: at(waiting.rows[0]?.at, now) });

  for (const [kind, col] of [['drafts_ready', 'ready_at'], ['drafts_returned', 'returned_at']] as const) {
    const d = (await tx.query<{ id: string; subject: string; at: Date; n: string }>(
      `SELECT id, subject, ${col} AS at, count(*) OVER ()::text AS n FROM broadcasts WHERE status = 'draft' AND ${col} IS NOT NULL ORDER BY ${col} DESC, id LIMIT 1`)).rows[0];
    if (d) cards.push({ kind, severity: 'warn', count: num(d.n), broadcastId: d.id, subject: stripAdvertisingLabel(d.subject), latestAt: d.at.toISOString() });
  }

  // AC-B5's suppression, surfaced: without this card the owner watches their list shrink with no
  // explanation, which UX §2.5 names as a direct cause of distrust.
  const bounceCount = await countHardBounces(tx, weekAgo, now);
  if (bounceCount > 0) {
    const last = await tx.query<{ at: Date | null }>(`SELECT max(created_at) AS at FROM suppressions WHERE reason = 'hard_bounce' AND created_at < $1`, [now]);
    cards.push({ kind: 'bounces', severity: 'warn', count: bounceCount, latestAt: at(last.rows[0]?.at, now) });
  }

  // Performance review, Fix 1 (`docs/review/27-performance.md`): `v_broadcast_stats` has no
  // WHERE of its own, so a filter/sort/limit on `broadcasts`' own columns (here: `b.status`,
  // `b.completed_at`) never gets pushed into the view's `GROUP BY` — the planner has no choice
  // but to aggregate EVERY `broadcast_recipients` row for the whole tenant before it can even
  // look at the LIMIT. Measured: 52.3ms at 227k rows for a `LIMIT 1` card, most of it wasted on
  // broadcasts this query throws away. THE FIX: pick the PAGE of candidate broadcast ids first —
  // `broadcasts` itself is tiny (tens per tenant even at MVP scale, never the aggregated table),
  // so this inner query is cheap regardless of index support — then join `v_broadcast_stats` to
  // only that page, so the aggregate only ever runs over rows that already passed the ORDER
  // BY/LIMIT selection. TRADEOFF, disclosed: this card now searches the tenant's 50 MOST RECENT
  // sent/failed broadcasts for a failure, not its entire history — a failure that has scrolled
  // off the Broadcasts tab's own first page (same 50, `listBroadcasts` below) no longer surfaces
  // here either, which matches what an owner would expect from a "recent activity" card.
  const failed = await tx.query<{ broadcast_id: string; subject: string; failed: string; at: Date | null }>(
    `WITH page AS (
       SELECT id, completed_at FROM broadcasts
        WHERE status IN ('sent', 'failed') AND automation_id IS NULL AND NOT is_self_test
        ORDER BY completed_at DESC NULLS LAST
        LIMIT 50
     )
     SELECT p.id AS broadcast_id, b.subject,
            (v.bounced + v.complained)::text AS failed,
            greatest(p.completed_at, (SELECT max(e.received_at) FROM delivery_events e WHERE e.tenant_id = b.tenant_id AND e.broadcast_id = b.id
                                       AND e.event_type IN ('hard_bounce', 'complaint'))) AS at
       FROM page p
       JOIN broadcasts b ON b.id = p.id
       ${STATS_OF_B}
      WHERE (v.bounced + v.complained) > 0
      ORDER BY p.completed_at DESC NULLS LAST LIMIT 1`);
  const worst = failed.rows[0];
  if (worst) {
    cards.push({
      kind: 'broadcast_failed', severity: 'danger', count: num(worst.failed),
      broadcastId: worst.broadcast_id, subject: worst.subject, latestAt: at(worst.at, now),
    });
  }

  const rateLimited = await tx.query<{ n: string; at: Date | null }>(
    `SELECT count(*)::text AS n, max(last_seen_at) AS at FROM anomalies
      WHERE kind LIKE 'rate%' AND acknowledged_at IS NULL AND last_seen_at >= $1`, [dayAgo]);
  if (num(rateLimited.rows[0]?.n) > 0) {
    cards.push({ kind: 'rate_limited', severity: 'warn', count: num(rateLimited.rows[0]?.n), latestAt: at(rateLimited.rows[0]?.at, now) });
  }

  return cards;
}

const at = (d: Date | null | undefined, now: Date): string => (d ?? now).toISOString();

/**
 * What a person must be able to reach for an alert to be theirs: the route behind the screen it leads to, or the act it asks
 * for. An alert nobody wrote a line for here does not compile, and one whose route is refused is not shown (`http/editorAccess.ts`).
 */
const CARD_NEEDS: Record<ActionStripCard['kind'], readonly [method: string, url: string]> = {
  sending_stopped: ['GET', '/api/subscribers'],
  broadcast_paused: ['GET', '/api/broadcasts/:id'],
  broadcast_failed: ['GET', '/api/broadcasts/:id'],
  bounces: ['GET', '/api/subscribers'],
  quarantine: ['GET', '/api/inbound'],
  approvals: ['GET', '/api/inbound'],
  rate_limited: ['GET', '/api/inbound'],
  files_waiting: ['POST', '/api/files/:id/approve'],
  drafts_ready: ['POST', '/api/broadcasts/:id/return'],
  drafts_returned: ['POST', '/api/broadcasts/:id/ready'],   // only mailings are handed over, so only whoever has the campaigns
};
export type Looker = { owner: boolean; may: (method: string, url: string) => boolean };
/** A draft that came back is news for whoever prepared it, not for the owner who gave it back. */
export const forRole = (cards: ActionStripCard[], who: Looker): ActionStripCard[] =>
  cards.filter((c) => who.may(...CARD_NEEDS[c.kind]) && !(who.owner && c.kind === 'drafts_returned'));

/**
 * §2.1A — the three-step first-run checklist. Step 2 is L2, the single highest-leverage
 * mechanism in the design doc, so its state is derived from a real inbound message rather than
 * from a "user clicked the button" flag: the checkmark means the pipeline actually ran.
 */
export async function readChecklist(tx: Tx, ownerEmail: string): Promise<ChecklistState> {
  const selfTest = await tx.query<{ received_at: Date }>(
    `SELECT received_at FROM inbound_messages
      WHERE from_address = $1::citext AND status = 'processed'
      ORDER BY received_at DESC LIMIT 1`, [ownerEmail]);
  const broadcast = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcasts WHERE status = 'sent'`);

  const selfTestAt = selfTest.rows[0]?.received_at ?? null;
  const firstBroadcastSent = num(broadcast.rows[0]?.n) > 0;
  return {
    addressReady: true,      // the address exists the moment the tenant does; there is nothing to do
    selfTestPassed: selfTestAt !== null,
    selfTestAt: selfTestAt?.toISOString() ?? null,
    firstBroadcastSent,
    complete: selfTestAt !== null && firstBroadcastSent,
  };
}

/**
 * §2.1F / L8 — explicit quiet. How long has it been since ANY owner-visible thing happened.
 * `null` means nothing has ever happened, which is a different card ("no activity yet") from
 * "nothing for three days", and the two must not be conflated into one blank screen.
 */
export async function readLastActivityAt(tx: Tx, actions: readonly string[]): Promise<string | null> {
  const r = await tx.query<{ last: Date | null }>(
    `SELECT max(occurred_at) AS last FROM audit_log
      WHERE action = ANY($1::text[]) AND (decision IS NULL OR decision <> 'noop')`,
    [actions as string[]]);
  return r.rows[0]?.last?.toISOString() ?? null;
}
