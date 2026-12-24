/**
 * apps/api/src/i18n/preferences.he.ts: every word of the preference mails to a reader, and of the line in the footer.
 * Hebrew only for now. Lines stay short and plain: this is read on a small screen and through filtered mail.
 */

export type PreferenceLine = { name: string; about: string; on: boolean };
export type PreferenceState = {
  topics: PreferenceLine[];
  general: boolean;
  /** `DD/MM/YYYY`, or null when there is no break now. */
  pausedUntil: string | null;
  pauseOffered: boolean;
  topicsOnly: boolean;
  /** Choosing is switched off: the one mail that still goes says so. */
  off?: boolean;
};
export type PreferenceChange = { added: string[]; removed: string[]; general: 'on' | 'off' | null; pause: 'set' | 'ended' | null };
export type PreferenceMail = PreferenceState & { change?: PreferenceChange };

export const GENERAL = { name: 'עדכונים כלליים', about: 'כל מה שלא שייך לאחד הנושאים' };

/** The list, numbered in the order the owner chose, with "general" last. The number is what the reader writes back. */
function list(s: PreferenceState): string[] {
  const rows = [...s.topics, { ...GENERAL, on: s.general }];
  return rows.flatMap((r, i) => [
    `${i + 1}. ${r.name}${r.on ? '  (מקבלים)' : ''}`,
    ...(r.about.trim() === '' ? [] : [`   ${r.about}`]),
  ]);
}

function howTo(s: PreferenceState): string[] {
  const n = s.topics.length + 1;
  return [
    'איך עונים: משיבים להודעה הזו,',
    'וכותבים בה רק את המספרים שרוצים.',
    `למשל: 1, ${Math.min(n, 2)}`,
    'מה שלא כתבתם לא יישלח אליכם.',
    '',
    'אפשר לכתוב גם:',
    'הכול - לקבל את כל מה שברשימה.',
    ...(s.pauseOffered ? [s.pausedUntil === null ? 'הפסקה - לא לקבל כלום במשך חודש, ואז לחזור מעצמכם.' : 'חזרה - לסיים את ההפסקה עכשיו.'] : []),
    'הסר - להפסיק לקבל מאיתנו בכלל.',
  ];
}

const pausedLine = (until: string): string => `אתם בהפסקה עד ${until}. עד אז לא נשלח דבר, ואחר כך נחזור מעצמנו.`;
const nothingLine = 'כרגע לא תקבלו מאיתנו הודעות. זו לא הסרה: בחרו נושא כדי לקבל.';

function now(s: PreferenceState): string[] {
  const got = [...s.topics.filter((t) => t.on).map((t) => t.name), ...(s.general ? [GENERAL.name] : [])];
  const lines = got.length === 0 ? ['לא בחרתם כלום.', nothingLine] : ['מה תקבלו:', ...got.map((n) => `- ${n}`)];
  if (got.length > 0 && !s.topics.some((t) => t.on)) {
    lines.push('', s.topicsOnly ? 'לא בחרתם אף נושא. הודעות לכל הרשימה נשלחות רק למי שבחר נושא.' : 'לא בחרתם אף נושא. זו לא הסרה: העדכונים הכלליים ימשיכו להגיע.', 'להסרה מלאה השיבו: הסר');
  }
  if (s.pausedUntil !== null) lines.push('', pausedLine(s.pausedUntil));
  return lines;
}

export function menuMail(business: string, s: PreferenceState): { subject: string; textBody: string } {
  return {
    subject: `${business}: בחרו מה לקבל`,
    textBody: [
      'שלום,',
      `כאן בוחרים אילו הודעות לקבל מאת ${business}.`,
      ...(s.pausedUntil === null ? [] : ['', pausedLine(s.pausedUntil)]),
      '',
      ...list(s),
      '',
      ...howTo(s),
    ].join('\n'),
  };
}

/** The owner switched choosing off: what was chosen still holds, and the way out is said. */
export function offMail(business: string): { subject: string; textBody: string } {
  return {
    subject: `${business}: אי אפשר לשנות את הבחירה כרגע`,
    textBody: [
      'שלום,',
      `כרגע אי אפשר לבחור במייל אילו הודעות לקבל מאת ${business}.`,
      'מה שבחרתם בעבר, אם בחרתם, נשאר בתוקף.',
      '',
      'כדי להפסיק לקבל מאיתנו בכלל, השיבו להודעה הזו: הסר',
    ].join('\n'),
  };
}

export function helpMail(business: string, s: PreferenceState): { subject: string; textBody: string } {
  if (s.off) return offMail(business);
  return {
    subject: `${business}: לא הבנתי, ולא שיניתי כלום`,
    textBody: [
      'שלום,',
      'לא הבנתי את התשובה, ולכן שום דבר לא השתנה.',
      'כדאי לכתוב רק מספרים, בלי משפטים. למשל: 1, 2',
      '',
      ...list(s),
      '',
      ...howTo(s),
    ].join('\n'),
  };
}

export function confirmMail(business: string, s: PreferenceMail): { subject: string; textBody: string } {
  const c = s.change ?? { added: [], removed: [], general: null, pause: null };
  const changed = [
    ...c.added.map((n) => `נוסף: ${n}`),
    ...c.removed.map((n) => `הוסר: ${n}`),
    ...(c.general === 'on' ? [`נוסף: ${GENERAL.name}`] : c.general === 'off' ? [`הוסר: ${GENERAL.name}`] : []),
    ...(c.pause === 'set' && s.pausedUntil !== null ? [`הפסקה עד ${s.pausedUntil}. מה שיישלח בזמן הזה לא יגיע אליכם אחר כך.`] : []),
    ...(c.pause === 'ended' ? ['ההפסקה הסתיימה.'] : []),
  ];
  return {
    subject: changed.length === 0 ? `${business}: הבחירה שלכם נשארה כמו שהיא` : `${business}: הבחירה שלכם עודכנה`,
    textBody: [
      'שלום,',
      ...(changed.length === 0 ? ['קיבלנו את התשובה. לא היה צריך לשנות כלום.'] : ['קיבלנו. זה מה שהשתנה:', ...changed]),
      '',
      ...now(s),
      '',
      'כדי לשנות שוב, שלחו מייל ובו המילה: העדפות',
    ].join('\n'),
  };
}

/** Every sentence we write in these mails, so that a quoted copy of it is never read as the reader's own words. */
export const ownSentences = (business: string, s: PreferenceState): string[] => [
  menuMail(business, s).textBody, helpMail(business, s).textBody, confirmMail(business, s).textBody,
  menuMail(business, { ...s, pausedUntil: null }).textBody,
];

/**
 * Our own sentences that mention leaving, whatever the business or its topics. A quoted copy of one of them, with no quote
 * mark, is not the reader asking to leave.
 */
export const fixedSentences = (): string[] => [
  ...ownSentences('', { topics: [], general: true, pausedUntil: null, pauseOffered: true, topicsOnly: false }),
  offMail('').textBody, footerLines('').join('\n'),
];

/** Under the removal lines of a mailing, when the owner switched the preference centre on. */
export const footerLines = (address: string): string[] => [
  '',
  'רוצים לבחור אילו הודעות לקבל, בלי להסיר? שלחו מייל ריק לכתובת:',
  address,
];

/** In the mail after a sign-up form, to somebody on the list: the topics they had left that a "כן" would bring back, by name. */
export const comingBackLines = (names: readonly string[]): string[] =>
  ['בעבר בחרתם לא לקבל את הנושאים האלה:', ...names.map((n) => `„${n}”`), 'אם תשיבו "כן", תחזרו לקבל אותם.'];
