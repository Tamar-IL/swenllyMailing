/**
 * apps/api/src/i18n/people.he.ts — the words the SERVER itself writes for the subscribers area, in Hebrew.
 *
 * Only what cannot be worded by the client: the filter check's sentences (they are stored with the message) and the
 * downloaded file's column names. Everything else leaves the server as a code. A second language is a second file with
 * the same shape.
 */
export const LINT_FIELDS_HE = {
  noFallback: (field: string): string =>
    `השדה ${field} נשאר ריק אצל נמען שלא רשמתם לו ערך. · המשפט אצלו ייקרא חסר. · הוסיפו מילים חלופיות אחרי קו מפריד, למשל ${field.replace(/\s*\|?\s*\}$/, '|מילים אחרות}')}.`,
  unknown: (field: string): string =>
    `אין אצלכם שדה בשם ${field.replace(/\|.*\}$/, '}')}. · הנמענים יראו את המילים החלופיות, או את הסוגריים כמו שהם. · בחרו שדה מהרשימה, או מחקו את הסוגריים.`,
};

export const EXPORT_HE = {
  header: { email: 'אימייל', name: 'שם', status: 'סטטוס', source: 'מקור', joined: 'הצטרפות', left: 'הסרה', groups: 'קבוצות' },
  status: { ACTIVE: 'פעיל', PENDING: 'ממתין לאישור', UNSUBSCRIBED: 'הוסר', BOUNCED: 'כתובת לא תקינה' } as Record<string, string>,
  source: { import: 'ייבוא', inbound_email: 'הצטרפות במייל', dashboard: 'הוספה ידנית', web_form: 'טופס הרשמה', self_test: 'בדיקה' } as Record<string, string>,
};
