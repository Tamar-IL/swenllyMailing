/**
 * apps/web/src/i18n/heApiDocs.ts — the Hebrew of the guide for developers. The full reference is docs/api/public-v1.md;
 * `test/integrations.dom.test.tsx` holds the routes and codes here to docs/api/openapi-v1.json. Code, names of properties and
 * event names stay as they are in every language. [new copy]
 */
export const page = {
  title: 'מדריך למפתחים',
  lead: 'העמוד הזה מיועד למי שמחבר מערכת אחרת לחשבון. אפשר להעביר לו אותו כמו שהוא.',
  toc: 'בעמוד הזה', copy: 'העתקה', copied: 'הועתק.', download: 'הורדת התיאור המלא (OpenAPI)',
  sections: {
    start: 'איך מתחילים', limits: 'מה מפתח אינו יכול לעשות', routes: 'הפעולות', add: 'הזמנת אדם לרשימה', mailing: 'הכנת טיוטה',
    paging: 'דפים', repeat: 'לחזור על בקשה בלי לבצע פעמיים', rate: 'מגבלות', hooks: 'עדכונים למערכת שלכם', errors: 'שגיאות',
  },
  base: 'כתובת הבסיס', example: 'דוגמה', answer: 'תשובה',
} as const;

export const start = [
  'בעל החשבון יוצר מפתח במסך "מפתחות". המפתח נשלח בכל בקשה, בכותרת Authorization.',
  'בקשות ותשובות הן JSON. שעות נכתבות לפי UTC. מאפיין שהבקשה אינה מכירה נדחה, ושמו מופיע בתשובה.',
  'שמרו את המפתח בשרת שלכם. אי אפשר לקרוא לממשק מתוך עמוד בדפדפן.',
] as const;

export const cannot = {
  intro: 'המפתח מכין ובעל החשבון מאשר. אלה אינן הרשאות חסרות: פעולות כאלה פשוט אינן קיימות בממשק.',
  items: ['לשלוח דיוור או לתזמן אותו.', 'להפעיל אוטומציה.', 'להוסיף אדם כמי שכבר אישר. כל אחד מקבל מייל ומאשר בעצמו.', 'להחזיר לרשימה מי שהוסר או מי שהכתובת שלו חסומה.', 'לקבל נתוני פתיחה או הקלקה. אנחנו לא מודדים אותם.'],
} as const;

export const columns = { route: 'פעולה', does: 'מה היא עושה', scope: 'הרשאה', code: 'קוד', status: 'מצב', means: 'משמעות', event: 'שם העדכון', when: 'מתי' } as const;

export const routes: Record<string, string> = {
  'GET /account': 'לאיזה חשבון המפתח שייך ומה מותר לו', 'GET /subscribers': 'רשימת הנרשמים, מהחדש לישן. אפשר לסנן לפי status, ‏group_id ו־search',
  'POST /subscribers': 'הזמנת אדם לרשימה', 'GET /subscribers/{id}': 'פרטי אדם אחד', 'PATCH /subscribers/{id}': 'שינוי שם או שדות. מה שלא נשלח נשאר כמו שהוא',
  'POST /subscribers/{id}/unsubscribe': 'הסרה מהרשימה. רק האדם עצמו יכול לחזור', 'GET /groups': 'רשימת הקבוצות', 'POST /groups': 'קבוצה חדשה',
  'POST /groups/{id}/people': 'הכנסת אנשים לקבוצה או הוצאתם', 'GET /fields': 'השדות שבעל החשבון הגדיר', 'GET /mailings': 'דיוורים ותוצאותיהם. state הוא sent, ‏draft, ‏outbox או archived',
  'POST /mailings': 'הכנת דיוור כטיוטה', 'GET /mailings/{id}': 'דיוור אחד ותוצאותיו',
};

