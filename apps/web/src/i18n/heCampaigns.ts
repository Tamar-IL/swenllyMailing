/**
 * apps/web/src/i18n/heCampaigns.ts — every word of the campaigns screen and of the composer's step line, aria labels
 * included. A sentence that joins values or counts is a FUNCTION here, so another language can order and inflect it its own
 * way; no component glues fragments. [new copy] awaiting register review.
 */
import { formatNumber, plural } from '../lib/format.ts';

const mailings = (n: number): string => plural(n, { one: 'דיוור אחד', two: 'שני דיוורים', many: '{n} דיוורים' });
const drafts = (n: number): string => plural(n, { one: 'טיוטה אחת', two: 'שתי טיוטות', many: '{n} טיוטות' });

export const tabs = {
  label: 'סוגי דיוורים',
  sent: 'נשלחו',
  drafts: 'טיוטות',
  outbox: 'בדרך החוצה',
  archive: 'ארכיון',
} as const;

export const toolbar = {
  search: 'חיפוש לפי שם או נושא',
  clearSearch: 'ניקוי החיפוש',
  sort: 'סדר',
  sorts: { newest: 'מהחדש לישן', oldest: 'מהישן לחדש', name: 'לפי שם' },
  outboxSorts: { newest: 'המאוחר קודם', oldest: 'הקרוב קודם', name: 'לפי שם' },
  filters: (active: number): string => (active === 0 ? 'סינון' : `סינון (${formatNumber(active)})`),
  audience: 'למי',
  anyAudience: 'כל הקהלים',
  everyone: 'כל הנרשמים',
  unchosen: 'עוד לא נבחר',
  archivedGroup: (name: string): string => `${name} (בארכיון)`,
  folder: 'תיקייה',
  anyFolder: 'כל התיקיות',
  noFolder: 'בלי תיקייה',
  goneFolder: 'התיקייה נמחקה',
  goneGroup: 'הקבוצה נמחקה',
  folderOption: (name: string, n: number): string => `${name} (${formatNumber(n)})`,
  manageFolders: 'ניהול תיקיות',
  from: 'מתאריך',
  to: 'עד תאריך',
  clear: 'ניקוי הסינון',
} as const;

export const list = {
  label: (tab: string): string => `רשימת הדיוורים: ${tab}`,
  selectAll: (n: number): string => (n === 1 ? 'סימון הדיוור שמוצג' : `סימון כל ${formatNumber(n)} המוצגים`),
  select: (name: string): string => `סימון ${name}`,
  /** Said beside "select all": what is ticked is what is on the screen, never what is not loaded. */
  notShown: (n: number): string => (n === 1 ? 'עוד דיוור אחד לא מוצג ולא יסומן.' : `עוד ${formatNumber(n)} לא מוצגים ולא יסומנו.`),
  shown: (shown: number, total: number): string => `מוצגים ${formatNumber(shown)} מתוך ${formatNumber(total)}`,
  more: 'הצגת עוד',
  moreFailed: 'לא הצלחנו לטעון עוד. נסו שוב.',
  noSubject: 'בלי נושא',
  subject: (s: string): string => `נושא: ${s}`,
  inFolder: (name: string): string => `תיקייה: ${name}`,
  to: (audience: string): string => `אל: ${audience}`,
  groupGone: 'הקבוצה נמחקה',
  edited: (when: string): string => `נערכה ${when}`,
  sentAt: (when: string): string => `נשלח ${when}`,
  scheduledFor: (when: string): string => `יישלח ${when}`,
  plannedFor: (when: string): string => `תוכנן ל־${when}`,
  startedAt: (when: string): string => `התחיל לצאת ${when}`,
  cancelledAt: (when: string): string => `בוטל ${when}, לפני שנשלח`,
  archivedAt: (when: string): string => `הועבר לארכיון ${when}`,
  held: (when: string): string => `ממתין לסיום המנוחה. ימשיך ${when}.`,
  underReview: 'חלון השליחה פתוח',
  nextWindow: (when: string): string => `המנה הבאה תצא ${when}.`,
} as const;

