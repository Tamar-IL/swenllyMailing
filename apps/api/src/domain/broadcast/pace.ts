/**
 * apps/api/src/domain/broadcast/pace.ts — the daily send window (decision F6).
 *
 * F6, stated by the orchestrator without flinching: "On the free tier (300/day) one broadcast to
 * 1,000 subscribers is a **four-day** operation." UX §2.5 turns that into a product rule —
 * "Paced sending is a first-class state, not an error" — and demands an honest progress line with
 * an ETA rather than a spinner over a multi-day silence.
 *
 * So pacing needs three numbers, and this module computes all three:
 *
 *   1. **The window.** A 24-hour bucket anchored at a fixed Israel-local hour, so a resumed send
 *      restarts in the morning rather than at midnight. The hour is config
 *      (`BROADCAST_WINDOW_START_HOUR`, default 8) and it is the number UX §2.5's
 *      "השליחה נמשכת מחר ב-08:00" renders. Buckets tile time with no gaps: 03:00 belongs to the
 *      window that opened at 08:00 *yesterday*, so there is never a dead hour in which a paced
 *      broadcast refuses to move for no visible reason.
 *   2. **The cap.** `min(tenant.daily_send_budget ?? config default, provider daily budget)`.
 *      The provider's own number is the ceiling we cannot argue with; the tenant's is the one
 *      support sets. Taking the minimum is what keeps us from discovering the cap as a mid-
 *      broadcast 429.
 *   3. **The ETA.** remaining / cap, in whole windows. Reported, not guessed at silently.
 *
 * ISRAEL TIME, NOT UTC. The anchor is a wall-clock hour a human agreed to, so it has to survive
 * DST. `Intl.DateTimeFormat` with `timeZone: 'Asia/Jerusalem'` is the only DST table in the
 * runtime; the offset is derived from it rather than hard-coded as +02:00, which would be wrong
 * for half the year.
 */

const TZ = 'Asia/Jerusalem';

const FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

export type WallClock = { year: number; month: number; day: number; hour: number; minute: number; second: number };

export function israelWallClock(at: Date): WallClock {
  const parts = FORMATTER.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  // `hour12: false` can render midnight as 24 in some ICU versions; normalise it.
  const hour = get('hour') % 24;
  return { year: get('year'), month: get('month'), day: get('day'), hour, minute: get('minute'), second: get('second') };
}

/** Milliseconds Israel local time is ahead of UTC at this instant (+2h or +3h). */
function israelOffsetMs(at: Date): number {
  const w = israelWallClock(at);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // Second precision is enough: no timezone offset has ever had a sub-second component.
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The UTC instant of a given Israel-local wall-clock hour on a given local date. Computed once
 * from the offset at the target date and then RE-CHECKED with the offset at the result, which is
 * what makes a DST-transition day come out right instead of an hour off.
 */
export function israelLocalToUtc(year: number, month: number, day: number, hour: number): Date {
  const naive = Date.UTC(year, month - 1, day, hour, 0, 0);
  let guess = new Date(naive - israelOffsetMs(new Date(naive)));
  const refined = new Date(naive - israelOffsetMs(guess));
  if (refined.getTime() !== guess.getTime()) guess = refined;
  return guess;
}

export type SendWindow = { start: Date; end: Date };

/**
 * The 24-hour send window `at` falls inside, anchored at `startHour` Israel local time.
 * Windows tile time: `end` of one is `start` of the next.
 */
export function currentWindow(at: Date, startHour: number): SendWindow {
  const w = israelWallClock(at);
  const anchorDay = w.hour >= startHour
    ? { y: w.year, m: w.month, d: w.day }
    : previousLocalDay(w);
  const start = israelLocalToUtc(anchorDay.y, anchorDay.m, anchorDay.d, startHour);
  const next = nextLocalDay({ ...w, year: anchorDay.y, month: anchorDay.m, day: anchorDay.d });
  const end = israelLocalToUtc(next.y, next.m, next.d, startHour);
  return { start, end };
}

/** Local-date arithmetic done in UTC on a bare date, where it cannot be bitten by an offset. */
function previousLocalDay(w: WallClock): { y: number; m: number; d: number } {
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day) - 86_400_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function nextLocalDay(w: WallClock): { y: number; m: number; d: number } {
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day) + 86_400_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

export type PacePlan = {
  window: SendWindow;
  /** The effective cap for this tenant in this window. */
  cap: number;
  /** Already spent inside the window, across ALL of this tenant's broadcasts. */
  spent: number;
  /** How many more messages may leave before the window closes. Never negative. */
  budget: number;
  /** Windows still needed after this one, given `remaining` recipients. */
  windowsRemaining: number;
  /** The two fields UX §2.5's report cannot derive: when we resume, and when we expect to finish. */
  nextWindowAt: Date;
  estimatedCompletionAt: Date;
};

export type PaceInput = {
  at: Date;
  startHour: number;
  /** `tenants.daily_send_budget`, or null to fall back to the config default. */
  tenantDailyBudget: number | null;
  /** The config fallback (`BROADCAST_DAILY_CAP`). */
  configDailyCap: number;
  /** `outboundMail.senderCapabilities().dailyBudget` — the number we cannot argue with. */
  providerDailyBudget: number;
  /** Broadcast messages this tenant has already sent inside the current window. */
  spentInWindow: number;
  /** Recipients still to address on this broadcast. */
  remaining: number;
};

export function planPace(input: PaceInput): PacePlan {
  const window = currentWindow(input.at, input.startHour);
  const cap = Math.max(0, Math.min(
    input.tenantDailyBudget ?? input.configDailyCap,
    input.providerDailyBudget,
  ));
  const spent = Math.max(0, input.spentInWindow);
  const budget = Math.max(0, cap - spent);

  // With no budget at all the send can never complete; the honest report is "not in this window,
  // and we cannot say when" rather than a fabricated date. `windowsRemaining = Infinity` is
  // surfaced as a null completion estimate by the caller.
  const afterThisWindow = Math.max(0, input.remaining - budget);
  const windowsRemaining = cap === 0
    ? (input.remaining > 0 ? Number.POSITIVE_INFINITY : 0)
    : Math.ceil(afterThisWindow / cap);

  const estimatedCompletionAt = Number.isFinite(windowsRemaining)
    ? new Date(window.end.getTime() + Math.max(0, windowsRemaining - 1) * (window.end.getTime() - window.start.getTime()))
    : window.end;

  return {
    window, cap, spent, budget, windowsRemaining,
    nextWindowAt: window.end,
    estimatedCompletionAt: input.remaining <= budget ? input.at : estimatedCompletionAt,
  };
}