export const add = {
  body: [
    'consent אומר מאיפה הכתובת, והוא נשמר כתיעוד. basis הוא paper_form, ‏existing_customers, ‏event_signup, או other עם הסבר ב־note.',
    'האדם מקבל מייל אחד ומצטרף רק אם אישר. עד אז הוא במצב pending. כשיאשר, תקבלו את העדכון subscriber.joined.',
    'מי שכבר ברשימה: התשובה היא already_on_list, לא נשלח אליו דבר ופרטיו לא משתנים. מי שהוסר: התשובה היא left_the_list.',
    'אם בעל החשבון הפעיל אוטומציה לקבוצה, מי שתוסיפו לקבוצה יקבל את ההודעות שלה.',
  ],
} as const;
export const mailing = { body: ['הדיוור נשמר תמיד כטיוטה, ובעל החשבון בודק ושולח. סימון הפרסומת נוסף לנושא, ופרטי השולח ודרך ההסרה הם חלק מכל דיוור.'] } as const;
export const paging = { body: 'רשימה ארוכה מגיעה בחלקים. שלחו את next_cursor בתור cursor כדי לקבל את החלק הבא, עד שהוא null. ‏limit הוא מ־1 עד 100.' } as const;
export const repeat = { body: 'אם התשובה אבדה בדרך, שלחו שוב את אותה בקשה עם אותו ערך בכותרת Idempotency-Key. היא תבוצע פעם אחת, ותקבלו את התשובה הראשונה. הערך נשמר 24 שעות.' } as const;
export const rate = {
  items: ['120 בקשות בדקה לכל מפתח.', '200 הזמנות בשעה לכל החשבון.', '100 מיילי אישור ביום בהתחלה, יחד עם טפסי ההרשמה. המספר גדל ככל שאנשים מאשרים, עד 2,000.', 'מספר הנרשמים שבמסלול.'],
  after: 'כשעוברים מגבלה מתקבלת התשובה 429, ובכותרת Retry-After כתוב בעוד כמה שניות לנסות שוב.',
} as const;
export const webhooks = {
  body: [
    'בעל החשבון מוסיף כתובת ובוחר על מה לעדכן. אנחנו שולחים אליה POST עם JSON.',
    'ענו בתשובה 2xx בתוך 8 שניות. אם לא, ננסה שוב עד 8 פעמים במשך כ־22 שעות. אחרי 8 כישלונות ברצף הכתובת מושהית, ומה שקורה בזמן ההשהיה לא נשמר: אחרי ההפעלה קראו את הרשימה דרך הממשק.',
    'אחרי שינוי גדול, כמו הסרה של אלפי אנשים יחד, העדכונים מגיעים בזה אחר זה, עד כ־600 בדקה. occurred_at אומר מתי כל דבר קרה.',
    'אותו עדכון יכול להגיע פעמיים, ולא תמיד לפי הסדר. id זהה בכל ניסיון, ולפיו אפשר להתעלם מכפילות.',
  ],
  signature: 'בדיקת החתימה',
  signatureBody: 'חשבו HMAC-SHA256 של השעה, נקודה וגוף ההודעה כמו שהתקבל, עם הסוד של הכתובת. ביממה שאחרי יצירת סוד חדש יש בכותרת שתי חתימות, ומספיק שאחת תתאים.',
  events: {
    'subscriber.joined': 'אדם אישר והצטרף', 'subscriber.unsubscribed': 'אדם הוסר מהרשימה', 'subscriber.bounced': 'כתובת הפסיקה לעבוד',
    'subscriber.complained': 'אדם סימן דיוור כספאם. מגיע פעם אחת לכל אדם, יחד עם עדכון על הסרתו', 'mailing.finished': 'דיוור סיים להישלח',
  } as Record<string, string>,
} as const;

export const errorsIntro = 'כל שגיאה היא JSON עם error ו־message. התוכנה צריכה להחליט לפי error; המשמעות שלו לא תשתנה.';
export const errors: Record<string, string> = {
  key_missing: 'לא נשלח מפתח', key_invalid: 'המפתח אינו מוכר', key_revoked: 'המפתח בוטל', key_expired: 'תוקף המפתח פג', account_inactive: 'החשבון אינו פעיל, או שיוצר המפתח כבר אינו בעל החשבון',
  scope_missing: 'למפתח אין ההרשאה הדרושה', rate_limited: 'יותר מדי בקשות. חכו לפי Retry-After', invalid_json: 'הגוף אינו JSON תקין', unknown_property: 'נשלח מאפיין שאינו מוכר',
  invalid_parameter: 'פרמטר חסר או אינו תקין', invalid_cursor: 'cursor אינו תקין. התחילו בלעדיו', not_found: 'אין דבר כזה בחשבון', idempotency_key_invalid: 'Idempotency-Key אינו תקין',
  idempotency_mismatch: 'אותו Idempotency-Key כבר שימש לבקשה אחרת', consent_required: 'חסר consent, או שאינו תקין', consent_note_required: 'basis הוא other וחסר הסבר', invalid_email: 'הכתובת אינה תקינה',
  not_invitable: 'אי אפשר להזמין את הכתובת הזאת', invites_paused: 'ההזמנות דרך הממשק הופסקו בגלל התגובות לקודמות. בעל החשבון יכול להפעיל שוב', invite_limit: 'נשלחו היום כל מיילי האישור האפשריים. המספר גדל כשאנשים מאשרים', left_the_list: 'האדם הוסר או שהכתובת הפסיקה לעבוד. רק הוא יכול לחזור', account_not_ready: 'החשבון עוד לא יכול להזמין אנשים',
  trial_review_pending: 'חשבון הניסיון ממתין לאישור', plan_limit: 'אין מקום במסלול לאנשים נוספים', field_not_found: 'אין שדה כזה', field_value_invalid: 'הערך אינו מתאים לסוג השדה',
  name_invalid: 'השם חסר, ארוך מדי או אסור לשימוש', name_taken: 'כבר יש קבוצה בשם הזה', group_limit: 'הגעתם למספר הקבוצות המרבי', group_not_editable: 'אי אפשר להכניס לקבוצה הזאת אנשים ידנית',
  unknown_subscribers: 'אחד המזהים אינו של נרשם בחשבון', subject_required: 'חסר נושא', content_required: 'חסר טקסט', content_too_long: 'הנושא או הטקסט ארוכים מדי', server_error: 'תקלה אצלנו. נסו שוב',
};
