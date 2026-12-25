/** Hebrew: the header menus, the settings sections, team, plan and usage, notifications, invitations. Words only. */
import { plural } from '../lib/format.ts';

const people = (x: number): string => plural(x, { one: 'אדם אחד', two: 'שני אנשים', many: '{n} אנשים' });
const mails = (x: number): string => plural(x, { one: 'הודעה אחת', two: 'שתי הודעות', many: '{n} הודעות' });

export const role = { owner: 'בעלים', member: 'עורך', viewer: 'צופה', bookkeeper: 'מנהל חשבונות' } as const;
export const roleExplained = {
  owner: 'יכול לעשות הכול: לשלוח, לאשר, לנהל נרשמים, הגדרות וצוות.',
  member: 'מכין דיוורים, תבניות, אוטומציות, קבצים ותמונות. לא שולח, לא מאשר, לא מוריד רשימות ולא משנה נרשמים או הגדרות.',
  viewer: 'רואה נתונים ודוחות. לא רואה פרטים של נרשמים ולא משנה דבר.',
  bookkeeper: 'רואה את המסלול ואת השימוש. לא רואה נרשמים, דיוורים או דוחות.',
} as const;
/** What an editor may be limited to. */
export const areas = { campaigns: 'דיוורים ותבניות', automations: 'אוטומציות', subscribers: 'צפייה בנרשמים', files: 'קבצים', reports: 'דוחות' } as const;
export const areasOnly = (names: readonly string[]): string => `עורך, רק בתחומים האלה: ${names.join(', ')}.`;

export const header = {
  business: (name: string) => `העסק: ${name}. החלפת עסק`,
  businessesTitle: 'העסקים שלכם',
  openNow: 'פתוח עכשיו',
  openBusiness: (name: string) => `מעבר אל ${name}`,
  joinWithCode: 'קיבלתי קוד הזמנה לעסק נוסף',
  onlyOne: 'אפשר להשתייך לכמה עסקים באותו חשבון.',
  switchFailed: 'לא הצלחנו לעבור לעסק הזה. נסו שוב.',
  loadFailed: 'לא הצלחנו לטעון את רשימת העסקים.',
  menu: 'תפריט החשבון',
  cannotCheck: 'לא הצלחנו לבדוק את המערכת כרגע. אנחנו מנסים שוב.',
  menuWithProblem: (problem: string) => `תפריט החשבון. שימו לב: ${problem}`,
  address: 'הכתובת לקבלת הרשמות',
  settings: 'הגדרות',
  help: 'עזרה',
  theme: 'תצוגה',
  themes: { system: 'כמו המכשיר', light: 'בהירה', dark: 'כהה' },
} as const;

export const bell = {
  open: 'התראות',
  openWith: (x: number) => plural(x, { one: 'התראות, אחת חדשה', two: 'התראות, שתיים חדשות', many: 'התראות, {n} חדשות' }),
  title: 'התראות',
  fresh: 'חדש',
  empty: 'אין שום דבר שמחכה לכם.',
  failed: 'לא הצלחנו לטעון את ההתראות.',
  settings: 'אילו מיילים לקבל',
} as const;

export const changed = {
  title: 'עברתם לעסק אחר',
  body: 'בלשונית אחרת נפתח עסק אחר, ולכן אי אפשר להמשיך לעבוד כאן על העסק הקודם. דבר לא נשמר ולא נשלח לעסק הלא נכון.',
  copyFirst: 'אם כתבתם כאן משהו שלא נשמר, העתיקו אותו לפני שממשיכים.',
  stay: 'רגע, קודם אעתיק',
  go: 'מעבר לעסק הפתוח',
} as const;

