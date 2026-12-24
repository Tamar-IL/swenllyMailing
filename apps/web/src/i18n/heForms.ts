/**
 * apps/web/src/i18n/heForms.ts: every word of the sign-up form screens. A sentence with a number or a name in it is a whole
 * FUNCTION, so another language can order it its own way.
 */
import { formatNumber as num } from '../lib/format.ts';

const count = (n: number, one: string, two: string, many: (n: string) => string): string => (n === 1 ? one : n === 2 ? two : many(num(n)));
const requests = (n: number): string => (n === 0 ? 'עוד אין הרשמות' : count(n, 'הרשמה אחת', 'שתי הרשמות', (x) => `${x} הרשמות`));

export const nav = { forms: 'טפסים' };

export const status: Record<'draft' | 'active' | 'paused' | 'archived', { word: string; meaning: string }> = {
  draft: { word: 'טיוטה', meaning: 'עוד לא פורסם. רק אתם רואים אותו.' },
  active: { word: 'פתוח', meaning: 'אפשר להירשם בו עכשיו.' },
  paused: { word: 'מושהה', meaning: 'מי שפותח את הטופס רואה שההרשמה סגורה כרגע.' },
  archived: { word: 'בארכיון', meaning: 'הדף סגור. ההרשמות והאישורים נשמרו.' },
};

/** A form that closed itself: why, and what to do about it. */
export const selfPaused = {
  reason: {
    few_answers: 'הטופס נסגר מעצמו, כי כמעט אף אחד לא ענה למיילי האישור.', declines: 'הטופס נסגר מעצמו, כי כמה אנשים ענו שלא ביקשו להירשם.',
    bounces: 'הטופס נסגר מעצמו, כי הרבה מהכתובות שהוקלדו לא קיימות.', complaints: 'הטופס נסגר מעצמו, כי אנשים סימנו את מייל האישור כדואר זבל.',
  } as Record<string, string>,
  what: 'בדרך כלל זה אומר שמישהו מילא בטופס כתובות של אחרים. בדקו איפה הקישור מפורסם, ואז אפשר לפתוח את הטופס מחדש. ההצטרפות במייל ממשיכה לעבוד.',
};
export const fromForm = { mark: 'נכתב בטופס', why: 'מה שמסומן "נכתב בטופס" הוקלד בדף ההרשמה, ואולי לא על ידי האדם עצמו. ברגע שתשנו אותו, הסימון ייעלם.' };

export const list = {
  title: 'טפסי הרשמה',
  lead: 'דף קטן לכל מי שיש לו אינטרנט: באתר שלכם, בווטסאפ או בקוד סריקה. מי שיש לו רק מייל נרשם כמו תמיד, במייל ריק לכתובת ההצטרפות, והיא מופיעה גם בכל טופס.',
  create: 'טופס חדש',
  kit: 'ערכת ההצטרפות במייל',
  emptyTitle: 'עוד אין טפסים',
  emptyBody: 'בוחרים עיצוב מוכן, משנים כמה מילים ומפרסמים. כל נרשם מאשר במייל לפני שהוא נכנס לרשימה.',
  current: (n: number) => `הטפסים שלכם (${num(n)})`, archive: (n: number) => `ארכיון (${num(n)})`, which: 'אילו טפסים להציג',
  emptyArchive: 'הארכיון ריק', noCurrent: 'כל הטפסים בארכיון',
  requests, confirmed: 'אישרו והצטרפו', waiting: 'ממתינים', total: 'נרשמו',
  last: (when: string) => `ההרשמה האחרונה ${when}`,
  unpublished: 'יש שינויים שעוד לא פורסמו',
  attention: { group_gone: 'קבוצה שהטופס מצרף אליה נמחקה או עברה לארכיון', field_gone: 'שדה שהטופס שואל עליו נמחק' } as Record<string, string>,
  limit: (max: number) => `הגעתם ל־${num(max)} טפסים. מחקו טופס שכבר לא צריך כדי ליצור חדש.`,
  note: 'אנחנו סופרים הרשמות, לא כניסות לדף. אין בטופס שום מעקב אחרי מי שפתח אותו.',
  preview: (name: string) => `תצוגה מוקטנת של ${name}`,
  ownerOnly: 'רק בעל החשבון יכול ליצור ולשנות טפסים.',
};

