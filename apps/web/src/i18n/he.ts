/**
 * apps/web/src/i18n/he.ts — the Hebrew of the main screens. Every Hebrew file has an English twin of the same shape
 * (`en*.ts`), joined in `index.ts` (design 27 §2). Hebrew is the default and the source.
 *
 * It is also a **copy deck**: a designer must be able to read the status
 * vocabulary, the empty states and the feed sentences NEXT TO EACH OTHER and see that they use
 * the same words. Copy scattered across thirty components drifts, and in this product a drifting
 * word is a legal problem: `ממתין לאישור` and `הוסר לבקשתו` are a closed vocabulary (§2.2) that
 * "the frontend must not invent variants" of.
 *
 * THE INTERPOLATION RULE, which is a bidi rule and not a convenience (§6.4 r4):
 *
 *   > **Never** build a sentence by concatenating a translated fragment with an LTR value at the
 *   > string level. Use a placeholder template and let the renderer isolate the value.
 *
 * So a sentence containing an address is a template with a `{slot}`, and `interpolate()` returns
 * an ARRAY of parts. The renderer drops the caller's already-isolated `<Machine>` element into
 * the slot. Producing a plain string with the address glued in would put an unisolated LTR run
 * inside RTL text, and the owner would copy a broken address out of the UI.
 */
import { approval } from './heFirstHour.ts';


export { interpolate, type Slots } from './interpolate.ts';

// ---------------------------------------------------------------------------------------------
// Navigation & shell (§1.1)
// ---------------------------------------------------------------------------------------------

export const language = { legend: 'שפה' } as const;

export const nav = {
  home: 'בית',
  subscribers: 'נרשמים',
  broadcasts: 'דיוורים',
  files: 'קבצים',
  inbound: 'יומן נכנס',
  /** The phone's bottom bar, where the full name would take two lines. */
  inboundShort: 'יומן נכנס',
  settings: 'הגדרות',
} as const;

export const shell = {
  brand: 'Swenlly',
  yourAddress: 'הכתובת שלכם לקבלת הרשמות:',
  copy: 'העתקה',
  copied: 'הכתובת הועתקה',
  blockCopied: 'הקטע הועתק',
  linkCopied: 'הקישור הועתק',
  signOut: 'יציאה',
  themeLight: 'תצוגה בהירה',
  themeDark: 'תצוגה כהה',
  themeSystem: 'לפי הגדרות המכשיר',
  offline: 'אין חיבור לאינטרנט. השינויים יישמרו כשהחיבור יחזור.',
  loading: 'טוען…',
  skipToContent: 'דילוג לתוכן',
} as const;

/** L7 — the heartbeat (visual §4.14). Three states, three sentences, never colour alone. */
export const heartbeat = {
  listening: 'המערכת מאזינה',
} as const;

// ---------------------------------------------------------------------------------------------
// The consent vocabulary (§2.2) — CLOSED. The frontend must not invent variants.
// ---------------------------------------------------------------------------------------------

export type StatusKey = 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED' | 'QUARANTINED';

export const status: Record<StatusKey, { word: string; meaning: string }> = {
  ACTIVE: { word: 'פעיל', meaning: 'אישר הצטרפות ומקבל דיוורים.' },
  PENDING: {
    word: 'ממתין לאישור',
    meaning: 'ביקש להצטרף ועדיין לא אישר. לא יקבל דיוורים.',
  },
  UNSUBSCRIBED: { word: 'הוסר לבקשתו', meaning: 'ביקש להסיר את עצמו. לא יקבל דיוורים.' },
  BOUNCED: {
    word: 'לא ניתן להשיג',
    meaning: 'הדואר חזר. הוסר אוטומטית כדי לא לפגוע במסירה.',
  },
  QUARANTINED: {
    word: 'נחסם',
    meaning: 'לא הצלחנו לאמת שההודעה נשלחה באמת מהכתובת שהוצגה. לא בוצעה שום פעולה.',
  },
};

export const consentMode = {
  double: 'אישור כפול',
  single: 'אישור יחיד',
  chip: 'מצב הרשמה: {mode}',
  recommended: '(מומלץ)',
} as const;

// ---------------------------------------------------------------------------------------------
// Home (§2.1)
// ---------------------------------------------------------------------------------------------

export const home = {
  title: 'בית',

  checklistTitle: 'התחלה — שלושה צעדים',
  checklistProgress: '({done} מתוך {total} הושלמו)',
  step1: 'הכתובת שלכם מוכנה',
  step1Body: 'כל מי שישלח מייל לכתובת הזו יקבל בקשת אישור, ורק אחרי שיאשר — יצטרף לרשימה.',
  step2: 'בדקו בעצמכם שזה עובד',
  step2Body: 'שלחו עכשיו מייל ריק מהטלפון שלכם לכתובת הזו.',
  step3: 'שלחו את הדיוור הראשון',
  step3Action: 'כתיבת דיוור',
  checklistDone: 'הכול מוכן. המערכת פועלת.',

  tiles: {
    active: { label: 'נרשמים פעילים', meaning: 'מקבלים את הדיוורים שלכם' },
    // This sub-line is doing legal work: it states AC-S4 as a promise in the UI (§2.1C).
    pending: {
      label: 'עוד לא אישרו',
      meaning: 'עוד לא השיבו "כן". לא יקבלו דיוור.',
    },
    broadcasts: { label: 'דיוורים שנשלחו', meaning: 'ב-30 הימים האחרונים' },
    files: { label: 'קבצים שנשלחו', meaning: 'לפי בקשה במייל, ב-30 הימים האחרונים' },
  },

  feedTitle: 'מה קרה',
  feedFilters: {
    all: 'הכול', subscribe: 'הרשמות', broadcast: 'דיוורים', file: 'קבצים', blocked: 'חסימות',
  },
  showSentMail: 'הצגת המייל שנשלח',
  hideSentMail: 'סגירה',
  showFull: 'הצגה מלאה',
  /** Points from the line above to what happened next, in the reading direction. */
  then: '←',
  loadMore: 'הצגת עוד',

  railAddresses: 'הכתובות שלי',
  railAddressSubscribe: 'הרשמות',
  railAddressBare: 'כללי',
  railBlock: 'קטע להדבקה',
  railBlockHelp: 'אפשר להדביק אותו בוואטסאפ, בעלון, או בחתימה של מישהו אחר.',
  copyBlock: 'העתקת הקטע',
} as const;

/** §2.1B — the action strip. One sentence, one action, only when true. */
export const actionStrip = {
  quarantine: {
    text: 'נחסמו {n} הודעות שנראו מזויפות. לא בוצעה שום פעולה בעקבותיהן.',
    textOne: 'נחסמה הודעה אחת שנראתה מזויפת. לא בוצעה שום פעולה בעקבותיה.',
    action: 'הצגה ביומן הנכנס',
  },
  approvals: {
    text: '{n} בקשות לקבלת קובץ ממתינות לאישור שלכם.',
    textOne: 'בקשה אחת לקבלת קובץ ממתינה לאישור שלכם.',
    action: 'מעבר לאישורים',
  },
  bounces: {
    text: '{n} כתובות הפסיקו לקבל דואר והוסרו אוטומטית מהרשימה.',
    textOne: 'כתובת אחת הפסיקה לקבל דואר והוסרה אוטומטית מהרשימה.',
    action: 'הצגת הכתובות',
  },
  broadcast_failed: {
    text: 'בדיוור "{subject}" {n} הודעות לא נמסרו.',
    textOne: 'בדיוור "{subject}" הודעה אחת לא נמסרה.',
    action: 'הצגת הדוח',
  },
  rate_limited: {
    text: '{n} כתובות שלחו יותר מדי בקשות ונחסמו זמנית.',
    textOne: 'כתובת אחת שלחה יותר מדי בקשות ונחסמה זמנית.',
    action: 'הצגה ביומן הנכנס',
  },
} as const;

// ---------------------------------------------------------------------------------------------
// The activity feed (§2.1D) — one sentence per typed event, and only these.
//
// The server sends a TYPE; this table turns it into Hebrew. That is the whole reason the API
// carries no prose: the feed, the subscriber timeline and the self-test narration share these
// sentence forms, and three renderers would produce three slightly different sentences.
// ---------------------------------------------------------------------------------------------

export const feed: Record<string, string> = {
  'subscribe.requested': '{who} ביקש להצטרף. שלחנו בקשת אישור.',
  'subscribe.already_active': '{who} ביקש להצטרף, וכבר נמצא ברשימה. הודענו לו על כך.',
  'subscribe.confirmed': '{who} אישר והצטרף לרשימה. שלחנו מייל ברוכים הבאים.',
  'subscribe.expired': 'בקשת ההצטרפות של {who} פגה אחרי {days:יום אחד|# ימים} ללא אישור. לא נוסף לרשימה.',
  'subscribe.clarification_sent': 'לא הצלחנו לקרוא את התשובה של {who}. ביקשנו ממנו להשיב "כן" בלבד.',
  unsubscribe: '{who} ביקש להסיר את עצמו. הסרנו מיד ושלחנו אישור.',
  'inbound.quarantined': 'הודעה מ{who} נחסמה: לא הצלחנו לאמת שהיא נשלחה באמת מהכתובת הזו. לא בוצעה שום פעולה.',
  'inbound.rate_limited': 'הודעות מ{who} נחסמו זמנית: יותר מדי בקשות בזמן קצר.',
  'broadcast.sent': 'הדיוור "{subject}" נשלח {n:לנרשם אחד|ל-# נרשמים}.',
  'broadcast.settled': 'הדיוור "{subject}": {delivered} נמסרו, {bounced} חזרו, {complained} סומנו כספאם.',
  'broadcast.cancelled': 'שליחת הדיוור "{subject}" בוטלה. לא יצאה אף הודעה.',
  'broadcast.failed': 'הדיוור "{subject}" נכשל. {n:הודעה אחת לא יצאה|# הודעות לא יצאו}.',
  'file.attached': '{who} ביקש את "{fileName}". שלחנו אליו כקובץ מצורף.',
  'file.shared': '{who} ביקש את "{fileName}". שיתפנו איתו בגוגל דרייב.',
  // Drive connection tier, UX §4.3: the SAME event, when the private-share lane fell back to
  // Swenlly's Drive because the tenant's own connection was dead/paused at that moment — a
  // distinct feed `type` (not a `detail` branch) because `feedSentence()` maps one type to one
  // sentence, never a type plus a condition (`components/narration.tsx`'s own docstring).
  'file.shared_fallback':
    '{who} ביקש את "{fileName}". שיתפנו איתו בגוגל דרייב — מהדרייב של Swenlly, כי החיבור שלכם '
    + 'היה מושהה באותו הרגע.',
  'file.confirm_sent': 'כתובת שאיננו מכירים ביקשה את "{fileName}". שלחנו בקשת אישור לפני שליחה.',
  'file.quarantined': 'בקשה לקובץ נחסמה: לא הצלחנו לאמת שהמייל נשלח באמת מהכתובת שהוצגה.',
  'file.rate_limited': 'בקשה לקובץ נחסמה: יותר מדי בקשות מאותה כתובת בשעה האחרונה.',
  // PRD §8's auto-duplication: naming it in plain Hebrew turns a scary event into evidence of
  // competence. Left unexplained it is exactly the invisible machinery that erodes trust.
  'file.copy_rotated': '"{fileName}" הגיע למכסת השיתופים של גוגל. יצרנו עותק חדש אוטומטית — הנמענים לא הרגישו בכלום.',
  'subscriber.edited': 'עדכנתם את הפרטים בכרטיס.',
  'file.approved': 'אישרתם את הבקשה של {who} לקבל את "{fileName}".',
  'file.rejected': 'דחיתם את הבקשה של {who} לקבל את "{fileName}".',
};

/**
 * The words of a filter-check finding, by rule. Hebrew uses the server's own sentence (null); the English file writes its own.
 */
export const lintWords = (_finding: { rule: string; detail?: Record<string, unknown> }): { what: string; why: string; fix: string } | null => null;

export const feedUnknownSender = 'כתובת לא ידועה';

/** What we sent, as the disclosure's own label. */
export const templates: Record<string, string> = {
  subscribe_confirmation: 'בקשת אישור הצטרפות',
  welcome: 'מייל ברוכים הבאים',
  unsubscribe_ack: 'אישור הסרה',
  confirm_clarification: 'בקשה להשיב "כן" בלבד',
};

// ---------------------------------------------------------------------------------------------
// Subscribers (§2.2, §2.3)
// ---------------------------------------------------------------------------------------------

export const subscribers = {
  title: 'נרשמים',
  tabs: {
    ACTIVE: 'פעילים', PENDING: 'עוד לא אישרו', UNSUBSCRIBED: 'הוסרו',
    BOUNCED: 'לא ניתן להשיג', ALL: 'הכול',
  },
  searchLabel: 'חיפוש לפי כתובת',
  searchPlaceholder: 'הדביקו כאן כתובת',
  clearSearch: 'ניקוי החיפוש',
  columns: {
    email: 'כתובת', name: 'שם', status: 'מצב', source: 'איך הצטרף',
    activatedAt: 'מתי אושר', lastMessage: 'הודעה אחרונה',
  },
  source: {
    inbound_email: 'שלח מייל להרשמה',
    dashboard: 'הוסף ידנית',
    import: 'יובא',
    web_form: 'נרשם בטופס',
    self_test: 'מייל בדיקה שלכם',
  } as Record<string, string>,
  lastMessage: { delivered: 'נמסרה', bounced: 'חזרה', complained: 'סומנה כספאם',
    sent: 'נשלחה', queued: 'בדרך', failed: 'לא יצאה', skipped: 'לא נשלחה' } as Record<string, string>,
  // AC-S5's TTL as a visible promise rather than silent data loss.
  ttl: { one: 'יימחק מחר אם לא יאשר', two: 'יימחק בעוד יומיים אם לא יאשר',
    many: 'יימחק בעוד {n} ימים אם לא יאשר' },
  ttlToday: 'יימחק היום אם לא יאשר',
  markUnsubscribed: 'סמן כמוסר',
  markUnsubscribedFull: 'סמן כמוסר — ביקש/ה להסיר',
  viewDetails: 'הצגת פרטים',
  confirmUnsubscribeTitle: 'להסיר מהרשימה?',
  confirmUnsubscribeBody: 'להסיר את {who} מהרשימה? הוא לא יקבל עוד דיוורים. נשלח אליו אישור הסרה.',
  confirmUnsubscribeAction: 'הסרה מהרשימה',
  cancel: 'ביטול',
  unsubscribed: 'הנרשם הוסר מהרשימה ונשלח אליו אישור.',
  alreadyUnsubscribed: 'הנרשם כבר היה מוסר. לא נשלחה הודעה נוספת.',
  exportCsv: 'ייצוא CSV',
} as const;

export const subscriberDetail = {
  joined: 'הצטרף ב-{joined}',
  confirmed: 'אישר ב-{confirmed}',
  certificateTitle: 'תעודת הסכמה',
  fields: {
    senderAddress: 'כתובת השולח',
    modeAtJoin: 'מצב ההרשמה בעת ההצטרפות',
    request: 'הבקשה',
    requestReceived: 'התקבלה',
    requestFrom: 'נשלחה מהכתובת',
    identityCheck: 'אימות זהות השולח',
    requestText: 'נוסח הבקשה כפי שהתקבל:',
    confirmation: 'האישור',
    confirmationReceived: 'התקבל',
    confirmationFrom: 'נשלח מהכתובת',
    confirmationText: 'נוסח האישור כפי שהתקבל:',
    internalId: 'מזהה פנימי',
    retainUntil: 'נשמר עד',
  },
  verified: 'עבר',
  notVerified: 'לא עבר',
  // The ENTIRE user-facing surface of DMARC. The word appears nowhere else in the product.
  identityTooltip: 'בדקנו מול הדומיין ששלח את המייל שהמייל אכן נשלח משם ולא זויף.',
  print: 'הדפסה / שמירה כ-PDF',
  producedAt: 'הופק מ-Swenlly בתאריך {when}',
  // §5.2: when proof is missing, the UI's ONLY suggestion is removal — never "send anyway".
  incomplete: 'לא נמצאה תעודת הסכמה מלאה לנרשם הזה.',
  incompleteAction: 'הסרה מהרשימה',
  historyTitle: 'היסטוריה',
  historyEmpty: 'עוד לא קרה כלום עם הנרשם הזה.',
  singleOptInNote: 'ההרשמה בוצעה במצב אישור יחיד, ולכן אין תשובת אישור נפרדת.',

  // RT3-02 (fix round 6A) / Round 11 RT3-03: an operator-released record. NEVER the verified
  // badge, anywhere on the certificate — even on a leg whose own dmarc happens to read `pass`,
  // because `trustBasis` is a per-RECORD fact (migration 0161's own comment): once any half of
  // this record was admitted by an override, the certificate never again looks byte-identical to
  // an ordinary verified consent — that is exactly the laundering RT3-02 found and closed.
  releaseNoticeTitle: 'הרשומה הזו שוחררה ידנית מחסימה',
  releaseNotice:
    'הרשומה הזו לא אושרה באימות שולח (DMARC) רגיל. היא אושרה בעקבות שחרור ידני מחסימה — '
    + 'פעולה מתועדת, ולא אימות זהות.',
  releasedByLabel: 'שוחרר על ידי',
  releasedAtLabel: 'שוחרר בתאריך',
  releasedByYou: 'אתם',
  releasedByOther: 'מפעיל אחר',
  // The badge that replaces `verified`/`notVerified` on a released record — never green, never
  // the word "עבר" on its own.
  notVerifiedReleased: 'לא אומת — שוחרר ידנית',
  // The REAL dmarc verdict, shown honestly alongside the badge (docs/32-api.md §8: "the real
  // DMARC verdict (fail/absent)"), in the product's own closed vocabulary — never the raw code.
  actualVerdictLabel: 'תוצאת אימות השולח בפועל',
  dmarcResultWords: {
    fail: 'נכשל', absent: 'לא נמצאה חתימה', pass: 'עבר (על אף זאת, הרשומה שוחררה ידנית)',
    unparseable: 'לא ניתן לפענוח', injection_suspected: 'חשד להזרקה',
  } as Record<string, string>,
} as const;

