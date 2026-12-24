/**
 * apps/web/src/i18n/heIntegrations.ts — the Hebrew of Integrations: API keys and webhooks. A second language is a second file
 * with the same shape. The guide for developers is in heApiDocs.ts. [new copy]
 */
import { plural } from '../lib/format.ts';

export type Scope = 'read' | 'subscribers' | 'drafts';
const times = (n: number): string => plural(n, { one: 'פעם אחת', two: 'פעמיים', many: `${n} פעמים` });

export const nav = { title: 'חיבורים', keys: 'מפתחות', webhooks: 'עדכונים למערכת שלכם', docs: 'מדריך למפתחים' } as const;
export const common = {
  cancel: 'ביטול', save: 'שמירה', close: 'סגירה', retry: 'לנסות שוב', loadFailed: 'לא הצלחנו לטעון את המסך.', more: 'הצגת עוד',
  ownerOnly: 'רק בעל החשבון יכול לחבר מערכות אחרות.', ownerOnlyBody: 'אם אתם צריכים חיבור כזה, בקשו ממנו.',
  generic: 'משהו השתבש. נסו שוב.',
} as const;
export const settingsLink = {
  title: 'חיבור למערכות אחרות', body: 'חנות, תוכנת ניהול או טופס באתר יכולים להוסיף אנשים לרשימה ולקבל עדכונים.', go: 'לחיבורים',
} as const;

export const keys = {
  lead: 'מפתח מאפשר למערכת אחרת, כמו החנות או תוכנת הניהול שלכם, לעבוד מול החשבון. המערכת יכולה להכין, ורק אתם שולחים: שום מפתח אינו יכול לשלוח דיוור, לתזמן אותו או להחזיר לרשימה מי שהוסר.',
  create: 'מפתח חדש', emptyTitle: 'עוד אין מפתחות', emptyBody: 'צרו מפתח ותנו אותו למי שמחבר את המערכת. אם אין לכם מערכת אחרת, אין צורך במפתח.',
  listTitle: 'המפתחות הפעילים', endedTitle: 'מפתחות שכבר לא עובדים', endedShow: (n: number): string => (n === 1 ? 'מפתח אחד שכבר לא עובד' : `${n} מפתחות שכבר לא עובדים`), endedHide: 'הסתרה',
  columns: { name: 'שם', scopes: 'מה מותר לו', used: 'שימוש אחרון', expires: 'בתוקף עד', state: 'מצב' },
  state: { active: 'פעיל', expired: 'פג תוקף', revoked: 'בוטל', owner_gone: 'לא פעיל' } as Record<string, string>,
  stateHelp: { owner_gone: 'מי שיצר את המפתח כבר אינו בעל החשבון.' } as Record<string, string>,
  neverUsed: 'עוד לא היה בשימוש', noExpiry: 'ללא הגבלה',
  made: (who: string | null, date: string): string => (who ? `נוצר ב־${date}, בידי ${who}` : `נוצר ב־${date}`),
  count: (n: number, max: number): string => `${n} מתוך ${max} מפתחות.`,
  full: (max: number): string => `יש לכם ${max} מפתחות, וזה המספר המרבי. כדי ליצור חדש, בטלו אחד שאינו בשימוש.`,
  scope: { read: 'קריאה', subscribers: 'ניהול נרשמים', drafts: 'הכנת טיוטות' } as Record<Scope, string>,
  scopeHelp: {
    read: 'לראות נרשמים, קבוצות, שדות ותוצאות של דיוורים. כל מפתח יכול לקרוא.',
    subscribers: 'להזמין אנשים, לעדכן פרטים, להסיר מהרשימה ולסדר בקבוצות. מי שמוזמן מצטרף רק אחרי שאישר במייל.',
    drafts: 'להכין דיוור כטיוטה. אתם בודקים ושולחים.',
  } as Record<Scope, string>,
  createTitle: 'מפתח חדש', nameLabel: 'שם המפתח', nameHelp: 'כדי שתזכרו למי נתתם אותו. למשל: החנות.', scopesLegend: 'מה המפתח יכול לעשות',
  expiryLabel: 'עד מתי הוא עובד', expiry: (days: number | null): string => (days === null ? 'עד שתבטלו אותו' : days === 365 ? 'שנה' : `${days} ימים`),
  createGo: 'יצירת המפתח',
  invitesPaused: (why: string): string => `הפסקנו את ההזמנות שהמערכות האחרות שולחות: ${why}. מי שכבר הצטרף נשאר ברשימה.`,
  invitesWhy: { few_answers: 'כמעט אף אחד לא אישר', declines: 'כמה אנשים ענו שלא ביקשו להצטרף', bounces: 'הרבה מהכתובות לא קיימות', complaints: 'אנשים סימנו את ההזמנה כדואר זבל' } as Record<string, string>, invitesWhyOther: 'נדרשת בדיקה שלכם',
  invitesCheck: 'לפני שמפעילים שוב, בדקו מאיפה הגיעו הכתובות.', invitesResume: 'הפעלת ההזמנות שוב', invitesResumed: 'ההזמנות פעילות שוב.',
  invitesToday: (used: number, room: number): string => `היום נשלחו ${used} מתוך ${room} מיילי האישור של המפתחות והטפסים. המספר גדל כשאנשים מאשרים.`,
  secretTitle: 'המפתח מוכן', secretBody: 'העתיקו אותו עכשיו ושמרו במקום בטוח. המפתח המלא מוצג פעם אחת בלבד, ואין דרך לראות אותו שוב.',
  secretLabel: 'המפתח', secretCopy: 'העתקת המפתח', secretCopied: 'המפתח הועתק.', secretWarn: 'מי שמחזיק במפתח יכול לעבוד מול הרשימה שלכם. אל תשלחו אותו במייל ואל תשימו אותו בתוך עמוד באתר.',
  secretDone: 'שמרתי, אפשר לסגור', secretSure: 'עוד לא העתקתם את המפתח. אחרי הסגירה לא תוכלו לראות אותו. כדי לסגור בכל זאת, לחצו שוב.',
  revoke: 'ביטול המפתח', revokeOf: (name: string): string => `ביטול המפתח ${name}`,
  revokeTitle: (name: string): string => `לבטל את המפתח "${name}"?`,
  revokeBody: 'המערכת שמשתמשת בו תפסיק לעבוד מול החשבון מיד. אי אפשר להחזיר מפתח שבוטל, אבל אפשר ליצור חדש.', revokeGo: 'ביטול המפתח', revokeCancel: 'להשאיר',
  revoked: (name: string): string => `המפתח "${name}" בוטל.`,
} as const;

