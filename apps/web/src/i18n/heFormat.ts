/** The words `lib/format.ts` needs. Loaded with the page in both languages (they are a few lines), never through `index.ts`. */
export const locale = 'he-IL';
export const now = 'עכשיו';
export const today = 'היום';
export const yesterday = 'אתמול';
export const israelTime = 'שעון ישראל';
export const minutesAgo = (n: number): string => (n === 1 ? 'לפני דקה' : n === 2 ? 'לפני שתי דקות' : `לפני ${n} דקות`);
export const hoursAgo = (n: number): string => (n === 1 ? 'לפני שעה' : n === 2 ? 'לפני שעתיים' : `לפני ${n} שעות`);
export const daysAgo = (n: number): string => (n === 1 ? 'אתמול' : n === 2 ? 'לפני יומיים' : `לפני ${n} ימים`);
/** `dd/mm/yyyy` */
export const date = (day: string, month: string, year: string): string => `${day}/${month}/${year}`;
export const dayHeader = (weekday: string, dayMonth: string): string => `יום ${weekday.replace(/^יום\s*/, '')}, ${dayMonth}`;