// ---------------------------------------------------------------------------------------------
// Broadcasts (§2.4, §2.5)
// ---------------------------------------------------------------------------------------------

export const broadcasts = {
  title: 'דיוורים',
  /** Doc 21 card/label wording, same words as the template and group chips. FT2-AC-1 / QA 88 D-4. */
  assistantChip: 'טיוטה מהעוזר', // F-C pending
  newBroadcast: 'דיוור חדש',
  writeFirst: 'כתיבת הדיוור הראשון',
  columns: {
    subject: 'נושא', sentAt: 'נשלח ב-', recipients: 'נמענים',
    delivered: 'נמסרו', bounced: 'חזרו', complained: 'תלונות', status: 'סטטוס',
  },
  statuses: {
    draft: 'טיוטה', scheduled: 'מתוזמן', sending: 'בשליחה', paused: 'מושהה',
    sent: 'נשלח', cancelled: 'בוטל', failed: 'נכשל', leaving: 'יוצא עכשיו',
  } as Record<string, string>,
  sendingProgress: 'נשלחו {sent} מתוך {total}.',
  sendingEta: 'השליחה נמשכת ותסתיים בערך ב-{when}.',
  // F6: on the free tier a 1,000-person broadcast is a four-day operation, and we do not know
  // the schedule until the send scheduler exists. Saying so beats inventing an ETA.
  sendingNoEta: 'השליחה ממשיכה ברקע. נעדכן כאן כשתסתיים.',

  reportNotYet: 'הדיוור עוד לא נשלח.',
  outcomes: {
    delivered: { label: 'נמסרו', meaning: 'שרת הדואר של הנמען קיבל את ההודעה.' },
    bounced: { label: 'חזרו', meaning: 'הכתובת לא קיימת או התיבה מלאה. הוסרו אוטומטית מהרשימה.' },
    complained: { label: 'סומנו כספאם', meaning: 'הנמען סימן את ההודעה כספאם. הסרנו אותו כדי לשמור על המסירה של כולם.' },
    queued: { label: 'ממתינות', meaning: 'עדיין בדרך.' },
  },
  // Naming the absence is a trust move; a silent gap reads as a missing feature (§2.5).
  reasonColumn: 'הסיבה',
  noOpens: 'אין כאן "נפתחו" ו"הוקלקו". תוכנות הסינון חוסמות את המדידה הזו, ולכן היא הייתה משקרת לכם.',
  whatTheyGot: 'מה הנמענים קיבלו',
  whoDidntGet: 'מי לא קיבל',
  suppressionNote: 'כתובות שחזרו הוסרו אוטומטית מהרשימה כדי שהדיוורים הבאים ימשיכו להגיע לשאר.',
  sendVerification: 'אימות שליחה',
  unsubscribesHere: 'הסרות בעקבות הדיוור הזה',
  cancelWindow: 'הדיוור יישלח בעוד {n:שנייה אחת|# שניות}.',
  cancelSend: 'ביטול שליחה',
  cancelledToast: 'השליחה בוטלה. שום הודעה לא נשלחה.',
  cancelFailed: 'לא הצלחנו לבטל את השליחה.',
} as const;

/** §2.4 — the composer, and the lint that gates it (AC-B4). */
export const composer = {
  title: 'כתיבת דיוור',
  recipients: 'נמענים',
  recipientsCount: '{n:נרשם פעיל אחד|# נרשמים פעילים}',
  // AC-S4 rendered as UI. There is no recipient picker, by construction (AC-B1).
  recipientsExcluded: '{n:ממתין אחד לאישור לא ייכלל|# ממתינים לאישור לא ייכללו}.',
  subject: 'נושא ההודעה',
  advertisingPrefix: 'פרסומת',
  advertisingHelp: 'החוק מחייב לסמן הודעות פרסומיות. הסימון יופיע בתחילת הנושא.',
  body: 'תוכן',
  addFile: '+ הוספת קובץ',
  addLink: '+ הוספת קישור',
  footerPreview: 'החתימה והוראת ההסרה',
  editSignature: 'עריכת החתימה בהגדרות',
  previewFiltered: 'כפי שזה ייראה למי שיש לו אינטרנט מסונן',
  previewEmailOnly: 'כפי שזה ייראה למי שיש לו מייל בלבד',
  previewPlain: 'טקסט בלבד',
  previewCaption: 'כך זה ייראה בתוכנת הדואר של הנמען. התמונות מוסרות והקישורים אינם מעוצבים.',
  previewEmptyTitle: 'התצוגה המקדימה תופיע כאן',
  previewEmptyBody: 'התחילו לכתוב נושא או תוכן, וכך זה ייראה בתיבת הדואר של הנמען.',
  lintTitle: 'בדיקת התאמה לסינון',
  lintClean: 'בדיקת התאמה לסינון עברה',
  lintShow: 'הצגה',
  samplesGo: 'מעבר למילים לדוגמה בעורך',
  lintHide: 'סגירה',
  lintBlocking: { one: 'חסימה אחת', two: 'שתי חסימות', many: '{n} חסימות' },
  lintWarnings: { one: 'אזהרה אחת', two: 'שתי אזהרות', many: '{n} אזהרות' },
  lintAck: 'אני מודע/ת לאזהרות ורוצה לשלוח בכל זאת.',
  lintShowInMessage: 'הצגה בהודעה',
  severity: { block: 'חסימה', warn: 'אזהרה', info: 'לידיעה' },
  send: 'שליחה',
  sendDisabledReason: 'לא ניתן לשלוח כל עוד יש חסימה.',
  emptyDisabledReason: 'התחילו לכתוב נושא או תוכן.',
  lintNotRunYet: 'טרם בוצעה בדיקת סינון.',
  /** The instant subset of the server's rules, shown before the first server check answers. */
  localLint: {
    subject: { what: 'הנושא ארוך מדי או חסר.', why: 'בטלפון רואים רק את ההתחלה.', fix: 'קצרו ל-6–8 מילים.' },
    label: { what: 'חסר הסימון "פרסומת" בנושא.', why: 'החוק מחייב לסמן הודעה פרסומית, ובלי הסימון אסור לשלוח.', fix: 'השאירו את הסימון בתחילת הנושא.' },
    identity: { what: 'חסרים פרטי הזיהוי בתחתית ההודעה.', why: 'אסור לשלוח דיוור פרסומי בלי לזהות את השולח ובלי דרך להסיר.', fix: 'השלימו את "פרטי הזיהוי" בהגדרות, במקטע "פרטי העסק".' },
    hiddenLink: { what: 'הקישור מוסתר מאחורי מילים.', why: 'אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע.', fix: 'הדביקו את הכתובת המלאה כטקסט גלוי.' },
    externalLink: { what: 'יש קישור לאתר חיצוני.', why: 'אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח.', fix: 'אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.' },
    emptyName: (token: string) => ({ what: `השדה ${token} נשאר ריק אצל נמען שאין לנו את שמו.`, why: 'הפנייה אליו תיראה חסרה.', fix: 'הוסיפו מילה חלופית אחרי קו מפריד, למשל {שם|לקוחות יקרים}.' }),
    groupGone: { what: 'יש חלק בהודעה שמיועד לקבוצה שכבר אינה קיימת.', why: 'אי אפשר לדעת מי אמור לראות אותו.', fix: 'בחרו לו קבוצה אחרת, או הציגו אותו לכולם.' },
    onlyConditional: { what: 'כל חלקי ההודעה מיועדים לקבוצות מסוימות.', why: 'נמען שאינו בהן יקבל הודעה ריקה.', fix: 'השאירו לפחות חלק אחד שמוצג לכולם.' },
  },
  confirmTitle: 'לשלוח את "{subject}"?',
  confirmFields: {
    recipients: 'נמענים', excluded: 'לא ייכללו', sentAs: 'נשלח בשם',
    repliesTo: 'תשובות יגיעו אל', removal: 'הסרה', lint: 'בדיקת סינון',
  },
  confirmRemoval: 'בתחתית כל הודעה יש כתובת להסרה, ומי שכותב אליה מוסר מיד. מי שמשיב לכם "הסר", הסירו אותו ידנית במסך הנרשמים',
  confirmLintPassed: '✔ עברה',
  confirmLintWarned: '✔ עברה עם אזהרות מאושרות',
  cancel: 'ביטול',
  // Draft autosave (PATCH), running quietly under the composer.
  draftSaving: 'שומר…',
  draftSaved: 'הטיוטה נשמרה',
  draftSaveFailed: 'לא הצלחנו לשמור את הטיוטה. השינויים האחרונים לא נשמרו.',
  // The explicit "run lint now" action, on top of the automatic check after every autosave.
  runLint: 'בדיקת סינון עכשיו',
  lintChecking: 'בודקים…',
  // Insert-file (§2.4 item 4).
  insertFileTitle: 'הוספת קובץ לדיוור',
  insertFilePick: 'הוספה',
  insertFileClose: 'סגירה',
  scheduled: 'הדיוור תוזמן.',
  leaving: 'הדיוור יוצא לדרך. בדקה הקרובה אפשר עוד לעצור אותו.',
  scheduleFailed: 'לא הצלחנו לתזמן את הדיוור. נסו שוב.',
  // AC-B4/AC-B6 refusals: `schedule` returns these as a plain value, not an HTTP error, so the
  // composer can name exactly what stopped the send (never a generic "something went wrong").
  scheduleRefusal: {
    lint_blocking: 'לא ניתן לשלוח — יש חסימה בבדיקת הסינון. תקנו אותה ונסו שוב.',
    warnings_not_acknowledged: 'יש לאשר את האזהרות למטה לפני השליחה.',
    labelling_incomplete:
      'חסרים פרטי הזיהוי הנדרשים על פי חוק (סימון פרסומת, זהות השולח או הוראת הסרה). '
      + 'השלימו אותם בהגדרות ונסו שוב.',
    // Subscription billing (§5.2–§5.4). Plain words, no vendor names; never "מנוי" for the plan —
    // "מנויים" already means list subscribers on this dashboard (§7.2).
    billing_inactive: 'השליחה מושהית עד להסדרת התשלום על המסלול. לאחר התשלום אפשר לשלוח מיד.',
    trial_review_pending: approval.broadcast,
    subscriber_limit_exceeded: 'מספר המנויים ברשימה עבר את מגבלת המסלול. שדרגו מסלול כדי להמשיך לשלוח.',
    send_quota_exceeded: 'לדיוור הזה אין מספיק שליחות שנותרו החודש במסלול. שדרגו מסלול או המתינו לחידוש החודשי.',
  } as Record<string, string>,
} as const;

// ---------------------------------------------------------------------------------------------
// Files (§2.6, §2.7) — audience labels, never vendor names (§3.1 r4)
// ---------------------------------------------------------------------------------------------

export const files = {
  title: 'קבצים',
  upload: 'העלאת קובץ',
  columns: {
    name: 'שם הקובץ', size: 'גודל', uploadedAt: 'הועלה ב-', recipients: 'נשלח ל-',
    // Drive connection tier, UX §4.1 — a column gated on `driveEverConnected` (see Files.tsx).
    driveSource: 'מקור',
  },
  recipientsCount: { one: 'אדם אחד', two: 'שני אנשים', many: '{n} אנשים' },
  blockTitle: 'הקטע להוספה לדיוור',
  blockCaption: 'זה בדיוק מה שהנמענים יראו — גם אם תוכנת הסינון תסיר הכול חוץ מהטקסט.',
  addToBroadcast: 'הוספה לדיוור חדש',
  copyBlock: 'העתקת הקטע',
  copyLink: 'העתקת הקישור',
  copyRequestAddress: 'העתקת כתובת הבקשה',
  fileLabel: 'הקובץ:',
  audienceFiltered: '▪ למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק):',
  audienceEmailOnly: '▪ למי שיש מייל בלבד:',
  replyInstruction: 'שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:',

  howItArrives: 'איך הקובץ יגיע לנמענים',
  howFiltered: 'לוחץ על הקישור ורואה את הקובץ. בלי שום מייל נוסף.',
  howEmailOnly:
    'שולח מייל ריק לכתובת הבקשה שמופיעה בהודעה, ותוך רגע מקבל את הקובץ במייל — כקובץ מצורף, או כשיתוף פרטי בגוגל דרייב '
    + 'אם הוא גדול. אין צורך בחשבון גוגל.',
  howBoth: 'בכל מקרה, הקובץ נשלח רק לכתובת שממנה הגיעה הבקשה.',

  // §2.6: partial success is stated as partial, never as failure and never as success.
  readyReady: 'הקובץ מוכן. יש לו שתי דרכי קבלה.',
  readyEmailOnly:
    'הקובץ נשמר, אבל הקישור לנמענים עם אינטרנט מסונן עדיין לא מוכן. אנחנו מנסים שוב אוטומטית. '
    + 'הבקשה במייל כבר עובדת.',
  readyLinkOnly: 'הקישור מוכן, אבל כתובת הבקשה במייל עדיין לא. אנחנו מטפלים.',
  readyNone: 'הקובץ נשמר. שתי דרכי הקבלה עדיין בהכנה.',

  auditTitle: 'מי קיבל את הקובץ',
  auditHeadline: 'הקובץ "{fileName}" נשלח {recipients:לכתובת אחת|ל-# כתובות}. {denied:בקשה אחת נדחתה|# בקשות נדחו}.',
  auditColumns: {
    at: 'מתי', requester: 'מי ביקש', identity: 'אימות זהות', decision: 'מה עשינו', note: 'הערה',
  },
  decisions: {
    sent_attachment: 'נשלח כקובץ מצורף',
    shared_drive: 'שותף בגוגל דרייב',
    confirm_sent: 'נשלחה בקשת אישור — ממתין',
    approved_and_sent: 'אושר ונשלח',
    denied_identity: 'נדחה — לא אומתה זהות השולח',
    denied_rate: 'נדחה — יותר מדי בקשות מהכתובת הזו',
    denied_expired: 'נדחה — הבקשה אינה בתוקף',
    revoked: 'הגישה בוטלה',
  } as Record<string, string>,
  driveShareHover: 'שותף רק עם הכתובת הזו.',
  copyNote: 'עותק {n}',
  auditFilters: { all: 'הכול', sent: 'נשלחו', pending: 'ממתינים לאישור', denied: 'נדחו' },
  revokeAccess: 'ביטול גישה',
  // Region 4 (per-file settings, incl. revoking a live Drive share) is out of this phase's scope.
  revokeNotBuilt: 'ביטול גישה לשיתוף בדרייב עדיין לא זמין מהמסך הזה.',
  // AC-F3's security property, stated as a benefit — which is what turns a defensive control
  // into a selling point (§2.7).
  auditExplainer:
    'כל קובץ נשלח תמיד ורק לכתובת שממנה הגיעה הבקשה. גם אם מישהו ינסה להתחזות למישהו אחר — '
    + 'הקובץ יישלח לכתובת שביקשה, לא לכתובת שהוצגה.',
  globalLogTitle: 'יומן קבצים',

  // Upload (§2.6, §4.18) — the three-step narration, reported honestly rather than staged.
  uploadDropHint: 'גררו קובץ לכאן',
  uploadOr: 'או',
  uploadPick: 'בחירת קובץ מהמחשב',
  uploadStep1: 'מעלים את הקובץ…',
  uploadStep2: 'מכינים קישור לנמענים עם אינטרנט מסונן…',
  uploadStep3: 'מכינים כתובת לבקשה במייל…',
  uploadDone: 'הקובץ מוכן.',
  uploadAnother: 'העלאת קובץ נוסף',
  viewFile: 'לצפייה בקובץ',
  uploadFailed: 'לא הצלחנו להעלות את הקובץ. נסו שוב.',
  // `steps.publicLink === 'skipped_disabled'`: the lane is switched off for this tenant, not a
  // transient error — so no promise of an automatic retry (contrast `readyEmailOnly` below).
  publicLinkOff:
    'הקישור לנמענים עם אינטרנט מסונן כבוי כרגע להגדרה הזו. הבקשה במייל כבר עובדת ותמשיך לעבוד.',
} as const;

// ---------------------------------------------------------------------------------------------
// Customer-connected Google Drive (docs/design/18-drive-connection-ux.md) — every sentence below
// is transcribed VERBATIM from the UX doc, which itself flags the consent-screen quote (§2 note 1)
// as an unverified approximation pending a live-credential capture — see that doc's §8 concern 1.
// ---------------------------------------------------------------------------------------------