export const nav = {
  title: 'הגדרות',
  label: 'חלקי ההגדרות',
  back: 'כל ההגדרות',
  business: 'פרטי העסק', sending: 'שליחה', brand: 'מיתוג', signup: 'הרשמה', removal: 'הסרה', preferences: 'בחירת הנרשמים',
  notifications: 'התראות במייל', team: 'צוות', plan: 'מסלול ושימוש', connections: 'חיבורים ועוזר',
  about: {
    business: 'שם, כתובת, טלפון, שעון, והפרטים שבתחתית כל דיוור',
    sending: 'לאן מגיעות תשובות, וסימון הודעות פרסומיות',
    brand: 'צבעים, גופן ולוגו לדיוורים חדשים',
    signup: 'איך מצטרפים, הכתובות שלכם ומייל ברוכים הבאים',
    removal: 'איך יורדים מהרשימה, והשאלה למה',
    preferences: 'אילו הודעות כל אחד מקבל, לפי בחירתו',
    notifications: 'אילו מיילים תקבלו מאיתנו',
    team: 'מי עוד נכנס לעסק, ומה מותר לו',
    plan: 'כמה נשלח, כמה נשאר, ומה קורה כשנגמר',
    connections: 'גוגל דרייב והעוזר',
  },
} as const;

export const ownerOnly = {
  title: 'המסך הזה פתוח לבעלים בלבד',
  body: 'אתם מחוברים כעורכים. כדי לשנות כאן משהו, פנו לבעלי העסק.',
  turnOn: 'רק בעלי העסק מפעילים אוטומציה. מה שהכנתם נשמר.',
} as const;

/** A screen that is not part of this person's role. */
export const refused = {
  title: 'המסך הזה לא פתוח לכם',
  youAre: (name: string) => `התפקיד שלכם בעסק הזה: ${name}.`,
  ask: 'צריכים גם את המסך הזה? פנו לבעלי העסק.',
} as const;

export const save = {
  unsaved: 'יש שינויים שלא נשמרו.',
  save: 'שמירה',
  discard: 'ביטול השינויים',
  saved: 'השינויים נשמרו.',
  leaveTitle: 'לצאת בלי לשמור?',
  leaveBody: 'השינויים שעשיתם במסך הזה עוד לא נשמרו.',
  leave: 'יציאה בלי לשמור',
  stay: 'להישאר כאן',
  noLink: 'אי אפשר לכתוב כאן קישור. אצל חלק מהנמענים הוא לא ייפתח.',
  tooLong: 'הטקסט ארוך מדי.',
  required: 'חובה למלא את השדה הזה.',
} as const;

export const approved = {
  title: 'יש הודעות שכבר אישרתם',
  body: (x: number) => `${mails(x)} ${x === 1 ? 'אושרה' : 'אושרו'} עם הפרטים הקודמים, ועוד לא ${x === 1 ? 'נשלחה' : 'נשלחו'} לכולם. עם אילו פרטים לשלוח?`,
  keep: 'עם הפרטים הקודמים',
  keepHelp: 'בדיוק כמו שאישרתם. הפרטים החדשים יופיעו בהודעות הבאות.',
  update: 'עם הפרטים החדשים',
  updateHelp: 'כל מי שעוד לא קיבל. מה שכבר נשלח לא ישתנה.',
  automation: 'אוטומציה',
  confirm: 'שמירה',
  cancel: 'ביטול',
  more: (x: number) => plural(x, { one: 'ועוד אחת', two: 'ועוד שתיים', many: 'ועוד {n}' }),
} as const;

export const business = {
  detailsAbout: 'הפרטים נשמרים אצלכם. הם מגיעים לנמענים רק אם תכניסו אותם לשורת הזיהוי שלמטה.',
  website: 'אתר', websiteHelp: 'לא חובה.',
  address: 'כתובת', phone: 'טלפון', contact: 'איש קשר', contactHelp: 'למי לפנות אצלכם בעסק.',
  zone: 'שעון', zoneHelp: 'לפיו מוצגות השעות במערכת, לפיו מתזמנים דיוור ולפיו יוצא הסיכום היומי. הוכחות ההסכמה תמיד בשעון ישראל, ומועדי שבת וחג תמיד לפי ירושלים.',
  footer: 'מה כתוב בתחתית כל דיוור',
  footerAbout: 'החוק מחייב שכל דיוור פרסומי יגיד מי שלח אותו ואיך ליצור איתו קשר.',
  suggest: 'למלא מהפרטים שלמעלה',
  suggested: (line: string) => `הצעה: ${line}`,
  preview: 'כך זה ייראה אצל הנמענים',
  previewStale: 'טוען תצוגה…',
  previewFailed: 'לא הצלחנו להציג את התחתית. נסו שוב בעוד רגע.',
  locked: 'השם והפרטים משתנים לפי מה שתכתבו. הוראות ההסרה וכתובת התשובות קבועות: בלעדיהן אסור לשלוח.',
  missingLine: 'בלי שורת הזיהוי אי אפשר לשלוח דיוור.',
} as const;

