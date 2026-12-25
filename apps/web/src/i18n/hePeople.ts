/**
 * apps/web/src/i18n/hePeople.ts — every word of the subscribers area: the list and its bulk actions, own fields, history,
 * clean-up, ready-made groups, the profile card. A sentence with a number or a name in it is a FUNCTION, whole, so that
 * another language can order it its own way; nothing here is glued together by a component.
 */
import { formatNumber as num } from '../lib/format.ts';

/** Hebrew: one, two, many. A second language brings its own chooser in its own file. */
const count = (n: number, one: string, two: string, many: (n: string) => string): string => (n === 1 ? one : n === 2 ? two : many(num(n)));
const people = (n: number): string => count(n, 'נרשם אחד', 'שני נרשמים', (x) => `${x} נרשמים`);
const days = (n: number): string => count(n, 'יום אחד', 'יומיים', (x) => `${x} ימים`);

export type FieldKind = 'text' | 'number' | 'date';

export const nav = {
  all: 'כל הנרשמים', smart: 'קבוצות חכמות', groups: 'קבוצות', fields: 'שדות', history: 'היסטוריה', cleanup: 'ניקוי הרשימה',
};

export const list = {
  searchLabel: 'חיפוש לפי שם או כתובת',
  searchPlaceholder: 'שם, או כתובת שהעתקתם',
  search: 'חיפוש',
  sortLabel: 'סדר',
  sorts: { newest: 'חדשים קודם', oldest: 'ותיקים קודם', name: 'לפי שם', email: 'לפי כתובת', last_sent: 'לפי שליחה אחרונה' } as Record<string, string>,
  groupFilter: 'קבוצה', anyGroup: 'כל הקבוצות', noGroupPrefix: (name: string) => `לא בקבוצה: ${name}`,
  fieldFilter: 'שדה', anyField: 'בלי סינון לפי שדה',
  filtersOpen: 'סינון', filtersClose: 'סגירת הסינון', filtersOn: (n: number) => count(n, 'סינון אחד פעיל', 'שני סינונים פעילים', (x) => `${x} סינונים פעילים`),
  clearAll: 'ניקוי הסינון',
  silentChip: (n: number) => `בלי סימן חיים ${days(n)}`,
  remove: (what: string) => `הסרת הסינון: ${what}`,
  columns: 'עמודות', columnsTitle: 'מה להציג ברשימה', columnsHelp: 'הכתובת מוצגת תמיד. הבחירה נשמרת בדפדפן הזה.', columnsReset: 'חזרה לברירת המחדל', done: 'סיום',
  column: {
    email: 'כתובת', name: 'שם', status: 'מצב', groups: 'קבוצות', source: 'איך הצטרפו', joined: 'הצטרפו', confirmed: 'אישרו', last_sent: 'שליחה אחרונה', last_message: 'ההודעה האחרונה',
  } as Record<string, string>,
  moreGroups: (n: number) => `ועוד ${num(n)}`,
  showing: (shown: number, total: number) => (shown >= total ? `מוצגים כל ה־${num(total)}` : `מוצגים ${num(shown)} מתוך ${num(total)}`),
  loadMore: 'טעינת עוד', loadingMore: 'טוענים…', moreFailed: 'לא הצלחנו לטעון עוד. נסו שוב.',
  updating: 'מעדכנים…',
  emptyFilter: 'אף אחד לא מתאים לסינון הזה', emptyFilterBody: 'נסו מילה אחרת, או נקו את הסינון.',
  filterBroken: 'הסינון הזה כבר לא תקין. אולי הקבוצה או השדה נמחקו.',
  yes: 'כן',
};