export const drive = {
  sectionTitle: 'חיבור Google Drive',
  statusConnected: 'מחובר',
  statusReconnectNeeded: 'החיבור הופסק',

  // §2 — before connecting
  notConnectedIntro:
    'כרגע כל הקבצים שלכם נשלחים מהדרייב של Swenlly. אפשר לחבר את חשבון ה-Google Drive האישי '
    + 'שלכם, וכל קובץ שתעלו מרגע החיבור יישותף ישירות מהחשבון שלכם.',
  notConnectedBenefitsTitle: 'מה זה נותן לכם:',
  notConnectedBenefit1: 'הקבצים נשארים בבעלותכם, בדרייב שלכם — לא רק אצל Swenlly.',
  notConnectedBenefit2: 'מכסת השיתופים של גוגל היא שלכם, ולא משותפת עם לקוחות אחרים של Swenlly.',
  notConnectedScopeIntro:
    'מה Swenlly תוכל לגעת בו, במילים של גוגל עצמה (המסך הבא, ולא אנחנו, יציג את הניסוח המדויק — '
    + 'זו הצגה מקורבת שלו):',
  notConnectedScopeQuote: 'צפייה, עריכה, יצירה ומחיקה רק בקבצים הספציפיים שתעלו דרך Swenlly.',
  // §2 note 1 — the caveat that MUST render alongside the quote above, never the polished
  // sentence alone, until an operator pastes the real, live consent-screen wording.
  notConnectedScopeCaveat: '(ניסוח מקורב שלנו — טרם אומת מול מסך ההסכמה החי של גוגל)',
  notConnectedScopeExplain:
    'זה אומר ש-Swenlly לא רואה, לא נוגעת ולא ניגשת לשום קובץ אחר בדרייב שלכם — לא התמונות שלכם, '
    + 'לא המסמכים שלכם, שום דבר חוץ ממה שאתם מעלים כאן.',
  notConnectedUnchanged:
    'מה שלא משתנה: הנמענים לא רואים שום הבדל — אותה הודעה, אותם שני כפתורים. שום דבר לא נמחק '
    + 'מהדרייב של Swenlly; קבצים שכבר שותפו ממשיכים לעבוד בדיוק כמו היום.',
  notConnectedRedirectNote:
    'לחיצה על הכפתור תעביר אתכם למסך ההתחברות של Google. ייתכן שתתבקשו להזין את הסיסמה שלכם, '
    + 'בדיוק כמו בכל כניסה לחשבון Google. אם החשבון שלכם בעברית, גם המסך של גוגל יופיע בעברית.',

  // Google's own required Hebrew localization of "Sign in with Google" (§2 note 3) — house style
  // never touches this string, and it never renders without the official branded asset beside it.
  connectButtonLabel: 'התחברות עם Google',
  connectFailed: 'לא הצלחנו להתחיל את ההתחברות ל-Google. נסו שוב בעוד רגע.',
  // The UX doc's master list names this state (§2.3, "OAuth return — success toast/banner") but
  // drafts no exact sentence for it, unlike every denial/error state below — a tasteful default.
  connectedSuccess: 'התחברתם בהצלחה. קבצים חדשים יישלחו מעכשיו מהחשבון שלכם.',

  accountTypeDisclosureLabel: 'עוד פרטים לחשבון עסקי',
  accountTypeDisclosureClose: 'סגירה',
  // §3.1 — the exact sentence, verbatim, in both its framings (workspace / personal).
  accountTypeWorkspace:
    'חשבון עסקי של Google (Workspace): ייתכן שמנהל המערכת אצלכם צריך לאשר מראש שיתוף עם אנשים '
    + 'שאין להם חשבון Google. אם זה לא מאושר, נשלח את הקובץ במקום זאת מהדרייב של Swenlly, כדי שאף '
    + 'אחד לא יישאר בלי קובץ.',
  accountTypePersonal:
    'חשבון אישי (Gmail): נמענים בלי חשבון Google יוכלו לפתוח קובץ ששותף אליהם אחרי הזנת קוד בן '
    + 'שש ספרות שגוגל שולחת אליהם.',

  // §3 — connected
  connectedTo: 'מחוברים לחשבון:',
  connectedAtLabel: 'חובר ב-{when}',
  connectedBody:
    'מעכשיו כל קובץ שתעלו נשלח ומשותף מהחשבון הזה, לא מהדרייב של Swenlly. קבצים שהעליתם לפני '
    + 'החיבור נשארים בדיוק איפה שהם — לא הועברו לשום מקום.',
  quotaExplain:
    'מכסת השיתופים: המכסה של גוגל היא שלכם, לא משותפת עם אף לקוח אחר של Swenlly. אם קובץ יגיע '
    + 'למכסה, ניצור עותק חדש אוטומטית באותו האופן שקורה היום — הנמענים לא ירגישו בכלום.',
  // Architecture §4 / UX §8 concern 3: convergence, never a migration claim.
  filesStillCentral: {
    one: 'קובץ אחד עדיין נשלח מהדרייב של Swenlly — הוא יעבור לחשבון שלכם בפעם הבאה שהוא יישלח מחדש.',
    two: 'שני קבצים עדיין נשלחים מהדרייב של Swenlly — הם יעברו לחשבון שלכם בפעם הבאה שהם יישלחו מחדש.',
    many: '{n} קבצים עדיין נשלחים מהדרייב של Swenlly — הם יעברו לחשבון שלכם בפעם הבאה שהם יישלחו מחדש.',
  },
  filesStillCentralNone: 'כל הקבצים הפעילים שלכם כבר נשלחים מהחשבון שלכם.',

  disconnectAction: 'ניתוק החיבור',
  swapAction: 'חיבור לחשבון Google אחר',

  // §3.2 — disconnect confirmation
  disconnectTitle: 'ניתוק החיבור לגוגל דרייב?',
  disconnectBody1: 'קבצים שכבר שותפו מהחשבון הזה ימשיכו לעבוד בדיוק כמו היום — שום גישה לא תיחסם.',
  disconnectBody2: 'קבצים חדשים שתעלו מעכשיו יישלחו וישותפו מהדרייב של Swenlly, כמו לפני החיבור.',
  disconnectConfirm: 'ניתוק החיבור',
  disconnectCancel: 'ביטול',
  disconnected: 'החיבור נותק. קבצים חדשים יישלחו מהדרייב של Swenlly.',
  disconnectFailed: 'לא הצלחנו לנתק את החיבור. נסו שוב בעוד רגע.',

  // §3.3 point 3 — the dead-token variant: same shape, past-continuing tense per the doc's note.
  finalDisconnectTitle: 'ניתוק סופי?',
  finalDisconnectBody1: 'קבצים שכבר שותפו מהחשבון הזה ממשיכים לעבוד בדיוק כמו היום — שום גישה לא נחסמת.',
  finalDisconnectBody2: 'קבצים חדשים שתעלו יישלחו וישותפו מהדרייב של Swenlly, כמו לפני החיבור.',
  finalDisconnectConfirm: 'ניתוק סופי',
  finalDisconnectAction: 'ניתוק סופי',

  // §6.6 — second-account swap confirmation
  swapTitle: 'לחבר חשבון Google אחר?',
  swapBody:
    'זה יחליף את החשבון המחובר כרגע ({email}). קבצים שכבר שותפו מהחשבון הקודם ימשיכו לעבוד. '
    + 'קבצים חדשים יישותפו מהחשבון החדש.',
  swapConfirm: 'המשך להתחברות',
  swapCancel: 'ביטול',

  // §3.3 — reconnect needed (Settings)
  reconnectBody:
    'Google הפסיקה את החיבור לחשבון {email}. הקבצים שלכם עדיין מגיעים — מהדרייב של Swenlly — '
    + 'עד שתתחברו מחדש. שום קובץ לא הפסיק להישלח.',
  reconnectAction: 'חיבור מחדש',

  // §3.3 point 4 — Home action-strip card (one row added to 11-ux-flows §2.1B's table)
  homeReconnectText:
    'Google הפסיקה את החיבור לדרייב שלכם. הקבצים ממשיכים להישלח — מהדרייב של Swenlly.',
  homeReconnectAction: 'חיבור מחדש',

  // §6.1 — consent denied
  oauthDenied:
    'לא התחברתם ל-Google. שום דבר לא השתנה — קבצים ימשיכו להישלח מהדרייב של Swenlly, בדיוק כמו '
    + 'היום.',
  oauthRetry: 'ניסיון נוסף',

  // §6.2 — partial consent (email scope declined)
  oauthPartialConsent:
    'התחברתם ל-Google, אבל לא אישרתם לנו לראות את כתובת המייל שלכם. זה בסדר — הקבצים כן יישלחו '
    + 'מהחשבון הזה. פשוט לא נוכל להציג כאן לאיזו כתובת הם מחוברים.',
  oauthPartialConsentConnected: 'מחוברים לחשבון Google (כתובת לא ידועה לנו)',

  // §6.3 — popup/redirect blocked
  oauthBlocked: 'ההתחברות ל-Google נחסמה על ידי הדפדפן.',
  oauthBlockedRetry: 'פתיחה שוב',
  oauthBlockedHelp:
    'אם זה חוזר על עצמו: בדקו שהדפדפן לא חוסם חלונות קופצים לאתר הזה, או נסו מדפדפן אחר.',

  // Table §1.6 — scope refused / generic error
  oauthScopeRefused: 'צריך את ההרשאה ליצירת קבצים בדרייב כדי להפעיל את התכונה.',
  oauthError: 'החיבור נכשל.',

  // Table §1.6 — this Google account already backs another Swenlly tenant (RT6-03/R15-3,
  // `docs/review/35-red-team-drive-pass2.md`). Support-assisted override exists.
  oauthAlreadyConnectedElsewhere: 'החשבון הזה כבר מחובר לחשבון סוונלי אחר.',

  // §6.7 — Workspace admin blocked third-party apps, incl. the IT-admin paste block
  adminBlockedTitle:
    'מנהל ה-Google Workspace של הארגון שלכם חסם חיבור של אפליקציות חיצוניות כמו Swenlly. הקבצים '
    + 'ימשיכו להישלח מהדרייב של Swenlly, בדיוק כמו היום — אין כאן שום דבר שדורש טיפול דחוף.',
  adminBlockedAsk:
    'אם תרצו לחבר את הדרייב העסקי שלכם, יש לבקש מהמנהל אצלכם לאשר את Swenlly. אפשר להעביר לו את '
    + 'הפרטים הבאים:',
  adminBlockCopy: 'העתקת הפרטים',
  adminBlockCardTitle: 'בקשה לאישור אפליקציה ב-Google Workspace',
  adminBlockAppNameLabel: 'שם האפליקציה:',
  adminBlockAppName: 'Swenlly',
  adminBlockScopeLabel: 'ההרשאה המבוקשת:',
  adminBlockScope: 'גישה רק לקבצים שהמשתמש מעלה דרך Swenlly (Google Drive — drive.file)',
  adminBlockPathLabel: 'לאישור:',
  // §7 note 3: the exact console path must be verified against Google's LIVE console before
  // launch — same "verify before it ships" caveat class as the consent-screen quote above.
  adminBlockPath:
    'מסוף הניהול של Google Workspace ← אבטחה ← בקרת גישה של API ← אפליקציות מורשות של צד שלישי',

  // §4.1 — Files list drive-source badge (closed two-value set, never a third)
  badgeCustomer: 'מהדרייב שלכם',
  badgeCentral: 'מדרייב Swenlly',

  // §4.3 — the fallback-delivery ledger note (the Home feed's own variant sentence lives in the
  // `feed` table above, as `'file.shared_fallback'`, per `feedSentence()`'s one-type-one-sentence
  // rule).
  fallbackNote: 'נשלח מדרייב Swenlly (החיבור היה מושהה)',

  // §6.5 — storage quota exhausted (distinct from the copy-rotation share-cap trigger — UX §8
  // concern 4: the two must never share one copy path, or the owner gets the wrong remedy)
  quotaExhaustedBody:
    'הקובץ לא הועלה לדרייב שלכם — אין שם מקום פנוי. הקובץ הועלה לדרייב של Swenlly במקום, וההעלאה '
    + 'הצליחה כרגיל. הנמענים לא מרגישים בכלום.',
  quotaExhaustedHelp:
    'לפינוי מקום: היכנסו לחשבון ה-Google Drive שלכם ומחקו קבצים ישנים, או שדרגו את האחסון אצל '
    + 'גוגל.',

  // QA3-01 gate, "smaller findings" — a `degraded` account whose `lastErrorCode` is NOT the
  // storage-quota case above (a transient Drive 401/5xx, architecture §2.5's "not definitive"
  // row) still needs an honest, non-alarming sentence — never the raw code, and never borrowing
  // the quota-specific "אין שם מקום פנוי" claim for a cause that isn't storage. `explainDriveError`
  // in `components/drive.tsx` is the one place that decides which of these two renders.
  // R16-13: `share_quota_exceeded` (a per-object sharing limit) and `sharing_forbidden` (Google
  // refuses to share from this Drive, e.g. a Workspace policy) each get their own honest cause,
  // never the "Drive is full" copy.
  shareQuotaBody:
    'גוגל הגבילה את מספר השיתופים של הקובץ. הקבצים ממשיכים להישלח, והנמענים לא מרגישים בכלום.',
  sharingForbiddenBody:
    'גוגל לא מאפשרת לשתף קבצים מהדרייב שלכם (לרוב בגלל מדיניות שיתוף של הארגון). הקבצים ממשיכים '
    + 'להישלח מהדרייב של Swenlly, והנמענים לא מרגישים בכלום.',
  sharingForbiddenHelp:
    'כדי לשלוח שוב מהדרייב שלכם, יש לאפשר שיתוף חיצוני בהגדרות הדרייב או לחבר חשבון גוגל אחר.',
  errorCodeGeneric:
    'החיבור לגוגל דרייב שלכם מושהה זמנית. הקבצים ממשיכים להישלח מהדרייב של Swenlly, בלי שהנמענים '
    + 'ירגישו בכלום.',
} as const;

// ---------------------------------------------------------------------------------------------
// Inbound log (§2.8)
// ---------------------------------------------------------------------------------------------

