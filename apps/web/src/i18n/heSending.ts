/**
 * apps/web/src/i18n/heSending.ts — the daily sending limit and what has really happened to a message. Every joined
 * sentence and every plural is a function here, so another language replaces this file and nothing else.
 * [new copy] awaiting register review.
 */
import { formatNumber, plural } from '../lib/format.ts';

const daysText = (n: number): string => plural(n, { one: 'יום אחד', two: 'יומיים', many: '{n} ימים' });
const messages = (n: number): string => plural(n, { one: 'הודעה אחת', two: 'שתי הודעות', many: '{n} הודעות' });

/** The report's first sentence: only what is true now. */
export function headline(o: { total: number; sent: number; delivered: number; queued: number; cancelled: boolean }): string {
  const { total, sent, delivered, queued } = o;
  const n = formatNumber;
  const confirmed = delivered === 0 ? 'עדיין אין אישור שהגיעו ליעדן.' : delivered >= sent ? 'כולן נמסרו.' : `${n(delivered)} נמסרו, על השאר עוד אין אישור.`;
  if (o.cancelled) return sent === 0 ? 'השליחה בוטלה לפני שיצאה אף הודעה.' : `השליחה בוטלה. יצאו ${n(sent)} מתוך ${n(total)}. ${confirmed}`;
  if (queued > 0 && sent === 0) return `עדיין לא יצאה אף הודעה. ${messages(queued)} ממתינות לשליחה.`;
  if (queued > 0) return `יצאו ${n(sent)} מתוך ${n(total)}, ועוד ${n(queued)} ממתינות. ${confirmed}`;
  if (sent === 0) return 'אף הודעה לא יצאה.';
  if (delivered >= total) return `הדיוור נשלח ל-${n(total)} נרשמים, וכולם קיבלו אותו.`;
  return `${sent === total ? `הדיוור נשלח ל-${n(total)} נרשמים.` : `הדיוור נשלח ל-${n(sent)} מתוך ${n(total)}.`} ${confirmed}`;
}

export const noFailuresSoFar = 'עד כה לא נכשלה אף הודעה.';

/** In the send dialog, when a send does not fit in today's limit. */
export function takesDays(e: { people: number; days: number; dailyLimit: number; today: number; ahead: number; finish: string }): string[] {
  return [
    `השליחה ל-${formatNumber(e.people)} נמענים תימשך בערך ${daysText(e.days)}, ותסתיים בסביבות ${e.finish}.`,
    `מגבלת השליחה היא ${formatNumber(e.dailyLimit)} ביום. ${e.today > 0 ? `היום ייצאו ${formatNumber(e.today)}, והשאר בימים הבאים.` : 'היום כבר לא ייצאו הודעות נוספות.'}`,
    ...(e.ahead > 0 ? [`לפניהן ממתינים עוד ${formatNumber(e.ahead)} נמענים מדיוורים אחרים.`] : []),
  ];
}
/** The plan screen. */
export const dailyLimit = (n: number): string => `מגבלת השליחה: עד ${formatNumber(n)} הודעות ביום.`;
export const fullList = (days: number): string => `דיוור לכל הרשימה, גם כשהיא בגודל המרבי, יוצא תוך ${daysText(days)} לכל היותר (כשאין דיוורים אחרים בתור).`;

export const cannotSend = 'מגבלת השליחה היומית היא אפס, ולכן אי אפשר לדעת מתי ההודעה תצא. פנו אלינו.';

export const usage = (used: number, limit: number): string => `היום נשלחו ${formatNumber(used)} מתוך ${formatNumber(limit)} ההודעות המותרות ביום.`;
export const waitingMail = (n: number): string => `${messages(n)} של אישור והודעות אליכם ממתינות לשליחה, ויוצאות לפני הדיוורים.`;

/** Feed and self-test lines while the mail they describe has not left. */
export const waiting: Record<string, string> = {
  'subscribe.requested': '{who} ביקש להצטרף. בקשת האישור ממתינה לשליחה.',
  'subscribe.confirmed': '{who} אישר והצטרף לרשימה. מייל ברוכים הבאים ממתין לשליחה.',
  unsubscribe: '{who} ביקש להסיר את עצמו. הסרנו מיד; אישור ההסרה ממתין לשליחה.',
  'file.confirm_sent': 'כתובת שאיננו מכירים ביקשה את "{fileName}". בקשת האישור ממתינה לשליחה.',
  'subscribe.clarification_sent': 'התשובה של {who} לא הובנה. ההבהרה ממתינה לשליחה.',
  confirmation_sent: 'בקשת האישור לכתובת {who} ממתינה לשליחה',
  welcome_sent: 'מייל ברוכים הבאים ממתין לשליחה',
};
export const failed: Record<string, string> = {
  'subscribe.requested': '{who} ביקש להצטרף. לא הצלחנו לשלוח לו את בקשת האישור.',
  'subscribe.confirmed': '{who} אישר והצטרף לרשימה. לא הצלחנו לשלוח את מייל ברוכים הבאים.',
  unsubscribe: '{who} ביקש להסיר את עצמו. הסרנו מיד; לא הצלחנו לשלוח אישור.',
  'file.confirm_sent': 'כתובת שאיננו מכירים ביקשה את "{fileName}". לא הצלחנו לשלוח את בקשת האישור.',
  'subscribe.clarification_sent': 'התשובה של {who} לא הובנה. לא הצלחנו לשלוח הבהרה.',
  confirmation_sent: 'לא הצלחנו לשלוח את בקשת האישור לכתובת {who}',
  welcome_sent: 'לא הצלחנו לשלוח את מייל ברוכים הבאים',
};

/** After a refusal: we do not know when, so no time is given. */
export const waitingOnLimit = 'ממתינים למגבלת השליחה. ננסה שוב בעצמנו.';

/** An import whose work stopped. */
export const stalled = {
  title: 'הייבוא נכשל',
  body: 'משהו נעצר אצלנו באמצע, ולא בגלל הקובץ שלכם. מה שכבר נקלט נשמר.',
  again: 'נסו שוב',
  failedAgain: 'גם עכשיו זה לא הצליח להתחיל. נסו שוב בעוד כמה דקות.',
} as const;