export const action = {
  edit: 'עריכה', share: 'שיתוף', people: 'מי נרשם', view: 'צפייה', rename: 'שינוי שם', duplicate: 'שכפול', pause: 'השהיה', resume: 'פתיחה מחדש', archive: 'העברה לארכיון', restore: 'החזרה מהארכיון', remove: 'מחיקה',
  of: (what: string, name: string) => `${what}: ${name}`, more: (name: string) => `עוד פעולות: ${name}`,
};
export const done = {
  duplicated: (name: string) => `נוצר עותק: ${name}. הוא טיוטה עד שתפרסמו אותו.`,
  pause: 'הטופס מושהה. מי שיפתח אותו יראה שההרשמה סגורה כרגע.', resume: 'הטופס פתוח שוב.', archive: 'הטופס עבר לארכיון והדף נסגר.',
  restore: 'הטופס חזר מהארכיון. הוא נשאר סגור עד שתפתחו אותו.', removed: 'הטופס נמחק.', renamed: 'השם נשמר.', published: 'הטופס פורסם. אפשר לשתף אותו.', updated: 'השינויים פורסמו.',
};

export const create = {
  title: 'טופס חדש', pick: 'בחרו עיצוב להתחלה', pickHelp: 'אפשר לשנות אחר כך כל מילה וכל צבע.',
  name: 'שם הטופס', nameHelp: 'רק אתם רואים אותו. למשל: הטופס באתר.', go: 'יצירה ועריכה', cancel: 'ביטול', failed: 'לא הצלחנו לטעון את העיצובים.',
};
export const dialog = {
  cancel: 'ביטול', save: 'שמירה',
  renameTitle: 'שינוי שם הטופס',
  removeTitle: (name: string) => `למחוק את "${name}"?`,
  removeBody: 'הדף ייסגר לתמיד, וגם קישורים וקודים שכבר חילקתם יפסיקו לעבוד.',
  removeKept: (n: number) => (n === 0 ? 'אף אחד עוד לא הצטרף דרך הטופס הזה.' : count(n, 'מי שהצטרף דרכו נשאר ברשימה, עם האישור שלו.', 'שני האנשים שהצטרפו דרכו נשארים ברשימה, עם האישורים שלהם.', (x) => `${x} האנשים שהצטרפו דרכו נשארים ברשימה, עם האישורים שלהם.`)),
  removeWaiting: (n: number) => count(n, 'נרשם אחד עוד לא ענה למייל האישור. גם אחרי המחיקה הוא יוכל לאשר ולהיכנס לרשימה, בלי הקבוצות של הטופס.', 'שני נרשמים עוד לא ענו למייל האישור. גם אחרי המחיקה הם יוכלו לאשר ולהיכנס לרשימה, בלי הקבוצות של הטופס.', (x) => `${x} נרשמים עוד לא ענו למייל האישור. גם אחרי המחיקה הם יוכלו לאשר ולהיכנס לרשימה, בלי הקבוצות של הטופס.`),
  removeGo: 'מחיקה לתמיד', archiveInstead: 'רוצים רק לסגור אותו? העבירו אותו לארכיון, ומשם אפשר להחזיר.',
};

export const page = {
  back: 'חזרה לטפסים', notFound: 'הטופס לא נמצא. ייתכן שנמחק.',
  tabs: { edit: 'עריכה', share: 'שיתוף', people: 'מי נרשם' }, tabsLabel: 'חלקי הטופס',
};

