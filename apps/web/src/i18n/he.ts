/**
 * apps/web/src/i18n/he.ts — every Hebrew string in the product, in one file.
 *
 * There is no second language and there will not be one: UX flows §0 constraint 2 is
 * "No English strings anywhere in the product UI". This file is not an i18n layer, it is a
 * **copy deck** — the reason it exists is that a designer must be able to read the status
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

// ---------------------------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------------------------

export type Slots = Record<string, unknown>;

/**
 * Split a template on its `{slot}` markers and substitute. Returns parts, never a joined string,
 * so a slot whose value is a React element survives.
 */
export function interpolate(template: string, slots: Slots = {}): unknown[] {
  const parts: unknown[] = [];
  let index = 0;
  const pattern = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template)) !== null) {
    if (match.index > index) parts.push(template.slice(index, match.index));
    // An unknown slot renders as the literal marker rather than as `undefined`: a visible
    // `{fileName}` is a bug report; a silent blank is a sentence that lies.
    parts.push(match[1]! in slots ? slots[match[1]!] : match[0]);
    index = match.index + match[0].length;
  }
  if (index < template.length) parts.push(template.slice(index));
  return parts;
}

// ---------------------------------------------------------------------------------------------
// Navigation & shell (§1.1)
// ---------------------------------------------------------------------------------------------

export const nav = {
  home: 'בית',
  subscribers: 'נרשמים',
  broadcasts: 'דיוורים',
  files: 'קבצים',
  inbound: 'יומן נכנס',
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
  stale: 'בדיקה אחרונה לפני זמן מה',
  unknown: 'לא הצלחנו לבדוק כרגע. אנחנו מנסים שוב.',
  lastCheck: 'בדיקה אחרונה {when}',
  neverYet: 'עוד לא הגיעה שום הודעה',
} as const;

// ---------------------------------------------------------------------------------------------
// The consent vocabulary (§2.2) — CLOSED. The frontend must not invent variants.
// ---------------------------------------------------------------------------------------------

export type StatusKey = 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED' | 'QUARANTINED';

export const status: Record<StatusKey, { word: string; meaning: string }> = {
  ACTIVE: { word: 'פעיל', meaning: 'אישר הצטרפות ומקבל דיוורים.' },
  PENDING: {
    word: 'ממתין לאישור',
    meaning: 'קיבל בקשת אישור ועדיין לא השיב "כן". לא יקבל דיוורים.',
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
      label: 'ממתינים לאישור',
      meaning: 'קיבלו בקשת אישור ועדיין לא השיבו "כן". לא יקבלו דיוור.',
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
  'subscribe.expired': 'בקשת ההצטרפות של {who} פגה אחרי {days} ימים ללא אישור. לא נוסף לרשימה.',
  'subscribe.clarification_sent': 'לא הצלחנו לקרוא את התשובה של {who}. ביקשנו ממנו להשיב "כן" בלבד.',
  unsubscribe: '{who} ביקש להסיר את עצמו. הסרנו מיד ושלחנו אישור.',
  'inbound.quarantined': 'הודעה מ{who} נחסמה: לא הצלחנו לאמת שהיא נשלחה באמת מהכתובת הזו. לא בוצעה שום פעולה.',
  'inbound.rate_limited': 'הודעות מ{who} נחסמו זמנית: יותר מדי בקשות בזמן קצר.',
  'broadcast.sent': 'הדיוור "{subject}" נשלח ל-{n} נרשמים.',
  'broadcast.settled': 'הדיוור "{subject}": {delivered} נמסרו, {bounced} חזרו, {complained} סומנו כספאם.',
  'broadcast.cancelled': 'שליחת הדיוור "{subject}" בוטלה. לא יצאה אף הודעה.',
  'broadcast.failed': 'הדיוור "{subject}" נכשל. {n} הודעות לא יצאו.',
  'file.attached': '{who} ביקש את "{fileName}". שלחנו אליו כקובץ מצורף.',
  'file.shared': '{who} ביקש את "{fileName}". שיתפנו איתו בגוגל דרייב.',
  'file.confirm_sent': 'כתובת שאיננו מכירים ביקשה את "{fileName}". שלחנו בקשת אישור לפני שליחה.',
  'file.quarantined': 'בקשה לקובץ נחסמה: לא הצלחנו לאמת שהמייל נשלח באמת מהכתובת שהוצגה.',
  'file.rate_limited': 'בקשה לקובץ נחסמה: יותר מדי בקשות מאותה כתובת בשעה האחרונה.',
  // PRD §8's auto-duplication: naming it in plain Hebrew turns a scary event into evidence of
  // competence. Left unexplained it is exactly the invisible machinery that erodes trust.
  'file.copy_rotated': '"{fileName}" הגיע למכסת השיתופים של גוגל. יצרנו עותק חדש אוטומטית — הנמענים לא הרגישו בכלום.',
  'file.approved': 'אישרתם את הבקשה של {who} לקבל את "{fileName}".',
  'file.rejected': 'דחיתם את הבקשה של {who} לקבל את "{fileName}".',
};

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
    ACTIVE: 'פעילים', PENDING: 'ממתינים לאישור', UNSUBSCRIBED: 'הוסרו',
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
} as const;

