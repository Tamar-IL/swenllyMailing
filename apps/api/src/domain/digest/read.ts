/**
 * apps/api/src/domain/digest/read.ts — D9's I/O boundary: turn a tenant + a 24h window into a
 * `DigestInput` (`domain/digest/compose.ts`), reading NOTHING that the dashboard does not already
 * read for the same fact.
 *
 * THE RULE THIS FILE EXISTS TO OBEY (the brief, verbatim): "the digest must show the SAME numbers
 * the dashboard would; never a second computation." Concretely, per metric:
 *
 *   - `activeTotal` / `pendingTotal` — `readSubscriberCounters` (`dashboard/home.ts`), UNCHANGED.
 *     These are current totals (matching Home's own tiles), not "new in the window" — the §4.11
 *     sample's own "3 הצטרפו... (סה"כ 128 פעילים)" makes exactly this split: a window count next
 *     to a live total.
 *   - `newlyActive` / `newlyUnsubscribed` / `quarantined` / `rateLimited` — COUNTED from
 *     `audit_log` by `action`, using `feed.ts`'s own `ACTION_MAP` (via `actionsForEventType`) so
 *     the set of actions each metric counts is the SAME typed-event contract the Home activity
 *     feed renders — never a second, hand-maintained list. Any future audit action `feed.ts`'s
 *     `ACTION_MAP` learns to render is automatically visible here too, with no digest-side
 *     change. (RT3-07, `docs/review/28-red-team-pass3.md`: this used to page `readFeed` itself,
 *     newest-first, with a hard cap — see the fix note below for why that was wrong for a digest
 *     specifically, even though `readFeed`'s own paging is correct for what the Activity screen
 *     needs it for.)
 *   - `broadcasts` — `listBroadcasts` (`dashboard/broadcasts.ts`), filtered to `status: 'sent'`
 *     broadcasts whose `completedAt` falls in the window. Same `v_broadcast_stats`-backed summary
 *     the Broadcasts screen's own list renders — `outcomes.delivered/bounced/complained` and
 *     `paced.total` are copied through unchanged.
 *   - `filesRequested` / `filesPendingConfirmation` — `readFileLedger` (`dashboard/files.ts`),
 *     filtered to decisions resolved in the window. Same "one row per decision" ledger §2.7 reads.
 *   - `newlyBounced` — `countHardBounces` (`dashboard/home.ts`), the exact predicate the Home
 *     action-strip's bounce card uses, parameterised to this window instead of the card's 7 days.
 *     This is the one metric with no feed-event equivalent (a hard bounce updates
 *     `subscribers.status` and inserts a `suppressions` row; today it writes no `audit_log` row of
 *     its own), so `countHardBounces` was extracted out of `readActionStrip`'s inline query rather
 *     than duplicating it — see that function's own comment in `home.ts`.
 *   - `releasedByOperator` (RT4-08, fix round 7B) — `count(*)` over `consent_records` where
 *     `trust_basis = 'operator_release'` and `released_at` falls in the window (migration 0161).
 *     Own line, deliberately never folded into `newlyActive`: an operator override is never
 *     counted as an ordinary DMARC-verified confirm — see `compose.ts#releasedByOperatorLine`.
 *
 * THE FIX (RT3-07, `docs/review/28-red-team-pass3.md`; `docs/design/13-orchestrator-decisions.md`
 * Round 11): the PREVIOUS shape paged `readFeed` newest-first with a hard cap (`MAX_FEED_PAGES` ×
 * `FEED_PAGE_SIZE` = 10,000 events) and disclosed the limit honestly — but reasoned about ORGANIC
 * scale ("a single owner's mailing list"). The volume feeding this pager is not organic:
 * `inbound.quarantined` writes one `audit_log` row per refused message, unbounded since RT2-07
 * (correctly — AC-I2 needs every quarantine decision recorded, whatever the volume), so the
 * number of feed rows in a 24h window is chosen by whoever is SENDING the tenant mail, not by
 * how many real subscribers it has. Because the pager stopped at the first page falling entirely
 * before the window start, a flood of quarantine rows could push every genuine event (a new
 * subscriber, an unsubscribe) out of the 10,000-row cap entirely — a quarantine flood silently
 * blanking the very digest that exists for the owner who cannot open the dashboard (F5).
 *
 * `newlyActive`/`newlyUnsubscribed`/`quarantined`/`rateLimited` are now each an independent
 * `count(*) ... GROUP BY action` aggregate over `audit_log`, bounded only by the window
 * (`occurred_at >= start AND < end`) — the SAME `audit_log_by_tenant (tenant_id, occurred_at
 * DESC)` index `dashboard/home.ts#countHardBounces` already uses for its own window count, no
 * new index required. There is no shared cap across categories to displace: a 10,400-row
 * quarantine flood and a 3-subscriber day are two independent COUNT(*) results, not two
 * categories competing for the same 10,000 pager slots.
 */
