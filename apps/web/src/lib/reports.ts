/** apps/web/src/lib/reports.ts — the reports without a screen: the server's answer, the period in the address bar, and numbers as words. Pure. */
import { ApiError } from './api.ts';
import { formatDate, formatNumber } from './format.ts';
import { reports as t } from '../i18n/index.ts';

export type Numbers = { sent: number; delivered: number; bounced: number; complained: number; unsubscribed: number; fileRequests: number };
export type MailingRow = Numbers & { id: string; subject: string; at: string; groupId: string | null };
export type StepRow = Numbers & { id: string; subject: string; automation: string; position: number };
export type Totals = Numbers & { mailings: number };
export type Moved = { joined: number; left: number; bounced: number };
export type Bucket = Moved & { from: string; to: string };
export type GroupRow = Moved & { id: string; name: string; active: number; mailings: number; archived: boolean };
export type Grain = 'day' | 'week' | 'month';
export type Report = {
  period: { kind: string; from: string; to: string; days: number; grain: Grain; previous: { from: string; to: string } };
  active: number;
  mailings: { rows: MailingRow[]; total: number; capped: boolean; totals: Totals; previous: Totals | null };
  highlights: { mostRequested: string | null; mostLeft: string | null; mostBounced: string | null; ranked: number; nobodyLeft: number };
  growth: { buckets: Bucket[]; totals: Moved; previous: Moved };
  groups: { rows: GroupRow[]; total: number };
  automations: StepRow[];
  /** Answers to "why did you leave": counts only, never who. */
  reasons?: { asking: boolean; counts: { reason: string; count: number }[] };
};

export const RANGES = ['7', '30', '90', 'year', 'custom'] as const;
export type Range = { range: (typeof RANGES)[number]; from: string; to: string };
export function readRange(p: URLSearchParams): Range {
  const range = p.get('range') as Range['range'], from = p.get('from') ?? '', to = p.get('to') ?? '';
  if (!RANGES.includes(range) || (range === 'custom' && !(from && to))) return { range: '30', from: '', to: '' };
  return range === 'custom' ? { range, from, to } : { range, from: '', to: '' };
}
export const rangeQuery = (r: Range): string => (r.range === 'custom' ? `range=custom&from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}` : `range=${r.range}`);
export const reportError = (err: unknown): string | null => (err instanceof ApiError ? t.errors[err.code ?? ''] ?? null : null);

const percent = new Intl.NumberFormat('he-IL', { style: 'percent', maximumFractionDigits: 1 });
/** A share, or null when there is nothing to take a share of. Something that happened never rounds down to nothing. */
export function share(n: number, of: number): string | null {
  if (of === 0) return null;
  const x = n / of;
  return n > 0 && x < 0.0005 ? t.sent.tiny : percent.format(x);
}
/** In words, by what is written on the screen: two shares that read the same are the same. */
export function compare(now: { n: number; of: number }, before: { n: number; of: number } | null): string | null {
  const was = before && share(before.n, before.of), is = share(now.n, now.of);
  if (!before || !was || is === null) return null;
  // "Up from less than 0.1%" is hard to read: the small share is named on its own.
  if (was === t.sent.tiny && is !== was) return t.growth.before(was);
  return is === was ? t.sent.same(was) : now.n * before.of > before.n * now.of ? t.sent.up(was) : t.sent.down(was);
}
export const compareCount = (now: number, before: number): string => {
  const was = formatNumber(before);
  return now === before ? t.sent.same(was) : now > before ? t.sent.up(was) : t.sent.down(was);
};
export const signed = (n: number): string => (n > 0 ? `+${formatNumber(n)}` : n < 0 ? `−${formatNumber(-n)}` : '0');

/** `2026-06-11` is a day in Israel, not a moment: read at noon, so no time zone moves it. */
export const dayLabel = (d: string): string => formatDate(`${d}T12:00:00Z`);
const monthLabel = (d: string): string => `${t.months[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
export const bucketLabel = (b: { from: string; to: string }, grain: Grain): string => (grain === 'month' ? monthLabel(b.from) : t.page.period(dayLabel(b.from), dayLabel(b.to)));
/** Under a column there is room for a few signs only. */
export const tickLabel = (b: { from: string }, grain: Grain): string => (grain === 'month' ? t.months[Number(b.from.slice(5, 7)) - 1]! : `${Number(b.from.slice(8, 10))}.${Number(b.from.slice(5, 7))}`);

/** A clean top for the axis (1, 2, 4, 6, 8 × a power of ten), never below 4 so one person is not a full bar, and always even: its middle is people too. */
export function axisTop(max: number): number {
  const v = Math.max(4, max), p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 6, 8, 10].map((m) => m * p).find((x) => x >= v)!;
}