export const zones: Record<string, string> = {
  'Asia/Jerusalem': 'ישראל', 'Europe/London': 'לונדון', 'Europe/Brussels': 'בריסל ואנטוורפן', 'Europe/Paris': 'פריז', 'Europe/Amsterdam': 'אמסטרדם',
  'Europe/Zurich': 'ציריך', 'Europe/Vienna': 'וינה', 'Europe/Berlin': 'ברלין', 'Europe/Budapest': 'בודפשט', 'Europe/Rome': 'רומא', 'Europe/Madrid': 'מדריד',
  'Europe/Gibraltar': 'גיברלטר', 'Europe/Kyiv': 'קייב', 'Europe/Moscow': 'מוסקבה', 'Europe/Istanbul': 'איסטנבול', 'Asia/Dubai': 'דובאי',
  'Asia/Singapore': 'סינגפור', 'Asia/Hong_Kong': 'הונג קונג', 'Asia/Tokyo': 'טוקיו', 'Australia/Melbourne': 'מלבורן', 'Australia/Sydney': 'סידני',
  'Africa/Johannesburg': 'יוהנסבורג', 'America/New_York': 'ניו יורק', 'America/Toronto': 'טורונטו ומונטריאול', 'America/Chicago': 'שיקגו',
  'America/Denver': 'דנוור', 'America/Los_Angeles': 'לוס אנג׳לס', 'America/Mexico_City': 'מקסיקו סיטי', 'America/Panama': 'פנמה',
  'America/Sao_Paulo': 'סאו פאולו', 'America/Argentina/Buenos_Aires': 'בואנוס איירס',
};
/** `שעון ישראל`. A zone that is not listed is shown by its own identifier. */
export const clockOf = (zone: string): string => `שעון ${zones[zone] ?? zone}`;

export const sending = {
  replies: 'לאן מגיעות התשובות',
  label: 'הודעות פרסומיות',
  labelAlways: 'כל דיוור יוצא עם המילה [פרסומת] בתחילת הנושא. אנחנו מוסיפים אותה בעצמנו.',
  labelWhy: 'החוק מחייב לסמן כך הודעות פרסומת, ולכן אי אפשר לכבות את הסימון.',
} as const;

export const signup = {
  how: 'איך מצטרפים',
  addresses: 'הכתובות שלכם',
  welcome: 'מייל ברוכים הבאים',
  kit: 'שלט, כרטיס ונוסח מוכן לפרסום ההרשמה',
} as const;

export const removal = {
  /** Words the server removes a person for (`lib/hebrew.ts`); a test asks it about every one. */
  words: ['הסר', 'הסרה', 'להסיר', 'הסירו', 'ביטול', 'unsubscribe', 'stop'],
  how: 'איך יורדים מהרשימה',
  why: 'לשאול למה',
  ask: 'להוסיף למייל שמאשר את ההסרה שאלה קצרה: למה הסרתם את עצמכם',
  askHelp: 'ההסרה כבר נעשתה לפני שהשאלה נשלחת. מי שלא עונה, לא קורה כלום. מי שעונה מספרה אחת עד ארבע, התשובה רק נספרת בדוחות.',
  sample: 'כך השאלה תיראה',
  sampleText: 'ההסרה כבר בוצעה, ואין צורך לענות. אם תרצו לספר למה,\nהשיבו במספר אחד:\n\n1. יותר מדי הודעות\n2. התוכן לא מתאים לי\n3. לא ביקשתי להצטרף\n4. סיבה אחרת',
  report: 'לדוח הסיבות',
} as const;

