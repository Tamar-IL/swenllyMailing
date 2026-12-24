/**
 * apps/api/src/i18n/forms.he.ts: every Hebrew word the server says about sign-up forms. What readers see on the page, what a
 * new form starts with, and what goes into the consent evidence. Joined sentences are functions, so another language has its own order.
 */
export const FORM_PAGE_HE = {
  lang: 'he', dir: 'rtl' as const,
  email: 'כתובת המייל', emailHint: 'לדוגמה: name@example.co.il', name: 'השם שלכם',
  optional: '(לא חובה)', required: 'חובה',
  from: (business: string) => `מאת ${business}`,
  confirmNotice: 'אחרי השליחה נשלח אליכם מייל קצר. ההרשמה נכנסת לתוקף רק אחרי שתשיבו עליו "כן".',
  mailRoute: 'או בלי הטופס: שלחו מייל ריק לכתובת',
  honeypot: 'נא להשאיר ריק',
  problems: 'משהו חסר. מלאו שוב, בבקשה:',
  problem: {
    email: 'כתובת המייל לא נראית תקינה',
    consent: 'צריך לסמן שאתם מסכימים לקבל את ההודעות',
    missing: (label: string) => `${label}: צריך למלא`,
    too_long: (label: string) => `${label}: ארוך מדי`,
    not_a_number: (label: string) => `${label}: כאן כותבים מספר`,
    not_a_date: (label: string) => `${label}: כאן כותבים תאריך, למשל 5.3.1990`,
  },
  oneMore: {
    title: 'עוד לחיצה אחת וזהו', button: 'כן, אני רוצה להירשם',
    text: 'הפרטים שמילאתם שמורים. נשאר לאשר שזה באמת אתם.',
  },
  paused: { title: 'ההרשמה בטופס הזה סגורה כרגע', text: (business: string) => `${business} לא מקבלים עכשיו הרשמות דרך הטופס. אפשר להצטרף במייל:` },
  busy: { title: 'אפשר להצטרף עכשיו במייל', text: 'הטופס הגיע למספר ההרשמות שהוא יכול לקבל כרגע. בלי לחכות, שלחו מייל ריק לכתובת:' },
  missing: { title: 'הטופס הזה לא נמצא', text: 'ייתכן שהקישור השתנה. בקשו קישור חדש מבעל העסק.' },
  unreadable: { title: 'לא הצלחנו לקרוא את הטופס', text: 'חזרו אחורה ונסו שוב, או הצטרפו במייל:' },
  sampleBusiness: 'שם העסק',
};
export type FormPageWords = typeof FORM_PAGE_HE;

const consent = (business: string): string =>
  `אני מבקש/ת לקבל מ${business} הודעות במייל, כולל עדכונים ודברי פרסומת. אפשר להפסיק בכל רגע.`;
const thanks = { thanksTitle: 'כמעט סיימנו', thanksText: 'שלחנו אליכם מייל. פתחו אותו והשיבו "כן", ואתם ברשימה.' };

/** What a new form starts with, by design id (`domain/forms/designs.ts` holds their look). */
export const FORM_DESIGN_TEXT_HE = {
  simple: { name: 'פשוט וקצר', about: 'כתובת מייל וכפתור. הכי מהיר למלא.', title: 'הצטרפו לרשימה שלנו', intro: 'עדכונים קצרים במייל, רק כשיש מה לספר.', button: 'אני רוצה להצטרף', consent, ...thanks },
  sale: { name: 'מבצעים והנחות', about: 'לחנות שמספרת ראשונה ללקוחות שלה.', title: 'המבצעים שלנו, ישר למייל', intro: 'מי שברשימה יודע ראשון על כל מבצע, לפני שהמדפים מתרוקנים.', button: 'עדכנו אותי במבצעים', consent, ...thanks },
  weekly: { name: 'מכתב שבועי', about: 'לעלון, לשיעור או לטור קבוע.', title: 'המכתב השבועי שלנו', intro: 'פעם בשבוע, מכתב אחד עם מה שחדש ומה שכדאי לדעת.', button: 'שלחו לי את המכתב', consent, ...thanks },
  arrivals: { name: 'מוצרים חדשים', about: 'עדכון כשמגיעה סחורה חדשה.', title: 'הגיע משהו חדש? תדעו ראשונים', intro: 'נכתוב לכם כשמגיעה סחורה חדשה לחנות.', button: 'עדכנו אותי', consent, ...thanks },
  event: { name: 'אירועים ומפגשים', about: 'להרצאות, לסדנאות ולימי מכירה.', title: 'רוצים לדעת על האירוע הבא?', intro: 'נשלח אליכם את המועד, המקום וכל הפרטים, בזמן.', button: 'אני רוצה לדעת', consent, ...thanks },
  counter: { name: 'ליד הקופה', about: 'אותיות גדולות, לטאבלט או לקוד סריקה בחנות.', title: 'נשמח להישאר בקשר', intro: 'השאירו מייל ונעדכן אתכם כשיש משהו טוב.', button: 'הצטרפות', consent, ...thanks },
};

/**
 * The request half of the consent record, kept word for word. It says apart what stood on the page, what stood in the mail and
 * what was answered, and claims nothing it does not know: whoever filled the form in may have been somebody else, and the
 * person who said "yes" may have seen only the mail.
 */
export function consentEvidenceText(e: { consent: string; tick: boolean; form: string; version: number; sentAt: string; ip: string | null; mailedConsent: string | null; mailedAt: string | null }): string {
  return [
    'בדף הטופס היה כתוב:', e.consent,
    e.tick ? 'מי שמילא את הטופס סימן את התיבה שליד המשפט.' : 'המשפט עמד מעל כפתור השליחה.',
    `הטופס: ${e.form} (גרסה ${e.version}). מולא ונשלח: ${e.sentAt}.`,
    ...(e.ip ? [`כתובת הרשת שממנה מולא: ${e.ip}`] : []),
    'הטופס לבדו אינו מוכיח מי מילא אותו.', '',
    ...(e.mailedConsent ? [`במייל האישור לכתובת הזו (${e.mailedAt ?? ''}) היה כתוב:`, e.mailedConsent] : [`במייל האישור לכתובת הזו (${e.mailedAt ?? ''}) לא הופיע משפט ההסכמה, רק הבקשה לאשר את ההצטרפות.`]), '',
    'התשובה הגיעה מהכתובת הזו, אל כתובת תשובה שנוצרה למייל הזה בלבד.',
  ].join('\n');
}
export const copyName = (name: string, n: number): string => (n === 1 ? `${name} - עותק` : `${name} - עותק ${n}`);