export const hooks = {
  lead: 'כשקורה משהו ברשימה, נשלח הודעה מיד לכתובת של המערכת שלכם. כך תוכנת הניהול יודעת מי הצטרף ומי ביקש להסיר, בלי לבדוק כל הזמן.',
  create: 'כתובת חדשה', emptyTitle: 'עוד אין כתובות', emptyBody: 'את הכתובת תקבלו ממי שמתחזק את המערכת שלכם.',
  urlLabel: 'הכתובת במערכת שלכם', urlHelp: 'מתחילה ב־https.', eventsLegend: 'על מה לעדכן',
  event: {
    'subscriber.joined': 'מישהו הצטרף לרשימה', 'subscriber.unsubscribed': 'מישהו הוסר מהרשימה', 'subscriber.bounced': 'כתובת הפסיקה לעבוד',
    'subscriber.complained': 'מישהו סימן דיוור כספאם', 'mailing.finished': 'דיוור סיים להישלח',
  } as Record<string, string>,
  eventShort: {
    'subscriber.joined': 'הצטרפות', 'subscriber.unsubscribed': 'הסרה', 'subscriber.bounced': 'כתובת שחזרה', 'subscriber.complained': 'תלונת ספאם', 'mailing.finished': 'דיוור הסתיים',
  } as Record<string, string>,
  status: { active: 'פעילה', failing: 'לא עונה', paused: 'מושהית' } as Record<string, string>,
  eventsRow: 'מעדכנים על', lastOk: 'עדכון אחרון שהגיע', lastFail: 'ניסיון אחרון שנכשל', never: 'עוד לא היה',
  pausedByOwner: 'השהיתם את הכתובת. מה שקורה בינתיים לא נשמר ולא יישלח.',
  pausedByFailures: 'הכתובת לא ענתה כמה פעמים ברצף, ולכן הפסקנו לשלוח אליה. בדקו את המערכת, שלחו בדיקה, ואז הפעילו שוב. מה שקורה בינתיים לא נשמר ולא יישלח.',
  failingNote: 'הניסיון האחרון נכשל. ננסה שוב מעצמנו, ואחרי כמה כישלונות ברצף נשהה את הכתובת ונודיע לכם במייל.',
  previousSecret: (when: string): string => `הסוד הקודם עדיין עובד עד ${when}.`,
  test: 'שליחת בדיקה', testSent: 'הבדיקה בדרך. התוצאה תופיע ביומן.', edit: 'עריכה', pause: 'השהיה', resume: 'הפעלה', secret: 'סוד חדש', remove: 'מחיקה',
  of: (action: string, host: string): string => `${action}: ${host}`,
  paused: 'הכתובת הושהתה.', resumed: 'הכתובת פעילה.', saved: 'השינויים נשמרו.', removed: 'הכתובת נמחקה.',
  createTitle: 'כתובת חדשה', editTitle: 'עריכת הכתובת', createGo: 'הוספה',
  secretTitle: 'הסוד של הכתובת', secretBody: 'לפיו המערכת שלכם יודעת שההודעה באמת מאיתנו. העתיקו אותו עכשיו: הוא מוצג פעם אחת בלבד.',
  secretLabel: 'הסוד', secretCopy: 'העתקת הסוד', secretCopied: 'הסוד הועתק.', secretDone: 'שמרתי, אפשר לסגור',
  secretSure: 'עוד לא העתקתם את הסוד. אחרי הסגירה לא תוכלו לראות אותו. כדי לסגור בכל זאת, לחצו שוב.',
  rotateTitle: 'ליצור סוד חדש?', rotateBody: 'הסוד הקודם ימשיך לעבוד עוד 24 שעות, כדי שיהיה זמן לעדכן את המערכת.', rotateGo: 'יצירת סוד חדש',
  removeTitle: 'למחוק את הכתובת?', removeBody: 'לא נשלח אליה יותר עדכונים, והיומן שלה יימחק.', removeGo: 'מחיקה',
  count: (n: number, max: number): string => `${n} מתוך ${max} כתובות.`, full: (max: number): string => `יש לכם ${max} כתובות, וזה המספר המרבי.`,
  log: 'יומן השליחות', logHide: 'הסתרת היומן', logEmpty: 'עוד לא נשלח דבר לכתובת הזאת.', logNote: 'היומן נשמר 30 יום, ואין בו פרטים של אנשים.',
  logRefresh: 'רענון', logColumns: { event: 'עדכון', at: 'מתי', result: 'תוצאה', tries: 'ניסיונות' }, testMark: 'בדיקה',
  result: { delivered: 'הגיע', pending: 'בדרך', failed: 'לא הגיע', skipped: 'לא נשלח' } as Record<string, string>,
  tries: (n: number): string => (n === 0 ? 'עוד לא' : times(n)), nextTry: (when: string): string => `ננסה שוב ב־${when}`,
  reason: {
    address_not_allowed: 'הכתובת מובילה למקום שאינו פתוח ברשת', dns_failed: 'לא מצאנו את הכתובת', connection_failed: 'לא הצלחנו להתחבר', tls_failed: 'תעודת האבטחה של האתר אינה תקינה',
    timeout: 'לא ענתה בזמן', redirect: 'הכתובת מפנה למקום אחר', http_error: 'המערכת ענתה בשגיאה', secret_unreadable: 'צריך ליצור סוד חדש',
    endpoint_paused: 'הכתובת הייתה מושהית', account_inactive: 'החשבון אינו פעיל', subject_gone: 'האדם או הדיוור כבר נמחקו',
  } as Record<string, string>,
  httpStatus: (n: number): string => `המערכת ענתה בשגיאה ${n}`,
} as const;