export const inbound = {
  title: 'יומן נכנס',
  tabs: { all: 'הכול', approvals: 'ממתין לאישור שלכם', quarantine: 'נחסמו' },
  columns: {
    at: 'מתי', from: 'מכתובת (כפי שהוצגה)', to: 'לכתובת שלנו',
    what: 'מה ביקשו', did: 'מה עשינו',
  },
  intents: {
    subscribe: 'בקשת הצטרפות', confirm: 'אישור הצטרפות', file: 'בקשה לקובץ',
    preferences: 'בחירה מה לקבל', prefs: 'בחירה מה לקבל',
    unsub: 'בקשת הסרה', unsubscribe: 'בקשת הסרה', bare: 'הודעה כללית', unknown: 'לא זוהתה בקשה',
  } as Record<string, string>,
  outcomes: {
    processed: 'טופלה', quarantined: 'נחסמה', dropped: 'לא טופלה', received: 'התקבלה',
    processing: 'בטיפול',
  } as Record<string, string>,
  bodyPurged: 'תוכן ההודעה נמחק לפי מדיניות השמירה.',
  quarantineExplainerTitle: 'למה הודעות נחסמות?',
  quarantineExplainer:
    'כל אחד יכול לכתוב במייל שהוא מישהו אחר. לפני כל פעולה אנחנו בודקים מול הדומיין ששלח את '
    + 'ההודעה שהיא באמת נשלחה משם. אם הבדיקה לא עוברת — לא מבצעים כלום: לא מוסיפים לרשימה ולא '
    + 'שולחים קבצים. ההודעה נשמרת כאן בלבד.',
  // §2.8's security-load-bearing rule, said out loud on the screen it governs — AMENDED by the
  // Round 11 RT3-03 product decision (docs/design/13-orchestrator-decisions.md): the cheap,
  // silent "trust this address" toggle stays forbidden forever; what exists now is a SEPARATE,
  // individually-audited override, shown as an override everywhere it leaves a trace — never as
  // an ordinary approval. See docs/design/11-ux-flows.md §2.8's amended paragraph.
  quarantineNoApprove:
    'אין כאן אפשרות "לסמוך על הכתובת" בלחיצה אחת שקטה — וזה לא ישתנה. מה שכן קיים הוא שחרור: '
    + 'עקיפה נפרדת שמופעלת בכל הודעה לחוד, נרשמת בשמכם ובשעה שבה בוצעה, ותמיד מוצגת — כאן ובתעודת '
    + 'ההסכמה — כעקיפה מתועדת, לא כאישור רגיל.',
  approveTitle: 'אני מכיר את הכתובת הזו — לאשר ולשלוח',
  approveRemember: 'ולזכור אותה לפעמים הבאות',
  approve: 'אישור ושליחה',
  reject: 'דחייה',
  approved: 'הבקשה אושרה.',
  // Honest about the phase boundary: the trust decision is recorded, the send is not built yet.
  approvedNotDelivered: 'הבקשה אושרה. השליחה בפועל תיפתח יחד במסך הקבצים.',
  rejected: 'הבקשה נדחתה. לא נשלח דבר.',
  footnote: 'הודעות שנדחו בכניסה ב-{days} הימים האחרונים: {n}',
  footnoteHelp:
    'הודעות שהגיעו לכתובות שלכם ולא טופלו — למשל בגלל יותר מדי בקשות מאותה כתובת. '
    + 'הודעות שנדחו לפני שזוהתה הכתובת שלכם אינן מופיעות כאן, כי הן מעולם לא הגיעו אליכם.',

  // -------------------------------------------------------------------------------------------
  // Release / dismiss (RT3-03, fix round 6A; Round 11 RT3-03 product decision) — the two REAL
  // actions on a quarantined row. Release is an AUDITED OPERATOR OVERRIDE, shown as one
  // everywhere it leaves a trace (this screen, the certificate). Dismiss is the quiet path.
  // -------------------------------------------------------------------------------------------
  releaseAction: 'שחרור',
  releaseTitle: 'שחרור ההודעה מהחסימה?',
  releaseWhatTitle: 'מה הפעולה עושה',
  releaseWhat:
    'ההודעה תעבור עיבוד מחדש, כאשר בדיקת אימות השולח (מי באמת שלח את ההודעה) עקופה — באופן ידני, '
    + 'על ידכם. הפעולה תירשם בשמכם ובשעה הנוכחית, ותוצג בתור עקיפה בכל מקום שבו היא משאירה עקבות.',
  releaseWhatNotTitle: 'מה הפעולה לא עוקפת',
  // Exactly the four things docs/32-api.md §8 / release.ts name — rendered as a real list so a
  // test (and a worried owner) can point at each item separately.
  releaseWhatNotItems: [
    'מגבלות קצב השליחה — הודעה שחורגת מהמכסה עדיין תיחסם זמנית, גם בשחרור.',
    'ההתאמה בין כתובת השולח לקובץ המבוקש (sender binding).',
    'שלב האישור הנדרש לבקשה מכתובת לא מוכרת — מי שצריך להשיב "כן" עדיין יצטרך להשיב.',
    'תוקף אסימון הקובץ — אסימון שפג או בוטל לא יעבוד בגלל השחרור.',
    'הצטרפות לרשימה — שחרור לא מצרף אף אחד לרשימה בעצמו. מי שביקש להצטרף עדיין צריך להשיב '
    + '"כן" למייל האישור, גם אם הרשימה מוגדרת כ"אישור יחיד"; ההשבה שלהם, לא השחרור, היא ההסכמה.',
  ],
  releaseActorLine: 'הפעולה תירשם: {actor}, {when}.',
  releaseConfirm: 'שחרור ההודעה',
  releaseCancel: 'ביטול',
  released: 'ההודעה שוחררה.',
  releaseAlreadyReleased: 'ההודעה כבר שוחררה קודם, ב-{when}.',
  releaseRateLimited: 'השחרור נחסם זמנית בגלל מגבלת קצב. אפשר לנסות שוב אחרי שהחסימה הזמנית תסתיים.',
  releaseNotFound: 'לא מצאנו את ההודעה הזו — ייתכן שהיא כבר לא קיימת.',
  releaseBodyPurged: 'תוכן ההודעה כבר נמחק לפי מדיניות השמירה, ולכן אי אפשר לשחרר אותה.',
  releaseAlreadyDismissed: 'ההודעה כבר נדחתה קודם, ולא ניתן לשחרר אותה.',
  releaseAddressNoLongerResolves:
    'הכתובת שאליה הגיעה ההודעה כבר לא שייכת לחשבון הזה באותו אופן, ולכן אי אפשר לשחרר אותה.',
  releaseGenericError: 'לא הצלחנו לשחרר את ההודעה. נסו שוב בעוד רגע.',
  // The row's own "disposition and the resulting event" line, this session (see the frontend
  // report on why this is LOCAL, session-only state).
  releaseDisposition: 'שוחרר · {actor}, {when} · תוצאה: {detail}',

  dismissAction: 'דחייה',
  dismissTitle: 'דחיית ההודעה?',
  dismissBody:
    'ההודעה תיסגר בלי שום פעולה — לא תופעל, לא תעודכן שום רשימה. היא תישאר כאן ברישום, מסומנת '
    + 'כנדחתה.',
  dismissConfirm: 'דחייה',
  dismissCancel: 'ביטול',
  dismissed: 'ההודעה נדחתה. לא בוצעה שום פעולה.',
  dismissAlreadyDismissed: 'ההודעה כבר נדחתה קודם.',
  dismissAlreadyReleased: 'ההודעה כבר שוחררה קודם, ולא ניתן לדחות אותה.',
  dismissNotFound: 'לא מצאנו את ההודעה הזו — ייתכן שהיא כבר לא קיימת.',
  dismissGenericError: 'לא הצלחנו לדחות את ההודעה. נסו שוב בעוד רגע.',
  dismissDisposition: 'נדחתה · {actor}, {when} · לא בוצעה שום פעולה',

  // The internal handler-result codes `dispatch()` can return as `released.detail` — see
  // api.ts's own comment on why this map exists and why an unmapped code still renders (as the
  // raw code) rather than disappearing silently.
  releaseDetailWords: {
    confirmation_queued: 'נשלחה בקשת אישור הצטרפות',
    activated_single_opt_in: 'הצטרף לרשימה (אישור יחיד)',
    activated: 'ההצטרפות אושרה',
    already_active: 'כבר היה ברשימה כפעיל',
    suppressed: 'לא בוצעה פעולה — הכתובת חסומה משליחה',
    clarification_queued: 'נשלחה הבהרה — התשובה לא הובנה',
    clarification_suppressed: 'התשובה לא הובנה, וההבהרה נחסמה משליחה',
    unknown_token: 'האסימון בכתובת לא נמצא',
    wrong_sender: 'הכתובת ששלחה לא תואמת את האסימון',
    unsubscribed: 'הוסר מהרשימה',
    already_unsubscribed: 'כבר היה מוסר מהרשימה',
    token_sender_mismatch: 'הכתובת ששלחה לא תואמת את אסימון ההסרה',
    unknown_intent: 'לא זוהתה בקשה מובנת בהודעה',
    import_not_requested: 'האדם השיב "לא ביקשתי" — הכתובת הוסרה ולא תקבל הודעות',
    import_declined: 'האדם ביקש הסרה — הכתובת הוסרה ולא תקבל הודעות',
    import_reply_ignored: 'התשובה לא הובנה — לא נשלחה שום הודעה',
    import_attestation_not_releasable: 'אישור של איש קשר מיובא אי אפשר לשחרר — נדרשת תשובת "כן" ישירה ממנו',
    queued: 'בקשת הקובץ התקבלה ונשלחה',
    confirmation_pending: 'ממתין לאישור בקשה קודמת מאותה כתובת',
    rejected: 'בקשת הקובץ נדחתה',
    rejection_suppressed: 'בקשת הקובץ נדחתה, וההודעה על כך נחסמה משליחה',
    file_confirmed: 'בקשת הקובץ אושרה ונשלחה',
    file_already_resolved: 'בקשת הקובץ כבר טופלה קודם',
    file_expired: 'בקשת הקובץ פגה',
    file_wrong_sender: 'הכתובת ששלחה לא תואמת את בקשת הקובץ',
    file_unreadable: 'לא הצלחנו לקרוא את תשובת האישור לבקשת הקובץ',
  } as Record<string, string>,

  // -------------------------------------------------------------------------------------------
  // Bulk release — RT3-03 / S-3 gap 3. Behind a SECOND confirmation on top of the single-row one.
  // -------------------------------------------------------------------------------------------
  bulkReleaseAction: 'שחרור מרוכז',
  // RT4-01 rule 3 (fix round 7A): הפעולה זמינה רק אחרי שהושלם תהליך האימות החי
  // (docs/30-runbook.md §2) — לפני כן, השרת מחזיר 409 ומציג את ההודעה הבאה במקום הטופס.
  bulkReleaseRequiresVerified:
    'שחרור מרוכז ייפתח רק אחרי שתהליך האימות החי של ספק הדואר הושלם (INBOUND_AUTHRESULTS_VERIFIED). '
    + 'עד אז אפשר לשחרר הודעות אחת-אחת, כל אחת בנפרד.',
  bulkReleaseTitle: 'שחרור מרוכז של הודעות חסומות',
  bulkReleaseIntro:
    'הפעולה משחררת בבת אחת כל הודעה בחלון הזמן שנבחר שהאימות שלה מגיע מהספק עצמו (לא מטקסט '
    + 'שהשולח כתב) אך נחסמה מסיבה אחרת — הודעה שבאמת נכשלה באימות, או שהאימות שלה לא הגיע מהספק, '
    + 'לא משוחררת בשום מקרה. גם הודעה ששוחררה כך לא מצטרפת לרשימה מעצמה: מי שביקש להצטרף עדיין '
    + 'צריך להשיב "כן" למייל האישור. כל הודעה עוברת שוב, בנפרד, את כל שאר הבדיקות (קצב, התאמת '
    + 'קובץ, אישור מבקש לא מוכר), ונרשמת בנפרד באותו אופן כמו שחרור בודד.',
  bulkReleaseWindowLabel: 'טווח שעות אחורה',
  bulkReleaseDomainLabel: 'דומיין השולח (לא חובה)',
  bulkReleaseDomainHelp: 'משאירים ריק כדי לשחרר מכל הדומיינים בטווח הזמן שנבחר.',
  bulkReleaseCap: 'עד 200 הודעות בכל הפעלה. אם יש יותר, אפשר להפעיל שוב.',
  bulkReleaseAck:
    'אני מבין/ה ששחרור הוא פעולת עקיפה שתירשם בשמי לכל הודעה בנפרד, ושהיא לא משנה את אופן בדיקת '
    + 'אימות השולח להודעות הבאות.',
  bulkReleaseContinue: 'המשך לאישור',
  bulkReleaseBack: 'חזרה',
  bulkReleaseReviewTitle: 'לאשר את השחרור המרוכז?',
  bulkReleaseReviewWindow: 'טווח',
  bulkReleaseReviewWindowValue: '{n:בשעה האחרונה|ב-# השעות האחרונות}',
  bulkReleaseReviewDomain: 'דומיין שולח',
  bulkReleaseReviewDomainAll: 'הכול',
  bulkReleaseReviewCap: 'תקרה',
  bulkReleaseConfirm: 'אישור ושחרור',
  bulkReleaseRunning: 'משחררים…',
  bulkReleaseResultTitle: 'תוצאת השחרור המרוכז',
  bulkReleaseSummary: 'הודעות שנבדקו: {attempted}. מתוכן שוחררו: {released}.',
  bulkReleaseMoreEligible:
    'נמצאו יותר מ-200 הודעות מתאימות בחלון הזמן הזה. הופעל שחרור על 200 הישנות ביותר. '
    + 'אפשר להפעיל שוב כדי להמשיך בשאר.',
  bulkReleaseNoneEligible: 'לא נמצאו הודעות שמתאימות לשחרור בחלון הזמן הזה.',
  bulkReleaseFailed: 'לא הצלחנו להפעיל את השחרור המרוכז. נסו שוב בעוד רגע.',
  bulkReleaseClose: 'סגירה',
  bulkOutcomeWords: {
    released: 'שוחררה', already_released: 'כבר הייתה משוחררת', already_dismissed: 'כבר נדחתה',
    rate_limited: 'נחסמה זמנית — מגבלת קצב', not_found: 'לא נמצאה', body_purged: 'התוכן כבר נמחק',
    address_no_longer_resolves: 'הכתובת כבר לא שייכת לחשבון',
  } as Record<string, string>,

  // -------------------------------------------------------------------------------------------
  // Diagnostics — S-3 item 1 / RT3-01 / N-2. The bring-up bucket comparison for
  // MAILGUN_INBOUND_AUTHSERV_ID, per docs/30-runbook.md §2 step 4.
  // -------------------------------------------------------------------------------------------
  diagnosticsTitle: 'אבחון זיהוי השולח (טכני)',
  diagnosticsIntro:
    'הכלי הזה משווה בין המזהה המוגדר במערכת לבין מה שבאמת הגיע מהספק, לפני שמפעילים אימות שולח '
    + 'שמבוסס עליו. הוא נועד למי שמגדיר או בודק את החיבור, לא לשימוש יומיומי.',
  diagnosticsWindowLabel: 'טווח (שעות אחורה)',
  diagnosticsConfiguredLabel: 'המזהה המוגדר במערכת (MAILGUN_INBOUND_AUTHSERV_ID)',
  diagnosticsTrustedTitle: 'מזהים שהתקבלו מהספק — מהימנים',
  diagnosticsTrustedNote: 'אלה מזהים שהספק עצמו סימן על ההודעה, לא מה שהשולח טוען על עצמו.',
  diagnosticsTrustedEmpty: 'לא התקבל אף מזהה מהספק בחלון הזמן הזה.',
  diagnosticsUntrustedTitle: 'מזהים שנטענו בתוך הודעות שנדחו — לא מהימנים',
  diagnosticsUntrustedNote:
    'הרשימה הזו היא מה ששולחים לא מאומתים טענו על עצמם בתוך ההודעה שלהם. היא אף פעם לא ראיה '
    + 'למקור האמיתי, ואסור להגדיר לפיה את המזהה במערכת — בכל כמות הודעות, ולו אחת.',
  diagnosticsUntrustedEmpty: 'לא נרשמו טענות כאלה בחלון הזמן הזה.',
  diagnosticsSourceWords: { provider_field: 'שדה מובנה מהספק', provider_header: 'כותרת מהספק' } as Record<string, string>,
  diagnosticsMatches: '(תואם למזהה המוגדר)',
  diagnosticsDiffers: '(שונה מהמזהה המוגדר)',
  diagnosticsMessageCount: 'הודעות',
  diagnosticsDomainCount: 'דומיינים שונים',
  diagnosticsCorroborated: 'אומת גם בכותרת מלווה',
  diagnosticsNotCorroborated: 'לא אומת בכותרת מלווה אף פעם',
  // The N-2 alarm itself — surfaced in the visual system's BLOCKING style (red + octagon), the
  // same weight as a blocking lint item, because it gates a real decision the same way.
  diagnosticsAlarmTitle: 'התרעה: אין אף פעם כותרת מאמתת',
  diagnosticsAlarm:
    'לכל ההודעות עם המזהה הזה יש רק שדה מובנה, בלי כותרת Authentication-Results מלווה — בדיוק '
    + 'הצורה שהמערכת לא יכולה להבדיל בין ספק אמיתי לשולח שהעתיק את השדה. לפני שמסתמכים על המזהה '
    + 'הזה יש לבצע קודם את הבדיקה החיה במדריך התפעול, סעיף 2 שלב (ה) — ספירת הודעות בלבד לא מספיקה '
    + 'ולא קובעת.',
  diagnosticsConfiguredMismatch: 'אף אחד מהמזהים שהתקבלו מהספק לא תואם למזהה המוגדר.',
  diagnosticsConfiguredNone: 'לא התקבל עדיין אף מזהה מהספק בחלון הזמן הזה.',
  diagnosticsCountsTitle: 'התוצאות שהיו מתקבלות אילו האימות היה פעיל',
  diagnosticsTotal: 'סה"כ הודעות בחלון',
  diagnosticsWouldHaveBeen: {
    pass: 'עוברת', fail: 'נכשלת', absent: 'בלי חתימה', unparseable: 'לא ניתנת לפענוח',
    injection_suspected: 'חשד להזרקה', unknown: 'לא ידוע (מלפני התכונה)',
  } as Record<string, string>,
} as const;

// ---------------------------------------------------------------------------------------------
// Settings (§2.9)
// ---------------------------------------------------------------------------------------------