export const editor = {
  publish: 'פרסום הטופס', publishChanges: 'פרסום השינויים', upToDate: 'הכול פורסם',
  saving: 'שומרים…', saved: 'נשמר', savedLive: 'נשמר. השינויים עוד לא פורסמו.', failed: 'לא נשמר. בודקים שוב…',
  conflict: 'הטופס שונה בחלון אחר. טענו אותו מחדש כדי להמשיך.', reload: 'טעינה מחדש',
  missing: { title: 'חסרה כותרת', button: 'חסרות מילים על הכפתור', consent: 'משפט ההסכמה חסר או קצר מדי', thanksTitle: 'חסרה כותרת אחרי השליחה', fields: 'יש שדה בלי שאלה', choice: 'בחירת הנושאים לא הושלמה', choiceNone: 'סמנו לפחות נושא אחד' } as Record<string, string>,
  missingLead: 'לפני הפרסום:',
  archived: 'הטופס בארכיון. החזירו אותו כדי לפרסם שינויים.',
  text: { legend: 'מה כתוב', title: 'כותרת', intro: 'טקסט קצר', introHelp: 'למה כדאי להצטרף, ומה יגיע.', button: 'המילים על הכפתור' },
  ask: {
    legend: 'מה שואלים', email: 'כתובת מייל', always: 'תמיד', emailNote: 'ככל ששואלים פחות, יותר אנשים נרשמים. התשובות ממלאות רק פרטים שחסרים לכם, ולא משנות פרטים שכבר רשומים.',
    label: (what: string) => `השאלה כפי שתופיע בטופס (${what})`, name: 'שם', required: 'חובה', requiredOf: (what: string) => `חובה למלא: ${what}`,
    up: (what: string) => `העברת ${what} למעלה`, down: (what: string) => `העברת ${what} למטה`, remove: (what: string) => `הסרת ${what}`,
    add: 'להוסיף שאלה', addName: 'שם', addField: 'שדה חדש…', none: 'כל השדות שלכם כבר בטופס.', gone: 'שדה שנמחק', full: (max: number) => `עד ${num(max)} שאלות בטופס.`,
  },
  groups: {
    legend: 'לאן מצטרפים', lead: 'כל מי שמאשר נכנס לרשימה. אפשר לצרף אותו גם לקבוצות:', none: 'אין עדיין קבוצות.', make: 'ליצירת קבוצה', gone: 'קבוצה שנמחקה או בארכיון', remove: 'הסרה',
    choice: 'לתת לנרשם לבחור על מה לקבל', choiceHelp: 'כל אפשרות היא קבוצה. מי שמסמן אותה מצטרף אליה.', choiceLabel: 'השאלה', choiceDefault: 'על מה לעדכן אתכם?', optionLabel: (group: string) => `איך לקרוא לזה בטופס (${group})`, addOption: 'להוסיף אפשרות',
  },
  consent: { legend: 'ההסכמה', text: 'משפט ההסכמה', help: 'המשפט מופיע גם במייל האישור, ונשמר כלשונו עם כל אישור. הוא ההוכחה שלכם. השאירו בו את המילים "דברי פרסומת" אם תשלחו מבצעים.', tick: 'הנרשם מסמן בעצמו שהוא מסכים', tickHelp: 'בלי הסימון, המשפט מופיע מעל הכפתור.',
    always: 'בכל מקרה נשלח מייל אישור, ורק מי שמשיב "כן" מצטרף. כך אף אחד לא יכול לרשום מישהו אחר.' },
  after: { legend: 'אחרי השליחה', title: 'הכותרת שאחרי השליחה', text: 'הטקסט שאחרי השליחה', help: 'הזכירו לפתוח את המייל ולהשיב "כן".' },
  look: {
    legend: 'עיצוב', layout: 'צורה', layouts: { card: 'כרטיס', band: 'פס צבע', plain: 'נקי' }, brand: 'המראה של העסק', brandHelp: 'הצבעים, האותיות והלוגו שבחרתם בהגדרות. כשתשנו שם, גם הטופס ישתנה.', brandLink: 'להגדרות המראה',
    source: 'צבעים', own: 'צבעים לטופס הזה', logo: 'להציג את הלוגו', noLogo: 'עוד אין לוגו.', big: 'אותיות גדולות', bigHelp: 'לטאבלט ליד הקופה, או לקהל מבוגר.',
  },
  preview: { title: 'תצוגה מקדימה', widths: 'רוחב', computer: 'מחשב', phone: 'טלפון', views: 'מה להציג', form: 'הטופס', thanks: 'אחרי השליחה', frame: 'הטופס כפי שייראה', stale: 'התצוגה תתעדכן אחרי השמירה.' },
  loading: 'טוענים…', loadFailed: 'לא הצלחנו לטעון את הטופס.',
};