export const errors: Record<string, string> = {
  name_required: 'כתבו שם למפתח.', name_too_long: 'השם ארוך מדי.', name_invalid: 'בשם יש תו שאי אפשר לשמור.', scopes_invalid: 'בחרו לפחות דבר אחד שהמפתח יכול לעשות.',
  expiry_invalid: 'בחרו עד מתי המפתח עובד.', key_limit: 'הגעתם למספר המפתחות המרבי.', owner_only: 'רק בעל החשבון יכול לעשות את זה.', not_found: 'זה כבר לא קיים. רעננו את המסך.',
  url_invalid: 'הכתובת אינה תקינה.', url_not_https: 'הכתובת צריכה להתחיל ב־https.', url_port: 'אפשר להשתמש רק ביציאה 443 או 8443.', url_credentials: 'הסירו מהכתובת את שם המשתמש והסיסמה.',
  url_private: 'הכתובת הזאת פנימית. צריך כתובת שפתוחה ברשת.', url_too_long: 'הכתובת ארוכה מדי.', url_taken: 'הכתובת הזאת כבר ברשימה.',
  events_invalid: 'בחרו לפחות עדכון אחד.', endpoint_limit: 'הגעתם למספר הכתובות המרבי.', test_limit: 'שלחתם הרבה בדיקות. נסו שוב בעוד שעה.',
};