export const select = {
  one: (who: string) => `בחירת ${who}`,
  page: 'בחירת כל המוצגים',
  bar: 'פעולות על הנבחרים',
  chosen: (n: number) => count(n, 'נבחר נרשם אחד', 'נבחרו שני נרשמים', (x) => `נבחרו ${x} נרשמים`),
  allChosen: (n: number) => count(n, 'נבחר הנרשם היחיד שמתאים', 'נבחרו שני הנרשמים שמתאימים', (x) => `נבחרו כל ${x} הנרשמים שמתאימים`),
  /** Everyone who matches, less the ones the owner unticked. `n` = who is left. */
  allBut: (n: number, out: number) => `${count(n, 'נבחר נרשם אחד', 'נבחרו שני נרשמים', (x) => `נבחרו ${x} נרשמים`)}: כל מי שמתאים, חוץ ${count(out, 'מאחד שהורדתם', 'משניים שהורדתם', (x) => `מ־${x} שהורדתם`)}`,
  chooseAll: (n: number) => `לבחור את כל ה־${num(n)} שמתאימים`,
  clear: 'ביטול הבחירה',
  addToGroup: 'הוספה לקבוצה', removeFromGroup: 'הסרה מקבוצה', export: 'ייצוא לקובץ', unsubscribe: 'הסרה מהרשימה',
  exported: 'הקובץ ירד למחשב.', exportFailed: 'לא הצלחנו להכין את הקובץ. נסו שוב.',
  tooManyOut: (max: number) => `אפשר להוריד ביד עד ${num(max)} מתוך כולם. כדי להוריד יותר, סננו את הרשימה.`,
  tooMany: (max: number) => `אפשר לבחור ביד עד ${num(max)}. כדי לבחור יותר, סננו ובחרו את כל מי שמתאים.`,
};

export type BulkAction = 'add_to_group' | 'remove_from_group' | 'unsubscribe';
export type BulkEffect = { selected: number; changed: number; active: number };
export const bulk = {
  title: { add_to_group: 'הוספה לקבוצה', remove_from_group: 'הסרה מקבוצה', unsubscribe: 'הסרה מהרשימה' } as Record<BulkAction, string>,
  whichGroup: 'לאיזו קבוצה?', fromWhichGroup: 'מאיזו קבוצה?',
  newGroup: 'קבוצה חדשה…', newGroupName: 'שם הקבוצה החדשה', smartNote: 'קבוצות חכמות לא מופיעות כאן: מי שבהן נקבע לפי התנאים.',
  noGroups: 'אין עדיין קבוצות.',
  next: 'המשך', back: 'חזרה', cancel: 'ביטול', close: 'סגירה',
  counting: 'סופרים…',
  summary: (a: BulkAction, e: BulkEffect, group: string): string => {
    const rest = e.selected - e.changed;
    switch (a) {
      case 'add_to_group': return `${people(e.changed)} ייכנסו לקבוצה "${group}".${rest > 0 ? ` ${count(rest, 'אחד כבר בה', 'שניים כבר בה', (x) => `${x} כבר בה`)}.` : ''}`;
      case 'remove_from_group': return `${people(e.changed)} יצאו מהקבוצה "${group}".${rest > 0 ? ` ${count(rest, 'אחד לא בה', 'שניים לא בה', (x) => `${x} לא בה`)}.` : ''}`;
      case 'unsubscribe': return `${people(e.changed)} יוסרו מהרשימה ולא יקבלו יותר דיוורים.${rest > 0 ? ` ${count(rest, 'אחד כבר לא פעיל, ואצלו שום דבר לא ישתנה', 'שניים כבר לא פעילים, ואצלם שום דבר לא ישתנה', (x) => `${x} כבר לא פעילים, ואצלם שום דבר לא ישתנה`)}.` : ''}`;
    }
  },
  stay: 'הם נשארים נרשמים. רק הקבוצה משתנה.',
  joinNote: 'מי שעוד לא אישר את ההרשמה ייכנס לקבוצה, ויקבל דיוורים רק אחרי שיאשר.',
  automationNote: 'אם יש אוטומציה שמתחילה בהצטרפות לקבוצה הזו, היא תתחיל אצל מי שייכנס.',
  unsubscribeNote: 'לא נשלח להם מייל על כך. אי אפשר להחזיר אותם מכאן: רק הם יכולים להירשם שוב.',
  nothing: { add_to_group: 'כולם כבר בקבוצה.', remove_from_group: 'אף אחד מהם לא בקבוצה.', unsubscribe: 'כולם כבר לא פעילים.' } as Record<BulkAction, string>,
  confirm: (a: BulkAction, n: number): string => (a === 'add_to_group' ? `הוספת ${people(n)}` : a === 'remove_from_group' ? `הוצאת ${people(n)}` : `הסרת ${people(n)}`),
  changed: 'הרשימה השתנתה בינתיים. אלה המספרים המעודכנים, אשרו שוב.',
  takesTime: 'ברשימה גדולה זה לוקח כמה שניות. השאירו את החלון פתוח.',
  /** The server stopped half way: who is off the list is fully off, and the rest were not touched. */
  partial: (gone: number, left: number): string => `${count(gone, 'נרשם אחד הוסר', 'שני נרשמים הוסרו', (x) => `${x} נרשמים הוסרו`)}, ו${count(left, 'אחד עוד ברשימה', 'שניים עוד ברשימה', (x) => `־${x} עוד ברשימה`)}: הפעולה נעצרה באמצע.`,
  partialNext: 'אפשר להמשיך מכאן.',
  done: (a: BulkAction, n: number, group: string): string => (a === 'add_to_group' ? `${people(n)} ${n === 1 ? 'נוסף' : 'נוספו'} לקבוצה "${group}".`
    : a === 'remove_from_group' ? `${people(n)} ${n === 1 ? 'הוצא' : 'הוצאו'} מהקבוצה "${group}".` : `${people(n)} ${n === 1 ? 'הוסר' : 'הוסרו'} מהרשימה.`),
};