export const notifications = {
  about: (to: string) => `המיילים האלה נשלחים אל ${to}, כתובת התשובות של העסק.`,
  digest: 'סיכום יומי',
  digestHelp: 'מה קרה ב-24 השעות האחרונות: הרשמות, דיוורים, בקשות לקבצים והודעות שנחסמו. שימושי במיוחד כשאין גישה נוחה למסך.',
  hour: 'באיזו שעה', hourOption: (h: number) => `${String(h).padStart(2, '0')}:00`,
  hourHelp: (zone: string) => `לפי ${zone}.`,
  events: 'כשמשהו קורה',
  done: 'דיוור הסתיים', doneHelp: 'כמה קיבלו, וכמה לא.',
  newSubscribers: 'נרשמים חדשים', newSubscribersHelp: 'מייל אחד לכל שעה שבה מישהו הצטרף, לא מייל לכל אדם.',
  import: 'ייבוא הסתיים', importHelp: 'כמה הזמנות יצאו.',
  trouble: 'הרבה כתובות שגויות או תלונות', troubleHelp: 'לפני שזה פוגע בשליחה. פעם בשבוע לכל היותר.',
  always: 'תמיד נשלח, בלי אפשרות לכבות',
  alwaysList: [
    'דיוור או אוטומציה שנעצרו, ודיוור שלא יצא או יצא רק בחלקו',
    'השליחה של העסק נעצרה',
    'קודים לכניסה ולשינוי כתובת',
    'מישהו הצטרף לצוות, הוסר ממנו או נעשה בעלים',
  ],
} as const;

export const team = {
  about: 'כל אחד נכנס עם הכתובת והסיסמה שלו.',
  members: 'מי בצוות', invites: 'הזמנות שמחכות',
  you: 'אתם', joined: (when: string) => `בצוות מאז ${when}`,
  invite: 'הזמנה לצוות', inviteEmail: 'כתובת המייל', inviteRole: 'מה מותר לו', send: 'שליחת הזמנה',
  inviteAbout: 'נשלח אליו מייל עם קוד, בלי קישור. הקוד טוב לשבעה ימים ולפעם אחת.',
  sent: (email: string) => `ההזמנה נשלחה אל ${email}.`,
  resend: 'שליחה חוזרת', resent: 'נשלח קוד חדש. הקוד הקודם כבר לא עובד.',
  cancel: 'ביטול ההזמנה', cancelled: 'ההזמנה בוטלה. הקוד לא יעבוד.',
  until: (when: string) => `תקפה עד ${when}`, expired: 'פג התוקף. אפשר לשלוח שוב.',
  invitedBy: (name: string) => `הוזמן על ידי ${name}`,
  noInvites: 'אין הזמנות פתוחות.',
  changeRole: 'שינוי תפקיד', changeTitle: (name: string) => `התפקיד של ${name}`, saveRole: 'שמירת התפקיד',
  ownerWarning: 'בעלים יכול לשלוח לכל הרשימה, להוריד אותה, לשנות הגדרות ולהסיר אתכם.',
  stepDown: 'השינוי חל מיד. הזמנות שהוא שלח יבוטלו.', stepDownSelf: 'השינוי חל מיד, ולא תוכלו להחזיר אותו בעצמכם.',
  areasTitle: 'במה הוא עובד', areasHelp: 'מה שלא מסומן לא יופיע אצלו. שמות וכתובות מוצגים רק למי שמסומן לו "צפייה בנרשמים".',
  areasNone: 'סמנו לפחות תחום אחד.',
  compare: 'השוואה בין התפקידים', compareWhat: 'פעולה', yes: 'כן', no: 'לא',
  /** What each role can do. The order of the words is the order of the table. */
  can: {
    send: 'לשלוח ולאשר', manage: 'להוסיף, להסיר ולהוריד נרשמים', settings: 'לשנות הגדרות, חיבורים וצוות',
    prepare: 'להכין דיוורים, אוטומציות וקבצים', people: 'לראות נרשמים ופרטים שלהם', reports: 'לראות נתונים ודוחות', plan: 'לראות מסלול ושימוש',
  },
  remove: 'הסרה מהצוות',
  removeTitle: (name: string) => `להסיר את ${name} מהצוות?`,
  removeBody: 'הוא ינותק מיד מכל מכשיר. מה שהכין נשאר אצלכם.',
  removeSelfTitle: 'לצאת מהעסק הזה?',
  removeSelfBody: 'תנותקו מיד. כדי לחזור תצטרכו הזמנה חדשה.',
  removed: 'הוסר מהצוות.', roleChanged: 'התפקיד שונה.',
  ownerAddressHere: 'לכאן מגיעות התשובות וההתראות של העסק.',
  ownerAddressNotOwner: (email: string) => `התשובות וההתראות של העסק מגיעות אל ${email}, ומי שמחזיק בכתובת הזו אינו בעלים. חלק מהן כוללות כתובות של נרשמים.`,
  ownerAddressOutside: (email: string) => `התשובות וההתראות של העסק מגיעות אל ${email}. הכתובת הזו אינה של אף אחד בצוות.`,
  ownerAddressLink: 'שינוי הכתובת',
  more: (name: string) => `אפשרויות עבור ${name}`,
  keep: 'ביטול',
  lastOwner: 'הבעלים היחיד. כדי לשנות, הפכו קודם מישהו אחר לבעלים.',
} as const;

