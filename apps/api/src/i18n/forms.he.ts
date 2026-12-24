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
  honeypot: 'נא להשאיר ריק', close: 'סגירה',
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
  panel: { name: 'עמודת צבע', about: 'הכותרת לצד הטופס. לעסק שרוצה לספר מי הוא.', title: 'נעים להכיר', intro: 'כאן תשמעו מאיתנו ישירות: מה חדש, מה מתוכנן ומה שווה לדעת.', button: 'נשמח שתצטרפו', consent, ...thanks },
  lesson: { name: 'שיעור או סדרה', about: 'מסגרת וכותרת במרכז. לשיעורים, לחוגים ולסדרות.', title: 'כל שיעור, ישר למייל', intro: 'סיכום קצר אחרי כל שיעור, והודעה על השיעור הבא.', button: 'שלחו לי את השיעורים', consent, ...thanks },
  invitation: { name: 'הזמנה', about: 'רקע כהה ואותיות של ספר. לערב, לכנס או להשקה.', title: 'אתם מוזמנים', intro: 'השאירו מייל, ונשלח לכם את ההזמנה עם כל הפרטים.', button: 'שלחו לי הזמנה', consent, ...thanks },
  fullcolour: { name: 'צבע מלא', about: 'דף צבעוני עם כפתור גדול. לחנות שרוצה לבלוט.', title: 'לא מפספסים אף מבצע', intro: 'הודעה קצרה לפני כל מבצע. בלי חיפושים ובלי הפתעות.', button: 'אני בפנים', consent, ...thanks },
  clean: { name: 'כמעט ריק', about: 'רק המילים והכפתור, על לבן.', title: 'נשארים בקשר', intro: 'מייל מדי פעם, כשיש מה להגיד.', button: 'הצטרפות', consent, ...thanks },
  service: { name: 'נותני שירות', about: 'רקע רך. לטיפול, לייעוץ ולתיקונים.', title: 'עצות קצרות מאיש מקצוע', intro: 'טיפים שימושיים, תזכורות עונתיות ותורים שמתפנים.', button: 'שלחו לי עצות', consent, ...thanks },
  article: { name: 'בסוף כתבה', about: 'משתלב בתוך טקסט. למי שקרא עד הסוף.', title: 'אהבתם את מה שקראתם?', intro: 'הכתבה הבאה תגיע אליכם למייל ביום שהיא יוצאת.', button: 'שלחו לי את הבאה', consent, ...thanks },
  sidebar: { name: 'טור צד', about: 'צר, עם קו עליון. לעמודה שליד התוכן.', title: 'עדכונים מהעסק', intro: 'מה חדש אצלנו, פעם בכמה זמן.', button: 'עדכנו אותי', consent, ...thanks },
  columns: { name: 'שתי עמודות', about: 'רחב, כותרת מצד אחד וטופס מצד שני.', title: 'ראשונים לדעת', intro: 'סחורה חדשה, שעות מיוחדות ומחירים טובים, לפני כולם.', button: 'רוצה לדעת ראשון', consent, ...thanks },
  footer: { name: 'תחתית האתר', about: 'כהה, לסוף של כל דף.', title: 'לא נעלמים', intro: 'השאירו מייל, ונמשיך את הקשר משם.', button: 'נשארים בקשר', consent, ...thanks },
  quietline: { name: 'שורה שקטה', about: 'בלי מסגרת ובלי רקע. לאתר נקי.', title: 'רשימת התפוצה שלנו', intro: 'כמה שורות במייל, בלי רעש.', button: 'צרפו אותי', consent, ...thanks },
  welcome: { name: 'ברוכים הבאים', about: 'חלון באמצע, כמה שניות אחרי הכניסה.', title: 'שמחים שהגעתם', intro: 'הצטרפו לרשימה, ותקבלו עדכון כשיש משהו חדש.', button: 'הצטרפות לרשימה', consent, ...thanks },
  gift: { name: 'הטבה למצטרפים', about: 'חלון בצבע מלא. למי שנותן משהו להתחלה.', title: 'הטבה קטנה להתחלה', intro: 'הצטרפו לרשימה, ונשלח לכם הטבה לקנייה הראשונה.', button: 'שלחו לי את ההטבה', consent, ...thanks },
  leaving: { name: 'לפני שהולכים', about: 'מופיע כשהמבקר עומד לצאת מהאתר.', title: 'רגע לפני שהולכים', intro: 'לא מצאתם היום? נעדכן אתכם כשיגיע משהו חדש.', button: 'עדכנו אותי', consent, ...thanks },
  catalogue: { name: 'קטלוג', about: 'חלון רחב, עם מקום לתמונה שלכם.', title: 'הקטלוג החדש מוכן', intro: 'נשלח לכם אותו למייל, וגם את הבאים אחריו.', button: 'שלחו לי את הקטלוג', consent, ...thanks },
  reader: { name: 'קוראים קבועים', about: 'חלון במסגרת, אחרי שקראו חלק גדול מהדף.', title: 'לקרוא את זה כל שבוע', intro: 'מה שמתפרסם כאן, מסודר במייל אחד.', button: 'אני רוצה לקבל', consent, ...thanks },
  register: { name: 'רישום לאירוע', about: 'נפתח רק בלחיצה על כפתור או קישור באתר.', title: 'שומרים לכם מקום ברשימה', intro: 'נעדכן במייל על המועד, המקום והפרטים.', button: 'עדכנו אותי על האירוע', consent, ...thanks },
  quietwindow: { name: 'חלון שקט', about: 'לבן ופשוט, פעם אחת לכל מבקר.', title: 'אפשר לעדכן אתכם?', intro: 'מייל קצר כשיש חדשות. זה הכול.', button: 'כן, אפשר', consent, ...thanks },
  cornernote: { name: 'פתק בפינה', about: 'קטן ורך, לא מסתיר את הדף.', title: 'יש לנו רשימת תפוצה', intro: 'הצטרפו ותקבלו את העדכון הבא.', button: 'מצטרפים', consent, ...thanks },
  cornersale: { name: 'מבצע בפינה', about: 'כותרת בצבע, אחרי גלילה קצרה.', title: 'המבצע הבא מתקרב', intro: 'מי שברשימה מקבל הודעה ביום הראשון.', button: 'הודיעו לי', consent, ...thanks },
  cornerhelp: { name: 'עזרה בפינה', about: 'כהה ומעוגל. לבעלי מקצוע.', title: 'צריכים עצה?', intro: 'שולחים טיפ שימושי אחד בכל פעם.', button: 'שלחו לי טיפים', consent, ...thanks },
  cornernews: { name: 'חדשות בפינה', about: 'קו צבע וקצוות ישרים. לעלון ולאתר תוכן.', title: 'הגיליון הבא בדרך', intro: 'נשלח לכם אותו ביום שהוא יוצא.', button: 'שלחו לי את הגיליון', consent, ...thanks },
  topbar: { name: 'פס מבצע', about: 'פס בצבע מלא בראש המסך.', title: 'מבצעים לפני כולם', intro: '', button: 'עדכנו אותי', consent, ...thanks },
  bottombar: { name: 'פס למטה', about: 'רך ונמוך, נשאר בזמן הקריאה.', title: 'המכתב השבועי שלנו', intro: '', button: 'שלחו לי אותו', consent, ...thanks },
  countbar: { name: 'עד האירוע', about: 'פס כהה, עם ימי התחלה וסיום.', title: 'רוצים פרטים על האירוע?', intro: '', button: 'שלחו לי פרטים', consent, ...thanks },
  whitebar: { name: 'פס לבן', about: 'קו דק ומילים מעטות.', title: 'נשארים מעודכנים', intro: '', button: 'הצטרפות', consent, ...thanks },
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
