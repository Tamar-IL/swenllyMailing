/**
 * apps/web/src/i18n/heAssistant.ts — every Hebrew string of the FT-2 Phase 5 assistant surfaces
 * (floating bubble and panel, `/start`, the app-rendered cards, the setup-mode switch, the Settings
 * off-switch). A sibling of `he.ts` and `heSetup.ts`, same rule: no Hebrew string lives in a component.
 *
 * MARKS. A line ending in `// F-C pending` is a string the founder's Haredi-register review (doc 21
 * §13.4, decision F-C) has not seen yet. `grep -n "F-C pending" src/i18n/heAssistant.ts` lists them all.
 * A line with NO mark is quoted unchanged from doc 21 / doc 23 or from an earlier approved file. IDs
 * `P5-nn` are the rows of doc 23 §15.10.
 *
 * Plural helper forms are `{one, two, many}` (doc 11 §6.3); `{n}` is substituted by `plural()`.
 */

import { serverLines } from './message.he.ts';

export const a = {
  skipLink: 'מעבר לשיחה עם העוזר',
  pill: {
    label: 'שאלו את העוזר',
    /** doc 23 §4.1: "the plural form needs product-designer sign-off". */
    waiting: { one: '1 מחכה', two: '2 מחכים', many: '{n} מחכים' }, // F-C pending
    /** P5-11: the badge text change alone is not announced, so a hidden status says it. */
    newReply: 'יש תשובה חדשה מהעוזר.', // F-C pending
  },
  panel: {
    title: 'העוזר',
    whatSees: 'מה העוזר רואה?',
    menu: 'אפשרויות השיחה',
    newConversation: 'התחלת שיחה חדשה',
    close: 'סגירה',
    logLabel: 'שיחה עם העוזר',
    loading: 'טוען את השיחה…', // F-C pending
    loadFailed: 'לא הצלחנו לטעון את השיחה. ההגדרה שלכם נשמרה.',
    retry: 'נסו שוב',
    continueManual: 'המשך בהגדרה ידנית',
    newMessages: 'הודעה חדשה', // F-C pending (doc 23 §4.2 "new copy")
  },
  /** doc 21 §4.4, verbatim. `[new copy]` there; same F-C review. */
  privacy: {
    seesTitle: 'מה העוזר רואה?',
    sees1: 'העוזר רואה את מה שאתם כותבים לו כאן, את הטיוטות והתבניות, ומספרים כלליים — למשל כמה נרשמים יש.',
    sees2: 'הוא לא רואה כתובות, שמות או את תוכן הקבצים שהעליתם. הטבלאות שאתם רואים כאן מגיעות ישירות מהמערכת, לא מהעוזר.',
    sees3: 'העוזר מכין — ורק אתם מאשרים. הוא לא יכול לשלוח מייל, להוסיף אנשים או לשנות הגדרות.',
    whoTitle: 'מי מעבד את השיחה?',
    who1: 'העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל. מה שאתם כותבים לעוזר, והטיוטות שהוא רואה, עוברים אליו לעיבוד, והוא עשוי לשמור אותם עד 30 יום לצורך מניעת שימוש לרעה. פרטי הנמענים שלכם לעולם לא נשלחים.', // F-C pending
    who2: 'השיחה נשמרת אצלנו 90 יום ואז נמחקת. אפשר למחוק אותה קודם, ואפשר לכבות את העוזר בכל רגע: הגדרות ← העוזר.',
  },
  /** Screen-reader prefixes of doc 21 §5.1 (visually hidden, first child of each message). */
  prefix: { assistant: 'העוזר אמר:', owner: 'אתם כתבתם:', card: 'כרטיס מהמערכת:' },
  labels: { assistant: 'העוזר', owner: 'אתם', system: 'מהמערכת' },
  input: {
    label: 'הודעה לעוזר',
    placeholder: 'כתבו כאן מה צריך…',
    send: 'שליחה',
    sending: 'שולחים…',
    helper: 'אל תכתבו כאן כתובות או פרטים של נרשמים — להוספת אנשים יש כפתור.',
    unavailable: 'העוזר לא זמין כרגע',
  },
  /** P5-08 / P5-09 / the over-limit sentence. */
  count: {
    left: { one: 'נותר תו אחד', two: 'נותרו שני תווים', many: 'נותרו {n} תווים' }, // F-C pending (one/two are new; many is doc 21 §4.3)
    over: { one: 'חרגתם בתו אחד', two: 'חרגתם בשני תווים', many: 'חרגתם ב-{n} תווים' }, // F-C pending
    tooLong: 'ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.',
  },
  thinking: 'העוזר חושב…',
  slow: 'זה לוקח יותר מהרגיל…',
  stop: 'עצירה',
  stopping: 'עוצרים…',
  stopped: 'עצרנו. {outcome}',
  /** P5-06 / the 409 sentence / P5-07. */
  busy: {
    elsewhere: 'העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.',
    done: 'העוזר סיים. ההודעה שכתבתם נשמרה ואפשר לשלוח אותה.', // F-C pending
    noNew: 'אי אפשר להתחיל שיחה חדשה בזמן שהעוזר עונה. אפשר לנסות שוב בעוד רגע.', // F-C pending
  },
  /** Outcome line, doc 21 §4.5 (M9). P5-10a-d are the nouns. */
  outcome: {
    nothing: 'לא הוכן דבר. לנרשמים לא נשלח דבר.',
    // DEVIATION (reported): doc 21's `אפשר לבטל בכרטיסים.` is left out, there is no undo endpoint yet; saying it would be untrue.
    prepared: 'הוכנו: {kinds}. לנרשמים לא נשלח דבר.',
    testOnly: 'נשלח מייל בדיקה אליכם. לנרשמים לא נשלח דבר.',
    testAdded: 'נשלח מייל בדיקה אליכם.',
    kindSeparator: ' · ',
    draft: { one: 'טיוטה אחת', two: 'שתי טיוטות', many: '{n} טיוטות' }, // F-C pending
    template: { one: 'תבנית אחת', two: 'שתי תבניות', many: '{n} תבניות' }, // F-C pending
    group: { one: 'קבוצה אחת', two: 'שתי קבוצות', many: '{n} קבוצות' }, // F-C pending
    import: { one: 'ייבוא אחד שמחכה לבדיקה', two: 'שני ייבואים שמחכים לבדיקה', many: '{n} ייבואים שמחכים לבדיקה' }, // F-C pending
  },
  err: {
    generic: 'העוזר לא הצליח לענות. {outcome}',
    rejected: 'לא הצלחנו להציג את התשובה. {outcome}',
    continueScreens: 'אפשר להמשיך במסכים הרגילים.',
    retry: 'נסו שוב',
    refused: 'העוזר לא יכול לענות על זה. אפשר לנסח אחרת, או להמשיך במסכים הרגילים.', // F-C pending (P5-12)
    unanswered: 'לא התקבלה תשובה להודעה הזו.', // F-C pending (P5-14)
    hourly: 'שלחתם הרבה הודעות בשעה האחרונה. אפשר לנסות שוב בעוד זמן מה, וכל המסכים הרגילים עובדים.', // F-C pending (P5-15)
    /** Used only when the API sends `retryAfterSeconds`. Not in the P5 table: the time clause is the frontend's. */
    hourlyAfter: 'שלחתם הרבה הודעות בשעה האחרונה. אפשר לנסות שוב בעוד {time}, וכל המסכים הרגילים עובדים.', // F-C pending
    underMinute: 'פחות מדקה', // F-C pending
    minutes: { one: 'דקה אחת', two: 'שתי דקות', many: '{n} דקות' }, // F-C pending
    sendFailed: 'ההודעה לא נשלחה. מה שכתבתם נשמר.', // F-C pending (P5-16)
    sessionExpired: 'הכניסה פגה.',
    signInAgain: 'כניסה מחדש',
  },
  /** Restarted conversation (egress_blocked). P5-03 is identical to the API constant; a test pins it. */
  restarted: {
    line: 'לא הצלחנו להציג את התשובה, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.', // F-C pending (P5-03)
    note: 'העוזר לא יזכור את מה שנכתב עד כאן. מה שהכנתם — קבוצות, תבניות, רשימות — נשאר.', // F-C pending (P5-04)
    divider: 'התחילה שיחה חדשה', // F-C pending (P5-05)
  },
  /** Diverted owner message (PII gate). P5-01 / P5-02a-c. */
  withheld: {
    line: 'ההודעה לא מוצגת כאן, כי היו בה פרטים אישיים.', // F-C pending (P5-01)
    count: { one: 'שורה אחת לא נשמרה.', two: 'שתי שורות לא נשמרו.', many: '{n} שורות לא נשמרו.' }, // F-C pending (P5-02)
  },
  /** doc 21 §4.5 notes. */
  note: {
    down: 'העוזר לא זמין כרגע. זו תקלה זמנית. כל מה שהכנתם נשמר, וכל הפעולות עובדות במסכים הרגילים.',
    goManual: 'מעבר להגדרה ידנית',
    killed: 'העוזר כבוי כרגע. כל מה שהכנתם נשמר.',
    capUpgrade: 'הגעתם למכסת העוזר של התוכנית שלכם להיום. בתוכנית גבוהה יותר המכסה גדולה יותר. המכסה מתחדשת מחר. אפשר להמשיך במסכים הרגילים.',
    capTrial: 'המכסה של תקופת הניסיון הסתיימה להיום. בתוכנית בתשלום המכסה גדולה יותר, והיא מתחדשת מחר. אפשר להמשיך במסכים הרגילים.',
    capTop: 'הגעתם למכסת העוזר להיום. הוא יחזור מחר. אפשר להמשיך במסכים הרגילים.',
    capPlatform: 'העוזר נח כרגע ויחזור מחר. כל מה שהכנתם נשמר, והמסכים הרגילים עובדים.',
    plans: 'לצפייה בתוכניות',
  },
  /** doc 21 §11.1: the never-used panel. */
  empty: {
    text: 'העוזר יכול לעזור בהגדרה, בקבוצות ובכתיבת דיוור. הוא לא רואה את הנרשמים שלכם ולא שולח כלום בלי הלחיצה שלכם.',
    chips: ['לעזור לי להתחיל', 'לנסח דיוור', 'מה אפשר לשאול?'],
  },
  newConversationConfirm: {
    title: 'התחלת שיחה חדשה',
    body: 'השיחה הקודמת תימחק. כל מה שהכנתם — קבוצות, תבניות, נרשמים — נשאר.',
    cancel: 'ביטול',
    confirm: 'התחלה מחדש',
    failed: 'לא הצלחנו למחוק את השיחה. שום דבר לא השתנה.', // F-C pending
  },
  welcomeBack: 'ברוכים השבים. נשארנו בצעד {k}: {title}.',
  /** Settings -> העוזר, doc 21 §4.6. */
  settings: {
    title: 'העוזר',
    on: 'פעיל',
    off: 'כבוי',
    group: 'מצב העוזר',
    whenOff: 'כשהעוזר כבוי: הבועה לא מופיעה, ושום טקסט לא נשלח לשירות החיצוני. כל המסכים הרגילים ממשיכים לעבוד כרגיל.',
    provider: 'העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל, שעשוי לשמור את השיחה עד 30 יום. שיחות נשמרות אצלנו 90 יום ואז נמחקות.', // F-C pending
    clear: 'מחיקת השיחה עכשיו',
    clearConfirm: 'למחוק את השיחה עם העוזר? מה שהכנתם — קבוצות, תבניות, רשימות — נשאר.',
    clearCancel: 'ביטול',
    clearDo: 'מחיקה',
    toastOff: 'העוזר כבוי. אפשר להפעיל אותו שוב כאן.',
    toastOn: 'העוזר פעיל.',
    failed: 'לא הצלחנו לשמור את הבחירה. נסו שוב.', // F-C pending
    cleared: 'השיחה נמחקה.', // F-C pending
  },
  /** Setup-mode switch (doc 23 §15.6). P5-17..P5-21. */
  mode: {
    toAssistant: 'להמשיך עם העוזר', // F-C pending (P5-17)
    isManual: 'אתם מגדירים ידנית.', // F-C pending (P5-18)
    isAssistant: 'אתם מגדירים עם העוזר.', // F-C pending (P5-19)
    saveFailed: 'לא הצלחנו לשמור את הבחירה. אפשר להמשיך, ואפשר לנסות שוב.', // F-C pending (P5-20)
    toast: 'עברתם להגדרה עם העוזר. כל מה שהכנתם נשמר.', // F-C pending (P5-21)
    toManualToast: 'עברתם להגדרה ידנית. כל מה שהכנתם נשמר.',
  },
  /** `/start`, doc 21 §2.2 / §2.4. */
  start: {
    title: 'התחלה עם העוזר',
    brand: 'Swenlly',
    signOut: 'יציאה',
    railLabel: 'צעדי ההגדרה',
    mobileStrip: 'צעד {n} מתוך {total}: {name}',
    mobileStripDone: 'ההגדרה הושלמה',
    mobileStripOpen: 'פתיחת צעדי ההגדרה',
    mobileStripClose: 'סגירה',
    greeting: 'שלום {name}.',
    greetingBare: 'שלום.', // F-C pending (no display name on file)
    lines: [
      'אני העוזר של {brand} — תוכנה, לא אדם, וייתכן שאטעה.',
      'העוזר פועל באמצעות שירות בינה מלאכותית של חברת OpenAI, מחוץ לישראל. מה שתכתבו לי כאן עובר אליו, והוא עשוי לשמור זאת עד 30 יום לצורך מניעת שימוש לרעה. אצלנו השיחה נשמרת 90 יום. פרטי הנמענים שלכם לעולם לא נשלחים.', // F-C pending
      'אפשר לכבות אותו בכל רגע בהגדרות.',
      'נכין יחד ארבעה דברים לפני הדיוור הראשון: נרשמים, קבוצות, תבנית, ומייל בדיקה אליכם.',
    ],
    hands: 'כל מה שמשנה משהו אמיתי — להוסיף אנשים, לשלוח מייל — עושים אתם, בלחיצה על כפתור.',
    hidden: 'את הכתובות של הנרשמים אני לא רואה, והן לא עוברות לשירות החיצוני.',
    cta: 'מתחילים בנרשמים. מה יש לכם?',
    chips: { pending: 'מה זה "ממתין לאישור"?', why: 'למה צריך אישור?', noFile: 'אין לי קובץ' },
    noFile: [
      'אין בעיה. יש שלוש דרכים להתחיל:',
      '• להדביק רשימה (כתובות אחת מתחת לשנייה) — בכרטיס שלמטה.',
      '• להוסיף כתובת אחת בכל פעם.',
      '• לשתף את כתובת ההרשמה שלכם, ואנשים יצטרפו בעצמם.',
    ],
    /** App-generated turn for a checklist row click in AI mode (doc 21 §2.3: no model call). */
    stepTurn: {
      recipients: 'נמשיך עם הנרשמים. אפשר להעלות קובץ, להדביק רשימה או להוסיף כתובת אחת.', // F-C pending
      groups: 'נמשיך עם הקבוצות. אפשר לדלג — כולם ברשימה אחת.', // F-C pending
      template: 'נמשיך עם התבנית. את התבניות כותבים ושומרים במסך התבניות.', // F-C pending
      test_email: 'נמשיך עם מייל הבדיקה. המסך הבא מראה אם יש בדיקה שמחכה לאישור.', // F-C pending
    },
  },
  /** The app-rendered cards (doc 21 §5.2). */
  card: {
    source: 'מהמערכת',
    stale: 'הפריט הזה כבר לא קיים.',
    loading: 'טוען…',
    loadFailed: 'לא הצלחנו לטעון את הכרטיס.', // F-C pending
    retry: 'נסו שוב',
    addTitle: 'הוספת נרשמים',
    tabs: { label: 'דרכי הוספה', file: 'העלאת קובץ', paste: 'הדבקת רשימה', single: 'כתובת אחת' },
    pasteToImportOnly: 'הרשימה הזו נשלחת לייבוא בלבד — לא לעוזר.', // F-C pending (doc 23 §5.2A "new copy")
    uploadSecurity: 'הקבצים נבדקים באבטחה. העוזר לא רואה את תוכנם.',
    singleBody: 'כתובת אחת מתווספת עם אישור הסכמה, באותו חלון שבמסך הנרשמים.', // F-C pending
    singleButton: 'הוספת כתובת אחת',
    reviewTitle: 'בדיקה לפני ייבוא',
    pasteTitle: 'ייבוא מהדבקה',
    reviewOf: 'מתוך {n:שורה אחת|# שורות}:',
    imported: 'ייובאו',
    notImported: 'לא ייובאו',
    expiry: 'הרשימה תימחק בעוד {ttl} אם לא תאשרו.',
    review: 'בדיקה ואישור',
    reviewPaste: 'בדיקה והמשך',
    deleteFile: 'מחיקת הקובץ',
    deletePaste: 'מחיקה',
    deleteFailed: 'המחיקה לא הצליחה. שום דבר לא השתנה.', // F-C pending
    doneTitle: 'הייבוא בוצע',
    toSubscribers: 'מעבר לנרשמים',
    groupTitle: 'קבוצה',
    groupsTitle: 'קבוצות',
    groupsBody: 'את הקבוצות רואים ומנהלים במסך הקבוצות.', // F-C pending
    groupsOpen: 'מעבר לקבוצות',
    open: 'פתיחה',
    rename: 'שינוי שם',
    counts: '{m:נרשם אחד|# נרשמים} · {a:פעיל אחד|# פעילים} · {p:ממתין אחד|# ממתינים}',
    joinLabel: 'איך אנשים יצטרפו:',
    joinValue: 'לפי עמודה בקובץ (נקבע בייבוא)',
    assistantChip: 'נוצרה בעזרת העוזר',
    unsaved: 'הקבוצה הוצעה על ידי העוזר. עד שתשמרו אותה אי אפשר לשלוח אליה דיוור.',
    handoffSend: { title: 'הדיוור מוכן לבדיקה שלכם', body: 'את השליחה עצמה עושים אתם, במסך שמראה בדיוק מה יישלח ולמי.', button: 'מעבר למסך השליחה' },
    handoffSettings: { title: 'זה נקבע בהגדרות', body: 'את ההגדרה הזו משנים אתם, במסך ההגדרות.', button: 'מעבר להגדרות' }, // F-C pending (body)
    handoffSubscribers: { title: 'הנרשמים מוצגים בטבלה, לא כאן', body: 'אנשים לא מוצגים בשיחה. את הרשימה, וגם מחיקה, עושים אתם במסך הנרשמים.', button: 'מעבר לנרשמים' }, // F-C pending
    manualSetup: { title: 'אפשר להמשיך ידנית', body: 'כל הצעדים זמינים גם במסכים הרגילים. מה שהכנתם נשמר.', button: 'הגדרה ידנית' }, // F-C pending
    doneByAssistant: 'בוצע על ידי העוזר',
    prepared: 'הכנתי: {kinds}',
    noUndo: 'אפשר לשנות או למחוק במסך של כל פריט.', // F-C pending
    effectDraft: 'טיוטה', effectTemplate: 'תבנית', effectGroup: 'קבוצה', effectImport: 'ייבוא שמחכה לבדיקה', effectTest: 'מייל בדיקה אליכם', // F-C pending
    openAria: 'פתיחה: {what}', // F-C pending
  },
} as const;

export type PluralSet = { one: string; two: string; many: string };

/** The lines the server writes itself, shown in the screen's language. */
export const fixedLines: Record<keyof typeof serverLines, string> = serverLines;