import type { Tx } from '../../db/pool.ts';
import { countHardBounces, readSubscriberCounters } from '../dashboard/home.ts';
import { movesBetween } from '../reports/service.ts';
import { listBroadcasts } from '../dashboard/broadcasts.ts';
import { readFileLedger } from '../dashboard/files.ts';
import { actionsForEventType, type FeedEventType } from '../dashboard/feed.ts';
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';
import { DRIVE_REFUSAL_THRESHOLD } from '../sharing/refusalSignal.ts';
import type { DigestBroadcastOutcome, DigestInput } from './compose.ts';

export type DigestWindow = { start: Date; end: Date };

/**
 * One indexed COUNT per requested typed event, in a SINGLE query (`GROUP BY action`) rather than
 * one round trip per metric. `feed.ts#actionsForEventType` is the one place that knows which raw
 * `audit_log.action` strings render as which typed event — this function counts, it does not
 * re-derive that mapping.
 */
async function countWindowEventsByType(
  tx: Tx, window: DigestWindow, types: readonly FeedEventType[],
): Promise<Record<string, number>> {
  const result: Record<string, number> = Object.fromEntries(types.map((t) => [t, 0]));
  const actionToType = new Map<string, FeedEventType>();
  for (const t of types) for (const action of actionsForEventType(t)) actionToType.set(action, t);
  const actions = [...actionToType.keys()];
  if (actions.length === 0) return result;

  const r = await tx.query<{ action: string; n: string }>(
    `SELECT action, count(*)::text AS n FROM audit_log
      WHERE action = ANY($1::text[])
        -- A "noop" is a decision the system took that changed nothing (a duplicate delivery, an
        -- already-unsubscribed address) — readFeed's own exclusion, mirrored here so the digest
        -- counts exactly what the Activity feed would show for the same window.
        AND (decision IS NULL OR decision <> 'noop')
        AND occurred_at >= $2 AND occurred_at < $3
      GROUP BY action`,
    [actions, window.start, window.end]);

  for (const row of r.rows) {
    const type = actionToType.get(row.action);
    if (type) result[type] = (result[type] ?? 0) + Number(row.n);
  }
  return result;
}