const KIND: Record<FieldKind, string> = { text: 'טקסט', number: 'מספר', date: 'תאריך' };
export const fields = {
  title: 'שדות',
  lead: 'שדה הוא פרט שאתם שומרים על כל נרשם: עיר, תאריך לידה, מספר לקוח. אפשר לסנן לפיו, לבנות ממנו קבוצה חכמה, ולכתוב אותו בתוך הודעה.',
  create: 'שדה חדש', empty: 'עוד אין שדות משלכם', emptyBody: 'למשל "עיר" כדי לכתוב רק לתושבי בני ברק, או "יום הולדת" כדי לברך בזמן.',
  columns: { name: 'שם', kind: 'סוג', values: 'אצל כמה נרשמים', token: 'איך כותבים בהודעה' },
  kinds: KIND,
  kindHelp: { text: 'מילים, עד 200 תווים', number: 'למשל כמות או מספר ילדים', date: 'למשל 3.12.1985' } as Record<FieldKind, string>,
  values: (n: number) => (n === 0 ? 'עוד אין' : people(n)),
  limit: (used: number, max: number) => `${num(used)} מתוך ${num(max)} שדות`,
  limitReached: (max: number) => `הגעתם ל־${num(max)} שדות. מחקו שדה שאינו בשימוש כדי להוסיף חדש.`,
  linkNote: 'קישור או כתובת מייל בתוך שדה נשמרים אצלכם, אבל לא נכתבים בהודעות: מי שממלא את הפרטים שלו לא אמור להכניס קישור למייל שלכם.',
  whereNote: 'את הערכים ממלאים בכרטיס הנרשם, או בייבוא של קובץ.',
  fallbackSample: 'מילה חלופית',
  copyToken: 'העתקה', copied: 'הועתק. הדביקו בהודעה.',
  nameLabel: 'שם השדה', nameHelp: 'עד 30 תווים, בכל שפה.', kindLabel: 'סוג', kindFixed: 'אי אפשר לשנות את הסוג אחרי שהשדה נוצר.',
  save: 'שמירה', cancel: 'ביטול', rename: 'שינוי שם', renameOf: (n: string) => `שינוי שם: ${n}`, delete: 'מחיקה', deleteOf: (n: string) => `מחיקה: ${n}`,
  renameTitle: 'שינוי שם השדה', renameNote: 'הודעות שכבר כתבתם עם השם הקודם ימשיכו לעבוד.',
  created: (n: string) => `השדה "${n}" נוצר.`, renamed: 'השם שונה.', deleted: (n: string) => `השדה "${n}" נמחק.`,
  deleteTitle: (n: string) => `למחוק את "${n}"?`,
  deletePeople: (n: number) => (n === 0 ? 'לאף נרשם אין ערך בשדה הזה.' : `הערך יימחק אצל ${people(n)}. אי אפשר לשחזר אותו.`),
  deleteBlocked: 'אי אפשר למחוק עדיין. השדה בשימוש כאן:',
  deleteAffected: 'בהודעות האלה יופיע במקומו המילה החלופית:',
  deleteAnyway: 'מחיקת השדה',
  useKinds: { group: 'קבוצה חכמה', broadcast: 'דיוור', automation: 'אוטומציה', template: 'תבנית' } as Record<string, string>,
  untitled: 'בלי נושא',
  countMoved: 'המספר השתנה בינתיים. בדקו שוב לפני המחיקה.',
  loadUse: 'בודקים איפה השדה בשימוש…',
  ownerOnly: 'רק בעל החשבון יכול להוסיף או לשנות שדות.',
};

