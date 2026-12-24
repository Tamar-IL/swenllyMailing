/**
 * apps/api/src/domain/reports/period.ts — which days a report covers, in the calendar of Israel.
 *
 * A period is whole days, both ends included, and today counts. The one before it has the same number of days and ends the
 * day before; for "this year" it is the same dates a year earlier, which is what a yearly comparison means.
 */
const TZ = 'Asia/Jerusalem';
const DAY = 86_400_000;
export const MAX_DAYS = 366;
export const RANGES = ['7', '30', '90', 'year', 'custom'] as const;
export type RangeKind = (typeof RANGES)[number];
export type Grain = 'day' | 'week' | 'month';
export type Days = { from: string; to: string };
export type Period = Days & { kind: RangeKind; days: number; grain: Grain; previous: Days };
export type PeriodProblem = 'range_invalid' | 'range_order' | 'range_future' | 'range_too_long';

const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (at: Date): string => day.format(at);
const num = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY;
const str = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (d: string, n: number): string => str(num(d) + n);
/** `YYYY-MM-DD` that exists: 2026-02-30 does not. */
const real = (v: unknown): boolean => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(num(v)) && str(num(v)) === v;
/** The same date a year earlier; the 29th of February becomes the 28th. */
const yearBefore = (d: string): string => { const v = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`; return real(v) ? v : addDays(`${v.slice(0, 7)}-01`, 27); };
const grainOf = (days: number): Grain => (days <= 31 ? 'day' : days <= 92 ? 'week' : 'month');

export function readPeriod(q: { range?: unknown; from?: unknown; to?: unknown }, now: Date): Period | PeriodProblem {
  const today = dayOf(now), kind = q.range === undefined || q.range === null ? '30' : q.range;
  if (!(RANGES as readonly unknown[]).includes(kind)) return 'range_invalid';
  const make = (from: string, to: string, previous: Days): Period => { const days = num(to) - num(from) + 1; return { kind: kind as RangeKind, from, to, days, grain: grainOf(days), previous }; };
  if (kind === 'year') { const from = `${today.slice(0, 4)}-01-01`; return make(from, today, { from: yearBefore(from), to: yearBefore(today) }); }
  let from: string = kind === 'custom' ? today : addDays(today, 1 - Number(kind)), to = today;
  if (kind === 'custom') {
    if (!real(q.from) || !real(q.to)) return 'range_invalid';
    [from, to] = [q.from as string, q.to as string];
    if (from > to) return 'range_order';
    if (to > today) return 'range_future';
  }
  const days = num(to) - num(from) + 1;
  if (days > MAX_DAYS) return 'range_too_long';
  return make(from, to, { from: addDays(from, -days), to: addDays(from, -1) });
}

/** The stretches the chart draws, oldest first. Weeks begin on Sunday; the first and last may be cut by the period itself. */
export function buckets(p: Period): Days[] {
  const out: Days[] = [];
  for (let from = p.from; from <= p.to;) {
    const end = p.grain === 'day' ? from
      : p.grain === 'week' ? addDays(from, 6 - new Date(num(from) * DAY).getUTCDay())
      : addDays(`${Number(from.slice(5, 7)) === 12 ? Number(from.slice(0, 4)) + 1 : from.slice(0, 4)}-${String(Number(from.slice(5, 7)) % 12 + 1).padStart(2, '0')}-01`, -1);
    const to = end < p.to ? end : p.to;
    out.push({ from, to });
    from = addDays(to, 1);
  }
  return out;
}