/** The server's refusal codes, for team actions and invitations. */
export const teamErrors: Record<string, string> = {
  areas_invalid: 'סמנו לפחות תחום אחד.',
  already_member: 'הכתובת הזו כבר בצוות.',
  already_invited: 'כבר יש הזמנה פתוחה לכתובת הזו. אפשר לשלוח אותה שוב.',
  team_full: 'הצוות מלא.',
  too_many_invites: 'נשלחו היום יותר מדי הזמנות. נסו שוב מחר.',
  too_soon: 'ההזמנה נשלחה ממש עכשיו. המתינו דקה ונסו שוב.',
  too_many_sends: 'לכתובת הזו כבר נשלחו יותר מדי הזמנות. נסו שוב בעוד שבוע.',
  address_complained: 'הכתובת הזו סימנה בעבר מייל שלכם כדואר זבל, ולכן אי אפשר לשלוח אליה הזמנה.',
  owner_address: 'התשובות וההתראות של העסק מגיעות לכתובת הזו, וחלק מהן כוללות כתובות של נרשמים. צריך קודם להעביר אותן לכתובת אחרת, בהגדרות, במסך "שליחה".',
  address_not_an_owner: 'הכתובת הזו שייכת למישהו בצוות שאינו בעלים. בהתראות יש לפעמים כתובות של נרשמים, ולכן הן מגיעות רק לבעלים או לכתובת מחוץ לצוות.',
  last_owner: 'לעסק חייב להישאר לפחות בעלים אחד.',
  invalid_address: 'זו לא כתובת מייל תקינה.',
  not_found: 'זה כבר לא קיים. רעננו את המסך.',
  invalid_code: 'הקוד אינו נכון, או שפג תוקפו. בדקו שזו הכתובת שאליה הגיע המייל, או בקשו הזמנה חדשה.',
  too_many_attempts: 'יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.',
  weak_password: 'הסיסמה קצרה מדי. לפחות 10 תווים.',
  name_required: 'כתבו את השם שלכם.',
  invalid_credentials: 'הסיסמה אינה נכונה. זו הסיסמה של החשבון שכבר יש לכם.',
  failed: 'משהו השתבש ולא שינינו כלום. נסו שוב.',
};

export const invite = {
  ownerAddress: 'אי אפשר להצטרף כרגע בתפקיד הזה: הכתובת שלכם רשומה ככתובת של העסק עצמו. בקשו ממי שהזמין אתכם להעביר את כתובת התשובות של העסק, ונסו שוב עם אותו קוד.',
  open: 'קיבלתי הזמנה לצוות',
  title: 'הצטרפות לצוות',
  intro: 'כתבו את הכתובת שאליה הגיעה ההזמנה, ואת הקוד שבמייל.',
  code: 'הקוד מההזמנה', codeHelp: 'שלוש קבוצות של ארבעה תווים.',
  next: 'המשך',
  into: (businessName: string) => `הוזמנתם אל ${businessName}`,
  as: (r: string) => `בתפקיד: ${r}`,
  name: 'השם שלכם', newPassword: 'בחרו סיסמה', newPasswordHelp: 'לפחות 10 תווים. היא תשמש אתכם בכל כניסה.',
  existing: 'כבר יש לכם חשבון אצלנו. הזינו את הסיסמה שלו.', password: 'הסיסמה שלכם',
  join: 'הצטרפות',
  addTitle: 'הצטרפות לעסק נוסף',
  addIntro: (email: string) => `הקוד צריך להגיע במייל לכתובת שלכם, ${email}.`,
} as const;

