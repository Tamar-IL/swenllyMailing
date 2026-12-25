/** apps/web/src/i18n/heReports.ts — the Hebrew of the reports screen. A second language is a second file with the same shape. [new copy] */
import { plural } from '../lib/format.ts';

const mailings = (n: number): string => plural(n, { one: 'דיוור אחד', two: 'שני דיוורים', many: `${n} דיוורים` });

export const page = {
  title: 'דוחות', loadFailed: 'לא הצלחנו לטעון את הדוחות.', retry: 'לנסות שוב', updating: 'טוענים את התקופה…',
  rangeLabel: 'תקופה', ranges: { 7: '7 ימים', 30: '30 יום', 90: '90 יום', year: 'השנה', custom: 'תאריכים אחרים' } as Record<string, string>,
  from: 'מתאריך', to: 'עד תאריך', show: 'הצגה',
  period: (from: string, to: string): string => (from === to ? from : `${from} עד ${to}`),
  compared: (from: string, to: string): string => `בהשוואה ל־${from === to ? from : `${from} עד ${to}`}`,
  download: 'הורדה לאקסל', downloadOf: (what: string): string => `הורדה לאקסל: ${what}`,
} as const;

export const errors: Record<string, string> = {
  range_invalid: 'בחרו שני תאריכים.', range_order: 'התאריך הראשון צריך להיות לפני השני.', range_future: 'אפשר לבחור עד היום.', range_too_long: 'אפשר לבחור עד שנה אחת.',
};

export const measured = {
  title: 'מה לא תמצאו כאן',
  body: 'אנחנו לא מודדים מי פתח דיוור או לחץ על קישור. דואר מסונן חוסם את המדידה, והמספר היה מטעה. גם תשובות לא נספרות: הן מגיעות ישר לתיבת המייל שלכם.',
} as const;

export const sent = {
  title: 'הדיוורים בתקופה', none: 'לא נשלחו דיוורים בתקופה הזאת.',
  count: (n: number): string => (n === 1 ? 'נשלח דיוור אחד' : n === 2 ? 'נשלחו שני דיוורים' : `נשלחו ${n} דיוורים`),
  messages: 'הודעות שנשלחו', delivered: 'הגיעו', bounced: 'חזרו', complained: 'סימנו כספאם', unsubscribed: 'הוסרו', requests: 'ביקשו קובץ',
  help: {
    delivered: 'השרת של הנמען אישר שקיבל', bounced: 'הכתובת לא קיבלה את ההודעה', complained: 'הנמען סימן כספאם', unsubscribed: 'הוסרו מהרשימה תוך שבוע מההודעה, גם מי שסימן כספאם', requests: 'ביקשו קובץ תוך שבוע מההודעה',
  } as Record<string, string>,
  before: 'בתקופה הקודמת', same: (was: string): string => `כמו בתקופה הקודמת (${was})`, up: (was: string): string => `עלייה מ־${was}`, down: (was: string): string => `ירידה מ־${was}`, noBefore: 'לא נשלח דבר בתקופה הקודמת',
  waiting: (n: string): string => (Number(n) === 1 ? 'על הודעה אחת עוד אין אישור שהגיעה.' : `על ${n} הודעות עוד אין אישור שהגיעו.`),
  notCompared: 'בתקופה הזאת יש יותר דיוורים ממה שאפשר לסכם יחד, ולכן אין השוואה.',
  capped: (shown: number, total: number): string => `מוצגים ${shown} הדיוורים האחרונים מתוך ${total}. כדי לראות את השאר, בחרו תקופה קצרה יותר.`,
  tiny: 'פחות מ־0.1%',
} as const;

export const best = {
  title: 'מה בלט', requested: 'הכי הרבה ביקשו קובץ אחרי', left: 'הכי הרבה הוסרו אחרי', bounced: 'הכי הרבה כתובות חזרו אחרי',
  requestedOf: (share: string): string => `${share} מהנמענים ביקשו קובץ`, leftOf: (share: string): string => `${share} מהנמענים הוסרו`, bouncedOf: (share: string): string => `${share} מהכתובות חזרו`,
  quiet: (n: number, of: number): string => (n === of ? `אחרי אף אחד מ־${of} הדיוורים לא הוסר איש.` : `אחרי ${mailings(n)} מתוך ${of} לא הוסר איש.`),
  nothing: 'אין דיוור שבלט לטובה או לרעה.', few: (min: number): string => `כדי להשוות צריך לפחות שני דיוורים שנשלחו ל־${min} אנשים או יותר.`,
  how: 'ההשוואה היא לפי חלק מהנמענים, לא לפי מספר.',
} as const;

export const growth = {
  title: 'הרשימה', active: 'נרשמים פעילים היום', joined: 'הצטרפו', left: 'הוסרו', bounced: 'כתובות שחזרו', net: 'שינוי בסך הכול',
  none: 'לא הייתה תנועה ברשימה בתקופה הזאת.', chart: 'הצטרפויות והסרות לאורך התקופה. אפשר לעבור בין העמודות בחצים.', hint: 'הזמן מתקדם מימין לשמאל.',
  readout: (when: string, joined: string, left: string): string => `${when}: הצטרפו ${joined} · הוסרו ${left}`,
  table: 'המספרים בטבלה', when: { day: 'יום', week: 'שבוע', month: 'חודש' } as Record<string, string>, downloadWhat: 'הרשימה לפי יום',
  before: (was: string): string => `בתקופה הקודמת ${was}`,
} as const;

export const list = {
  title: 'כל דיוור בנפרד', col: { subject: 'נושא', date: 'נשלח', sent: 'נשלחו' }, more: (n: number): string => (n === 1 ? 'הצגת עוד אחד' : `הצגת עוד ${n}`),
  note: 'הסרות ובקשות קבצים נספרות בתוך שבוע מההודעה. מי שהוסר אחרי שני דיוורים מופיע ליד שניהם, אבל בסיכום למעלה הוא נספר פעם אחת.',
} as const;

export const groups = {
  archived: '(בארכיון)',
  title: 'לפי קבוצה', none: 'עוד אין קבוצות.', col: { name: 'קבוצה', active: 'פעילים היום', mailings: 'דיוורים לקבוצה' },
  note: 'לפי מי שנמצא בקבוצה היום.', capped: (shown: number, total: number): string => `מוצגות ${shown} הקבוצות הגדולות מתוך ${total}. בקובץ להורדה מופיעות כולן.`,
} as const;

export const automations = {
    unnamed: 'הודעה בעריכה',
  title: 'הודעות אוטומטיות', none: 'עוד לא נשלחו הודעות אוטומטיות.', note: 'הודעות אוטומטיות נשלחות כל הזמן, ולכן המספרים כאן הם מאז שהופעלו ולא רק מהתקופה.',
  step: (name: string, n: number): string => `${name}, הודעה ${n}`,
} as const;

export const months = ['ינו׳', 'פבר׳', 'מרץ', 'אפר׳', 'מאי', 'יוני', 'יולי', 'אוג׳', 'ספט׳', 'אוק׳', 'נוב׳', 'דצמ׳'] as const;