export const settings = {
  title: 'הגדרות',
  sections: {
    sender: 'זהות השולח', consent: 'אופן ההרשמה', unsubscribe: 'נוסח ההסרה',
    notifications: 'סיכום יומי', addresses: 'הכתובות שלי', account: 'החשבון',
  },
  displayName: 'השם שיוצג לנמענים',
  displayNamePreview: 'מאת: {name}',
  replyTo: 'כתובת לתשובות',
  replyToHelp: 'תשובות של נמענים יגיעו לכאן.',
  replyToChange: 'שינוי הכתובת',
  replyToCodeSent: 'שלחנו קוד בן שש ספרות לכתובת {email}. הזינו אותו כאן.',
  replyToCodeLabel: 'הקוד שקיבלתם',
  replyToConfirm: 'אישור הכתובת',
  replyToChanged: 'כתובת התשובות עודכנה.',
  replyToBadCode: 'הקוד אינו נכון או שפג תוקפו. אפשר לבקש קוד חדש.',
  identityLine: 'פרטי הזיהוי שיופיעו בתחתית כל דיוור',
  commercialLabel: 'סימון הודעות פרסומיות',
  welcomeText: 'פסקה אישית במייל ברוכים הבאים',
  welcomeTextHelp: 'עד {n} תווים. בלי קישורים — אצל חלק מהנמענים הם לא ייפתחו.',
  consentCurrent: 'מצב נוכחי: {mode}',
  consentDouble:
    'מי שמבקש להצטרף מקבל מייל ומתבקש להשיב "כן". רק אחרי התשובה הוא נוסף לרשימה. '
    + 'זו ההגנה המשפטית הטובה ביותר: יש לכם הוכחה כתובה שהאדם ביקש להצטרף.',
  consentSingle:
    'מי שמבקש להצטרף נוסף מיד לרשימה ומקבל מייל שמודיע לו על כך ומאפשר להסיר את עצמו. '
    + 'מהיר יותר, אבל ההוכחה שלכם חלשה יותר.',
  // D8: support-assisted, not a self-serve switch. The reason is visible next to the control,
  // because a disabled control with no reason is worse than no control (visual §4.1).
  consentSupportAssisted:
    'שינוי אופן ההרשמה נעשה דרך התמיכה ולא מהמסך הזה. באישור יחיד אפשר לתבוע עד ₪1,000 על כל '
    + 'הודעה שנשלחה בלי הסכמה מוכחת, ולכן אנחנו רוצים לוודא איתכם את ההשלכות לפני השינוי.',
  consentNoRetroactive: 'שינוי חל על הרשמות חדשות בלבד. הממתינים הנוכחיים ימשיכו לחכות לאישור.',

  unsubscribeAddressLabel: 'כתובת ההסרה',
  unsubscribeAddressHelp:
    'לכל נמען יש כתובת הסרה משלו. מייל ריק אליה מסיר אותו מיד, אוטומטית.',
  unsubscribeWords: 'מילות ההסרה שאנחנו מזהים',
  unsubscribeWordsHelp:
    'אם נמען משיב לדיוור, התשובה מגיעה אליכם ולא אלינו. נזהה את המילים האלה כשהן מגיעות לכתובות '
    + 'שלנו, ובכל מקרה תוכלו להסיר נרשם בלחיצה אחת מתוך המערכת.',
  unsubscribeIntro: 'משפט משלכם לפני הוראת ההסרה',
  unsubscribeIntroHelp: 'ההוראה עצמה קבועה ולא ניתנת לשינוי — בלעדיה אסור לשלוח דיוור.',
  addressSubscribe: 'לקבלת הרשמות. אפשר לפרסם אותה בכל מקום.',
  addressBare: 'כתובת כללית. גם בקשות הסרה שמגיעות אליה מטופלות.',
} as const;

// ---------------------------------------------------------------------------------------------
// Login (§1.3) — deliberately not a magic link
// ---------------------------------------------------------------------------------------------

export const login = {
  title: 'כניסה',
  email: 'כתובת המייל',
  password: 'סיסמה',
  submit: 'כניסה',
  forgot: 'שכחתי סיסמה',
  invalid: 'הכתובת או הסיסמה אינן נכונות.',
  tooMany: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.',
  networkError: 'לא הצלחנו להתחבר לשרת. בדקו את החיבור ונסו שוב.',

  resetTitle: 'איפוס סיסמה',
  // §1.3: a code, not a link — a magic link is exactly the artefact this market cannot click.
  resetIntro: 'נשלח לכם קוד בן שש ספרות למייל. אין קישור ללחוץ עליו.',
  resetSend: 'שליחת קוד',
  resetSent: 'אם הכתובת קיימת אצלנו, שלחנו אליה קוד. הקוד תקף לעשר דקות.',
  resetCode: 'הקוד שקיבלתם',
  resetNewPassword: 'סיסמה חדשה',
  resetPasswordHelp: 'לפחות {n} תווים.',
  resetSubmit: 'שמירת הסיסמה החדשה',
  resetDone: 'הסיסמה הוחלפה. אפשר להיכנס עכשיו.',
  resetBadCode: 'הקוד אינו נכון או שפג תוקפו.',
  resetWeak: 'הסיסמה קצרה מדי.',
  backToLogin: 'חזרה למסך הכניסה',
} as const;

// ---------------------------------------------------------------------------------------------
// The self-test (L2) — §2.1A, visual §4.13
// ---------------------------------------------------------------------------------------------

export const selfTest = {
  title: 'בדיקה עצמית',
  start: 'שלחו לעצמכם מייל בדיקה',
  restart: 'בדיקה נוספת',
  instruction: 'שלחו עכשיו מייל ריק מהכתובת {owner} לכתובת:',
  waiting: 'מחכים למייל שלכם…',
  waitingHelp: 'לא הגיע? ודאו שהעתקתם את הכתובת במלואה, ונסו שוב.',
  steps: {
    received: 'קיבלנו מייל מהכתובת {who}',
    verified: 'אימתנו שהמייל באמת נשלח מהכתובת הזו',
    classified: 'זיהינו: {intent}',
    confirmation_sent: 'שלחנו בקשת אישור לכתובת {who}',
    confirmed: '{who} אישר והצטרף לרשימה',
    welcome_sent: 'שלחנו מייל ברוכים הבאים',
    blocked: 'ההודעה נחסמה: לא הצלחנו לאמת שהיא נשלחה באמת מהכתובת הזו',
    rate_limited: 'ההודעה נחסמה: יותר מדי בקשות בזמן קצר',
  } as Record<string, string>,
  nextStep: 'עכשיו השיבו "כן" למייל שקיבלתם, ותראו כאן את השלב הבא.',
  complete: 'הבדיקה עברה. זה בדיוק מה שקורה לכל מי שנרשם.',
  blockedNote: 'לא בוצעה שום פעולה בעקבות ההודעה. זה המצב הרצוי כשזהות השולח לא מאומתת.',
  testRowNote: 'ההרשמה הזו מסומנת כבדיקה ואינה נספרת ברשימה שלכם.',
} as const;

// ---------------------------------------------------------------------------------------------
// Empty and error states (§5.1, §5.2)
//
// §5.1's rule: an empty state never says "אין נתונים" and never shows a chart frame with nothing
// in it. It states a fact, says whether the fact is good or bad, and offers one move.
// ---------------------------------------------------------------------------------------------

export const empty = {
  homeNever: {
    title: 'עוד לא קרה כלום — וזה בסדר.',
    body: 'שתפו את כתובת ההרשמה שלכם, או שלחו לעצמכם מייל בדיקה כדי לראות איך זה עובד.',
  },
  homeQuiet: {
    title: 'לא הגיע דבר {days:ביממה האחרונה|ב-# הימים האחרונים}.',
    body: 'זה לא אומר שמשהו לא בסדר — המערכת מאזינה כל הזמן. בדיקה אחרונה: {when}.',
  },
  homeQuietToday: {
    title: 'לא הגיע דבר היום.',
    body: 'זה לא אומר שמשהו לא בסדר — המערכת מאזינה כל הזמן. בדיקה אחרונה: {when}.',
  },
  subscribers: { title: 'עוד אין נרשמים.', body: 'שתפו את הקטע הזה, וכל מי שישלח מייל יצטרף.' },
  subscribersPending: { title: 'אין כרגע נרשמים שממתינים לאישור.', body: '' },
  subscribersTab: { title: 'אין כרגע נרשמים במצב הזה.', body: '' },
  search: { title: 'לא נמצאה כתובת שמתאימה ל"{q}".', body: '' },
  broadcasts: { title: 'עוד לא שלחתם דיוור.', body: 'הדיוור יגיע רק {n:לנרשם אחד שאישר|ל-# הנרשמים שאישרו}.' },
  files: {
    title: 'עוד לא העליתם קבצים.',
    body: 'כל קובץ שתעלו יקבל שתי דרכי קבלה — אחת לנמענים עם אינטרנט מסונן ואחת לנמענים עם מייל בלבד.',
  },
  fileAudit: {
    title: 'עדיין לא ביקשו את הקובץ הזה.',
    body: 'אחרי שתשלחו דיוור עם הקובץ, כל בקשה תופיע כאן.',
  },
  quarantine: { title: 'לא נחסמה שום הודעה.', body: 'זה המצב הרצוי.', positive: true },
  approvals: { title: 'אין בקשות שממתינות לאישור שלכם.', body: '', positive: true },
  inbound: { title: 'עוד לא הגיעה שום הודעה לכתובות שלכם.', body: '' },
  broadcastFailures: { title: 'כל ההודעות הגיעו ליעדן.', body: '', positive: true },
} as const;

export const errors = {
  generic: 'משהו השתבש. נסו שוב בעוד רגע.',
  notFound: 'לא מצאנו את מה שחיפשתם.',
  sessionExpired: 'הכניסה פגה.',
  signInAgain: 'כניסה מחדש',
  retry: 'נסו שוב',
  loadFailed: 'לא הצלחנו לטעון את הנתונים.',
  saveFailed: 'לא הצלחנו לשמור את השינוי.',
  offline: 'אין חיבור לאינטרנט. השינויים יישמרו כשהחיבור יחזור.',
} as const;

// ---------------------------------------------------------------------------------------------
// FT-2 Phase 1: import (doc 21 §7, visual 23 §6). Strings quoted from doc 21/23 unless the line
// ends in `// [new copy]`: those are plain respectful Hebrew written by the frontend engineer and
// await the Haredi-register review (doc 21 §13.4). `grep -n "\[new copy\]" i18n/he.ts` lists them.
// ---------------------------------------------------------------------------------------------

