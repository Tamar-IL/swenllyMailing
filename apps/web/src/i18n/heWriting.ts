/**
 * apps/web/src/i18n/heWriting.ts — keeping what is being written: saving, trying again, two windows, signing in again,
 * leaving. A sentence that joins values is a FUNCTION here. [new copy] awaiting register review.
 */
export const save = {
  saved: 'הטיוטה נשמרה',
  savedUnfinished: (n: number): string => (n === 1 ? 'הטיוטה נשמרה, גם החלק שעוד לא הושלם.' : `הטיוטה נשמרה, גם ${n} החלקים שעוד לא הושלמו.`),
  offline: 'אין חיבור לשרת. מה שכתבתם שמור בינתיים בדפדפן הזה, ונשמור את הטיוטה לבד כשהחיבור יחזור.',
  offlineOnly: 'אין חיבור לשרת, והדפדפן הזה לא מאפשר לשמור עותק. אל תסגרו את העמוד. ננסה שוב לבד.',
  retry: 'ניסיון נוסף עכשיו',
  expired: 'הכניסה פגה, ולכן השינויים האחרונים עוד לא נשמרו.',
  other: 'בדפדפן הזה נכנסו לחשבון אחר, ולכן השינויים האחרונים עוד לא נשמרו.',
  business: 'בדפדפן הזה נפתח עסק אחר, ולכן השינויים האחרונים עוד לא נשמרו.',
  locked: 'הטיוטה ננעלה לפני שהשינויים האחרונים נשמרו. הם עדיין כאן, ויישמרו כשהנעילה תבוטל.',
  conflict: 'השמירה נעצרה: הטיוטה השתנתה במקום אחר.',
  busy: 'ממתינים לשמירה',
} as const;

export const conflict = {
  title: 'הטיוטה הזו השתנתה במקום אחר.',
  body: 'אולי בלשונית אחרת, במכשיר אחר, או בעזרת העוזר. לא דרסנו כלום: הגרסה החדשה שמורה, ומה שכתבתם כאן עדיין על המסך.',
  keepCopy: 'שמירת מה שכתבתי כטיוטה נפרדת',
  loadNewer: 'פתיחת הגרסה החדשה',
  movedOn: 'הטקסט השתנה בזמן שהגרסה החדשה נטענה, ולכן השארנו אותו. אפשר ללחוץ שוב.',
  loadNewerNote: 'פתיחת הגרסה החדשה מוחקת את מה שכתבתם כאן ולא נשמר.',
  replace: 'שמירת מה שכתבתי במקום הגרסה החדשה',
  copied: 'מה שכתבתם נשמר כטיוטה חדשה. הטיוטה הקודמת לא השתנתה.',
} as const;

/** The same person opened another of their businesses in this browser. */
export const business = {
  kept: 'בדפדפן הזה נפתח עסק אחר, ולכן השינויים האחרונים עוד לא נשמרו. הם שמורים בדפדפן, ונציע לשחזר אותם כשתחזרו לעסק הזה.',
  back: 'חזרה לעסק הזה ושמירה',
  failed: 'לא הצלחנו לחזור לעסק הזה. מה שכתבתם עדיין על המסך.',
} as const;

export const restore = {
  found: (when: string): string => `נשארו בדפדפן הזה שינויים שלא נשמרו, מ${when}.`,
  foundNew: (when: string): string => `נשאר בדפדפן הזה דיוור שלא נשמר, מ${when}.`,
  subject: (s: string): string => `נושא: ${s}`,
  use: 'שחזור',
  drop: 'מחיקה',
  done: 'השינויים שוחזרו',
} as const;

export const signIn = {
  title: 'הכניסה פגה',
  body: 'מה שכתבתם עדיין כאן. הקלידו סיסמה כדי להמשיך מאותו מקום.',
  as: (email: string): string => `כניסה בתור ${email}`,
  titleOther: 'נכנסו כאן לחשבון אחר',
  bodyOther: 'מה שכתבתם עדיין כאן, ונשמר רק בחשבון שלכם. הקלידו סיסמה כדי לחזור אליו.',
  notHere: 'לחשבון הזה אין עכשיו גישה לעסק הזה, ולכן אי אפשר לשמור מכאן.',
  submit: 'כניסה והמשך',
  later: 'לא עכשיו',
  open: 'כניסה מחדש',
} as const;

export const leave = {
  title: 'לצאת בלי לשמור?',
  kept: 'השינויים האחרונים עוד לא נשמרו בשרת. הם שמורים בדפדפן הזה, ונציע לשחזר אותם כשתחזרו.',
  lost: 'השינויים האחרונים לא נשמרו. אם תצאו עכשיו הם יימחקו.',
  signOut: 'השינויים האחרונים עוד לא נשמרו בשרת. ביציאה מהחשבון הם נמחקים מהדפדפן הזה.',
  copiesTitle: 'נשארו שינויים שלא נשמרו',
  copies: 'בדפדפן הזה שמורים שינויים בדיוור שעוד לא הגיעו לשרת. ביציאה מהחשבון הם נמחקים. כדי לשמור אותם פתחו את הדיוור ולחצו על "שחזור".',
  stay: 'להישאר כאן',
  go: 'יציאה',
} as const;

export const check = {
  waiting: 'בדיקת הסינון תרוץ כשתתחילו לכתוב.',
  running: 'בודקים התאמה לסינון…',
  tick: 'כדי לשלוח, סמנו שקראתם את האזהרות.',
} as const;

export const preview = {
  sampleNote: (name: string): string => `במקום השם מוצג שם לדוגמה: ${name}.`,
  sampleName: 'ישראל ישראלי',
} as const;

/** The mail that reached us, in the page header. */
export const heartbeat = {
  nothingYet: 'המערכת מוכנה. עוד לא הגיע אליה שום מייל.',
  last: (when: string): string => `המייל האחרון הגיע ${when}`,
} as const;

export const sentArchived = {
  title: 'אין כאן דיוורים שנשלחו',
  body: (n: number): string => (n === 1 ? 'בארכיון יש דיוור אחד.' : `בארכיון יש ${n} דיוורים.`),
  open: 'פתיחת הארכיון',
} as const;

export const testSend = {
  unfinished: 'יש בדיוור חלק שעוד לא הושלם, ולכן לא שלחנו בדיקה. השלימו או מחקו אותו ונסו שוב.',
} as const;