const states: Record<string, { word: string; body: string | null }> = {
  trialing: { word: 'תקופת ניסיון', body: null },
  active: { word: 'פעיל', body: null },
  past_due: { word: 'החיוב לא עבר', body: 'הכול ממשיך לעבוד בינתיים. ננסה לחייב שוב בימים הקרובים, ואם זה לא יצליח השליחה תיעצר.' },
  trial_expired: { word: 'תקופת הניסיון הסתיימה', body: 'אי אפשר לשלוח דיוורים או להעלות קבצים. ההרשמות, ההסרות, בקשות הקבצים וההוכחות ממשיכות לעבוד.' },
  suspended: { word: 'מושהה', body: 'אי אפשר לשלוח דיוורים או להעלות קבצים. ההרשמות, ההסרות, בקשות הקבצים וההוכחות ממשיכות לעבוד.' },
  canceled: { word: 'בוטל', body: 'החשבון פתוח לקריאה בלבד. אנשים עדיין יכולים להסיר את עצמם.' },
};
export const plan = {
  title: 'המסלול שלכם', usage: 'השימוש בתקופה הזו',
  states, period: (from: string, to: string) => `התקופה הנוכחית: ${from} עד ${to}`,
  price: (shekels: string) => `${shekels} ₪ לחודש, כולל מע״מ`,
  next: (when: string, shekels: string) => `החיוב הבא: ${when}, ${shekels} ₪`,
  retry: (when: string, shekels: string) => `ניסיון החיוב הבא: ${when}, ${shekels} ₪`,
  method: (label: string) => `אמצעי תשלום: ${label}`,
  ending: (when: string) => `ביקשתם לבטל. הכול ממשיך לעבוד עד ${when}, ואז החשבון ייסגר.`,
  review: 'השליחה הראשונה בתקופת הניסיון מחכה לאישור שלנו. מייל בדיקה לעצמכם אפשר לשלוח כבר עכשיו.',
  off: 'אין כרגע חיוב ואין הגבלת מסלול במערכת הזו. המספרים כאן הם רק לידיעתכם.',
  noPayment: 'שינוי מסלול ותשלום עוד לא זמינים מהמסך הזה.',
  sends: 'הודעות', subscribers: 'נרשמים פעילים', storage: 'אחסון קבצים',
  of: (used: string, limit: string) => `${used} מתוך ${limit}`,
  sent: 'נשלחו', reserved: 'שמורות להודעות בדרך', left: 'נשארו',
  reservedHelp: 'כשאתם מאשרים דיוור, אנחנו שומרים מקום לכל הנמענים שלו, כדי שלא ייעצר באמצע.',
  whenFull: 'מה קורה כשמגיעים למכסה',
  whenFullList: [
    'דיוור שלא נכנס כולו במה שנשאר לא יוצא בכלל, ואתם רואים כמה חסר. אף פעם לא נשלח רק לחלק מהרשימה.',
    'מי שמצטרף מתווסף לרשימה גם כשהיא מלאה. אם עוברים את המכסה ביותר מעשרה אחוזים, השליחה נעצרת עד שיורדים או משדרגים.',
    'כשהאחסון מלא אי אפשר להעלות קבצים חדשים. הקבצים הקיימים ממשיכים להישלח.',
    'הסרה מהרשימה עובדת תמיד, בכל מצב.',
  ],
  resets: (when: string) => `הספירה מתחילה מחדש ב-${when}.`,
  near: 'מתקרבים למכסה.', full: 'המכסה מלאה.',
  cancel: 'ביטול המסלול', cancelTitle: 'לבטל את המסלול?',
  cancelBody: (when: string) => `הכול ימשיך לעבוד עד ${when}, ולא תחויבו שוב. אחרי זה לא תוכלו לשלוח.`,
  cancelPastDueBody: 'לא ננסה לחייב שוב. הכול ימשיך לעבוד עוד כמה ימים, ואז לא תוכלו לשלוח.',
  cancelNowBody: 'הביטול נכנס לתוקף מיד, ולא תוכלו לשלוח דיוורים. הרשימה וההוכחות נשארות לקריאה.',
  cancelDo: 'ביטול המסלול', cancelKeep: 'להשאיר', cancelDone: (when: string) => `המסלול יבוטל ב-${when}.`, cancelFailed: 'הביטול לא הצליח ולא שינינו כלום. נסו שוב.',
  bar: 'שימוש במסלול', barLeft: (x: number) => plural(x, { one: 'נשארה הודעה אחת', two: 'נשארו שתי הודעות', many: 'נשארו {n} הודעות' }),
} as const;