export async function readDigestInput(
  tx: Tx, window: DigestWindow, homeUrl: string,
): Promise<DigestInput> {
  const counters = await readSubscriberCounters(tx);
  const windowCounts = await countWindowEventsByType(tx, window, [
    'inbound.quarantined', 'file.quarantined',
    'inbound.rate_limited', 'file.rate_limited',
  ]);

  // Who came and who left, as the reports count them. Counting log lines here missed whoever joined by a form or was removed
  // with many others, and counted the owner's own test.
  const { joined: newlyActive, left: newlyUnsubscribed } = await movesBetween(tx, window.start, window.end);
  // Quarantine volume is its own line (RT3-07) — summed here from two independent COUNT results,
  // never sharing a cap with `newlyActive`/`newlyUnsubscribed` above or with each other.
  const quarantined = (windowCounts['inbound.quarantined'] ?? 0) + (windowCounts['file.quarantined'] ?? 0);
  const rateLimited = (windowCounts['inbound.rate_limited'] ?? 0) + (windowCounts['file.rate_limited'] ?? 0);

  const { rows: allBroadcasts } = await listBroadcasts(tx, { limit: 500 });
  const broadcasts: DigestBroadcastOutcome[] = allBroadcasts
    .filter((b) => b.status === 'sent' && b.completedAt !== null)
    .filter((b) => {
      const completedAt = new Date(b.completedAt!);
      return completedAt >= window.start && completedAt < window.end;
    })
    .map((b) => ({
      subject: b.subject,
      delivered: b.outcomes.delivered,
      total: b.paced.total,
      bounced: b.outcomes.bounced,
      complained: b.outcomes.complained,
    }));

  const ledger = await readFileLedger(tx, { limit: 1000 });
  const inWindow = ledger.filter((r) => {
    const at = new Date(r.at);
    return at >= window.start && at < window.end;
  });
  const filesPendingConfirmation = inWindow.filter((r) => r.decision === 'confirm_sent').length;

  const newlyBounced = await countHardBounces(tx, window.start, window.end);

  // RT4-08 (AI Red Team pass 4, fix round 7B; see DigestInput.releasedByOperator's own comment).
  // The RT3-02 coordination seam this was waiting on landed three migrations before this file's
  // OWN fix round did (`consent_records.trust_basis`, migration 0161) — CLAUDE.md §3, "implemented
  // is not wired... applies to values, not just functions": the column existed, nothing read it.
  // Windowed on `released_at` (NOT NULL whenever trust_basis = 'operator_release' — migration
  // 0161's own `consent_records_operator_release_has_actor` CHECK), matching every other metric
  // in this file being scoped to the SAME window rather than a lifetime total.
  const releasedRow = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM consent_records
      WHERE trust_basis = 'operator_release'
        AND released_at >= $1 AND released_at < $2`,
    [window.start, window.end]);
  const releasedByOperator = Number(releasedRow.rows[0]?.n ?? 0);

  // Drive connection tier (architecture §3.4): "a one-per-tenant-per-day mail on the first
  // occurrence" plus a digest line — this is that line's count, windowed like every other metric
  // here, read from the SAME `file_share.granted` audit detail the fallback wrote
  // (`db/repositories/storageAccounts.ts#countDegradedDeliveries` reads the SAME field for the
  // status route's 7-day count; this is the digest's OWN 24h window, not a re-derivation of that
  // one — CLAUDE.md §3, one clock/one value, traced to two different windows on purpose).
  const driveDegradedRow = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log
      WHERE action = 'file_share.granted' AND detail->>'degradedFrom' = 'customer_drive'
        AND occurred_at >= $1 AND occurred_at < $2`,
    [window.start, window.end]);
  const driveDegraded = Number(driveDegradedRow.rows[0]?.n ?? 0);

  // R18-1 / RT8-02: requests Google refused to share from the owner's Drive, read from the value the
  // sharing engine WROTE (`file_requests.recipient_refused_at`), same window as every metric here.
  const refusedRow = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_requests
      WHERE recipient_refused_at >= $1 AND recipient_refused_at < $2`,
    [window.start, window.end]);
  const driveRecipientsRefused = Number(refusedRow.rows[0]?.n ?? 0);

  // R19-1 / RT9-01: when ONE customer account refused >= DRIVE_REFUSAL_THRESHOLD distinct requesters in
  // the window, the line stops blaming recipients ("your Drive is refusing shares (N)"). Same stamped
  // values as the operator alert, same clock; 0 below the threshold.
  const accountRefusalRow = await tx.query<{ n: string }>(
    `SELECT count(DISTINCT r.requester_email)::text AS n
       FROM file_requests r
       JOIN storage_accounts a ON a.id = r.recipient_refused_account_id AND a.kind = 'customer_drive'
      WHERE r.recipient_refused_at >= $1 AND r.recipient_refused_at < $2
      GROUP BY a.id ORDER BY 1::int DESC LIMIT 1`,
    [window.start, window.end]);
  const topAccountRefusals = Number(accountRefusalRow.rows[0]?.n ?? 0);
  const driveAccountRefusals = topAccountRefusals >= DRIVE_REFUSAL_THRESHOLD ? topAccountRefusals : 0;

  // R20-6: the breaker's own column, read on the tenant transaction (RLS scopes it to this tenant).
  const pausedRow = await tx.query<{ paused: boolean }>(
    `SELECT (outbound_paused_at IS NOT NULL) AS paused FROM tenants LIMIT 1`);
  const outboundPaused = pausedRow.rows[0]?.paused === true;

  const { date: windowEndDate, time: windowEndTime } = formatIsraeliDateTime(window.end);

  return {
    windowEndDate, windowEndTime,
    activeTotal: counters.active,
    pendingTotal: counters.pending,
    newlyActive, newlyUnsubscribed, newlyBounced,
    broadcasts,
    filesRequested: inWindow.length,
    filesPendingConfirmation,
    quarantined, rateLimited,
    releasedByOperator,
    driveDegraded, driveRecipientsRefused, driveAccountRefusals,
    homeUrl, outboundPaused,
  };
}
