/** apps/web/src/i18n/hePreferences.ts: the words of the preference centre, on the owner's screens. */

export const section = {
  title: 'מה הנרשמים יכולים לבחור',
  intro: 'הנרשמים בוחרים במייל אילו הודעות לקבל, במקום להסיר את עצמם לגמרי. הם כותבים לכם את המילה „העדפות”, ומקבלים רשימה ממוספרת. משיבים במספרים, וזהו.',
  enabled: 'פעיל: נרשמים יכולים לבחור, ובתחתית כל דיוור מופיעה הכתובת לבחירה',
  off: 'כבוי. שום דבר לא משתנה אצל הנרשמים.',
  offKept: 'כבוי. מה שנרשמים כבר בחרו שמור, ולא משפיע על דיוורים עד שתפעילו שוב.',
  topicsTitle: 'הנושאים',
  topicsHelp: 'כל נושא הוא קבוצה רגילה שלכם. הנרשמים רואים את השם והתיאור שתכתבו כאן, לא את שם הקבוצה. הסדר כאן הוא המספרים במייל.',
  general: 'בסוף הרשימה מופיעה תמיד השורה „עדכונים כלליים”. מי שלא בוחר בה לא מקבל דיוורים שאינם שייכים לאחד הנושאים.',
  none: 'עוד לא בחרתם נושאים.',
  noGroups: 'כדי להגדיר נושא צריך קבוצה רגילה (לא קבוצה חכמה).',
  toGroups: 'לקבוצות',
  add: 'הוספת נושא',
  addFrom: 'קבוצה להוספה',
  choose: 'בחרו קבוצה',
  full: (max: number) => `אפשר עד ${max} נושאים.`,
  publicName: 'השם שהנרשמים רואים',
  about: 'תיאור קצר (לא חובה)',
  group: (name: string) => `קבוצה: ${name}`,
  gone: 'הקבוצה נמחקה או הפכה לחכמה. הסירו את הנושא כדי לשמור.',
  chose: (n: number) => (n === 0 ? 'עוד אף אחד לא בחר' : n === 1 ? 'נרשם אחד בחר' : `${n} נרשמים בחרו`),
  up: (name: string) => `להעלות את ${name}`,
  down: (name: string) => `להוריד את ${name}`,
  remove: (name: string) => `להסיר את הנושא ${name}`,
  upShort: 'למעלה',
  downShort: 'למטה',
  removeShort: 'הסרת הנושא',
  number: (n: number) => `${n}.`,
  pause: (days: number) => `להציע גם „הפסקה”: ${days} יום בלי שום הודעה, ואז חזרה אוטומטית`,
  topicsOnly: 'רק נושאים: מי שלא בחר אף נושא לא יקבל גם דיוורים לכל הרשימה',
  topicsOnlyHelp: 'ברירת המחדל: גם מי שלא בנושא ממשיך לקבל דיוורים לכולם.',
  confirmOnlyTitle: 'לשלוח רק למי שבנושא?',
  confirmOnly: 'דיוור לכל הרשימה לא יגיע לנרשמים שאינם באף אחד מהנושאים, כולל מי שמעולם לא שאלו אותו. אפשר לכבות בכל רגע.',
  confirmOnlyYes: 'כן, רק נושאים',
  cancel: 'ביטול',
  stats: (answered: number) => (answered === 0 ? 'עוד אף נרשם לא ענה.' : answered === 1 ? 'נרשם אחד ענה.' : `${answered} נרשמים ענו.`),
  statsNoGeneral: (n: number) => (n === 1 ? 'אחד בלי עדכונים כלליים' : `${n} בלי עדכונים כלליים`),
  statsPaused: (n: number) => (n === 1 ? 'אחד בהפסקה' : `${n} בהפסקה`),
  address: 'הכתובת לבחירה. מייל ריק אליה מחזיר את הרשימה.',
  addressLabel: 'כתובת ההעדפות',
  preview: 'להציג את המייל שיישלח',
  previewTitle: 'כך ייראה המייל לנרשם שעוד לא בחר',
  previewSubject: 'נושא',
  previewStale: 'שיניתם משהו מאז. לחצו שוב כדי לראות את המייל המעודכן.',
  save: 'שמירת הבחירות',
  saved: 'הבחירות נשמרו',
  unsaved: 'יש שינויים שלא נשמרו',
};

/** The server's codes. */
export const errors: Record<string, string> = {
  topics_invalid: 'משהו ברשימת הנושאים לא תקין. רעננו את הדף ונסו שוב.',
  topics_too_many: 'יש יותר מדי נושאים.',
  topic_name: 'לכל נושא צריך שם קצר (עד 40 תווים), בלי כתובות, קישורים או מספרים ארוכים.',
  topic_about: 'התיאור יכול להיות עד 120 תווים, בלי כתובות, קישורים או מספרים ארוכים.',
  topic_group: 'אחת הקבוצות כבר לא זמינה. הסירו את הנושא ובחרו קבוצה אחרת.',
  topic_twice: 'אותה קבוצה מופיעה פעמיים.',
  topics_required: 'כדי להפעיל צריך לפחות נושא אחד.',
};
export const failed = 'לא הצלחנו לשמור. נסו שוב.';
export const previewFailed = 'לא הצלחנו להציג את המייל.';

/** On the send dialog, the report and a person's page. */
export const held = {
  choice: (n: number) => (n === 1 ? 'אדם אחד לא יקבל, כי בחר לא לקבל דברים כאלה' : `${n} אנשים לא יקבלו, כי בחרו לא לקבל דברים כאלה`),
  pause: (n: number) => (n === 1 ? 'אדם אחד בהפסקה' : `${n} אנשים בהפסקה`),
  reportTitle: 'לפי בחירת הנמענים',
  reportChoice: (n: number) => (n === 1 ? 'אדם אחד לא קיבל כי בחר לא לקבל דברים כאלה.' : `${n} אנשים לא קיבלו כי בחרו לא לקבל דברים כאלה.`),
  reportPause: (n: number) => (n === 1 ? 'אדם אחד לא קיבל כי היה בהפסקה.' : `${n} אנשים לא קיבלו כי היו בהפסקה.`),
  reason: { reader_choice: 'בחר לא לקבל', reader_pause: 'בהפסקה' } as Record<string, string>,
  memberSource: 'בחר בעצמו',
};

export const person = {
  title: 'מה בחר לקבל',
  none: 'עוד לא בחר. מקבל כרגיל.',
  wrote: (words: string) => `כתב: ${words}`,
  picked: (names: string) => `נושאים: ${names}`,
  nothing: 'לא בחר אף נושא',
  general: (on: boolean) => (on ? 'עם עדכונים כלליים' : 'בלי עדכונים כלליים'),
  paused: (until: string) => `בהפסקה עד ${until}`,
};
