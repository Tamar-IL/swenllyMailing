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
 *   - `newlyActive` / `newlyUnsubscribed` / `quarantined` / `rateLimited` — counted from
 *     `readFeed` (`dashboard/feed.ts`), the SAME typed-event stream the Home activity feed
 *     renders, restricted to the window. Feed events, not a bespoke query, is the point: any
 *     future audit action `feed.ts`'s `ACTION_MAP` learns to render is automatically visible here
 *     too, with no digest-side change.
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
 *
 * A NAMED LIMIT (CLAUDE.md §3, "knows its edges"): `readWindowFeedEvents` below pages the feed
 * with a hard cap (`MAX_FEED_PAGES` × `FEED_PAGE_SIZE` = 10,000 events). A tenant whose 24h window
 * produces more than 10,000 audit-log rows would undercount `newlyActive`/`newlyUnsubscribed`/
 * `quarantined`/`rateLimited` in this digest. At this product's scale (a single owner's mailing
 * list) that ceiling is not expected to bind; it is a real limit worth widening (a `since`
 * parameter on `readFeed` itself, so this file needs no pagination at all) the day a tenant's
 * volume approaches it, not a silent truncation to leave undocumented today.
 */
import type { Tx } from '../../db/pool.ts';
import { countHardBounces, readSubscriberCounters } from '../dashboard/home.ts';
import { listBroadcasts } from '../dashboard/broadcasts.ts';
import { readFileLedger } from '../dashboard/files.ts';
import { readFeed, type FeedEvent, type FeedEventType } from '../dashboard/feed.ts';
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';
import type { DigestBroadcastOutcome, DigestInput } from './compose.ts';

export type DigestWindow = { start: Date; end: Date };

const MAX_FEED_PAGES = 50;
const FEED_PAGE_SIZE = 200;

/**
 * Every feed event whose `at` falls in `[window.start, window.end)`, across ALL categories.
 * `readFeed` pages newest-first by `audit_log.id` — see that file's own comment on why id, not
 * `occurred_at`, is the cursor — so paging stops the moment a page's events fall entirely before
 * `window.start`; nothing here re-sorts or re-queries by time.
 */
async function readWindowFeedEvents(tx: Tx, window: DigestWindow): Promise<FeedEvent[]> {
  const collected: FeedEvent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_FEED_PAGES; page++) {
    const { events, nextCursor } = await readFeed(tx, { cursor, limit: FEED_PAGE_SIZE });
    if (events.length === 0) break;
    let hitOlder = false;
    for (const ev of events) {
      const at = new Date(ev.at);
      // Strictly newer than the window's own end: a job that runs a little late must not pull
      // tomorrow's events into today's digest.
      if (at >= window.end) continue;
      if (at < window.start) { hitOlder = true; break; }
      collected.push(ev);
    }
    if (hitOlder || !nextCursor) break;
    cursor = nextCursor;
  }
  return collected;
}

const countTypes = (events: readonly FeedEvent[], types: readonly FeedEventType[]): number =>
  events.filter((e) => types.includes(e.type)).length;

export async function readDigestInput(
  tx: Tx, window: DigestWindow, homeUrl: string,
): Promise<DigestInput> {
  const counters = await readSubscriberCounters(tx);
  const events = await readWindowFeedEvents(tx, window);

  const newlyActive = countTypes(events, ['subscribe.confirmed']);
  const newlyUnsubscribed = countTypes(events, ['unsubscribe']);
  const quarantined = countTypes(events, ['inbound.quarantined', 'file.quarantined']);
  const rateLimited = countTypes(events, ['inbound.rate_limited', 'file.rate_limited']);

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
    homeUrl,
  };
}