export const ops = {
  label: 'תנאי', value: 'ערך', days: 'מספר ימים', month: 'חודש',
  list: 'ערכים, אחד בכל שורה', from: 'מ־', to: 'עד', dayMonth: 'יום וחודש', dayMonthPlaceholder: '3.12',
  text: { is: 'הוא', is_not: 'הוא לא', any_of: 'הוא אחד מאלה', none_of: 'הוא אף אחד מאלה', contains: 'מכיל', not_contains: 'לא מכיל', starts: 'מתחיל ב־', not_starts: 'לא מתחיל ב־', not_empty: 'מלא', empty: 'ריק' } as Record<string, string>,
  number: { eq: 'שווה ל־', ne: 'שונה מ־', gt: 'גדול מ־', lt: 'קטן מ־', range: 'בין', not_empty: 'מלא', empty: 'ריק' } as Record<string, string>,
  date: { day_within: 'היום והחודש חלים בימים הקרובים', day_on: 'חל ביום מסוים בשנה', month: 'חל בחודש', on: 'הוא התאריך', before: 'לפני', after: 'אחרי', between: 'בין תאריכים', last_days: 'היה בימים האחרונים', next_days: 'יהיה בימים הקרובים', ago: 'היה בדיוק לפני', not_empty: 'מלא', empty: 'ריק' } as Record<string, string>,
  months: ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'],
  incomplete: 'השלימו את הערך כדי לסנן.',
  noFields: 'אין עדיין שדות. צרו שדה בלשונית "שדות".',
  apply: 'סינון',
};
/** One field condition, in words: a filter chip, or a line of a smart group. */
export function describeField(field: string, op: string, value: string, to = ''): string {
  switch (op) {
    case 'is': case 'eq': return `${field}: ${value}`;
    case 'is_not': case 'ne': return `${field} לא ${value}`;
    case 'any_of': return `${field}: אחד מאלה: ${value}`;
    case 'none_of': return `${field}: אף אחד מאלה: ${value}`;
    case 'contains': return `${field} מכיל "${value}"`;
    case 'not_contains': return `${field} לא מכיל "${value}"`;
    case 'starts': return `${field} מתחיל ב־"${value}"`;
    case 'not_starts': return `${field} לא מתחיל ב־"${value}"`;
    case 'range': case 'between': return `${field} בין ${value} ל־${to}`;
    case 'last_days': return `${field} היה ב־${days(Number(value))} האחרונים`;
    case 'next_days': return `${field} יהיה ב־${days(Number(value))} הקרובים`;
    case 'ago': return `${field} היה בדיוק לפני ${days(Number(value))}`;
    case 'day_on': return `${field} חל ב־${value}, בכל שנה`;
    case 'gt': return `${field} גדול מ־${value}`;
    case 'lt': return `${field} קטן מ־${value}`;
    case 'on': return `${field} ב־${value}`;
    case 'before': return `${field} לפני ${value}`;
    case 'after': return `${field} אחרי ${value}`;
    case 'day_within': return Number(value) === 1 ? `${field} חל היום` : `${field} חל ב־${days(Number(value))} הקרובים`;
    case 'month': return `${field} חל ב${ops.months[Number(value) - 1] ?? value}`;
    case 'empty': return `${field} ריק`;
    default: return `${field} מלא`;
  }
}
export const missingField = 'שדה שנמחק';

export const rules = {
  fieldLabel: 'שדה', chooseField: 'בחרו שדה…',
  fieldGone: 'השדה שבתנאי כבר לא קיים. בחרו שדה אחר.',
};