export const share = {
  draft: 'כדי לשתף, פרסמו קודם את הטופס.', goEdit: 'לעריכה ולפרסום',
  paused: 'הטופס מושהה. הקישור עובד, ומי שפותח אותו רואה שההרשמה סגורה כרגע.', archived: 'הטופס בארכיון, והקישור שלו סגור.',
  link: 'הקישור לטופס', linkHelp: 'דף קל, בלי תמונות מבחוץ ובלי מעקב.', copy: 'העתקת הקישור', copied: 'הועתק.', open: 'פתיחת הטופס', newTab: '(נפתח בלשונית חדשה)',
  tryIt: (mail: string) => `רוצים לנסות? הירשמו עם הכתובת שלכם, ${mail}. ההרשמה הזו לא תיספר.`,
  qr: 'קוד סריקה', qrHelp: 'לשלט בחנות, לעלון או לאריזה. מי שסורק מגיע ישר לטופס.', qrAlt: (url: string) => `קוד סריקה של ${url}`, download: 'הורדת הקוד',
  texts: 'טקסטים מוכנים', whatsapp: 'להודעת ווטסאפ', print: 'למודעה או לשלט',
  whatsappText: (business: string, title: string, url: string, mail: string) => `${title}\n${business} מזמינים אתכם להצטרף לרשימת התפוצה:\n${url}\n\nאין לכם אינטרנט? שלחו מייל ריק לכתובת\n${mail}`,
  printText: (business: string, url: string, mail: string) => `רוצים לקבל עדכונים מ${business}?\nשלחו מייל ריק לכתובת\n${mail}\nאו הירשמו בכתובת\n${url}`,
  copyText: (what: string) => `העתקה: ${what}`,
  site: 'באתר שלכם', siteHelp: 'הדביקו את הקוד במקום שבו הטופס צריך להופיע. אחרי השליחה הנרשם עובר לדף שלנו, מאשר בלחיצה אחת, ומקבל מייל אישור.', siteVersion: 'שיניתם את השאלות בטופס? העתיקו את הקוד שוב.', code: 'הקוד לאתר', copyCode: 'העתקת הקוד', failed: 'לא הצלחנו לטעון את השיתוף.',
};

