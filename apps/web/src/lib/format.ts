/**
 * apps/web/src/lib/format.ts — dates, times, counts. UX flows §6.3.
 *
 * Four rules, all from §6.3, and each one has a failure mode worth naming:
 *
 *  1. **Always Asia/Jerusalem, never the browser's zone.** A consent record read in a lawyer's
 *     office in New York must show the time the request actually arrived in Israel. The
 *     evidentiary screens additionally PRINT the zone (`(שעון ישראל)`), because those are the two
 *     screens whose timestamps may be read by a third party.
 *  2. **`DD/MM/YYYY` and 24-hour `HH:MM`, never ISO.** ISO in front of a non-technical Hebrew
 *     reader is a machine string pretending to be a date.
 *  3. **Relative time is allowed only in the feed and the header**, and absolute is always
 *     available on hover. Absolute is MANDATORY in the consent record, the audit trail and the
 *     broadcast report.
 *  4. **Hebrew plurals are not `n + " נרשמים"`.** Hebrew has a distinct dual and agreement rules
 *     Latin does not, so the string layer takes `one` / `two` / `many` forms.
 */

export const TZ = 'Asia/Jerusalem';

/**
 * The parts, assembled by hand rather than taking `Intl`'s formatted string.
 *
 * `he-IL` renders a numeric date as `03.09.2026` on current ICU — dots, not slashes — and flows
 * §6.3 and §4.0 r7 both specify `DD/MM/YYYY`. More importantly, `apps/api/src/lib/hebrew.ts`
 * assembles it the same way for every transactional email, so taking the locale's default here
 * would mean the same consent date rendered one way on the certificate and another way in the
 * message quoted beside it. Assembling from parts also makes the format immune to an ICU update.
 */
const datePartsFormatter = new Intl.DateTimeFormat('he-IL', {
  timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric',
});
const timeFormatter = new Intl.DateTimeFormat('he-IL', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const secondsFormatter = new Intl.DateTimeFormat('he-IL', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const weekdayFormatter = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long' });
const dayMonthFormatter = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, day: 'numeric', month: 'long' });

const asDate = (value: Date | string | number): Date =>
  value instanceof Date ? value : new Date(value);

/** `03/09/2026` */
export function formatDate(value: Date | string | number): string {
  const parts = datePartsFormatter.formatToParts(asDate(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')}`;
}

/** `14:32` */
export const formatTime = (value: Date | string | number): string =>
  timeFormatter.format(asDate(value));

/** `14:32:07` — the self-test narration, where the seconds ARE the point (visual §4.13). */
export const formatSeconds = (value: Date | string | number): string =>
  secondsFormatter.format(asDate(value));

/** `03/09/2026, 14:32` — the everyday absolute stamp. */
export const formatDateTime = (value: Date | string | number): string =>
  `${formatDate(value)}, ${formatTime(value)}`;

/**
 * `03/09/2026, 14:32:07 (שעון ישראל)` — evidentiary form.
 * The zone is stated because these timestamps may be read by somebody who is not in Israel and
 * has no way to know what zone an unlabelled time is in.
 */
export const formatEvidence = (value: Date | string | number): string =>
  `${formatDate(value)}, ${formatSeconds(value)} (שעון ישראל)`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * `לפני 2 דקות`. Feed and header only; the caller must also put `formatDateTime` in `title`.
 *
 * `עכשיו` under a minute rather than "0 minutes ago": a counter that reads zero looks broken,
 * and the heartbeat's entire job is to look alive.
 */
export function formatRelative(value: Date | string | number, now: Date = new Date()): string {
  const then = asDate(value).getTime();
  const delta = now.getTime() - then;
  if (delta < 0) return 'עכשיו';
  if (delta < MINUTE) return 'עכשיו';
  if (delta < HOUR) {
    const n = Math.floor(delta / MINUTE);
    return n === 1 ? 'לפני דקה' : n === 2 ? 'לפני שתי דקות' : `לפני ${n} דקות`;
  }
  if (delta < DAY) {
    const n = Math.floor(delta / HOUR);
    return n === 1 ? 'לפני שעה' : n === 2 ? 'לפני שעתיים' : `לפני ${n} שעות`;
  }
  const n = Math.floor(delta / DAY);
  return n === 1 ? 'אתמול' : n === 2 ? 'לפני יומיים' : `לפני ${n} ימים`;
}

/** `היום` / `אתמול` / `יום שלישי, 2 בספטמבר` — the feed's sticky day headers (visual §4.5). */
export function formatDayHeader(value: Date | string | number, now: Date = new Date()): string {
  const d = asDate(value);
  const key = (x: Date) => formatDate(x);
  if (key(d) === key(now)) return 'היום';
  if (key(d) === key(new Date(now.getTime() - DAY))) return 'אתמול';
  return `יום ${weekdayFormatter.format(d).replace(/^יום\s*/, '')}, ${dayMonthFormatter.format(d)}`;
}

/**
 * Days remaining, rounded UP and floored at zero.
 *
 * Up, not to-nearest: `יימחק בעוד 4 ימים` must never say 4 when there are three and a half left.
 * The TTL countdown is a promise about a deletion (AC-S5), so it errs toward the owner acting
 * sooner rather than being surprised.
 */
export function daysUntil(value: Date | string | number, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((asDate(value).getTime() - now.getTime()) / DAY));
}

/**
 * Seconds remaining until `value`, rounded UP and floored at zero — the L9 60-second cancel-
 * window countdown (`components/narration.tsx`'s `<CancelWindow>`).
 *
 * Ceil, not round or floor: an owner reading `47` in a panic must never find out the window was
 * actually 46.4s — the number is a promise about how long they still have, same reasoning as
 * `daysUntil` above. Floored at zero rather than going negative once `sendAt` has passed, which
 * is also the exact instant the caller should stop rendering the window at all.
 */
export function secondsUntil(value: Date | string | number, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((asDate(value).getTime() - now.getTime()) / 1000));
}

export type PluralForms = { one: string; two: string; many: string };

/**
 * Hebrew number agreement (§6.3).
 *
 * Hebrew has a real dual — `יומיים`, `שעתיים`, `שנתיים` — and it is not optional register: the
 * literal `2 ימים` reads as a translation. Zero takes the plural form (`0 נרשמים`).
 * `{n}` in the chosen form is replaced with the Western digits, which the bidi algorithm renders
 * correctly inside RTL text without any help (§6.3, §1.5 r7).
 */
export function plural(n: number, forms: PluralForms): string {
  const form = n === 1 ? forms.one : n === 2 ? forms.two : forms.many;
  return form.replace('{n}', formatNumber(n));
}

/** `1,000`. Grouping separators, Western digits, per §6.3. */
export const formatNumber = (n: number): string => new Intl.NumberFormat('he-IL').format(n);

/**
 * `2.4 MB`. The UI never prints a hard-coded attachment ceiling (decision A6, UX §8 concern 7),
 * but it does print a FILE's own size, which is a fact about that file.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${formatNumber(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 }).format(rounded)} ${units[unit]}`;
}