export const profile = {
  title: 'פרטים', edit: 'עריכה', editTitle: 'עריכת פרטים', name: 'שם', noName: 'עוד לא ידוע', nameHelp: 'השם שמופיע בפנייה בהודעות.',
  empty: 'ריק', save: 'שמירה', cancel: 'ביטול', saved: 'הפרטים נשמרו.', lastSent: 'שליחה אחרונה', neverSent: 'עוד לא נשלח אליו דבר',
  noFields: 'אפשר לשמור כאן גם פרטים משלכם, כמו עיר או תאריך לידה.', toFields: 'יצירת שדה',
  datePlaceholder: '3.12.1985',
  groups: 'קבוצות', noGroups: 'לא נמצא באף קבוצה.', addGroup: 'הוספה לקבוצה', removeGroup: (n: string) => `הסרה מהקבוצה ${n}`, smartHint: 'לפי תנאים',
  added: (n: string) => `נוסף לקבוצה "${n}".`, removed: (n: string) => `הוסר מהקבוצה "${n}".`,
  note: 'הערה פרטית', noteHelp: 'רק אתם רואים אותה. היא לא מופיעה בהודעות, לא בייצוא, ולא אצל העוזר.', noteSave: 'שמירת ההערה', noteSaved: 'ההערה נשמרה.', noteAt: (when: string) => `עודכנה ב־${when}`,
  noteHidden: 'הערות פרטיות מוצגות רק לבעל החשבון.',
};

export type HistoryKey = 'all' | 'imports' | 'exports' | 'bulk' | 'fields';
export const history = {
  title: 'היסטוריה', lead: 'מה נכנס לרשימה, מה יצא ממנה ומה השתנה בה, ומי עשה את זה.',
  tabs: { all: 'הכול', imports: 'ייבוא', exports: 'ייצוא', bulk: 'פעולות על כמה נרשמים', fields: 'שדות' } as Record<HistoryKey, string>,
  empty: 'עוד אין כאן כלום', emptyBody: 'ייבוא של קובץ, ייצוא ופעולות על כמה נרשמים יופיעו כאן.',
  loadMore: 'טעינת עוד',
  by: (who: string) => who, system: 'המערכת',
  importTitle: (source: string) => (source === 'manual_one' ? 'הוספה ידנית' : source === 'file_csv' || source === 'file_xlsx' ? 'ייבוא מקובץ' : 'ייבוא מרשימה שהודבקה'),
  importStatus: {
    uploaded: 'בעיבוד', parsing: 'בעיבוד', staged: 'ממתין לבחירת עמודות', mapped: 'ממתין לבדיקה שלכם', ready: 'ממתין לשליחת ההזמנות',
    committing: 'נכנס עכשיו לרשימה', committed: 'הסתיים', halted: 'נעצר', failed: 'לא הצליח', expired: 'פג לפני שהושלם', cancelled: 'בוטל',
  } as Record<string, string>,
  open: 'פתיחה',
  rows: (n: number) => count(n, 'שורה אחת בקובץ', 'שתי שורות בקובץ', (x) => `${x} שורות בקובץ`),
  facts: {
    invited: (n: number) => count(n, 'הזמנה אחת', 'שתי הזמנות', (x) => `${x} הזמנות`),
    confirmed: (n: number) => count(n, 'אחד אישר', 'שניים אישרו', (x) => `${x} אישרו`),
    waiting: (n: number) => count(n, 'אחד עוד לא אישר', 'שניים עוד לא אישרו', (x) => `${x} עוד לא אישרו`),
    bounced: (n: number) => count(n, 'כתובת אחת חזרה', 'שתי כתובות חזרו', (x) => `${x} כתובות חזרו`),
    declined: (n: number) => count(n, 'אחד סירב', 'שניים סירבו', (x) => `${x} סירבו`),
  },
  skippedTitle: (n: number) => count(n, 'שורה אחת לא נכנסה', 'שתי שורות לא נכנסו', (x) => `${x} שורות לא נכנסו`),
  skippedLater: (n: number) => count(n, 'שורה אחת לא תיכנס', 'שתי שורות לא ייכנסו', (x) => `${x} שורות לא ייכנסו`),
  skipped: {
    already_on_list: 'כבר ברשימה', duplicate_in_file: 'מופיעות פעמיים בקובץ', invalid_syntax: 'כתובת לא תקינה', role_address: 'כתובת כללית של ארגון', platform_domain: 'כתובת של המערכת',
    owner_address: 'הכתובת שלכם', not_invitable: 'לא ניתן להזמין', excluded: 'הוצאתם ביד',
  } as Record<string, string>,
  skippedOther: 'סיבה אחרת',
  exported: (rows: number, all: boolean) => (all ? `ייצוא של כל הרשימה: ${people(rows)}` : `ייצוא של ${people(rows)}`),
  bulk: (action: string, n: number, group: string | null, remaining = 0): string => {
    if (remaining > 0) return bulk.partial(n, remaining);
    const g = group === null ? 'קבוצה שנמחקה' : `הקבוצה "${group}"`;
    return action === 'add_to_group' ? `${people(n)} ${n === 1 ? 'נוסף' : 'נוספו'} אל ${g}` : action === 'remove_from_group' ? `${people(n)} ${n === 1 ? 'הוצא' : 'הוצאו'} מתוך ${g}` : `${people(n)} ${n === 1 ? 'הוסר' : 'הוסרו'} מהרשימה`;
  },
  fieldCreated: (n: string) => `נוצר השדה "${n}"`,
  fieldRenamed: (was: string, n: string) => `השדה "${was}" נקרא עכשיו "${n}"`,
  fieldDeleted: (n: string, k: number) => (k === 0 ? `נמחק השדה "${n}"` : `נמחק השדה "${n}", והערכים שהיו בו אצל ${people(k)}`),
  importFields: (n: number) => `עודכנו פרטים מקובץ אצל ${people(n)} שכבר היו ברשימה`,
};