export const numbers = {
  label: (name: string): string => `מספרים של ${name}`,
  sent: 'נשלחו',
  bounced: 'חזרו',
  unsubscribed: 'הוסרו',
  complained: 'ספאם',
  fileRequests: 'ביקשו קובץ',
  note: 'הסרות, תלונות ובקשות קובץ נספרות במשך שבוע מהשליחה.',
} as const;

export const steps = {
  label: 'שלבי הדיוור',
  content: 'תוכן',
  audience: 'נמענים',
  send: 'שליחה',
  /** The name of the composer's part that a step leads to. Not the bare step name: a field there is called that. */
  part: (step: string): string => `שלב ${step}`,
  /** What a screen reader hears for one step. */
  aria: (step: string, state: string): string => `${step}: ${state}`,
  done: 'מוכן',
  missing: {
    no_subject: 'חסר נושא',
    empty: 'חסר תוכן',
    blocked: 'יש מה לתקן',
    unfinished: 'חלק לא הושלם',
    unchosen: 'לא נבחר למי',
    group_gone: 'הקבוצה נמחקה',
    group_unusable: 'הקבוצה לא זמינה',
    group_empty: 'אין מי שיקבל',
    nobody: 'אין נרשמים פעילים',
  } as Record<string, string>,
  sendWaits: 'אחרי שני השלבים',
  sendReady: 'אפשר לבדוק ולשלוח',
  sendWarnings: (n: number): string => plural(n, { one: 'הערה אחת לבדיקה', two: 'שתי הערות לבדיקה', many: '{n} הערות לבדיקה' }),
} as const;

export const menu = {
  open: (name: string): string => `פעולות: ${name}`,
  /** One action on one mailing, for a button whose words alone do not say on which. */
  of: (action: string, name: string): string => `${action}: ${name}`,
  edit: 'עריכה',
  report: 'דוח מלא',
  preview: 'תצוגה מקדימה',
  rename: 'שינוי שם',
  move: 'העברה לתיקייה',
  test: 'שליחת בדיקה אליי',
  template: 'שמירה כתבנית',
  cancel: 'ביטול השליחה',
  archive: 'העברה לארכיון',
  unarchive: 'החזרה מהארכיון',
  delete: 'מחיקה',
} as const;

export const bulk = {
  label: 'פעולות על המסומנים',
  selected: (n: number): string => plural(n, { one: 'סומן דיוור אחד', two: 'סומנו שני דיוורים', many: 'סומנו {n} דיוורים' }),
  clear: 'ביטול הסימון',
} as const;

export const remove = {
  title: (n: number): string => `למחוק ${drafts(n)}?`,
  body: (n: number): string => (n === 1 ? 'הטיוטה תימחק לתמיד, ואי אפשר לשחזר אותה.' : 'הטיוטות יימחקו לתמיד, ואי אפשר לשחזר אותן.'),
  go: (n: number): string => `מחיקת ${drafts(n)}`,
  done: (n: number): string => (n === 1 ? 'הטיוטה נמחקה.' : `נמחקו ${drafts(n)}.`),
  reviewTitle: 'חלון השליחה פתוח',
  reviewBody: (n: number): string => (n === 1
    ? 'חלון השליחה של הטיוטה הזו פתוח, אולי בלשונית אחרת. אם תמחקו, לא יהיה אפשר לשלוח אותה.'
    : `חלון השליחה של ${drafts(n)} פתוח, אולי בלשונית אחרת. אם תמחקו, לא יהיה אפשר לשלוח אותן.`),
  reviewGo: 'למחוק בכל זאת',
} as const;