export const reasons = {
  title: 'למה הסירו את עצמם',
  words: { too_many: 'יותר מדי הודעות', not_relevant: 'התוכן לא מתאים לי', did_not_ask: 'לא ביקשתי להצטרף', other: 'סיבה אחרת' } as Record<string, string>,
  answered: (x: number) => `ענו ${people(x)}. לא כולם עונים.`,
  none: 'אף אחד לא ענה בתקופה הזו.',
  off: 'אפשר לשאול את מי שהסיר את עצמו למה, במייל שמאשר את ההסרה.',
  turnOn: 'להפעלת השאלה',
} as const;

export const cards: Record<'sending_stopped' | 'sending_stopped_complaint' | 'broadcast_paused' | 'files_waiting', { text: string; textOne: string; action: string }> = {
  sending_stopped: {
    text: 'הדיוורים נעצרו לבדיקה: {n} הודעות חזרו מכתובות שלא קיימות. אנחנו בודקים ונחדש.', textOne: 'הדיוורים נעצרו לבדיקה: הודעה אחת חזרה מכתובת שלא קיימת. אנחנו בודקים ונחדש.', action: 'הכתובות שחזרו',
  },
  sending_stopped_complaint: {
    text: 'הדיוורים נעצרו לבדיקה: {n} אנשים סימנו הודעה כדואר זבל. אנחנו בודקים ונחדש.', textOne: 'הדיוורים נעצרו לבדיקה: אדם אחד סימן הודעה כדואר זבל. אנחנו בודקים ונחדש.', action: 'לנרשמים',
  },
  broadcast_paused: { text: '{n} דיוורים נעצרו באמצע ומחכים לכם.', textOne: 'הדיוור "{subject}" נעצר ומחכה לכם.', action: 'להמשך הטיפול' },
  files_waiting: { text: '{n} קבצים שעורך הוסיף מחכים לאישור שלכם.', textOne: 'קובץ שעורך הוסיף מחכה לאישור שלכם.', action: 'לקבצים' },
};

/** A file an editor added: nobody can get it until an owner approves it. */
export const fileWaiting = {
  chip: 'ממתין לבעלים',
  owner: (name: string | null) => (name === null
    ? 'עורך הוסיף את הקובץ הזה. עד שתאשרו אותו אין לו קישור ואין כתובת לבקשה, ואף אחד לא יכול לקבל אותו.'
    : `${name} הוסיף את הקובץ הזה. עד שתאשרו אותו אין לו קישור ואין כתובת לבקשה, ואף אחד לא יכול לקבל אותו.`),
  editor: 'הקובץ נשמר וממתין לבעלי העסק. אחרי שיאשרו אותו יהיו לו קישור וכתובת לבקשה, ואפשר יהיה להוסיף אותו לדיוור.',
  uploaded: 'הקובץ נשמר, וממתין לאישור של בעלי העסק.',
  link: 'קישור לנמענים עם אינטרנט מסונן',
  address: 'כתובת לבקשה במייל',
  later: 'אחרי שבעלי העסק יאשרו',
  download: 'הורדה לבדיקה',
  approve: 'אישור הקובץ',
  approveTitle: 'לאשר את הקובץ?',
  approveBody: 'יהיו לו קישור וכתובת לבקשה, וכל מי שיקבל אותם יוכל לקבל את הקובץ. ודאו שאתם יודעים מה יש בו.',
  approved: 'הקובץ אושר.',
  cancel: 'ביטול',
  failed: 'לא הצלחנו לאשר. נסו שוב.',
} as const;