export const cleanup = {
  title: 'ניקוי הרשימה',
  lead: 'רשימה נקייה מגיעה טוב יותר לתיבות. שום דבר לא נמחק מכאן לבד: אתם בודקים ומחליטים.',
  active: (n: number) => `כרגע יש ברשימה ${n === 1 ? 'נרשם פעיל אחד' : n === 2 ? 'שני נרשמים פעילים' : `${num(n)} נרשמים פעילים`}.`,
  pendingTitle: 'לא אישרו את ההרשמה', pendingNone: 'אין מי שממתין לאישור.',
  pending: (n: number) => count(n, 'נרשם אחד קיבל בקשת אישור ועוד לא ענה. הוא לא מקבל דיוורים.', 'שני נרשמים קיבלו בקשת אישור ועוד לא ענו. הם לא מקבלים דיוורים.', (x) => `${x} נרשמים קיבלו בקשת אישור ועוד לא ענו. הם לא מקבלים דיוורים.`),
  pendingExpiry: (when: string) => `אין צורך לעשות דבר: בקשה שלא נענתה נמחקת מעצמה. הקרובה ביותר ב־${when}.`,
  bouncedTitle: 'כתובות שחזרו', bouncedNone: 'אין כתובות שחזרו.',
  bounced: (n: number) => count(n, 'לכתובת אחת אי אפשר להגיע. כבר הפסקנו לשלוח אליה.', 'לשתי כתובות אי אפשר להגיע. כבר הפסקנו לשלוח אליהן.', (x) => `ל־${x} כתובות אי אפשר להגיע. כבר הפסקנו לשלוח אליהן.`),
  bouncedTip: 'אם אתם מכירים את האנשים, בקשו מהם כתובת חדשה. הם יצטרכו להירשם ממנה בעצמם.',
  silentTitle: 'שקטים זמן רב', silentLabel: 'כמה זמן בלי סימן חיים',
  silentRanges: { 90: 'שלושה חודשים', 180: 'חצי שנה', 365: 'שנה', 730: 'שנתיים' } as Record<number, string>,
  silentNone: 'אין מי ששקט כל כך הרבה זמן.',
  silent: (n: number, range: string) => count(n, `נרשם פעיל אחד לא ביקש קובץ ולא כתב לכתובות שלנו כבר ${range}.`, `שני נרשמים פעילים לא ביקשו קובץ ולא כתבו לכתובות שלנו כבר ${range}.`, (x) => `${x} נרשמים פעילים לא ביקשו קובץ ולא כתבו לכתובות שלנו כבר ${range}.`),
  silentHonest: 'שקט הוא לא הוכחה. אנחנו לא מודדים פתיחות, ותשובות שמגיעות ישר לתיבה שלכם לא עוברות דרכנו. ייתכן שהם קוראים כל מייל.',
  silentAdvice: 'לפני שמסירים מישהו, כדאי לשאול. הכינו קבוצה, שלחו אליה הודעת פרידה קצרה, והשאירו את מי שעונה.',
  show: 'הצגה ברשימה', makeGroup: 'יצירת קבוצה חכמה', openGroup: 'פתיחת הקבוצה', write: 'כתיבת הודעת פרידה', groupName: (range: string) => `שקטים כבר ${range}`,
  groupMade: (n: string) => `הקבוצה "${n}" מוכנה. בחרו אותה כששולחים את ההודעה.`,
};