export const archive = {
  done: (n: number): string => (n === 1 ? 'הדיוור הועבר לארכיון. הדוח שלו נשמר.' : `הועברו לארכיון ${mailings(n)}. הדוחות נשמרים.`),
  undone: (n: number): string => (n === 1 ? 'הדיוור חזר לרשימה.' : `חזרו לרשימה ${mailings(n)}.`),
  why: 'דיוור שיצא לא נמחק, כי הוא התיעוד של מה ששלחתם. אפשר להעביר אותו לארכיון.',
  nothing: 'הדיוורים שסומנו בוטלו לפני השליחה ונשארים כאן.',
} as const;

/** Why one of the ticked mailings was left as it was. */
export const refusals = {
  title: 'חלק לא בוצע',
  lines: {
    not_found: (n: number): string => `${mailings(n)}: כבר לא קיים.`,
    automation_step: (n: number): string => `${mailings(n)}: שייך לאוטומציה.`,
    not_a_draft: (n: number): string => `${mailings(n)}: כבר תוזמן או נשלח, ולכן לא נמחק.`,
    under_review: (n: number): string => `${mailings(n)}: חלון השליחה פתוח.`,
    not_finished: (n: number): string => `${mailings(n)}: השליחה עוד לא הסתיימה.`,
  } as Record<string, (n: number) => string>,
} as const;

export const cancelling = {
  title: 'לבטל את השליחה?',
  bodyScheduled: 'הדיוור לא יישלח. אפשר יהיה לפתוח אותו מחדש כטיוטה.',
  bodySending: 'מי שכבר קיבל, קיבל. לאחרים זה לא יישלח.',
  keep: 'להשאיר',
  go: 'ביטול השליחה',
  doneTitle: 'השליחה בוטלה',
  doneBody: (alreadySent: number): string => (alreadySent === 0 ? 'שום הודעה לא יצאה.'
    : plural(alreadySent, { one: 'הודעה אחת כבר יצאה לפני הביטול.', two: 'שתי הודעות כבר יצאו לפני הביטול.', many: '{n} הודעות כבר יצאו לפני הביטול.' })),
  reopen: 'פתיחה כטיוטה חדשה',
  failed: 'לא הצלחנו לבטל. בדקו את מצב הדיוור ונסו שוב.',
  tooLate: 'השליחה כבר הסתיימה, ואי אפשר לבטל אותה.',
} as const;

export const naming = {
  title: 'שם הדיוור',
  label: 'שם פנימי',
  help: 'רק אתם רואים את השם. בלי שם, הדיוור מופיע לפי הנושא.',
  placeholder: 'למשל: עלון שבועי, ניסן',
  save: 'שמירה',
  saved: 'השם נשמר.',
  waiting: 'השם יישמר יחד עם הטיוטה.',
} as const;

export const folders = {
  moveTitle: (n: number): string => (n === 1 ? 'לאיזו תיקייה?' : `לאיזו תיקייה להעביר ${mailings(n)}?`),
  move: 'העברה',
  moved: (n: number): string => (n === 1 ? 'הדיוור הועבר.' : `הועברו ${mailings(n)}.`),
  create: 'תיקייה חדשה',
  name: 'שם התיקייה',
  createGo: 'יצירה',
  manageTitle: 'תיקיות',
  manageBody: 'תיקייה עוזרת לכם למצוא דיוורים. היא לא משנה דבר אצל הנמענים.',
  none: 'עוד אין תיקיות.',
  count: mailings,
  rename: 'שינוי שם',
  renameOf: (name: string): string => `שינוי השם של ${name}`,
  remove: 'מחיקה',
  removeOf: (name: string): string => `מחיקת התיקייה ${name}`,
  removeTitle: (name: string): string => `למחוק את התיקייה "${name}"?`,
  removeBody: (n: number): string => (n === 0 ? 'התיקייה ריקה.' : `${mailings(n)} שבתוכה לא נמחקים. הם נשארים ברשימה, בלי תיקייה.`),
  removeGo: 'מחיקת התיקייה',
  save: 'שמירה',
} as const;

