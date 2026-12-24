/**
 * apps/web/src/i18n/heFirstHour.ts — what a new customer meets first: the wait for our approval, the pace of the first
 * invitations, an editor handing a draft to the owner, and the sender details a law asks for.
 *
 * `approval.by` is a PROMISE about our own team, said in every place that waits for it. It is written once, here.
 */
import { formatNumber } from '../lib/format.ts';

const by = 'עד סוף יום העבודה הבא';
const why = 'הצוות של Swenlly בודק כל חשבון חדש פעם אחת, לפני השליחה הראשונה. כך המיילים של כל הלקוחות ממשיכים להגיע לתיבות.';

export const approval = {
  by,
  title: 'הרשימה שמורה ומחכה לאישור החשבון',
  counts: (n: number, m: number) => (m > 0 ? `${formatNumber(n)} כתובות מוכנות, ${formatNumber(m)} לא נוספו.` : `${formatNumber(n)} כתובות מוכנות.`),
  who: `${why} הבדיקה מסתיימת ${by}.`,
  then: 'אין צורך לעשות דבר. ברגע שנאשר, ההזמנות שאישרתם יֵצאו מעצמן ונודיע לכם במייל. עד אז אף אחד מהרשימה לא יקבל כלום.',
  asked: (when: string) => `אישרתם את הייבוא ב־${when}.`,
  banner: (n: number) => `${formatNumber(n)} כתובות מחכות לאישור החשבון. הצוות שלנו בודק ${by}, וההזמנות יֵצאו מעצמן.`,
  setup: (n: number) => `${formatNumber(n)} שמורים · מחכים לאישור החשבון, ${by}`,
  setupYours: (n: number, when: string) => `${formatNumber(n)} שמורים עד ${when} · עוד לא נשלחו הזמנות`,
  broadcast: `${why} הבדיקה מסתיימת ${by}. ברגע שנאשר נודיע לכם במייל, ואז תוכלו לשלוח מכאן. הטיוטה נשמרה.`,
  manual: `${why} הבדיקה מסתיימת ${by}, ונודיע לכם במייל.`,
} as const;

const hours = (n: number) => (n === 24 ? 'יממה' : n === 1 ? 'שעה' : `${formatNumber(n)} שעות`);
const invites = (n: number) => (n === 1 ? 'הזמנה אחת' : `${formatNumber(n)} הזמנות`);
export const pace = {
  /** Before the import. `later` is above zero. */
  before: (first: number, later: number, after: number) =>
    `קודם ${first === 1 ? 'יוצאת' : 'יוצאות'} ${invites(first)}, ${later === 1 ? 'והאחרונה יוצאת' : `ו־${formatNumber(later)} הנותרות מתחילות לצאת`} אחרי ${hours(after)}. כך רואים שהכתובות נכונות ושהאנשים מכירים אתכם, לפני שפונים לכולם.`,
  /** After it. */
  next: (n: number, when: string) => `${n === 1 ? 'הזמנה אחת עוד לא יצאה, והיא תצא' : `${formatNumber(n)} הזמנות עוד לא יצאו. הבאה תצא`} ב־${when}. כך רואים שהראשונות הגיעו ושאף אחד לא מתנגד, לפני שפונים לכולם.`,
  late: (n: number) => `${n === 1 ? 'הזמנה אחת עוד לא יצאה' : `${formatNumber(n)} הזמנות עוד לא יצאו`}. הן יֵצאו בדקות הקרובות.`,
  sending: 'התחלנו לשלוח הזמנות.',
  notInvitedLabel: 'עוד לא הוזמנו',
  chip: 'עוד לא הוזמן',
  chipMeaning: 'נוסף מייבוא, והמייל שמבקש ממנו לאשר עוד לא יצא. לא יקבל דיוורים.',
  due: (when: string) => `ההזמנה תצא ב־${when}`,
  overdue: 'ההזמנה עוד לא יצאה',
  tile: (n: number) => `${n === 1 ? 'אחד מהם' : `${formatNumber(n)} מהם`} עוד לא הוזמנו.`,
} as const;