export const people = {
  empty: 'עוד אף אחד לא נרשם בטופס הזה', emptyBody: 'שתפו את הקישור, ומי שיירשם יופיע כאן.', emptyFilter: 'אין כאן אף אחד כרגע',
  filters: { all: 'כולם', waiting: 'ממתינים', confirmed: 'הצטרפו', declined: 'ביקשו שלא' }, filtersLabel: 'סינון לפי מצב',
  columns: { who: 'מי', state: 'מצב', at: 'נרשם בטופס', decided: 'ענה' },
  state: { waiting: 'ממתין לאישור במייל', confirmed: 'הצטרף', declined: 'ביקש שלא יפנו אליו' } as Record<string, string>,
  waitsForMailing: 'יצורף לקבוצה אחרי הדיוור שמתוזמן אליה',
  more: 'טעינת עוד', moreFailed: 'לא הצלחנו לטעון עוד. נסו שוב.', caption: 'מי נרשם בטופס',
  expired: (n: number) => count(n, 'נרשם אחד לא ענה למייל האישור, והפרטים שלו נמחקו.', 'שני נרשמים לא ענו למייל האישור, והפרטים שלהם נמחקו.', (x) => `${x} נרשמים לא ענו למייל האישור, והפרטים שלהם נמחקו.`),
  existing: (n: number) => count(n, 'הרשמה אחת הייתה של מי שכבר ברשימה. היא לא נספרת.', 'שתי הרשמות היו של מי שכבר ברשימה. הן לא נספרות.', (x) => `${x} הרשמות היו של מי שכבר ברשימה. הן לא נספרות.`),
  notSent: (n: number) => count(n, 'להרשמה אחת לא נשלח מייל אישור', 'לשתי הרשמות לא נשלח מייל אישור', (x) => `ל־${x} הרשמות לא נשלח מייל אישור`) + ', כי הכתובת חסומה, לא פעילה, הוסרה לפי בקשה, או שכבר פנינו אליה.',
  waitingNote: 'מי שממתין לא יקבל דיוורים עד שישיב "כן". אם לא ישיב, הבקשה נמחקת מעצמה.',
};

export const kitLink = { title: 'יש לקהל שלכם גם אינטרנט?', body: 'אפשר להוסיף טופס הרשמה: קישור, קוד סריקה או קוד לאתר.', go: 'לטפסי ההרשמה' };

export const rules = {
  kind: 'הצטרפות בטופס', label: 'טופס', any: 'כל טופס', gone: 'הטופס שבחרתם נמחק. בחרו טופס אחר.',
  ops: { joined: 'הצטרפו דרך הטופס', not_joined: 'לא הצטרפו דרך הטופס' },
  /** `null`: any form at all. */
  describe: (op: 'joined' | 'not_joined', name: string | null) => (name === null
    ? (op === 'joined' ? 'הצטרפו דרך טופס הרשמה' : 'לא הצטרפו דרך טופס הרשמה')
    : `${op === 'joined' ? 'הצטרפו' : 'לא הצטרפו'} דרך הטופס ${name === '' ? 'שנמחק' : `"${name}"`}`),
};

export const certificate = { requestedBy: 'איך נרשמו', byForm: 'בטופס הרשמה, ואישרו במייל', address: 'הכתובת שהוקלדה', text: 'מה היה כתוב בטופס ובמייל האישור' };

export const errors: Record<string, string> = {
  form_name_required: 'כתבו שם לטופס.', form_name_taken: 'כבר יש טופס בשם הזה. בחרו שם אחר.', form_changed_elsewhere: 'הטופס שונה בחלון אחר. טענו אותו מחדש כדי להמשיך.',
  form_incomplete: 'חסרים פרטים לפני הפרסום.', group_gone: 'קבוצה שבחרתם נמחקה או עברה לארכיון. הסירו אותה ונסו שוב.', field_gone: 'שדה שהטופס שואל עליו נמחק. הסירו אותו ונסו שוב.',
  form_archived: 'הטופס בארכיון. החזירו אותו קודם.', form_limit: 'הגעתם למספר הטפסים המרבי. מחקו טופס שכבר לא צריך.', form_text_too_long: 'הטקסט ארוך מדי.', form_status_unchanged: 'מצב הטופס כבר השתנה. רעננו את הדף.', form_not_published: 'כדי לשתף, פרסמו קודם את הטופס.',
  owner_only: 'רק בעל החשבון יכול לעשות את זה.',
};
export const saveFailed = 'לא הצלחנו לשמור. נסו שוב.';