// ---------------------------------------------------------------------------------------------
// Broadcasts (§2.4, §2.5)
// ---------------------------------------------------------------------------------------------

export const broadcasts = {
  title: 'דיוורים',
  newBroadcast: 'דיוור חדש',
  writeFirst: 'כתיבת הדיוור הראשון',
  columns: {
    subject: 'נושא', sentAt: 'נשלח ב-', recipients: 'נמענים',
    delivered: 'נמסרו', bounced: 'חזרו', complained: 'תלונות', status: 'סטטוס',
  },
  statuses: {
    draft: 'טיוטה', scheduled: 'מתוזמן', sending: 'בשליחה', paused: 'מושהה',
    sent: 'נשלח', cancelled: 'בוטל', failed: 'נכשל',
  } as Record<string, string>,
  sendingProgress: 'נשלחו {sent} מתוך {total}.',
  sendingEta: 'השליחה נמשכת ותסתיים בערך ב-{when}.',
  // F6: on the free tier a 1,000-person broadcast is a four-day operation, and we do not know
  // the schedule until the send scheduler exists. Saying so beats inventing an ETA.
  sendingNoEta: 'השליחה ממשיכה ברקע. נעדכן כאן כשתסתיים.',

  reportHeadline: 'הדיוור נשלח ל-{n} נרשמים. {delivered} הגיעו ליעדם.',
  outcomes: {
    delivered: { label: 'נמסרו', meaning: 'שרת הדואר של הנמען קיבל את ההודעה.' },
    bounced: { label: 'חזרו', meaning: 'הכתובת לא קיימת או התיבה מלאה. הוסרו אוטומטית מהרשימה.' },
    complained: { label: 'סומנו כספאם', meaning: 'הנמען סימן את ההודעה כספאם. הסרנו אותו כדי לשמור על המסירה של כולם.' },
    queued: { label: 'ממתינות', meaning: 'עדיין בדרך.' },
  },
  // Naming the absence is a trust move; a silent gap reads as a missing feature (§2.5).
  noOpens: 'אין כאן "נפתחו" ו"הוקלקו". תוכנות הסינון חוסמות את המדידה הזו, ולכן היא הייתה משקרת לכם.',
  whatTheyGot: 'מה הנמענים קיבלו',
  whoDidntGet: 'מי לא קיבל',
  suppressionNote: 'כתובות שחזרו הוסרו אוטומטית מהרשימה כדי שהדיוורים הבאים ימשיכו להגיע לשאר.',
  sendVerification: 'אימות שליחה',
  unsubscribesHere: 'הסרות בעקבות הדיוור הזה',
  cancelWindow: 'הדיוור יישלח בעוד {n} שניות.',
  cancelSend: 'ביטול שליחה',
  cancelledToast: 'השליחה בוטלה. שום הודעה לא נשלחה.',
  cancelFailed: 'לא הצלחנו לבטל את השליחה.',
} as const;

/** §2.4 — the composer, and the lint that gates it (AC-B4). */
export const composer = {
  title: 'כתיבת דיוור',
  recipients: 'נמענים',
  recipientsCount: '{n} נרשמים פעילים',
  // AC-S4 rendered as UI. There is no recipient picker, by construction (AC-B1).
  recipientsExcluded: '{n} ממתינים לאישור לא ייכללו.',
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
  lintClean: 'בדיקת התאמה לסינון ✔ עברה',
  lintShow: 'הצגה',
  lintHide: 'סגירה',
  lintBlocking: { one: 'חסימה אחת', two: 'שתי חסימות', many: '{n} חסימות' },
  lintWarnings: { one: 'אזהרה אחת', two: 'שתי אזהרות', many: '{n} אזהרות' },
  lintAck: 'אני מודע/ת לאזהרות ורוצה לשלוח בכל זאת.',
  lintShowInMessage: 'הצגה בהודעה',
  severity: { block: 'חסימה', warn: 'אזהרה' },
  send: 'שליחה',
  sendDisabledReason: 'לא ניתן לשלוח כל עוד יש חסימה.',
  emptyDisabledReason: 'התחילו לכתוב נושא או תוכן.',
  lintNotRunYet: 'טרם בוצעה בדיקת סינון.',
  confirmTitle: 'לשלוח את "{subject}"?',
  confirmFields: {
    recipients: 'נמענים', excluded: 'לא ייכללו', sentAs: 'נשלח בשם',
    repliesTo: 'תשובות יגיעו אל', removal: 'הסרה', lint: 'בדיקת סינון',
  },
  confirmRemoval: 'כל נמען יוכל להשיב "הסר" ויוסר מיד',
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
  scheduleFailed: 'לא הצלחנו לתזמן את הדיוור. נסו שוב.',
  // AC-B4/AC-B6 refusals: `schedule` returns these as a plain value, not an HTTP error, so the
  // composer can name exactly what stopped the send (never a generic "something went wrong").
  scheduleRefusal: {
    lint_blocking: 'לא ניתן לשלוח — יש חסימה בבדיקת הסינון. תקנו אותה ונסו שוב.',
    warnings_not_acknowledged: 'יש לאשר את האזהרות למטה לפני השליחה.',
    labelling_incomplete:
      'חסרים פרטי הזיהוי הנדרשים על פי חוק (סימון פרסומת, זהות השולח או הוראת הסרה). '
      + 'השלימו אותם בהגדרות ונסו שוב.',
  } as Record<string, string>,
} as const;