export const paused = {
  elsewhere: (n: number): string => plural(n, { one: 'דיוור אחד הושהה ומחכה לכם.', two: 'שני דיוורים הושהו ומחכים לכם.', many: '{n} דיוורים הושהו ומחכים לכם.' }),
  show: 'לבדיקה',
} as const;

export const empty = {
  sent: { title: 'עוד לא נשלח דיוור', body: 'כאן יופיע כל דיוור שיצא, עם המספרים שלו.' },
  drafts: { title: 'אין טיוטות', body: 'כל דיוור שתתחילו לכתוב נשמר כאן לבד, ואפשר לחזור אליו.' },
  outbox: { title: 'שום דיוור לא מחכה לצאת', body: 'דיוורים מתוזמנים, בשליחה או בהשהיה יופיעו כאן.' },
  archive: { title: 'הארכיון ריק', body: 'כאן נמצאים דיוורים שהעברתם לארכיון, ודיוורים שבוטלו לפני שנשלחו.' },
  filtered: 'אין כאן דיוור שמתאים לחיפוש',
  elsewhere: 'יש התאמות במקום אחר:',
  jump: (tab: string, n: number): string => `${tab} (${formatNumber(n)})`,
} as const;

export const preview = {
  title: 'תצוגה מקדימה',
  thumb: (name: string): string => `תצוגה מקדימה של ${name}`,
  frame: 'כך נראית ההודעה',
} as const;

export const composerGone = {
  title: 'הטיוטה הזו נמחקה.',
  body: 'היא נמחקה ברשימת הדיוורים, אולי בלשונית אחרת. מה שכתוב כאן עדיין על המסך.',
  keep: 'שמירה כטיוטה חדשה',
} as const;

/** The page of one mailing: who left after it. */
export const report = {
  stepTitle: 'הודעה של אוטומציה', wordsHidden: 'ההודעה נערכת עכשיו. הנוסח יוצג כאן אחרי שהבעלים יאשר אותו.',
  peopleHidden: 'כאן מוצגים מספרים בלבד. שמות וכתובות מוצגים רק למי שרואה את הנרשמים.',
  leftCount: (n: number): string => (n === 0 ? 'אף אחד לא הוסר.' : n === 1 ? 'אדם אחד הוסר.' : `${formatNumber(n)} אנשים הוסרו.`),
  leftNote: 'מי שהוסר תוך שבוע מרגע שקיבל את הדיוור. מי שהוסר אחרי כמה דיוורים מופיע בכל אחד מהם.',
  firstOf: (shown: number, all: number): string => `מוצגים ${formatNumber(shown)} האחרונים מתוך ${formatNumber(all)}.`,
};

/** In the send dialog: active people this mailing will not reach. */
export const review = {
  blocked: (n: number): string => plural(n, { one: 'נרשם פעיל אחד לא יקבל: הכתובת חסומה לשליחה, או שאין לה אישור הצטרפות תקף.', two: 'שני נרשמים פעילים לא יקבלו: הכתובות חסומות לשליחה, או שאין להן אישור הצטרפות תקף.',
    many: '{n} נרשמים פעילים לא יקבלו: הכתובות חסומות לשליחה, או שאין להן אישור הצטרפות תקף.' }),
};

export const common = { cancel: 'ביטול', close: 'סגירה' } as const;

export const errors = {
  failed: 'הפעולה לא הצליחה. נסו שוב.',
  codes: {
    owner_only: 'רק בעל החשבון יכול לעשות את זה.',
    name_required: 'כתבו שם.',
    name_too_long: 'השם ארוך מדי.',
    name_invalid: 'השם לא תקין.',
    folder_name_taken: 'כבר יש תיקייה בשם הזה.',
    folder_limit: 'הגעתם למספר התיקיות המרבי. מחקו תיקייה ונסו שוב.',
    folder_not_found: 'התיקייה כבר לא קיימת.',
    not_found: 'הדיוור כבר לא קיים.',
  } as Record<string, string>,
} as const;