export const smart = {
  lead: 'קבוצה חכמה מתעדכנת לבד: מי שמתאים לתנאים נכנס, ומי שכבר לא מתאים יוצא.',
  suggestionsTitle: 'קבוצות מוכנות', suggestionsHelp: 'לחיצה אחת, והקבוצה נוצרת. אפשר גם לשנות את התנאים לפני כן, או אחר כך.',
  adapt: 'התאמה', adaptOf: (n: string) => `התאמה של ${n} לפני היצירה`,
  mine: 'הקבוצות החכמות שלכם', none: 'עוד אין קבוצות חכמות', noneBody: 'התחילו מאחת הקבוצות המוכנות, או בנו תנאים משלכם.',
  synced: 'עודכנה לאחרונה', newSmart: 'קבוצה חכמה חדשה', create: 'יצירה', created: (n: string) => `הקבוצה "${n}" נוצרה.`, createOf: (n: string) => `יצירת הקבוצה ${n}`, exists: 'כבר יצרתם', existsOf: (n: string) => `כבר יצרתם. פתיחת הקבוצה ${n}`,
  matching: (n: number) => (n === 0 ? 'אף אחד כרגע' : people(n)),
  /** `day_week:<id>` arrives as `day_week` with the field beside it. */
  items: {
    new_month: { name: 'חדשים החודש', why: 'הצטרפו ב־30 הימים האחרונים. זמן טוב להציג את עצמכם.' },
    asked_files: { name: 'קיבלו קבצים שביקשו', why: 'ביקשו וקיבלו מכם לפחות קובץ אחד. הם קוראים ומגיבים.' },
    never_asked: { name: 'עוד לא קיבלו קובץ', why: 'לא קיבלו מכם אף קובץ לפי בקשה. אולי לא ידעו שאפשר. ספרו להם איך מבקשים.' },
    active_quarter: { name: 'פעילים ברבעון האחרון', why: 'קיבלו קובץ שביקשו או כתבו לכתובות שלנו ב־90 הימים האחרונים.' },
    never_mailed: { name: 'עוד לא קיבלו דיוור', why: 'הצטרפו, ועדיין לא נשלח אליהם דיוור או מייל של אוטומציה. שווה להתחיל.' },
    not_mailed: { name: 'מחכים לשמוע מכם', why: 'ברשימה כבר חודשיים, ולא נשלח אליהם דיוור או מייל של אוטומציה ב־60 הימים האחרונים.' },
    full_boxes: { name: 'תיבות מלאות או לא זמינות', why: 'לפחות שלוש הודעות אליהם נדחו זמנית ב־90 הימים האחרונים. כדאי לברר איתם בדרך אחרת.' },
    silent: { name: 'בלי סימן חיים חצי שנה', why: 'לא ביקשו קובץ ולא כתבו לכתובות שלנו. ייתכן שהם קוראים בשקט.' },
  } as Record<string, { name: string; why: string }>,
  dayWeek: (field: string, birthday: boolean) => (birthday
    ? { name: 'יום הולדת השבוע', why: 'חוגגים היום או בששת הימים הבאים. ברכה קטנה נזכרת.' }
    : { name: `השבוע: ${field}`, why: `"${field}" חל היום או בששת הימים הבאים, בכל שנה.` }),
};

