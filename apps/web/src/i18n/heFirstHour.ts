/**
 * apps/web/src/i18n/heFirstHour.ts — what a new customer meets first: the wait for our approval, the pace of the first
 * invitations, an editor handing a draft to the owner, and the sender details a law asks for.
 *
 * How long our approval takes is a promise only the founder can make (decision ACC-9), so nothing here gives a time.
 */
import { formatNumber } from '../lib/format.ts';

const why = 'הצוות של Swenlly בודק כל חשבון חדש פעם אחת, לפני השליחה הראשונה. כך המיילים של כל הלקוחות ממשיכים להגיע לתיבות.';

export const approval = {
  title: 'הרשימה שמורה ומחכה לאישור החשבון',
  counts: (n: number, m: number) => `${n === 1 ? 'כתובת אחת מוכנה' : `${formatNumber(n)} כתובות מוכנות`}${m > 0 ? `, ${m === 1 ? 'אחת לא נוספה' : `${formatNumber(m)} לא נוספו`}` : ''}.`,
  who: `${why} כשהבדיקה תסתיים נודיע לכם במייל.`,
  then: 'אין צורך לעשות דבר. ברגע שנאשר, ההזמנות שאישרתם יֵצאו מעצמן ונודיע לכם במייל. עד אז אף אחד מהרשימה לא יקבל כלום.',
  asked: (when: string) => `אישרתם את הייבוא ב־${when}.`,
  banner: (n: number) => `${n === 1 ? 'כתובת אחת מחכה' : `${formatNumber(n)} כתובות מחכות`} לאישור החשבון. הצוות שלנו בודק, ואחרי האישור ההזמנות יֵצאו מעצמן.`,
  setup: (n: number) => `${n === 1 ? 'אחד שמור' : `${formatNumber(n)} שמורים`} · מחכים לאישור החשבון`,
  setupYours: (n: number, when: string) => `${n === 1 ? 'אחד שמור' : `${formatNumber(n)} שמורים`} עד ${when} · עוד לא נשלחו הזמנות`,
  broadcast: `${why} ברגע שנאשר נודיע לכם במייל, ואז תוכלו לשלוח מכאן. הטיוטה נשמרה.`,
  manual: `${why} כשהבדיקה תסתיים נודיע לכם במייל.`,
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

/** An editor hands a draft to the owner, and may get it back. */
export const handover = {
  ready: 'מוכן לאישור הבעלים',
  readyBusy: 'הדיוור עוד נשמר.',
  help: 'רק בעלי העסק שולחים. הם יקבלו התראה ומייל, ויוכלו לבדוק ולשלוח.',
  readyDone: 'הדיוור הועבר לאישור. בעלי העסק קיבלו התראה.',
  waiting: (when: string) => `הדיוור מחכה לאישור הבעלים מאז ${when}.`,
  waitingChange: 'אפשר עדיין לתקן. אחרי שינוי צריך לסמן שוב שהוא מוכן.',
  forOwner: (who: string) => (who === '' ? 'הדיוור הזה מוכן ומחכה לאישור שלכם.' : `הדיוור הזה מוכן ומחכה לאישור שלכם. הועבר על ידי ${who}.`),
  review: 'לבדיקה ולשליחה',
  giveBack: 'החזרה לתיקון',
  giveBackTitle: 'להחזיר את הדיוור לתיקון?',
  note: 'מה צריך לתקן',
  noteHelp: 'לא חובה. מי שהכין את הדיוור יראה את ההערה כאן ובמייל.',
  confirm: 'החזרה',
  cancel: 'ביטול',
  givenBack: 'הדיוור הוחזר לתיקון.',
  returned: (who: string) => (who === '' ? 'הדיוור חזר לתיקון.' : `הדיוור חזר לתיקון. הוחזר על ידי ${who}.`),
  chip: 'מחכה לאישור',
  chipReturned: 'חזר לתיקון',
  step: 'אפשר להעביר לאישור',
  stepName: 'אישור',
  cards: {
    drafts_ready: { text: '{n} דיוורים מוכנים ומחכים לאישור שלכם.', textOne: 'הדיוור "{subject}" מוכן ומחכה לאישור שלכם.', action: 'לבדיקה' },
    drafts_returned: { text: '{n} דיוורים חזרו לתיקון.', textOne: 'הדיוור "{subject}" חזר לתיקון.', action: 'לתיקון' },
  },
  errors: { content_changed: 'הדיוור השתנה בינתיים. בדקו אותו וסמנו שוב.', draft_unfinished: 'חסר נושא או תוכן, או שחלק מהדיוור לא הושלם.', not_ready: 'הדיוור כבר לא מחכה לאישור.', other: 'זה לא הצליח. נסו שוב.' },
} as const;

/** Asked during setup, so the first send is not where the owner hears about it. */
export const senderAsk = {
  title: 'איך הנמענים ידעו מי שלח להם?',
  about: 'החוק מחייב לכתוב בתחתית כל דיוור מי שלח אותו ואיך ליצור קשר. כותבים פעם אחת, וזה מתווסף לבד.',
  label: 'שם, כתובת ודרך ליצור קשר',
  example: 'לדוגמה: מאפיית הבית, רחוב האלה 5, בני ברק, 03-0000000',
  save: 'שמירה',
  saved: 'פרטי השולח נשמרו.',
  ready: 'פרטי השולח בתחתית הדיוור מוכנים',
  failed: 'לא הצלחנו לשמור. בדקו שאין בשורה קישור, ונסו שוב.',
} as const;