export const imports = {
  title: 'ייבוא מקובץ',
  back: 'חזרה לנרשמים',
  openImport: 'ייבוא מקובץ',
  uploadPick: 'בחירת קובץ',
  uploadDropHint: 'גררו קובץ לכאן',
  uploadOr: 'או',
  fileKindsCsv: 'קובצי CSV',
  fileKindsCsvXlsx: 'קובצי CSV או XLSX',
  limits: '{fileKinds}, עד {maxRows} שורות. הקובץ נבדק באבטחה ונמחק מיד אחרי הקריאה. הרשימה שנקראה נשמרת {ttl} אם לא תאשרו.',
  ttlDays: { one: 'יום', two: 'יומיים', many: '{n} ימים' },
  ttlHours: { one: 'שעה', two: 'שעתיים', many: '{n} שעות' },
  step1: 'הקובץ הועלה',
  step2: 'נבדק באבטחה',
  step3: 'קוראים את השורות',
  processingNote: 'אפשר להישאר במסך הזה. הוא יתעדכן לבד.', // [new copy]
  loadFailed: 'לא הצלחנו לטעון את הייבוא. הנתונים שלכם לא השתנו.', // [new copy]

  // doc 21 §7.6
  uploadFailed: 'העלאת הקובץ נכשלה באמצע. לא נשמר כלום.',
  wrongType: 'אפשר להעלות רק {fileKindsPlural}.',
  legacyExcel: 'קובץ xls ישן: שמרו אותו מחדש מאקסל כ-xlsx או CSV והעלו שוב.',
  tooLarge: 'הקובץ גדול מדי. המקסימום {max}MB. אפשר לפצל אותו לכמה קבצים.',
  tooManyRows: 'יש בקובץ יותר מ-{maxRows} שורות. פצלו אותו לכמה קבצים.',
  scanFailed: 'הקובץ לא עבר את בדיקת האבטחה ולא נשמר. אפשר לנסות קובץ אחר.',
  encrypted: 'הקובץ מוגן בסיסמה ואי אפשר לקרוא אותו. שמרו עותק בלי סיסמה והעלו שוב.',
  emptyFile: 'לא נמצאו שורות בקובץ.',
  noHeader: 'לא מצאנו בקובץ כתובות מייל. ודאו שיש עמודה של כתובות, ובחרו אותה במיפוי.',
  unreadable: 'לא הצלחנו לקרוא את הקובץ. נסו לשמור אותו מחדש ולהעלות שוב.',
  tooManyColumns: 'יש בקובץ יותר מדי עמודות. השאירו רק את העמודות הנחוצות והעלו שוב.', // [new copy]
  cellTooLong: 'יש בקובץ תא ארוך מדי. בדקו שהקובץ הוא רשימה של כתובות והעלו שוב.', // [new copy]
  parseTimeout: 'קריאת הקובץ לקחה יותר מדי זמן ונעצרה. אפשר לפצל אותו לכמה קבצים.', // [new copy]
  tooManyStaged: 'יש כבר כמה רשימות שממתינות לבדיקה. מחקו או סיימו אחת מהן ואז נסו שוב.', // [new copy]
  uploadAgain: 'העלאת קובץ אחר',
  uploadBrake: 'העלית הרבה קבצים בשעה האחרונה. אפשר לנסות שוב בעוד שעה.', // [new copy]
  xlsxLimit: 'הקובץ מכיל יותר מדי תוכן. השאירו רק את העמודות והשורות הנחוצות והעלו שוב.', // [new copy]
  modeTabs: 'דרך להוספת רשימה', // [new copy]
  tabFile: 'העלאת קובץ', // [new copy] (the three tab names come from visual 23 card A)
  tabPaste: 'הדבקת רשימה',
  pasteLabel: 'הדביקו כאן כתובות, אחת בכל שורה',
  pasteContinue: 'המשך',
  pasteNote: 'הרשימה הזו נשלחת לייבוא בלבד — לא לעוזר.',
  pasteTooMany: 'יש יותר מדי כתובות להדבקה. העלו אותן כקובץ.',
  pasteEmpty: 'הדביקו לפחות כתובת אחת.', // [new copy]
  tryAgain: 'נסו שוב',

  // mapping, doc 21 §7.2 / visual 23 §6.2
  mappingTitle: 'מיפוי עמודות',
  mappingIntro: '{n:נמצאה עמודה אחת|נמצאו # עמודות}. לכל עמודה בחרו מה היא:',
  columnHeader: 'עמודה',
  roleHeader: 'מה זה?',
  roleLabel: 'מה העמודה {name}?', // [new copy] (a11y label for each select)
  roles: { email: 'כתובת מייל', name: 'שם', group: 'קבוצה', skip: 'לא לייבא' },
  autoDetected: 'זוהה אוטומטית',
  sampleHeader: 'דוגמה (מהקובץ)',
  sheetNote: 'בקובץ יש {n} גיליונות. נקרא הגיליון הגלוי הראשון.', // [new copy]
  encodingQuestion: 'הטקסט נראה משובש?',
  encodingLabel: 'קידוד',
  encodingOptions: { 'utf-8': 'UTF-8', 'windows-1255': 'עברית (Windows)' },
  encodingChanged: 'הקובץ נקרא מחדש. בדקו שוב את המיפוי.', // [new copy]
  encodingFailed: 'אי אפשר לקרוא את הקובץ בקידוד הזה. נשאר הקידוד הקודם.', // [new copy]
  encodingFixed: 'לסוג הקובץ הזה אין בחירת קידוד.', // [new copy]
  encodingInexact: 'אי אפשר להמיר את הקובץ הזה לקידוד אחר בלי לאבד תווים. שמרו אותו מחדש בקידוד הנכון והעלו אותו שוב.', // [new copy]
  discardedNote: 'עמודות שסימנתם "לא לייבא" לא נשמרות.',
  noEmail: 'בחרו איזו עמודה היא כתובת המייל.',
  twoEmail: 'יש שתי עמודות של כתובות. בחרו אחת.',
  twoName: 'יש שתי עמודות של שם. בחרו אחת.', // [new copy]
  twoGroup: 'יש שתי עמודות של קבוצה. בחרו אחת.', // [new copy]
  addToGroup: 'הוספת כולם גם לקבוצה (לא חובה)', // [new copy]
  addToGroupHelp: 'שם קבוצה עד 40 תווים. קבוצה חדשה תיווצר, ולקבוצה שכבר קיימת הנרשמים יתווספו.',
  groupNameTooLong: 'שם הקבוצה ארוך מדי. עד 40 תווים.', // [new copy]
  continueToReview: 'המשך לבדיקה',
  mappingFailed: 'לא הצלחנו לשמור את המיפוי. לא השתנה כלום. אפשר לנסות שוב.', // [new copy]
  changeMapping: 'שינוי המיפוי', // [new copy]

  // review, doc 21 §7.3 / visual 23 §6.3
  reviewTitle: 'בדיקה לפני ייבוא',
  deleteFile: 'מחיקת הקובץ',
  deleteConfirmTitle: 'למחוק את הקובץ?',
  deleteConfirmBody: 'הרשימה שנקראה תימחק ולא יישלח אף מייל.', // [new copy]
  deleteFailed: 'לא הצלחנו למחוק. אפשר לנסות שוב.', // [new copy]
  uploadedAt: 'עלה ב-{when}',
  fromRows: 'מתוך {n:שורה אחת|# שורות}:',
  importedTab: 'ייובאו',
  notImportedTab: 'לא ייובאו',
  willReceive: 'יקבלו בקשת אישור',
  willNotReceive: 'לא יקבלו כלום', // [new copy]
  tabsLabel: 'חלוקת השורות',
  chipsLabel: 'סיבות',
  columns: { row: 'שורה', address: 'כתובת', name: 'שם', group: 'קבוצה', reason: 'סיבה' },
  rowsCaption: 'שורות מהקובץ',
  pageOf: 'עמוד {k} מתוך {n}',
  prev: 'הקודם',
  next: 'הבא',
  rowsLoading: 'טוען שורות…', // [new copy]
  rowsFailed: 'לא הצלחנו לטעון את השורות.', // [new copy]
  allNotImportedOk: 'כל השורות בקובץ תקינות.',
  everythingExcluded: 'כל השורות בקובץ לא ייובאו. עברו ללשונית "לא ייובאו" כדי לראות למה.',
  noRowsToImport: 'אין כתובות לייבוא בקובץ הזה.',
  reasons: {
    invalid_syntax: { chip: 'כתובת לא תקינה', text: 'הכתובת לא תקינה — חסרה @ או סיומת.' },
    role_address: { chip: 'כתובת תפקיד', text: 'כתובת של תפקיד (כמו info@) ולא של אדם. לא שולחים אליה.' },
    duplicate_in_file: { chip: 'כפולה בקובץ', text: 'מופיעה כבר בקובץ.' }, // fallback when the row number is not known
    already_on_list: { chip: 'כבר ברשימה', text: 'כבר ברשימה שלכם. המצב לא משתנה: מי שהוסר נשאר מוסר.' },
    // R1 (doc 24): ONE neutral sentence for unsubscribed, declined and platform-blocked.
    not_invitable: { chip: 'הוסרו בעבר', text: 'ביקש להסיר את עצמו בעבר. לא פונים אליו שוב.' },
    platform_domain: { chip: 'כתובת של השירות', text: 'כתובת של השירות עצמו. לא שולחים אליה.' }, // [new copy]
    owner_address: { chip: 'הכתובת שלכם', text: 'זו הכתובת שלכם. לא שולחים אליה.' }, // [new copy]
  } as Record<string, { chip: string; text: string }>,
  duplicateOf: 'מופיעה כבר בשורה {k} של הקובץ.',
  duplicateOfPaste: 'מופיעה כבר בשורה {k} של מה שהדבקתם.', // [new copy] (pasted rows are numbered as pasted, blank lines counted)
  allChip: 'הכול',
  searchLabel: 'חיפוש',
  searchPlaceholder: 'הדביקו כתובת',
  searchClear: 'ניקוי החיפוש',
  searchNone: 'לא נמצאו שורות שמתאימות לחיפוש.', // [new copy]
  searchTooLong: 'החיפוש ארוך מדי. עד 100 תווים.', // [new copy]
  excludeRow: 'הוצאה מהייבוא',
  excludeRowAria: 'הוצאה מהייבוא — שורה {n}',
  restoreRow: 'החזרה',
  restoreRowAria: 'החזרה לייבוא — שורה {n}',
  excludedPrefix: 'הוצא מהייבוא',
  remaining: 'נותרו {n} לייבוא',
  excludedByYou: 'הוצאו על ידכם: {n}', // [new copy]
  excludeFailed: 'לא הצלחנו לעדכן את השורה. לא השתנה כלום.', // [new copy]
  excludeStale: 'הרשימה כבר לא במצב בדיקה. נטען מחדש.', // [new copy]
  groupsTitle: 'קבוצות',
  groupsIntro: '{n:נמצאה קבוצה אחת|נמצאו # קבוצות} בקובץ. מי שבקבוצה שלא סומנה יצטרף בלי קבוצה:',
  groupsClosed: { archived: 'הקבוצה בארכיון. האנשים יצטרפו לרשימה, אבל לא לקבוצה.', smart: 'זו קבוצה חכמה, והיא נקבעת לפי התנאים שלה. האנשים יצטרפו לרשימה, אבל לא לקבוצה.' } as Record<string, string>,
  groupArchived: 'הקבוצה הזאת בארכיון, ואי אפשר לצרף אליה. בחרו שם אחר.', groupSmart: 'זו קבוצה חכמה, ואי אפשר לצרף אליה מרשימה. בחרו שם אחר.',
  groupsExisting: 'קבוצה בשם הזה כבר קיימת — הנרשמים יתווספו אליה.',
  groupsReserved: 'השם הזה שמור למערכת. הקבוצה תיווצר עם התוספת "(מהקובץ)".', // [new copy]
  groupsFailed: 'לא הצלחנו לעדכן את הקבוצות. לא השתנה כלום.', // [new copy]
  bannerWaiting: 'יש ייבוא שמחכה לאישור שלכם: {n:כתובת אחת|# כתובות}.',
  bannerSaved: 'יש רשימה שמורה של {n:כתובת אחת|# כתובות} עד {when}. ההזמנות יישלחו אחרי אישור.',
  bannerSavedLive: 'יש רשימה שמורה של {n:כתובת אחת|# כתובות} עד {when}. אפשר להמשיך ולייבא אותה.', // [new copy]
  bannerSending: 'ייבוא של {n:כתובת אחת|# כתובות} בתהליך.', // [new copy]
  bannerContinue: 'המשך',
  bannerView: 'צפייה', // [new copy]
  bannerDelete: 'מחיקה',
  notInvitableFootnote: 'כתובות שהוסרו בעבר או שחזרו אף פעם לא מוזמנות מחדש — גם אם הן בקובץ. זה מגן עליכם.',

  // permission block (F-A, B2)
  permissionTitle: 'הצהרה',
  declare: 'האנשים בקובץ הזה הסכימו בכתב לקבל ממני מייל.',
  /** Only the other screen language needs to be told what the declaration says. */
  declareMeaning: '',
  showFullDeclaration: 'הצגת נוסח ההצהרה שיישמר', // [new copy]
  hideFullDeclaration: 'הסתרת הנוסח', // [new copy]
  howLabel: 'איך הם הסכימו?',
  required: 'חובה',
  choose: 'בחרו',
  basis: {
    paper_form: 'טופס הרשמה בכתב',
    existing_customers: 'לקוחות קיימים שקנו ממני',
    event_signup: 'נרשמו באירוע, בדוכן או בטופס',
    other: 'אחר',
  } as Record<string, string>,
  basisHelp: {
    paper_form: 'למשל טופס נייר או הרשמה חתומה שמסרו לכם.',
    event_signup: 'אנשים שמסרו כתובת בכתב באירוע, בדוכן או בטופס — ושידעו שהכתובת משמשת לדיוורים.',
    other: 'תארו בקצרה איך ההסכמה ניתנה. חובה לכתוב.',
  } as Record<string, string>,
  existingIntro: 'הסכמה של לקוחות קיימים מותרת רק אם שלושת התנאים מתקיימים:',
  existingConditions: [
    'הם מסרו לכם את הכתובת במהלך קנייה או עסקה איתכם;',
    'ניתנה להם הזדמנות ברורה לסרב לקבל מכם פרסומות, ברגע שמסרו את הכתובת ובכל מייל;',
    'המיילים עוסקים במוצרים או בשירותים דומים למה שקנו.',
  ],
  noteLabel: 'הערה',
  noteHelp: 'ההערה נשמרת יחד עם ההצהרה ומוצגת אם יידרש. אל תכתבו בה שמות או כתובות.',
  noteTooLong: 'ההערה ארוכה מדי. עד 500 תווים.', // [new copy]
  verbalNotEnough: 'הסכמה בעל פה, בלי תיעוד בכתב, לא מספיקה.',
  whatHappens: 'מה יקרה אחרי הלחיצה:',
  whatHappensList: [
    '{n:האדם שברשימה יקבל מייל הזמנה אחד, שמסביר מי הוסיף אותו ומבקש|כל אחד מ-# האנשים יקבל מייל הזמנה אחד, שמסביר מי הוסיף אותם ומבקש} להשיב "כן" כדי להצטרף.',
    'רק מי שישיב "כן" יצטרף לרשימה ויקבל דיוורים. מי שלא ישיב לא יקבל כלום. מי שישיב "לא ביקשתי" לא ייפנו אליו שוב.',
    'ההזמנה נשלחת פעם אחת בלבד לכל כתובת.',
    'ההצהרה נשמרת עם הקובץ והתאריך, ואפשר להציג אותה אם יידרש.',
  ],
  inviteGraceOne: 'ההזמנות מתחילות לצאת כדקה אחרי האישור. עד אז אפשר לעצור.',
  inviteGrace: 'ההזמנות מתחילות לצאת כ-{n} דקות אחרי האישור. עד אז אפשר לעצור.', // [new copy]
  showInvite: 'הצגת ההזמנה שתישלח',
  hideInvite: 'הסתרת ההזמנה',
  invite: {
    subject: 'בקשה לאישור קבלת מיילים מאת {displayName}',
    body: [
      'שלום,',
      'הכתובת הזו נוספה על ידי {displayName} כדי לבקש את הסכמתכם לקבל ממנו דיוורים במייל.',
      'להצטרפות — השיבו למייל הזה במילה:  כן',
      'אם לא ביקשתם להיות ברשימה — אפשר להשיב:  לא ביקשתי\nאפשר גם להתעלם מהמייל. במקרה כזה לא תקבלו מאיתנו שום דבר נוסף.',
      'המייל הזה נשלח פעם אחת בלבד.\nנשלח באמצעות Swenlly, בשם {displayName}.',
    ],
  },
  disabledReason: 'סמנו את ההצהרה, בחרו איך הם הסכימו ואם בחרתם "אחר" — כתבו הערה.',
  cancel: 'ביטול',
  importButton: { one: 'ייבוא נרשם אחד', two: 'ייבוא {n} נרשמים', many: 'ייבוא {n} נרשמים' },
  saveButton: 'שמירת הרשימה ({n})',
  importing: 'מייבאים…',
  saving: 'שומרים…',
  jumpSummary: '{a} ייובאו · {b} לא ייובאו',
  jumpLink: 'מעבר להצהרה', // [new copy]
  heldBelow: 'הרשימה תישמר. ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם לא יקבל מייל.',
  heldRetention: 'הרשימה שמורה עד {when}. אם ההזמנות לא יישלחו עד אז, היא תימחק.',
  overCapacity: 'התוכנית שלכם מאפשרת עד {cap} נרשמים. בקובץ יש {n}. אפשר לעבור לתוכנית גדולה יותר.',
  overCapacityNoNumbers: 'הרשימה גדולה ממה שהתוכנית שלכם מאפשרת. לא נשלח אף מייל.', // [new copy] (when the server gives no numbers)
  plansLink: 'לצפייה בתוכניות',
  billingInactive: 'ההזמנות לא יישלחו כרגע בגלל מצב החשבון. הרשימה נשמרה ולא נשלח אף מייל.', // [new copy]
  reviewChanged: 'הרשימה השתנתה מאז הבדיקה. לא נוסף אף נרשם ולא נשלח אף מייל.',
  recheck: 'בדיקה מחדש',
  submitFailedNetwork: 'הייבוא לא התבצע. לא נוסף אף נרשם ולא נשלח אף מייל.',
  saveFailedNetwork: 'השמירה לא התבצעה. לא נשלח אף מייל.', // [new copy]
  attestRequired: 'כדי להמשיך צריך לסמן את ההצהרה ולבחור איך הם הסכימו.', // [new copy] (server-side 400s)
  wrongState: 'הייבוא הזה כבר בשלב אחר. נטען מחדש.', // [new copy]
  imported: 'מספר הנרשמים שנוספו: {k} מתוך {n}. השאר לא נוספו ולא נשלח אליהם דבר.',
  listSavedAwaitingCommit: 'הרשימה נשמרה אבל ההזמנות עדיין לא יצאו.', // [new copy]
  commitNow: 'ייבוא {n:נרשם אחד|# נרשמים}', // [new copy] (the second click after a saved list)

  // progress, doc 21 §7.4
  progressTitle: 'הייבוא בוצע',
  heldTitle: 'הרשימה נשמרה',
  heldBody: '{n:כתובת אחת מוכנה|# כתובות מוכנות} · {m:אחת לא נוספה|# לא נוספו}. עד שההזמנות יֵצאו אף אחד מהם לא יקבל מייל.',
  committingLine: 'מוסיפים את הכתובות כממתינות לאישור…', // [new copy]
  addedLine: { one: 'הוספנו כתובת אחת כממתינה לאישור.', two: 'הוספנו שתי כתובות כממתינות לאישור.', many: 'הוספנו {n} כתובות כממתינות לאישור.' },
  notAddedLine: { one: 'כתובת אחת לא נוספה.', two: 'שתי כתובות לא נוספו.', many: '{n} כתובות לא נוספו.' },
  showNotAdded: 'הצגה',
  sentOf: 'נשלחו הזמנות',
  sentOfValue: '{a} מתוך {b}',
  confirmedLabel: 'אישרו (השיבו "כן")',
  waitingLabel: 'עדיין ממתינים',
  objectionsLabel: 'ביקשו לא להיות ברשימה',
  bouncesLabel: 'לא ניתן להשיג',
  eta: 'צפי סיום השליחה: {when}',
  progressBar: 'התקדמות שליחת ההזמנות',
  nowWhat: 'מה קורה עכשיו:',
  nowWhatBody: 'כל מי שישיב "כן" מצטרף לרשימה — ותראו אותו ביומן בבית. מי שלא ישיב בתוך {ttl} ימים מההזמנה יימחק מהממתינים ולא יקבל כלום. מי שישיב "לא ביקשתי" לא ייפנו אליו שוב.',
  canClose: 'אפשר לסגור את המסך. הכול ממשיך בלי קשר אליכם.',
  toSubscribers: 'מעבר לנרשמים',
  toCompose: 'לכתיבת דיוור',
  composeDisabled: 'ייפתח כשמישהו יאשר',
  updatedAgo: 'עודכן לפני {n:שנייה אחת|# שניות}', // [new copy]
  lastLoadFailed: 'לא הצלחנו לרענן. מוצג המצב האחרון שהתקבל.', // [new copy]

  // halted, doc 21 §7.8 (warm, never red, no individual named)
  haltedObjectionTitle: 'שליחת ההזמנות נעצרה',
  haltedObjectionBody: 'חלק גדול מהאנשים בקובץ השיבו שהם לא ביקשו להיות ברשימה, ולכן עצרנו את ייבוא הזה, כדי להגן עליהם ועליכם. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. מי שהשיב "לא ביקשתי" לא ייפנו אליו שוב. הצוות שלנו קיבל התראה. לפני כל ייבוא נוסף — ודאו שהאנשים ביקשו לקבל מכם מיילים.',
  haltedBounceTitle: 'שליחת ההזמנות נעצרה זמנית',
  haltedBounceBody: 'שיעור גבוה של כתובות שחזרו. עצרנו את הייבוא הזה כדי להגן על יכולת השליחה שלכם. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. הצוות שלנו קיבל התראה.',
  haltedOperatorTitle: 'שליחת ההזמנות נעצרה', // [new copy] (halt_reason `operator`: doc 21 has no wording)
  haltedOperatorBody: 'הצוות שלנו עצר את שליחת ההזמנות מהייבוא הזה. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. אם יש שאלה — אפשר לפנות אלינו.', // [new copy]

  // expired / cancelled
  expiredTitle: 'פג תוקף',
  expiredBody: 'הרשימה נמחקה אחרי {ttl} ללא אישור. אפשר להעלות אותה שוב.',
  expiredBodyNoTtl: 'הרשימה נמחקה כי לא אושרה בזמן. לא נשלח אליהם דבר. אפשר להעלות אותה שוב.', // [new copy]
  cancelledTitle: 'הקובץ נמחק', // [new copy]
  cancelledBody: 'הרשימה נמחקה ולא נשלח אף מייל.', // [new copy]
  alreadyDone: 'הייבוא הזה כבר בוצע ב-{when}.',
  uploadList: 'העלאת רשימה',

  // manual add (doc 21 §5.2A / §7.7), O1: the same one-row import
  manualOpen: 'הוספת כתובת',
  manualTitle: 'הוספת כתובת',
  manualEmail: 'כתובת מייל',
  manualName: 'שם (לא חובה)', // [new copy]
  manualCheck: 'בדיקה',
  manualChecking: 'בודקים…', // [new copy]
  manualConfirmEmail: 'הכתובת לבדיקה:', // [new copy]
  manualAdd: 'הוספת הכתובת', // [new copy]
  manualAdding: 'מוסיפים…', // [new copy]
  manualInvalid: 'הכתובת לא תקינה — חסרה @ או סיומת.',
  manualNotAddable: 'אי אפשר להוסיף את הכתובת הזו.', // [new copy] (neutral; never says why, R1)
  manualRateLimited: 'בדקתם יותר מדי כתובות בשעה האחרונה (עד {n} בשעה). אפשר לנסות שוב בעוד שעה.', // [new copy]
  manualLimitedShort: 'הבדיקה זמינה שוב בעוד שעה', // [new copy]
  manualAdded: 'הכתובת נוספה. תישלח אליה הזמנה אחת.', // [new copy]
  manualAddedGraceOne: 'ההזמנה תצא כדקה אחרי האישור.',
  manualAddedGrace: 'ההזמנה תצא כ-{n} דקות אחרי האישור.', // [new copy]
  manualOverCapacity: 'התוכנית שלכם מאפשרת עד {cap} נרשמים, ואין בה מקום לכתובת נוספת.', // [new copy]
  manualOverCapacityNoNumbers: 'אין בתוכנית שלכם מקום לכתובת נוספת.', // [new copy]
  // Critic 71 M-1: a refused one-address add keeps nothing, so none of these says "saved" or "invitations will go out".
  manualNotAdded: 'הכתובת לא נוספה.', // [new copy]
  manualUnavailable: {
    flag_off: 'הוספת כתובת בודדת עדיין לא זמינה. אפשר להעלות קובץ או להדביק רשימה במקום.', // [new copy]
    no_account: 'עדיין אין חשבון חיוב פעיל. הוספה תתאפשר אחרי שהחשבון יוגדר.', // [new copy]
    billing_inactive: 'החשבון לא פעיל כרגע. הוספה תתאפשר אחרי שמצב החשבון יוסדר.', // [new copy]
    trial: approval.manual,
    other: 'כרגע אי אפשר להוסיף כתובת. אפשר לנסות שוב מאוחר יותר.', // [new copy]
  } as Record<string, string>,
  manualOverCapacityUpgrade: 'אפשר לעבור לתוכנית גדולה יותר.', // [new copy]
  manualFailedNetwork: 'הכתובת לא נוספה, ולא נשלח אף מייל. בדקו את החיבור ונסו שוב.', // [new copy]
  manualReviewChanged: 'הכתובת השתנתה מאז הבדיקה. בדקו שוב.', // [new copy]
  manualClose: 'סגירה', // [new copy]
  manualBack: 'חזרה לעריכה', // [new copy]
} as const;

