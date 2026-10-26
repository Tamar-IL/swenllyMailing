/**
 * apps/api/src/domain/billing/periods.ts — the monthly billing calendar (§5.1).
 *
 * THE ANNIVERSARY IS A DAY-OF-MONTH, NOT A DATE. An account first paid on the 31st renews on
 * Apr 30, then May 31 — not Apr 30 and then the 30th forever, which is what repeatedly adding
 * "one month" to the previous end does. So the next end is always computed from the ANCHOR day,
 * clamped to the length of the target month (§5.1: "months without that day renew on their last
 * day"). The time of day is carried over unchanged.
 *
 * All calendar arithmetic is in Asia/Jerusalem local dates, because that is the calendar the
 * customer reads their charge date in; the instants stored are UTC as everywhere else.
 */
import { localHourToUtc } from '../digest/schedule.ts';

const ZONE = 'Asia/Jerusalem';

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function localParts(at: Date): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The local day-of-month an account's anniversary is anchored to: the day of its first charge. */
export function anchorDayOf(at: Date): number {
  return localParts(at).day;
}

/**
 * The end of the period that starts at `from`: the same local time of day, `months` calendar months
 * later, on `anchorDay` clamped to that month's length.
 */
export function addBillingMonths(from: Date, anchorDay: number, months = 1): Date {
  if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
    throw new RangeError(`anchor day must be 1..31, got ${anchorDay}`);
  }
  const p = localParts(from);
  const monthIndex = p.month - 1 + months;
  const year = p.year + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12 + 1;
  const day = Math.min(anchorDay, daysInMonth(year, month));
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const atHour = localHourToUtc(dateKey, p.hour, ZONE);
  return new Date(atHour.getTime() + (p.minute * 60 + p.second) * 1000 + (from.getTime() % 1000));
}

export const DAY_MS = 24 * 3_600_000;

export function addDays(at: Date, days: number): Date {
  return new Date(at.getTime() + days * DAY_MS);
}