// ---------------------------------------------------------------------------------------------
// Files (§2.6, §2.7) — audience labels, never vendor names (§3.1 r4)
// ---------------------------------------------------------------------------------------------

export const files = {
  title: 'קבצים',
  upload: 'העלאת קובץ',
  columns: { name: 'שם הקובץ', size: 'גודל', uploadedAt: 'הועלה ב-', recipients: 'נשלח ל-' },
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
  replyInstruction: 'השיבו להודעה הזו — והקובץ יישלח אליכם למייל.',
  orSendBlank: 'אפשר גם לשלוח מייל ריק לכתובת:',

  howItArrives: 'איך הקובץ יגיע לנמענים',
  howFiltered: 'לוחץ על הקישור ורואה את הקובץ. בלי שום מייל נוסף.',
  howEmailOnly:
    'משיב להודעה, ותוך רגע מקבל את הקובץ במייל — כקובץ מצורף, או כשיתוף פרטי בגוגל דרייב '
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
  auditHeadline: 'הקובץ "{fileName}" נשלח ל-{recipients} כתובות. {denied} בקשות נדחו.',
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
    unsub: 'בקשת הסרה', bare: 'הודעה כללית',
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
  // §2.8's security-load-bearing rule, said out loud on the screen it governs.
  quarantineNoApprove:
    'אין כאן אפשרות "לאשר בכל זאת". הודעה שלא הצלחנו לאמת לא תופעל בשום מקרה.',
  quarantineDelete: 'מחיקה',
  quarantineReport: 'דיווח לתמיכה',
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
  identityLineHelp: 'החוק מחייב שכל דיוור פרסומי יזהה את השולח ויכלול דרך יצירת קשר.',
  identityLineRequired: 'בלי הפרטים האלה לא ניתן לשלוח דיוור.',
  commercialLabel: 'סימון הודעות פרסומיות',
  commercialLabelHelp: 'יוסיף "פרסומת" בתחילת הנושא של כל דיוור.',
  commercialLabelNote:
    'ארגונים ללא כוונת רווח ששולחים תוכן שאינו פרסומי עשויים לנהוג אחרת. במקרה של ספק — '
    + 'התייעצו עם עורך דין.',
  welcomeText: 'פסקה אישית במייל ברוכים הבאים',
  welcomeTextHelp: 'עד {n} תווים. בלי קישורים — אצל חלק מהנמענים הם לא ייפתחו.',
  ownDomain: 'דומיין משלכם',
  comingSoon: 'בקרוב',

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
  footerPreview: 'כך תיראה תחתית הדיוור',

  // D9 — built. A real toggle, same pattern as commercialLabel above.
  digestEnabledLabel: 'סיכום יומי במייל',
  digestEnabledHelp:
    'מייל יומי עם מה שקרה ב-24 השעות האחרונות: הרשמות חדשות, דיוורים שנשלחו, בקשות לקבצים '
    + 'והודעות שנחסמו. שימושי במיוחד אם אין גישה נוחה למסך הבית.',
  digestHourLabel: 'שעת השליחה (שעון ישראל)',
  digestHourHelp: 'שעה עגולה, 0 עד 23. ברירת המחדל: 08:00.',

  addressSubscribe: 'לקבלת הרשמות. אפשר לפרסם אותה בכל מקום.',
  addressBare: 'כתובת כללית. גם בקשות הסרה שמגיעות אליה מטופלות.',
  accountEmail: 'כתובת הכניסה שלכם',
  saved: 'השינויים נשמרו.',
  save: 'שמירה',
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
    title: 'לא הגיע דבר ב-{days} הימים האחרונים.',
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
  broadcasts: { title: 'עוד לא שלחתם דיוור.', body: 'הדיוור יגיע רק ל-{n} הנרשמים שאישרו.' },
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