/**
 * The same screens for a PASTED list (Critic 71 follow-up): where `imports` says "the file", these say "the list",
 * because a pasted batch has no file. Keyed like `imports`; `importText(pasted)` merges them over it.
 * The attestation tick keeps its meaning (the people on it agreed in writing); only the noun changes.
 */
export const importsPaste = {
  step1: 'הרשימה התקבלה', // [new copy]
  sampleHeader: 'דוגמה (מהרשימה)', // [new copy]
  uploadedAt: 'הודבקה ב-{when}', // [new copy]
  deleteFile: 'מחיקת הרשימה', // [new copy]
  deleteConfirmTitle: 'למחוק את הרשימה?', // [new copy]
  rowsCaption: 'שורות מהרשימה', // [new copy]
  allNotImportedOk: 'כל השורות ברשימה תקינות.', // [new copy]
  everythingExcluded: 'כל השורות ברשימה לא ייובאו. עברו ללשונית "לא ייובאו" כדי לראות למה.', // [new copy]
  noRowsToImport: 'אין כתובות לייבוא ברשימה הזו.', // [new copy]
  groupsIntro: '{n:נמצאה קבוצה אחת|נמצאו # קבוצות} ברשימה. מי שבקבוצה שלא סומנה יצטרף בלי קבוצה:', // [new copy]
  groupsReserved: 'השם הזה שמור למערכת. הקבוצה תיווצר עם התוספת "(מהרשימה)".', // [new copy]
  notInvitableFootnote: 'כתובות שהוסרו בעבר או שחזרו אף פעם לא מוזמנות מחדש — גם אם הן ברשימה. זה מגן עליכם.', // [new copy]
  declare: 'האנשים ברשימה הזו הסכימו בכתב לקבל ממני מייל.', // [new copy]
  /** Only the other screen language needs to be told what the declaration says. */
  declareMeaning: '',
  whatHappensList: [
    '{n:האדם שברשימה יקבל מייל הזמנה אחד, שמסביר מי הוסיף אותו ומבקש|כל אחד מ-# האנשים יקבל מייל הזמנה אחד, שמסביר מי הוסיף אותם ומבקש} להשיב "כן" כדי להצטרף.',
    'רק מי שישיב "כן" יצטרף לרשימה ויקבל דיוורים. מי שלא ישיב לא יקבל כלום. מי שישיב "לא ביקשתי" לא ייפנו אליו שוב.',
    'ההזמנה נשלחת פעם אחת בלבד לכל כתובת.',
    'ההצהרה נשמרת עם הרשימה והתאריך, ואפשר להציג אותה אם יידרש.',
  ],
  overCapacity: 'התוכנית שלכם מאפשרת עד {cap} נרשמים. ברשימה יש {n}. אפשר לעבור לתוכנית גדולה יותר.', // [new copy]
  haltedObjectionBody: 'חלק גדול מהאנשים ברשימה השיבו שהם לא ביקשו להיות ברשימה, ולכן עצרנו את ייבוא הזה, כדי להגן עליהם ועליכם. ההזמנות שכבר נשלחו נשארות, ולא יישלחו עוד. מי שהשיב "לא ביקשתי" לא ייפנו אליו שוב. הצוות שלנו קיבל התראה. לפני כל ייבוא נוסף — ודאו שהאנשים ביקשו לקבל מכם מיילים.', // [new copy]
  cancelledTitle: 'הרשימה נמחקה', // [new copy]
  reasons: {
    duplicate_in_file: { chip: 'כפולה ברשימה', text: 'מופיעה כבר ברשימה.' }, // [new copy]
  } as Record<string, { chip: string; text: string }>,
  uploadAgain: 'הדבקת רשימה אחרת', // [new copy]
  // What a paste can hit while it is being sent or read (the file wording of the same keys is above).
  uploadBrake: 'שלחתם הרבה רשימות בשעה האחרונה. אפשר לנסות שוב בעוד שעה.', // [new copy]
  uploadFailed: 'שליחת הרשימה נכשלה באמצע. לא נשמר כלום.', // [new copy]
  emptyFile: 'לא נמצאו כתובות ברשימה שהודבקה.', // [new copy]
  noHeader: 'לא מצאנו ברשימה כתובות מייל. ודאו שהדבקתם כתובות, אחת בכל שורה.', // [new copy]
  unreadable: 'לא הצלחנו לקרוא את הרשימה. נסו להדביק אותה שוב.', // [new copy]
  tooManyColumns: 'יש ברשימה יותר מדי חלקים בכל שורה. הדביקו כתובת אחת בכל שורה.', // [new copy]
  cellTooLong: 'יש ברשימה שורה ארוכה מדי. בדקו שהדבקתם רק כתובות.', // [new copy]
  parseTimeout: 'קריאת הרשימה לקחה יותר מדי זמן ונעצרה. אפשר לפצל אותה לכמה רשימות.', // [new copy]
} as const;

// ---------------------------------------------------------------------------------------------
// FT-2 Phase 2: groups, audience, send modal, templates, test send (doc 21 §8, §9, doc 23 §7).
// Strings are quoted from doc 21 unless the line ends in `// [new copy]`: plain respectful Hebrew
// written by the frontend engineer, awaiting the register review (doc 21 §13.4).
// `grep -n "\[new copy\]" apps/web/src/i18n/he.ts` lists every one of them.
// ---------------------------------------------------------------------------------------------

export const subnav = {
  label: 'תצוגות',
  subscribers: 'נרשמים',
  groups: 'קבוצות',
  broadcasts: 'דיוורים',
  templates: 'תבניות',
} as const;

export const groups = {
  title: 'קבוצות',
  newGroup: 'קבוצה חדשה',
  mentalModel: 'קבוצה היא רשימה קטנה בתוך הרשימה שלכם. אדם יכול להיות בכמה קבוצות. אפשר לשלוח דיוור לכולם או לקבוצה אחת.',
  emptyTitle: 'עוד אין קבוצות. הכול ברשימה אחת, ודיוור נשלח לכולם.',
  columns: { name: 'שם', members: 'נרשמים', active: 'פעילים', pending: 'ממתינים', created: 'נוצרה' },
  standing: 'רק פעילים מקבלים דיוורים. ממתינים לאישור לא ייכללו.',
  assistantChip: 'נוצרה בעזרת העוזר',
  archivedChip: 'בארכיון', // [new copy]
  showArchived: 'הצגת קבוצות בארכיון', // [new copy]
  hideArchived: 'הסתרת קבוצות בארכיון', // [new copy]
  createTitle: 'קבוצה חדשה',
  nameLabel: 'שם הקבוצה',
  nameHelp: '1–40 תווים',
  create: 'יצירה',
  cancel: 'ביטול',
  created: 'הקבוצה "{name}" נוצרה.', // [new copy]
  nameErrors: {
    group_name_taken: 'כבר יש קבוצה בשם הזה.',
    reserved_group_name: 'השם הזה שמור למערכת.',
    name_required: 'כתבו שם לקבוצה.',
    name_too_long: 'השם ארוך מדי (עד 40 תווים).',
    name_invalid: 'השם מכיל תווים שאי אפשר לשמור. נסחו אותו מחדש.', // [new copy]
  } as Record<string, string>,
  groupLimit: 'הגעתם למספר הקבוצות המרבי. מחקו קבוצה שאין בה צורך ונסו שוב.', // [new copy]
  ownerOnly: 'רק בעל החשבון יכול לעשות את זה.', // [new copy]
  rename: 'שינוי שם',
  renameTitle: 'שינוי שם הקבוצה', // [new copy]
  renameSave: 'שמירה',
  renamed: 'שם הקבוצה עודכן.', // [new copy]
  delete: 'מחיקת הקבוצה',
  deleteTitle: 'מחיקת הקבוצה', // [new copy]
  deleteConfirm: 'למחוק את הקבוצה "{name}"? הנרשמים נשארים ברשימה — רק הקבוצה נמחקת.',
  deleteAction: 'מחיקה',
  deleted: 'הקבוצה נמחקה. הנרשמים נשארו ברשימה.', // [new copy]
  deletedWithDrafts: 'הקבוצה נמחקה. מספר הטיוטות שהיו מכוונות אליה: {n}. צריך לבחור בהן למי לשלוח. הנרשמים נשארו ברשימה.', // [new copy]
  // 409 group_in_use: a broadcast that left draft names this group, so the history keeps it.
  inUseTitle: 'אי אפשר למחוק את הקבוצה הזו', // [new copy]
  inUseBody: 'דיוור שתוזמן או נשלח אל הקבוצה "{name}" משאיר אותה בהיסטוריה, ולכן אי אפשר למחוק אותה. אפשר להעביר אותה לארכיון: היא תוסתר מבחירת הנמענים, והנרשמים יישארו ברשימה.', // [new copy]
  archive: 'העברה לארכיון', // [new copy]
  archiveConfirm: 'להעביר את הקבוצה "{name}" לארכיון? אי אפשר יהיה לבחור בה כנמענים, ומי שנמצא בה יישאר כמו שהוא. הנרשמים נשארים ברשימה. אי אפשר להוציא קבוצה מהארכיון.', // [new copy]
  archived: 'הקבוצה הועברה לארכיון.', // [new copy]
  archivedNote: 'הקבוצה בארכיון: אי אפשר לבחור בה כנמענים ואי אפשר לשנות את חבריה.', // [new copy]
  unsavedChip: 'הצעה מהעוזר — עוד לא נשמרה', // [new copy]
  unsavedNote: 'הקבוצה הוצעה על ידי העוזר. עד שתשמרו אותה אי אפשר לשלוח אליה דיוור.', // [new copy]
  save: 'שמירת הקבוצה', // [new copy]
  saved: 'הקבוצה נשמרה.', // [new copy]
  contentChanged: 'הקבוצה השתנתה מאז שפתחתם אותה. לא נשמר כלום — זו הגרסה המעודכנת.', // [new copy]
  counts: '{n:נרשם אחד|# נרשמים} · {a:פעיל אחד|# פעילים} · {p:ממתין אחד|# ממתינים}',
  membersTitle: 'חברי הקבוצה', // [new copy]
  membersEmpty: 'אין עדיין אנשים בקבוצה הזו.',
  memberColumns: { email: 'כתובת', status: 'מצב', source: 'איך נוסף', added: 'נוסף ב-' }, // [new copy]
  memberSource: { import: 'מקובץ שיובא', manual: 'ידנית', form: 'בטופס הרשמה', automation: 'על ידי אוטומציה' } as Record<string, string>, // [new copy]
  memberCount: 'מוצגים {shown} מתוך {total}', // [new copy]
  loadMore: 'עוד חברים', // [new copy]
  writeToGroup: 'כתיבת דיוור לקבוצה',
  notFound: 'הקבוצה לא נמצאה.', // [new copy]
  back: 'חזרה לקבוצות', // [new copy]
  // Manual add / remove: preview first, nothing changes until the owner commits.
  addMembers: 'בחירה ידנית',
  addTitle: 'הוספת נרשמים לקבוצה', // [new copy]
  addSearch: 'חיפוש לפי שם או כתובת', // [new copy]
  addSearchGo: 'חיפוש', // [new copy]
  addPick: 'בחירת {email}', // [new copy]
  addSelected: '{n:נבחר נרשם אחד|נבחרו # נרשמים}', // [new copy]
  addNoneFound: 'לא נמצאו נרשמים.', // [new copy]
  addNext: 'בדיקה לפני ההוספה', // [new copy]
  removeFromGroup: 'הוצאה מהקבוצה',
  removeTitle: 'הוצאה מהקבוצה', // [new copy]
  removeNote: 'יוצא מהקבוצה בלבד. הוא נשאר ברשימה.',
  previewAdd: '{added:יתווסף אדם אחד|יתווספו # אנשים}. {alreadyIn:אחד כבר|# כבר} בקבוצה.',
  previewAddSplit: '{active:פעיל אחד|# פעילים} ו{pending:אחד שממתין|-# שממתינים} לאישור. ממתינים לא יקבלו דיוורים עד שיאשרו.', // [new copy]
  previewRemove: '{removed:אדם אחד יוצא|# אנשים יוצאו} מהקבוצה. {notIn:אחד לא היה|# לא היו} בה.', // [new copy]
  confirmAdd: 'הוספה',
  confirmRemove: 'הוצאה', // [new copy]
  back2: 'חזרה', // [new copy]
  reviewChanged: 'המצב השתנה מאז שבדקתם. לא שונה כלום. כך זה נראה עכשיו — בדקו ואשרו שוב.', // [new copy]
  addedToast: '{n:נרשם אחד נוסף|# נרשמים נוספו} לקבוצה "{name}".',
  removedToast: '{n:נרשם אחד יצא|# יצאו} מהקבוצה "{name}".', // [new copy]
  nothingToChange: 'לא נבחר אף נרשם.', // [new copy]
  tooManyIds: 'אפשר לשנות עד {max} נרשמים בבת אחת.', // [new copy]
  unknownSubscribers: 'אחד הנרשמים שנבחרו לא נמצא. רעננו את המסך ונסו שוב.', // [new copy]
  groupArchived: 'הקבוצה בארכיון, ולכן אי אפשר לשנות את חבריה.', // [new copy]
  groupNotSaved: 'שמרו את הקבוצה לפני שמוסיפים אליה אנשים.', // [new copy]
} as const;

export const audience = {
  legend: 'למי לשלוח?',
  all: 'כל הנרשמים הפעילים',
  group: 'קבוצה:',
  selectLabel: 'בחירת קבוצה', // [new copy]
  selectPlaceholder: 'בחרו קבוצה',
  option: '{name} — {active:פעיל אחד|# פעילים}',
  optionEmpty: '{name} — אין פעילים',
  help: 'בחרו למי לשלוח.',
  zeroActive: 'אין בקבוצה הזו נרשמים פעילים, ולכן אין למי לשלוח.',
  groupGone: 'הקבוצה שבחרתם נמחקה. בחרו למי לשלוח.',
  saveFailed: 'לא הצלחנו לשמור את בחירת הנמענים. נסו שוב.', // [new copy]
  // Schedule refusals: each its own sentence, and each says nothing was sent.
  refusal: {
    audience_unchosen: 'לא נבחר למי לשלוח. לא נשלח כלום. בחרו "כל הנרשמים הפעילים" או קבוצה.', // [new copy]
    audience_group_unusable: 'הקבוצה שבחרתם הועברה לארכיון, נמחקה או שעוד לא נשמרה, ולכן אי אפשר לשלוח אליה. לא נשלח כלום. בחרו למי לשלוח.', // [new copy]
    audience_empty: 'אין בקבוצה הזו נרשמים פעילים, ולכן אין למי לשלוח. לא נשלח כלום.', // [new copy]
  } as Record<string, string>,
} as const;

export const sendModal = {
  recipientsAll: 'כל הנרשמים הפעילים — {n:נמען אחד|# נמענים}',
  recipientsGroup: 'קבוצת "{name}" — {n:נמען אחד|# נמענים}',
  recipientsNone: 'עוד לא נבחר', // [new copy]
  ownerOnly: 'רק בעל החשבון יכול לתזמן ולשלוח דיוור.', // [new copy]
  excludedGroup: '{k:אחד בקבוצה שעדיין ממתין|# בקבוצה שעדיין ממתינים} לאישור',
  subject: 'נושא', // [new copy]
  body: 'תוכן', // [new copy]
  lockLine: 'הטיוטה נעולה בזמן הבדיקה. העוזר לא יכול לשנות אותה עד שתסגרו את המסך הזה.',
  loading: 'טוענים את הבדיקה לפני השליחה…', // [new copy]
  loadFailed: 'לא הצלחנו לטעון את הבדיקה לפני השליחה. לא נשלח כלום.', // [new copy]
  lockFailed: 'לא הצלחנו לנעול את הטיוטה. לא נשלח כלום.', // [new copy]
  changed: 'התוכן השתנה מאז שפתחתם את המסך הזה. לא נשלח כלום.',
  changedRefreshed: 'למטה מוצג המצב המעודכן. בדקו אותו, ושלחו רק אם הוא מתאים.', // [new copy]
  backToDraft: 'חזרה לטיוטה',
  chooseFirst: 'בחרו למי לשלוח.',
  notDraft: 'הדיוור הזה כבר לא טיוטה, ולכן אי אפשר לשלוח אותו שוב.', // [new copy]
  changeAudience: 'שינוי הנמענים', // [new copy]
} as const;