/** The ready designs as the owner reads them in the gallery. The server holds the same Hebrew (`serverWords.test.ts`). */
export const designs: Record<string, { name: string; about: string }> = {
  simple: { name: 'פשוט וקצר', about: 'כתובת מייל וכפתור. הכי מהיר למלא.' },
  sale: { name: 'מבצעים והנחות', about: 'לחנות שמספרת ראשונה ללקוחות שלה.' },
  weekly: { name: 'מכתב שבועי', about: 'לעלון, לשיעור או לטור קבוע.' },
  arrivals: { name: 'מוצרים חדשים', about: 'עדכון כשמגיעה סחורה חדשה.' },
  event: { name: 'אירועים ומפגשים', about: 'להרצאות, לסדנאות ולימי מכירה.' },
  counter: { name: 'ליד הקופה', about: 'אותיות גדולות, לטאבלט או לקוד סריקה בחנות.' },
  panel: { name: 'עמודת צבע', about: 'הכותרת לצד הטופס. לעסק שרוצה לספר מי הוא.' },
  lesson: { name: 'שיעור או סדרה', about: 'מסגרת וכותרת במרכז. לשיעורים, לחוגים ולסדרות.' },
  invitation: { name: 'הזמנה', about: 'רקע כהה ואותיות של ספר. לערב, לכנס או להשקה.' },
  fullcolour: { name: 'צבע מלא', about: 'דף צבעוני עם כפתור גדול. לחנות שרוצה לבלוט.' },
  clean: { name: 'כמעט ריק', about: 'רק המילים והכפתור, על לבן.' },
  service: { name: 'נותני שירות', about: 'רקע רך. לטיפול, לייעוץ ולתיקונים.' },
  article: { name: 'בסוף כתבה', about: 'משתלב בתוך טקסט. למי שקרא עד הסוף.' },
  sidebar: { name: 'טור צד', about: 'צר, עם קו עליון. לעמודה שליד התוכן.' },
  columns: { name: 'שתי עמודות', about: 'רחב, כותרת מצד אחד וטופס מצד שני.' },
  footer: { name: 'תחתית האתר', about: 'כהה, לסוף של כל דף.' },
  quietline: { name: 'שורה שקטה', about: 'בלי מסגרת ובלי רקע. לאתר נקי.' },
  welcome: { name: 'ברוכים הבאים', about: 'חלון באמצע, כמה שניות אחרי הכניסה.' },
  gift: { name: 'הטבה למצטרפים', about: 'חלון בצבע מלא. למי שנותן משהו להתחלה.' },
  leaving: { name: 'לפני שהולכים', about: 'מופיע כשהמבקר עומד לצאת מהאתר.' },
  catalogue: { name: 'קטלוג', about: 'חלון רחב, עם מקום לתמונה שלכם.' },
  reader: { name: 'קוראים קבועים', about: 'חלון במסגרת, אחרי שקראו חלק גדול מהדף.' },
  register: { name: 'רישום לאירוע', about: 'נפתח רק בלחיצה על כפתור או קישור באתר.' },
  quietwindow: { name: 'חלון שקט', about: 'לבן ופשוט, פעם אחת לכל מבקר.' },
  cornernote: { name: 'פתק בפינה', about: 'קטן ורך, לא מסתיר את הדף.' },
  cornersale: { name: 'מבצע בפינה', about: 'כותרת בצבע, אחרי גלילה קצרה.' },
  cornerhelp: { name: 'עזרה בפינה', about: 'כהה ומעוגל. לבעלי מקצוע.' },
  cornernews: { name: 'חדשות בפינה', about: 'קו צבע וקצוות ישרים. לעלון ולאתר תוכן.' },
  topbar: { name: 'פס מבצע', about: 'פס בצבע מלא בראש המסך.' },
  bottombar: { name: 'פס למטה', about: 'רך ונמוך, נשאר בזמן הקריאה.' },
  countbar: { name: 'עד האירוע', about: 'פס כהה, עם ימי התחלה וסיום.' },
  whitebar: { name: 'פס לבן', about: 'קו דק ומילים מעטות.' },
};
