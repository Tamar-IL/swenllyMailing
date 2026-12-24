/** apps/api/src/domain/people/days.ts — a day and month without a year: birthdays. Civil days in the owner's time zone. */
const TZ = 'Asia/Jerusalem';
const civil = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const civilDay = (at: Date): string => civil.format(at);
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Today and the `count - 1` days after it, each as month*100+day. 29 February is kept on the 28th in a year without one. */
export function dayMonthsFrom(at: Date, count: number): number[] {
  const start = Date.parse(`${civilDay(at)}T12:00:00Z`);
  const out = new Set<number>();
  for (let i = 0; i < Math.min(count, 366); i++) {
    const d = new Date(start + i * 86_400_000);
    const md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    out.add(md);
    if (md === 228 && !leap(d.getUTCFullYear())) out.add(229);
  }
  return [...out];
}