export const importing = {
  fieldsGroup: 'השדות שלכם', newField: 'שדה חדש…', twoField: 'שתי עמודות מכוונות לאותו שדה. השאירו רק אחת.',
  mappingGone: 'אחד השדות נמחק בינתיים. בחרו שוב.',
  issues: (field: string, n: number) => count(n, `בשדה "${field}" תא אחד לא נקרא, והוא יישאר ריק.`, `בשדה "${field}" שני תאים לא נקראו, והם יישארו ריקים.`, (x) => `בשדה "${field}" ${x} תאים לא נקראו, והם יישארו ריקים.`),
  issuesHelp: 'במספר כותבים ספרות בלבד, ובתאריך קודם היום: 3.12.1985.',
  existingTitle: (n: number) => count(n, 'נרשם אחד מהקובץ כבר ברשימה', 'שני נרשמים מהקובץ כבר ברשימה', (x) => `${x} נרשמים מהקובץ כבר ברשימה`),
  existingBody: 'אפשר לעדכן אצלם את השדות לפי הקובץ. ערך מהקובץ מחליף ערך קיים, תא ריק לא מוחק, ומצב ההרשמה שלהם לא משתנה.',
  existingAction: 'עדכון הפרטים שלהם', existingDone: (n: number) => `עודכנו הפרטים של ${people(n)}.`, existingWas: (when: string) => `הפרטים שלהם עודכנו ב־${when}.`,
  existingNone: 'אין בקובץ פרטים לעדכן אצלם.',
};

export const lint = {
  noFallback: (token: string) => ({ what: `השדה ${token} נשאר ריק אצל מי שאין לו ערך בו.`, why: 'המשפט שלו ייראה חסר.', fix: `הוסיפו מילים חלופיות אחרי קו מפריד, למשל ${token.replace(/\s*\|?\s*\}$/, '')}|מילים אחרות}.` }),
};

export const insert = {
  title: 'להוסיף פרט של הנמען', orField: 'או שדה משלכם', noField: 'לא נבחר',
  fallbackField: 'מה לכתוב כשאין לנו את הפרט הזה?',
  noFallback: 'בלי מילה חלופית יישאר רווח אצל מי שאין לו את הפרט.',
};

/** Server codes. The server never sends a sentence. */
export const errors: Record<string, string> = {
  field_name_required: 'כתבו שם לשדה.', field_name_too_long: 'השם ארוך מדי. עד 30 תווים.', field_name_letters: 'השם יכול להכיל אותיות, ספרות, רווחים ומקף, ולפחות אות אחת.',
  field_name_reserved: 'השם הזה שמור למערכת. בחרו שם אחר.', field_name_taken: 'כבר יש שדה בשם הזה.', field_kind_required: 'בחרו סוג.',
  field_limit: 'הגעתם למספר השדות המרבי.', field_renamed_too_often: 'השדה הזה שינה שם יותר מדי פעמים. צרו שדה חדש.', not_found: 'זה כבר לא קיים. רעננו את הדף.', field_not_found: 'השדה כבר לא קיים.', field_in_use: 'השדה בשימוש, ולכן אי אפשר למחוק אותו עדיין.',
  review_changed: 'משהו השתנה בינתיים. בדקו שוב.',
  name_too_long: 'השם ארוך מדי.', note_too_long: 'ההערה ארוכה מדי.', filter_invalid: 'הסינון הזה לא תקין.', nothing_selected: 'לא נבחר אף אחד.',
  unknown_subscribers: 'חלק מהנבחרים כבר לא ברשימה. בחרו שוב.', group_required: 'בחרו קבוצה.', group_is_smart: 'זו קבוצה חכמה. מי שבה נקבע לפי התנאים.', group_archived: 'הקבוצה בארכיון.', group_not_saved: 'שמרו קודם את הקבוצה.',
  suggestion_gone: 'ההצעה הזו כבר לא זמינה.', group_group_limit: 'הגעתם למספר הקבוצות המרבי.', nothing_to_update: 'אין בקובץ פרטים לעדכן אצלם.',
  owner_only: 'רק בעל החשבון יכול לעשות את זה.', rule_field_not_found: rules.fieldGone,
};
/** A field name that is taken because another field used to be called that. */
export const takenBefore = (now: string): string => `כך נקרא קודם השדה "${now}", והודעות ישנות עוד משתמשות בשם. בחרו שם אחר.`;
export const valueProblem: Record<string, string> = {
  too_long: 'ארוך מדי. עד 200 תווים.', not_a_number: 'כתבו מספר בלבד.', not_a_date: 'כתבו תאריך, קודם היום: 3.12.1985.',
};
export const saveFailed = 'לא הצלחנו לשמור. נסו שוב.';
export const loadFailed = 'לא הצלחנו לטעון.';
export const retry = 'ניסיון נוסף';