export const tmpl = {
  title: 'תבניות',
  newTemplate: 'תבנית חדשה',
  mentalModel: 'תבנית היא נוסח שמור לדיוור. תבנית יכולה להיות הודעה מעוצבת או טקסט פשוט. החתימה, שורת ההסרה ופרטי השולח נוספים לכל דיוור אוטומטית, ואי אפשר לשנות אותם בתבנית.',
  emptyTitle: 'עוד אין תבניות. אחרי שתכתבו דיוור שאהבתם — אפשר לשמור אותו כתבנית.',
  writeBroadcast: 'כתיבת דיוור',
  columns: { name: 'שם', subject: 'נושא', lint: 'בדיקת סינון', lastUsed: 'שימוש אחרון' },
  assistantChip: 'טיוטה מהעוזר',
  lintPass: '✔ עברה',
  lintWarn: { one: 'אזהרה אחת', two: 'שתי אזהרות', many: '{n} אזהרות' },
  lintUnchecked: 'טרם נבדקה', // [new copy]
  use: 'שימוש',
  edit: 'עריכה',
  test: 'שליחת בדיקה אליי',
  delete: 'מחיקה',
  neutralTest: 'שליחת מייל לדוגמה אליי', // [new copy]
  neutralTestNote: 'מייל לדוגמה עם השם שלכם כשולח ושורת ההסרה בתחתית, כדי לראות איך דיוור שלכם ייראה.', // [new copy]
  deleteConfirm: 'למחוק את התבנית "{name}"? דיוורים שכבר נשלחו לא ישתנו.',
  deleteTitle: 'מחיקת התבנית', // [new copy]
  deleted: 'התבנית נמחקה.', // [new copy]
  deleteFailed: 'לא הצלחנו למחוק את התבנית.', // [new copy]
  usedToast: 'נוצרה טיוטה חדשה מהתבנית. התבנית עצמה לא השתנתה.', // [new copy]
  useFailed: 'לא הצלחנו ליצור טיוטה מהתבנית. נסו שוב.', // [new copy]
  notSaved: 'התבנית הזו היא טיוטה מהעוזר ועוד לא נשמרה. שמרו אותה ואז אפשר להשתמש בה.', // [new copy]
  notFound: 'התבנית לא נמצאה.', // [new copy]
  back: 'חזרה לתבניות', // [new copy]
  // Editor
  titleNew: 'תבנית חדשה',
  titleEdit: 'עריכת תבנית', // [new copy]
  nameLabel: 'שם התבנית',
  subjectLabel: 'נושא',
  bodyLabel: 'תוכן',
  // m-1: the same `[פרסומת]` the composer shows, and shown only while the label setting is on.
  subjectHelp: 'בדיוור שייכתב מהתבנית הזו יתווסף בתחילת הנושא הסימון [פרסומת].', // [new copy]
  footerLabel: 'חתימה ושורת הסרה — מתווספות אוטומטית', // [new copy]
  senderMissingTitle: 'עוד לא הוגדרו פרטי השולח', // [new copy]
  senderMissingBody: 'כל דיוור חייב לכלול בתחתית את שם השולח ופרטי הקשר שלו, והם נלקחים מההגדרות. בלי זה אי אפשר לשמור תבנית. אפשר להשלים אותם עכשיו ולחזור.', // [new copy]
  senderMissingLink: 'להגדרות', // [new copy]
  footerPending: 'החתימה ושורת ההסרה יוצגו כאן אחרי השמירה הראשונה.', // [new copy]
  save: 'שמירה',
  cancel: 'ביטול',
  lintFooter: 'אם יש בתבנית משהו שהסינון חוסם, אי אפשר לשמור אותה עד שמתקנים. אזהרות לא מונעות שמירה.',
  unsavedTitle: 'יש שינויים שלא נשמרו.',
  unsavedSave: 'שמירה',
  unsavedLeave: 'יציאה בלי לשמור',
  saved: 'התבנית "{name}" נשמרה.',
  savedWarnings: 'התבנית "{name}" נשמרה, עם {n:אזהרה אחת|# אזהרות}.', // [new copy]
  saveFailed: 'לא הצלחנו לשמור את התבנית. נסו שוב.', // [new copy]
  contentChanged: 'התבנית השתנתה מאז שפתחתם אותה. לא נשמר כלום — זו הגרסה המעודכנת.', // [new copy]
  assistantNote: 'התבנית הוצעה על ידי העוזר. עד שתשמרו אותה אי אפשר להשתמש בה.', // [new copy]
  ownerOnly: 'רק בעל החשבון יכול לשמור תבניות.', // [new copy]
  // Lint refusals at save (400 + 409): one sentence each, and each says nothing was saved.
  refusal: {
    template_has_file_block: 'בתבנית אפשר לשמור טקסט בלבד, ולכן בלוק הקובץ לא נשמר. אפשר להוסיף קובץ בכל דיוור.', // [new copy]
    template_has_optout: 'בתבנית אין מקום להוראת הסרה: היא מתווספת אוטומטית לכל דיוור. הסירו מהטקסט את השורה שמסבירה איך מסירים את עצמם מהרשימה. לא נשמר כלום.', // [new copy]
    template_has_label: 'הסימון [פרסומת] מתווסף אוטומטית לנושא של דיוור. הסירו אותו מהתבנית. לא נשמר כלום.', // [new copy]
    template_has_sender_identity: 'פרטי השולח מתווספים אוטומטית בתחתית כל דיוור. הסירו אותם מהתבנית. לא נשמר כלום.', // [new copy]
    template_name_taken: 'כבר יש תבנית בשם הזה.',
    name_required: 'כתבו שם לתבנית.', // [new copy]
    subject_required: 'כתבו נושא לתבנית.', // [new copy]
    bodyText_required: 'כתבו את תוכן התבנית.', // [new copy]
    name_too_long: 'השם ארוך מדי (עד {max} תווים).', // [new copy]
    subject_too_long: 'הנושא ארוך מדי (עד {max} תווים).', // [new copy]
    bodyText_too_long: 'התוכן ארוך מדי (עד {max} תווים).', // [new copy]
    name_invalid: 'השם מכיל תווים שאי אפשר לשמור.', // [new copy]
    subject_invalid: 'הנושא מכיל תווים שאי אפשר לשמור.', // [new copy]
    bodyText_invalid: 'התוכן מכיל תווים שאי אפשר לשמור.', // [new copy]
  } as Record<string, string>,
  lintBlocked: 'התבנית לא נשמרה, כי יש בה משהו שהסינון חוסם: {what}. תקנו ושמרו שוב.',
  lintBlockedMany: 'התבנית לא נשמרה, כי יש בה {n:דבר אחד|# דברים} שהסינון חוסם. תקנו ושמרו שוב.', // [new copy]
  nameTakenReplace: 'להחליף',
  nameTakenOther: 'לבחור שם אחר',
  replaced: 'התבנית "{name}" הוחלפה.', // [new copy]
  stripFileBlocks: 'הסרת בלוקי הקובץ מהטקסט', // [new copy]
  // Saving a draft as a template (composer): file blocks are removed and the owner is told what.
  saveAs: 'שמירה כתבנית',
  saveAsTitle: 'שמירה כתבנית',
  saveAsExplain: 'הנושא והתוכן הנוכחיים יישמרו כתבנית. החתימה ושורת ההסרה לא נשמרות — הן תמיד מתווספות אוטומטית.',
  saveAsNothing: 'אין מה לשמור — כתבו קודם נושא ותוכן.', // [new copy]
  removedNotice: 'בתבנית אפשר לשמור טקסט בלבד. הוסרו מהטקסט: {what}. הדיוור עצמו לא השתנה. אפשר להוסיף את הקובץ בכל דיוור.', // [new copy]
  removedOne: 'בלוק הקובץ "{name}"', // [new copy]
  removedUnnamed: 'בלוק קובץ', // [new copy]
  removedPointer: 'מצביע קובץ בודד', // [new copy]
  removedJoin: ' ו', // [new copy]
  stripFailed: 'לא הצלחנו להסיר את בלוק הקובץ מהטקסט, ולכן לא נשמר כלום. הסירו אותו ידנית ונסו שוב.', // [new copy]
  saveAsConfirm: 'שמירה',
  saveBeforeTest: 'שמרו את השינויים כדי לשלוח בדיקה של הנוסח החדש.', // [new copy]
  saveFirstTest: 'שמרו את התבנית כדי לשלוח ממנה בדיקה.', // [new copy]
  findingsTitle: 'ממצאי בדיקת הסינון', // [new copy]
  findingsBlocking: 'חסימות', // [new copy]
  findingsWarnings: 'אזהרות', // [new copy]
} as const;

export const testSend = {
  button: 'שליחת בדיקה אליי',
  title: 'שליחת בדיקה',
  sendTo: 'לשלוח אל:',
  onlyAddress: 'מייל הבדיקה יישלח אל {email}.', // [new copy]
  send: 'שליחה',
  sendAgain: 'שליחה שוב',
  sources: {
    draft: 'הנושא והתוכן של הטיוטה, עם החתימה האמיתית בתחתית.', // [new copy]
    template: 'הנושא והתוכן של התבנית, עם החתימה האמיתית בתחתית.', // [new copy]
    neutral: 'זהו מייל בדיקה מ-Swenlly. כך ייראה דיוור שלכם: השם שלכם כשולח, ובתחתית — שורת ההסרה.',
  } as Record<string, string>,
  onlyYou: 'המייל נשלח רק אליכם — אף נרשם לא מקבל אותו.', // [new copy]
  loading: 'טוענים את הכתובות שלכם…', // [new copy]
  loadFailed: 'לא הצלחנו לטעון את הכתובות שלכם.', // [new copy]
  unverified: 'כדי לשלוח בדיקה, אמתו קודם את הכתובת שלכם.',
  unverifiedLink: 'שליחת קוד אימות',
  remaining: 'בדיקות שנותרו: {h} בשעה הקרובה, {d} להיום.', // [new copy]
  queued: 'מייל הבדיקה בדרך אל {email}…', // [new copy]
  sent: 'נשלח מייל בדיקה אל {email} ב-{time}. אם הוא לא מופיע בתוך כמה דקות — בדקו בספאם.',
  arrived: 'הגיע?',
  yesArrived: 'הגיע',
  notArrived: 'לא הגיע',
  confirmed: '✔ אישרתם שהמייל הגיע.', // [new copy]
  confirmFailed: 'לא הצלחנו לשמור את האישור. נסו שוב.', // [new copy]
  notSentYet: 'המייל עוד לא נשלח, ולכן אי אפשר לאשר שהגיע.', // [new copy]
  didNotArrive: 'בדקו את תיקיית הספאם ואת הכתובת. אם אין —',
  didNotArriveMore: 'אם גם זה לא עוזר: הכתובת לא אומתה?',
  myAddresses: 'הכתובות שלי',
  failed: 'מייל הבדיקה לא נשלח. לא יצא כלום.',
  failedUnconfirmed: 'לא הצלחנו לאשר שמייל הבדיקה יצא. ייתכן שהוא הגיע, ולכן כדאי להסתכל בתיבה לפני שמנסים שוב.', // [new copy]
  failedPicture: 'אחת התמונות בהודעה חסרה, ולכן מייל הבדיקה לא נשלח. בחרו אותה מחדש ונסו שוב.', // [new copy]
  failedExhausted: 'ניסינו לשלוח את מייל הבדיקה כמה פעמים ולא הצלחנו. לא יצא כלום. אפשר לנסות שוב.', // [new copy]
  retry: 'נסו שוב',
  emptyContent: 'אין מה לשלוח — כתבו קודם את התוכן.',
  addressNotVerified: 'הכתובת הזו כבר לא מאומתת. בחרו כתובת אחרת, או אמתו אותה בהגדרות.', // [new copy]
  rateHour: 'שלחתם כמה בדיקות. אפשר שוב בעוד {when}.',
  rateDay: 'הגעתם למספר הבדיקות להיום. אפשר שוב מחר, בעוד {when}.', // [new copy]
  whenMinutes: { one: 'דקה', two: 'שתי דקות', many: '{n} דקות' },
  whenHours: { one: 'שעה', two: 'שעתיים', many: '{n} שעות' }, // [new copy]
  ownerOnly: 'רק בעל החשבון יכול לשלוח בדיקה.', // [new copy]
  sendFailed: 'לא הצלחנו לשלוח את הבדיקה. לא יצא כלום. נסו שוב.', // [new copy]
  close: 'סגירה',
  trackFailed: 'לא הצלחנו לבדוק מה קרה עם מייל הבדיקה. אפשר לרענן את המסך.', // [new copy]
} as const;

export const pausedBroadcast = {
  title: 'דיוור הושהה', // [new copy]
  // The generic body never claims "nothing was sent": a pause can come mid-send (S-2).
  body: 'ברגע השליחה בדקנו שוב את הנמענים והחשבון, ומשהו לא היה תקין, ולכן הדיוור עצר. כשאפשר, אפשר לבדוק אותו שוב ולשלוח אותו בלי לכתוב אותו מחדש.', // [new copy]
  reviewAgain: 'בדיקה ושליחה מחדש', // [new copy]
  reopenedNotice: 'הדיוור הזה הושהה.', // [new copy]
  resumeSteps: 'בחרו למי לשלוח אם צריך, בדקו שוב ואז שלחו. את הטקסט כבר בדקתם, והוא לא משתנה.', // [new copy]
  /** A pause that cannot go on from here. Never advises writing it again: that mails those who got it. */
  notResumable: (received: number): string => `אי אפשר להמשיך את הדיוור הזה מכאן. אם לא ברור למה, פנו אלינו.${received > 0
    ? ' אל תכתבו אותו מחדש לאותם נמענים: מי שכבר קיבל אותו יקבל אותו שוב.' : ''}`, // [new copy]
  /** `owner_inactive` while the account is still off: the rest wait, and nothing is sent twice. */
  ownerInactiveWaiting: (remaining: number): string => `אחרי שהחשבון יופעל אפשר להמשיך לשלוח אל ${remaining <= 0 ? 'מי שנשאר' : remaining === 1 ? 'האדם האחד שנשאר' : `${remaining} הנותרים`}. מי שכבר קיבל לא יקבל שוב.`, // [new copy]
  /** `owner_inactive` once the owner is active again: continue to the same people who are left. */
  continueSteps: 'הנמענים נשארים כפי שהיו, ומי שכבר קיבל לא יקבל שוב. בדקו שוב ואז המשיכו לשלוח.', // [new copy]
  continueRemaining: (remaining: number): string => (remaining <= 0 ? 'המשך שליחה אל מי שנשאר' : remaining === 1 ? 'המשך שליחה אל האדם האחד שנשאר' : `המשך שליחה אל ${remaining} הנותרים`), // [new copy]
  /** The count is always stated; "nothing went out" only when it is truly zero. Same definition as the pause email. */
  sentLine: (n: number): string => (n === 0
    ? 'עוד לא נשלח כלום.'
    : n === 1 ? 'אדם אחד כבר קיבל אותו.' : `${n} אנשים כבר קיבלו אותו.`), // [new copy]
  // Per-reason sentences. None of them says "nothing was sent": the count line says that.
  // `operator` is the ONLY one that names our team, and only when staff really stopped it.
  reasons: {
    owner_inactive: 'החשבון אינו פעיל ברגע השליחה.', // [new copy]
    picture_missing: 'אחת התמונות בדיוור חסרה, או שאינה התמונה שאישרתם, ולכן עצרנו אותו. אפשר לשכפל את הדיוור ולבחור תמונה אחרת.', // [new copy]
    operator: 'הדיוור הופסק על ידי צוות Swenlly.', // [new copy]
    audience_unchosen: 'לא נבחר למי לשלוח ברגע השליחה.', // [new copy]
    audience_group_unusable: 'הקבוצה נמחקה, הועברה לארכיון או שלא נשמרה.', // [new copy]
    audience_empty: 'אין בקבוצה נרשמים פעילים.', // [new copy]
    audience_changed: 'חברי הקבוצה השתנו אחרי שתזמנתם.', // [new copy]
    plan_limit: 'המסלול שלכם לא כיסה את השליחה במועד הזה. אפשר לבחור קבוצה קטנה יותר, לשדרג מסלול או לחכות לתקופה הבאה.', // [new copy]
    /** `unrecorded` (a legacy pause with no audit row), and anything the UI does not know: neutral, no blame, no team. */
    unrecorded: 'הדיוור הזה הושהה, ואין לנו רישום של הסיבה.', // [new copy]
    legacy: 'הדיוור הזה הושהה, ואין לנו רישום של הסיבה.', // [new copy]
  } as Record<string, string>,
} as const;

export const composerFt2 = {
  openDraftFailed: 'לא הצלחנו לפתוח את הטיוטה.', // [new copy]
  saveBeforeTest: 'הטיוטה עוד לא נשמרה. כתבו נושא ותוכן ואז אפשר לשלוח בדיקה.', // [new copy]
  groupGone: 'הקבוצה שבחרתם נמחקה. בחרו שוב למי לשלוח: הדיוור לא עובר אוטומטית לכל הנרשמים.', // [new copy]
  /** What the lock does, and the only way out. The composer is read-only until then. */
  locked: 'הטיוטה נעולה, ואי אפשר לערוך אותה. כדי לערוך שוב, לחצו "ביטול נעילה".', // [new copy]
  lockedField: 'הטיוטה נעולה. כדי לערוך, לחצו "ביטול נעילה".', // [new copy]
  unlock: 'ביטול נעילה', // [new copy]
  unlocked: 'הנעילה בוטלה.', // [new copy]
} as const;
