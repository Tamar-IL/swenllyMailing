/**
 * apps/web/src/i18n/heFlows.ts — the Hebrew of automation flows: conditions, stopping, actions, triggers, the trial and the
 * ready recipes. Every joined sentence and every plural is a function here, so another language replaces this file and
 * nothing else. [new copy] awaiting register review.
 */
import { formatNumber, plural } from '../lib/format.ts';

const GONE = '(לא קיים יותר)';
const q = (name: string | null): string => (name === null ? GONE : `"${name}"`);
const people = (n: number): string => plural(n, { one: 'אדם אחד', two: 'שני אנשים', many: '{n} אנשים' });

const UNITS = {
  days: { one: 'יום', two: 'יומיים', many: '{n} ימים' },
  hours: { one: 'שעה', two: 'שעתיים', many: '{n} שעות' },
  minutes: { one: 'דקה', two: 'שתי דקות', many: '{n} דקות' },
};
/** "יום ושעתיים". */
export function duration(days: number, hours: number, minutes: number): string {
  const parts = [days && plural(days, UNITS.days), hours && plural(hours, UNITS.hours), minutes && plural(minutes, UNITS.minutes)].filter((x): x is string => typeof x === 'string');
  const last = parts.at(-1)!;
  return parts.length === 1 ? last : `${parts.slice(0, -1).join(', ')} ו${/^\d/.test(last) ? '־' : ''}${last}`;
}
/** "אחרי יום ושעתיים". */
export const afterDelay = (days: number, hours: number, minutes: number): string => `אחרי ${duration(days, hours, minutes)}`;
/** `null` = no wait at all. */
const fromStart = (time: string | null): string => (time === null ? 'מיד בהתחלה' : `${time} אחרי ההתחלה`);

const days = (n: number): string => plural(n, UNITS.days);
export const trigger = {
  left_group: 'יוצאים מקבוצה',
  field_set: 'פרט של נרשם מתמלא או משתנה',
  form_confirmed: 'מאשרים הצטרפות דרך טופס מסוים',
  date_offset: 'ימים לפני תאריך אישי, או אחריו',
  quiet: 'לא שומעים מהם זמן מה',
  sections: { people: 'הצטרפות ועזיבה', details: 'קבצים ופרטים', dates: 'תאריכים וזמן' },
  valueLabel: 'לאיזה ערך (לא חובה)',
  valueHelp: 'ריק פירושו כל ערך חדש. מחיקה של הפרט לא מתחילה כלום.',
  anyFieldLabel: 'איזה פרט',
  noAnyFields: 'אין עדיין שדות משלכם.',
  formLabel: 'איזה טופס',
  noForms: 'אין עדיין טפסים.', goForms: 'לטופסי ההצטרפות',
  daysLabel: 'כמה ימים',
  sideLabel: 'לפני התאריך או אחריו',
  sides: { before: 'ימים לפני התאריך', on: 'ביום עצמו', after: 'ימים אחרי התאריך' } as Record<string, string>,
  quietLabel: 'אחרי כמה ימים בלי סימן',
  daysNeeded: (min: number, max: number): string => `הזינו מספר ימים, מ־${formatNumber(min)} עד ${formatNumber(max)}.`,
  sentenceLeft: (group: string | null): string => `כשמישהו יוצא מהקבוצה ${q(group)}`,
  sentenceField: (field: string | null, value: string | null): string => (value === null ? `כשהפרט ${q(field)} מתמלא או משתנה` : `כשהפרט ${q(field)} נקבע ל־"${value}"`),
  sentenceForm: (form: string | null): string => `כשמישהו מאשר הצטרפות דרך הטופס ${q(form)}`,
  sentenceOffset: (field: string | null, n: number): string => (n === 0 ? `ביום של ${q(field)}` : `${days(Math.abs(n))} ${n < 0 ? 'לפני' : 'אחרי'} ${q(field)}`),
  sentenceQuiet: (n: number): string => `כשעברו ${days(n)} בלי סימן חיים`,
  leftWho: 'גם מי שאתם הוצאתם, וגם מי שיצא בעצמו. מי שהפסיק לקבל את הנושא של הקבוצה לא יקבל מכאן הודעות, אבל עדכון אליכם כן יישלח.',
  fieldWho: 'לא משנה איך הפרט השתנה: בטופס, בייבוא, ביד או בשלב של אוטומציה אחרת. שמירה של אותו ערך שוב לא נחשבת.',
  formOwner: 'רק הבעלים בוחרים באיזה טופס מדובר.',
  formWho: 'גם מי שכבר היה ברשימה ואישר שוב דרך הטופס הזה.',
  offsetWho: 'גם מי שכבר ברשימה היום, אם היום שלו עוד לא עבר. מתחיל ב־9:00 בבוקר, פעם אחת לכל תאריך. אם התאריך של אדם משתנה, סופרים מהתאריך החדש. אבל אם כבר יצאה אליו הודעה, תיקון של פחות משבוע בתאריך (או פחות ממספר הימים שקבעתם, אם הוא גדול משבוע, ולכל היותר שלושה שבועות) לא מתחיל שוב.',
  offsetRest: 'בשבתות ובחגים השליחה ממתינה, ולכן הודעה שנקבעה ליום לפני התאריך יכולה לצאת גם אחריו. כדאי להשאיר כמה ימים.',
  quietWho: 'סימן חיים הוא בקשת קובץ, הצטרפות, או מייל לכתובת המערכת שלכם. מענה אוטומטי לא נחשב. תשובות שאנשים כותבים לתיבה הפרטית שלכם לא נראות כאן, ואנחנו לא עוקבים אחרי פתיחת הודעות.',
  quietNew: 'רק מי שיגיע למספר הימים הזה אחרי ההפעלה. מי שכבר שקט יותר מזה היום לא יקבל דבר.',
  any_file_requested: 'מבקשים קובץ כלשהו',
  fixed_date: 'מגיע תאריך שקבעתם, לכל מי שברשימה',
  yearly_date: 'מגיע תאריך אישי, כל שנה מחדש',
  dateLabel: 'תאריך',
  timeLabel: 'שעה',
  zone: 'לפי שעון ישראל.',
  dateNeeded: 'בחרו תאריך ושעה שעוד לא עברו.',
  fieldLabel: 'איזה תאריך',
  noFields: 'רוצים לברך ביום הולדת או ביום נישואין? צריך קודם שדה תאריך אצל הנרשמים.', goFields: 'לשדות שלי',
  sentenceAnyFile: 'כשנרשם פעיל מבקש קובץ כלשהו',
  sentenceDate: (when: string | null): string => (when === null ? 'בתאריך שקבעתם' : `ב${when}, לכל מי שברשימה`),
  sentenceYearly: (field: string | null): string => `כל שנה, ביום של ${q(field)}`,
  dateWho: (n: number | null): string => (n === null ? 'יישלח לכל מי שיהיה ברשימה בתאריך הזה, גם למי שכבר רשום היום.'
    : `יישלח לכל מי שיהיה ברשימה בתאריך הזה, גם למי שכבר רשום היום. כרגע: ${people(n)}.`),
  yearlyWho: 'כל אדם מקבל את הסדרה פעם בשנה, ב־9:00 בבוקר של היום שלו. מי שנולד ב־29 בפברואר מקבל ב־28 כשאין יום כזה.',
  datePast: 'התאריך שקבעתם כבר עבר. בחרו תאריך חדש.',
} as const;

export const step = {
  kinds: {
    message: 'הודעה במייל', check: 'תנאי', add_to_group: 'הוספה לקבוצה', remove_from_group: 'הוצאה מקבוצה', move_to_group: 'העברה בין קבוצות',
    set_field: 'מילוי פרט', clear_field: 'ניקוי פרט', notify_owner: 'עדכון אליכם',
  } as Record<string, string>,
  kindHelp: {
    message: 'כותבים כאן, ומעצבים אחר כך.', check: 'שואלים שאלה, וממשיכים בדרך אחרת לכן וללא.', add_to_group: 'האדם מצטרף לקבוצה שתבחרו, ונשאר גם בקבוצות שבהן הוא כבר נמצא.',
    move_to_group: 'האדם יוצא מקבוצה אחת ומצטרף לאחרת.', set_field: 'כותבים ערך באחד השדות שלכם.', clear_field: 'מוחקים את הערך מאחד השדות שלכם.',
    remove_from_group: 'האדם יוצא מקבוצה שתבחרו. הוא נשאר ברשימה.', notify_owner: 'תקבלו מייל עם הכתובות של מי שהגיע לכאן. לכל היותר מייל אחד בשעה.',
  } as Record<string, string>,
  add: 'הוספת שלב',
  addInPath: (path: string, question: string): string => `הוספת שלב למי שהתשובה שלו ${path}: ${question}`,
  dialogTitle: 'שלב חדש',
  editTitle: 'עריכת השלב',
  kindLegend: 'מה קורה בשלב הזה',
  added: 'השלב נוסף.',
  duplicate: 'שכפול', duplicated: 'השלב שוכפל. קבעו כמה מחכים לפניו.',
  duplicatedWay: 'התנאי שוכפל עם מה שבתוכו. קבעו כמה מחכים לפניו.',
  broken: { group: 'הקבוצה הועברה לארכיון, נמחקה או הפכה לחכמה. בחרו קבוצה אחרת.', file: 'הקובץ כבר לא קיים. בחרו קובץ אחר.', field: 'השדה כבר לא קיים. בחרו שדה אחר.', message: 'ההודעה כבר לא קיימת. בחרו הודעה אחרת.' } as Record<string, string>,
  edit: 'עריכה',
  remove: 'הסרה',
  removeTitle: 'הסרת השלב',
  removeConfirm: (what: string): string => `להסיר את השלב "${what}"?`,
  removed: 'השלב הוסר.',
  groupLabel: 'איזו קבוצה',
  onlyPlain: 'אפשר לבחור רק קבוצה שאתם מנהלים ידנית, לא קבוצה חכמה.',
  noteLabel: 'הערה לעצמכם (לא חובה)',
  noteHelp: 'תופיע במייל שתקבלו. למשל: כדאי להתקשר.',
  placeLabel: 'איפה השלב',
  placeMain: 'לכולם',
  placeIn: (path: string, question: string): string => `רק אם ${path}: ${question}`,
  placeAt: (path: string, question: string, when: string): string => `רק אם ${path}: ${question} (${when})`,
  chooseGroup: 'בחרו קבוצה.',
  fromLabel: 'מאיזו קבוצה', toLabel: 'לאיזו קבוצה',
  sameGroup: 'בחרו שתי קבוצות שונות.',
  fieldLabel: 'איזה פרט', valueLabel: 'איזה ערך לכתוב', chooseField: 'בחרו פרט.', needValue: 'כתבו ערך.',
  moveTo: (from: string | null, to: string | null): string => `העברה מהקבוצה ${q(from)} לקבוצה ${q(to)}`,
  setTo: (field: string | null, value: string): string => `${field === null ? GONE : field}: כותבים "${value}"`,
  clearOf: (field: string | null): string => `מנקים את הפרט ${q(field)}`,
  addTo: (group: string | null): string => `הוספה לקבוצה ${q(group)}`,
  removeFrom: (group: string | null): string => `הוצאה מהקבוצה ${q(group)}`,
  notify: 'שולחים אליכם מייל עדכון',
  noteIs: (note: string): string => `ההערה שלכם: ${note}`,
} as const;

export const check = {
  legend: 'מה לבדוק',
  kinds: { file: 'ביקש קובץ', group: 'נמצא בקבוצה', message: 'קיבל הודעה' } as Record<string, string>,
  fileLabel: 'איזה קובץ',
  anyFile: 'קובץ כלשהו',
  messageLabel: 'איזו הודעה',
  file: (name: string | null, any: boolean): string => (any ? 'ביקש קובץ כלשהו?' : `ביקש את הקובץ ${q(name)}?`),
  group: (name: string | null): string => `נמצא בקבוצה ${q(name)}?`,
  message: (subject: string | null): string => `קיבל את ההודעה ${q(subject)}?`,
  ofThisFlow: (n: number, subject: string): string => `הודעה ${n} כאן: ${subject}`,
  yes: 'כן', no: 'לא',
  pathYes: 'אם כן', pathNo: 'אם לא',
  emptyPath: 'אין כאן שלב. פשוט ממשיכים הלאה.',
  rejoin: 'מכאן ממשיכים כולם יחד',
  asked: 'בודקים פעם אחת, כשמגיע הזמן. מה שמשתנה אחר כך לא מעביר אדם לדרך השנייה.',
} as const;

export const map = {
  viewLabel: 'איך להציג את המסלול', asMap: 'מפה', asList: 'רשימה',
  label: 'מפת המסלול. אפשר לגלול לכל הכיוונים.',
  help: 'לחצו על שלב כדי לערוך אותו, או על הפלוס כדי להוסיף שלב במקום הזה.',
  watch: 'לחצו על שלב כדי לראות פרטים.',
  zoomIn: 'הגדלה', zoomOut: 'הקטנה', fit: 'התאמה למסך', zoom: (percent: number): string => `${percent}%`,
  wait: (time: string): string => `מחכים ${time}`,
  sinceCheck: (time: string): string => `${time} מאז התנאי`,
  waitEdit: (what: string, step: string): string => `${what}, לפני השלב: ${step}. שינוי`,
  meanwhile: (time: string | null): string => `זה קורה ${fromStart(time)}, גם אם למעלה עוד נשארו שלבים לאחת הדרכים.`,
  addFirst: 'הוספת שלב בהתחלה', addAfter: (what: string): string => `הוספת שלב אחרי: ${what}`,
  addInWay: (path: string, question: string): string => `הוספת שלב ראשון למי שהתשובה שלו ${path}: ${question}`,
  move: 'העברה למקום אחר', moving: (what: string): string => `מעבירים את "${what}". בחרו מקום על המפה.`,
  movingInside: 'גם מה שבתוך התנאי עובר איתו.',
  hereFirst: 'להעביר להתחלה', hereAfter: (what: string): string => `להעביר לאחרי: ${what}`,
  hereInWay: (path: string, question: string): string => `להעביר לדרך ${path}: ${question}`,
  here: 'לכאן', stopMoving: 'ביטול ההעברה', nowhere: 'אין לשלב הזה מקום אחר במסלול.',
  moved: (time: string | null): string => `השלב הועבר, ויקרה ${fromStart(time)}.`, undo: 'ביטול הפעולה', undone: 'השלב חזר למקומו.',
  removeWay: (n: number): string => `יוסר גם מה שבתוך התנאי: ${plural(n, { one: 'שלב אחד', two: 'שני שלבים', many: '{n} שלבים' })}, כולל הטקסט של ההודעות. אי אפשר לשחזר.`,
  removeMessage: 'הטקסט של ההודעה יימחק, ואי אפשר לשחזר אותו.',
  keptSent: 'הודעה שכבר נשלחה למישהו לא מסירים, כדי שיישאר תיעוד של מה שנשלח.',
  waitTitle: 'כמה מחכים כאן', waitLabel: 'כמה זמן מחכים לפני השלב', waitHelp: 'גם מה שבא אחריו באותה דרך זז יחד איתו.',
  total: (time: string | null): string => `כלומר: ${fromStart(time)}.`,
  writeMail: 'לעריכת ההודעה', details: 'פרטי השלב',
} as const;

export const flow = {
  title: 'המסלול',
  help: 'כל מועד נספר מנקודת ההתחלה, לא מהשלב הקודם.',
  empty: 'המסלול עוד ריק. הוסיפו את השלב הראשון.',
  locked: 'כדי לשנות משהו במסלול, השהו קודם את האוטומציה.',
  start: 'התחלה',
  end: 'סוף הסדרה',
  messageNumber: (n: number): string => `הודעה ${n}`,
  steps: (n: number): string => plural(n, { one: 'שלב אחד', two: 'שני שלבים', many: '{n} שלבים' }),
  now: (n: number): string => `באמצע הדרך: ${formatNumber(n)}`,
  finished: (n: number): string => `הגיעו לסוף: ${formatNumber(n)}`,
  leftAll: (n: number): string => `עצרו באמצע: ${formatNumber(n)}`,
  sent: (n: number): string => `נשלחו ${formatNumber(n)}`,
  acted: (n: number): string => `קרה ל־${formatNumber(n)}`,
  answers: (yes: number, no: number): string => `כן: ${formatNumber(yes)} · לא: ${formatNumber(no)}`,
  upcoming: (n: number): string => `ממתינים למועד: ${formatNumber(n)}`,
  waiting: (n: number): string => `בדרך לצאת: ${formatNumber(n)}`,
  waitingGroup: (n: number): string => `ממתינים שהדיוור המתוזמן לקבוצה יצא: ${formatNumber(n)}`,
  skipped: (n: number): string => `דילגנו, כי עבר הזמן: ${formatNumber(n)}`,
  stopped: (parts: string[]): string => `עצרו לפני השלב הזה: ${parts.join(', ')}`,
  why: {
    came_back: (n: number): string => plural(n, { one: 'אחד חזר לקבוצה', two: 'שניים חזרו לקבוצה', many: '{n} חזרו לקבוצה' }),
    field_changed: (n: number): string => `אצל ${people(n)} הפרט השתנה`,
    date_changed: (n: number): string => `אצל ${people(n)} התאריך השתנה`,
    active_again: (n: number): string => plural(n, { one: 'אחד יצר קשר', two: 'שניים יצרו קשר', many: '{n} יצרו קשר' }),
    removed: (n: number): string => plural(n, { one: 'אחד הוסר מהרשימה', two: 'שניים הוסרו מהרשימה', many: '{n} הוסרו מהרשימה' }),
    left_group: (n: number): string => plural(n, { one: 'אחד יצא מהקבוצה', two: 'שניים יצאו מהקבוצה', many: '{n} יצאו מהקבוצה' }),
    file: (n: number): string => plural(n, { one: 'אחד ביקש קובץ', two: 'שניים ביקשו קובץ', many: '{n} ביקשו קובץ' }),
    group: (n: number): string => plural(n, { one: 'אחד הצטרף לקבוצה', two: 'שניים הצטרפו לקבוצה', many: '{n} הצטרפו לקבוצה' }),
  } as Record<string, (n: number) => string>,
  /** Why nothing goes out now, and what happens to the people meanwhile. The same words before turning on and after. */
  halted: {
    approval: 'החשבון שלכם עוד ממתין לאישור שלנו, ועד אז ההודעות של האוטומציה לא יוצאות. אין צורך לעשות דבר, וכשנאשר נודיע לכם במייל.',
    inactive: 'המסלול שלכם לא פעיל כרגע, ולכן ההודעות לא יוצאות. הן ימשיכו כשהמסלול יחזור לפעול.',
    people: 'יש ברשימה יותר אנשים ממה שהמסלול שלכם מאפשר, ולכן ההודעות לא יוצאות. הן ימשיכו כשתשדרגו או כשהרשימה תקטן.',
    quota: 'נגמרה מכסת ההודעות של המסלול שלכם. ההודעות ימשיכו כשתתחדש המכסה או כשתשדרגו.',
  } as Record<string, string>,
  meanwhile: 'מי שהגיע תורו ממתין. הודעה שמאחרת ביותר מ־7 ימים לא תישלח בכלל, ואם הצטברו לאדם כמה הודעות הן יֵצאו אחת אחת ולא יחד.',
  /** A mailing holds the list of the smart group it starts from. */
  waitsFor: (subject: string): string => `אנשים חדשים בקבוצה מחכים עד ${subject ? `שהדיוור "${subject}" יֵצא` : 'שהדיוור שמחכה לקבוצה יֵצא'}. עד אז הרשימה שלה לא זזה, ואחריו יקבלו את ההודעות מי שנכנסו ב־7 הימים האחרונים.`,
} as const;

/** The whole automation once more. */
export const copy = {
  open: 'שכפול האוטומציה', done: 'נוצר עותק כבוי. אין בו אנשים, ושום דבר לא נשלח ממנו עד שתפעילו אותו.',
  startGone: 'מה שממנו האוטומציה מתחילה כבר לא קיים או הועבר לארכיון. בחרו נקודת התחלה אחרת.',
  startGoneFixed: 'מה שממנו האוטומציה מתחילה כבר לא קיים או הועבר לארכיון, ואי אפשר להפעיל אותה כך. שכפלו אותה, ובעותק בחרו נקודת התחלה אחרת.',
} as const;

export const exits = {
  title: 'מתי עוצרים באמצע',
  gone: '(כבר לא בשימוש. הסירו או בחרו אחר)',
  always: 'מי שהוסר מהרשימה, תמיד.',
  leftGroup: 'מי שיצא מהקבוצה שממנה התחיל.',
  leftByItself: 'יציאה מהקבוצה לא עוצרת כאן: גם ההודעות שלכם, או הזמן שעובר, מוציאים ממנה אנשים.',
  backByItself: 'חזרה לקבוצה לא עוצרת כאן: גם ההודעות שלכם, או הזמן שעובר, מחזירים אליה אנשים.',
  cameBack: 'מי שחזר לקבוצה.', fieldChanged: 'מי שהפרט שלו השתנה לערך אחר.', dateChanged: 'מי שהתאריך שלו השתנה.', activeAgain: 'מי שביקש קובץ או כתב לנו.',
  file: (name: string | null, any: boolean): string => (any ? 'מי שביקש קובץ כלשהו.' : `מי שביקש את הקובץ ${q(name)}.`),
  group: (name: string | null): string => `מי שנמצא בקבוצה ${q(name)}.`,
  change: 'שינוי',
  dialogHelp: 'מי שזה קורה לו לא מקבל את ההמשך, גם אם הודעה כבר ממתינה לצאת. בשביל מי שביקש קובץ לפני שהתחיל, הסדרה ממשיכה כרגיל.',
  add: 'הוספת סיבה לעצירה',
  row: (n: number): string => `סיבה ${n}`,
  kindLabel: 'מתי לעצור',
  kinds: { file: 'ביקשו קובץ', group: 'הצטרפו לקבוצה' } as Record<string, string>,
  removeRow: (n: number): string => `הסרת סיבה ${n}`,
  incomplete: 'בחרו קבוצה בכל שורה, או הסירו את השורה.',
  none: 'אין סיבות נוספות. הסדרה נעצרת רק למי שהוסר מהרשימה.',
} as const;

const MONTHS = { one: 'חודש', two: 'חודשיים', many: '{n} חודשים' };
const every = (n: number): string => (n === 6 ? 'חצי שנה' : n === 12 ? 'שנה' : n === 24 ? 'שנתיים' : plural(n, MONTHS));
/** What "comes back" means depends on where the automation starts. */
const BACK: Record<string, string> = {
  subscribed: 'ירד מהרשימה והצטרף שוב', joined_group: 'יצא מהקבוצה ונכנס אליה שוב', file_requested: 'ביקש את הקובץ שוב', any_file_requested: 'ביקש שוב קובץ',
  left_group: 'חזר לקבוצה ויצא ממנה שוב', field_set: 'הפרט שלו השתנה שוב', form_confirmed: 'אישר שוב דרך הטופס', quiet: 'יצר קשר ואחר כך השתתק שוב',
};
export const repeat = {
  title: 'ומי שחוזר?',
  is: (months: number | null, trigger: string): string => (months === null ? 'כל אדם עובר את הסדרה פעם אחת בלבד.'
    : `מי ש${BACK[trigger] ?? 'חזר'} עובר את הסדרה שוב, לכל היותר פעם ב${/^\d/.test(every(months)) ? '־' : ''}${every(months)}.`),
  /** The trap: a group by date, and an automation that runs once. */
  dateOnce: 'הקבוצה הזו מתמלאת לפי תאריך, ואותם אנשים חוזרים אליה כל שנה. כרגע כל אחד יקבל את הסדרה רק בפעם הראשונה. כדי לברך כל שנה, בחרו "שוב".',
  legend: 'מה קורה כשמישהו חוזר',
  once: 'פעם אחת לכל אדם', onceHelp: 'גם אם יחזור, לא יקבל את הסדרה שוב.',
  again: 'שוב בכל פעם שחוזר', againHelp: (trigger: string): string => `כלומר, מי ש${BACK[trigger] ?? 'חזר'}.`,
  monthsLabel: 'לכל היותר פעם ב־',
  every,
  countedFrom: 'סופרים מהיום שבו התחיל בפעם הקודמת. מי שחזר מוקדם מדי לא יקבל את הסדרה גם אחר כך, עד שיחזור שוב.',
  dateNote: 'בקבוצה לפי תאריך מתאים לבחור חצי שנה: כך הברכה יוצאת כל שנה, גם כשהיום זז קצת.',
  dateMax: (max: number): string => `הקבוצה הזו מתמלאת לפי תאריך. כדי שאף אחד לא יפספס שנה, בחרו לכל היותר פעם ב${/^\d/.test(every(max)) ? '־' : ''}${every(max)}.`,
} as const;

export const trial = {
  open: 'הרצת ניסיון',
  title: 'הרצת ניסיון',
  intro: 'כך ייראה המסלול לאדם אחד, עם תאריכים. שום דבר לא נשלח ולא נשמר.',
  whoLegend: 'בשביל מי',
  madeUp: 'אדם לדוגמה, שעוד לא עשה כלום',
  real: 'מישהו מהרשימה',
  find: 'חיפוש לפי כתובת',
  findHelp: 'כתבו לפחות שתי אותיות מהכתובת.',
  noneFound: 'לא נמצא אף אחד.',
  more: (n: number): string => `יש עוד ${formatNumber(n)}. כתבו עוד אותיות כדי לצמצם.`,
  chosen: (email: string): string => `נבחר: ${email}`,
  startLabel: 'מתי הוא מתחיל',
  answersLegend: 'ומה אם',
  asIs: 'לפי המצב עכשיו',
  answerYes: 'נניח שכן',
  answerNo: 'נניח שלא',
  resultTitle: 'מה יקרה',
  starts: (when: string): string => `התחלה: ${when}`,
  result: {
    happens: { message: 'ההודעה תישלח', add_to_group: 'יצטרף לקבוצה', remove_from_group: 'ייצא מהקבוצה', move_to_group: 'יעבור לקבוצה האחרת', set_field: 'הפרט ייכתב אצלו', clear_field: 'הפרט יימחק אצלו', notify_owner: 'תקבלו עדכון', check: '' } as Record<string, string>,
    yes: 'התשובה: כן', no: 'התשובה: לא',
    already: 'כבר קיבל את ההודעה הזו, ולא יקבל אותה שוב', not_now: 'אי אפשר לשלוח אליו כרגע, למשל כי עוד לא אישר או שהכתובת חסומה',
  },
  assumed: '(לפי מה שבחרתם)',
  rests: (when: string): string => `השליחה תחכה לצאת שבת או חג: ${when}`,
  ends: 'סוף הסדרה.',
  nothing: 'במסלול הזה אין שלבים שיקרו לו.',
  stopped: { removed: 'הוא לא ברשימה הפעילה, ולכן לא יקבל כלום.', group: 'כאן הסדרה נעצרת: הוא נמצא בקבוצה שעוצרת אותה.', file: 'כאן הסדרה נעצרת.', left_group: 'כאן הסדרה נעצרת.',
    came_back: 'כאן הסדרה נעצרת: הוא בקבוצה.', field_changed: 'כאן הסדרה נעצרת: הפרט שלו אחר.', date_changed: 'כאן הסדרה נעצרת: התאריך שלו אחר.', active_again: 'כאן הסדרה נעצרת: הוא יצר קשר.' } as Record<string, string>,
  failed: 'לא הצלחנו להריץ את הניסיון. נסו שוב.',
} as const;

export const activate = {
  what: 'מה יקרה, לפי הסדר',
  problem: {
    group_unusable: 'הקבוצה כבר לא זמינה: היא בארכיון, נמחקה או הפכה לחכמה. בחרו קבוצה אחרת.',
    file_unusable: 'הקובץ נמחק. בחרו קובץ אחר.',
    message_unusable: 'ההודעה שבתנאי כבר לא זמינה. בחרו הודעה אחרת.',
  } as Record<string, string>,
  loop: (through: string[]): string => (through.length === 0
    ? 'המסלול עצמו גורם לדבר שממנו הוא מתחיל, ואנשים היו מסתובבים במעגל. שנו את הקבוצה, את התנאים שלה או את הפרט שבשלב.'
    : `המסלול מעביר אנשים לאוטומציה ${through.map((x) => `"${x}"`).join(', ומשם ל־')}, והיא מחזירה אותם לכאן. כדי שלא יסתובבו במעגל, שנו קבוצה או פרט, או השהו אותה.`),
  /** Another one is on with the same start. */
  alsoOn: (names: readonly string[]): string => `גם ${names.map((x) => `"${x}"`).join(' וגם ')} ${names.length === 1 ? 'פועלת ומתחילה' : 'פועלות ומתחילות'} באותו אופן, אז אותם אנשים יקבלו את ההודעות של כולן.`,
  noSteps: 'הוסיפו הודעה או פעולה אחת לפחות.',
} as const;

export const errors: Record<string, string> = {
  automation_date_invalid: 'בחרו תאריך ושעה, עד שנה קדימה.',
  automation_date_past: 'התאריך הזה כבר עבר.',
  automation_field_not_found: 'בחרו שדה. אולי השדה שהיה כאן נמחק.',
  automation_form_not_found: 'בחרו טופס. אולי הטופס שהיה כאן נמחק.',
  automation_days_invalid: 'מספר הימים לא מתאים. עד שנה לפני תאריך או אחריו, ובין 7 ל־730 ימים בלי סימן.',
  automation_value_invalid: 'הערך לא מתאים לשדה הזה. בתאריך כותבים יום, חודש ושנה, ובשדה של מספר כותבים מספר.',
  automation_move_same_group: 'בחרו שתי קבוצות שונות.',
  automation_exit_invalid: 'אחת הסיבות לעצירה לא מלאה.',
  automation_exit_is_start: 'אי אפשר לעצור בגלל הקבוצה שממנה הסדרה מתחילה.',
  automation_repeat_invalid: 'בחרו כל כמה זמן אפשר לעבור את הסדרה שוב. בקבוצה שמתמלאת לפי תאריך זה צריך להיות פחות משנה.',
  automation_exits_limit: 'אפשר עד 5 סיבות לעצירה.',
  automation_step_invalid: 'בחרו מה קורה בשלב הזה.',
  automation_flow_limit: 'אפשר עד 30 שלבים באוטומציה.',
  automation_place_invalid: 'בחרו איפה השלב נמצא במסלול.',
  automation_check_in_path: 'אפשר לשים תנאי בתוך תנאי, אבל לא עוד אחד בתוכו. הוסיפו אותו אחרי שהדרכים מתחברות.',
  automation_delay_order: 'שלב שבתוך תנאי לא יכול לקרות לפני התנאי. שנו את המועד.',
  automation_note_invalid: 'ההערה ארוכה מדי. אפשר עד 200 תווים.',
  automation_action_group_invalid: 'בחרו קבוצה שאתם מנהלים ידנית. קבוצה חכמה או קבוצה בארכיון לא מתאימות כאן.',
  automation_message_not_found: 'בחרו הודעה מהמסלול הזה, או דיוור שכבר נשלח.',
  automation_condition_invalid: 'בחרו מה לבדוק.',
  automation_check_has_steps: 'יש שלבים בתוך התנאי. הסירו או העבירו אותם קודם.',
  automation_step_in_condition: 'תנאי אחר בודק אם ההודעה הזו התקבלה. שנו קודם את התנאי.',
  automation_still_sending: 'הודעה מכאן עדיין בדרך למישהו, ולכן אי אפשר להסיר אותה עכשיו. נסו שוב מאוחר יותר.',
  subscriber_not_found: 'האדם הזה כבר לא ברשימה.',
};

// ---- recipes: complete, sendable texts. Nothing here is a placeholder that could reach a reader by mistake. ----

export type RecipeStep = {
  kind: 'message' | 'check' | 'notify_owner'; delayMinutes: number;
  subject?: string; bodyText?: string; note?: string;
  /** Names a condition of this recipe so that later steps can sit in one of its paths. */
  ref?: string; in?: { ref: string; path: 'yes' | 'no' };
};
export type Recipe = {
  key: string; trigger: 'subscribed' | 'joined_group' | 'file_requested' | 'any_file_requested' | 'fixed_date' | 'yearly_date' | 'left_group' | 'form_confirmed' | 'date_offset' | 'quiet';
  /** The days a `date_offset` or `quiet` recipe starts with. The owner can change them. */
  days?: number;
  title: string; body: string; name: string; steps: RecipeStep[]; stopsOnFile?: boolean;
};
const DAY = 1440;
const mail = (delayMinutes: number, subject: string, lines: string[], at?: RecipeStep['in']): RecipeStep => ({ kind: 'message', delayMinutes, subject, bodyText: ['שלום,', '', ...lines, '', 'בברכה'].join('\n'), ...(at ? { in: at } : {}) });

export const RECIPES: readonly Recipe[] = [
  { key: 'welcome', trigger: 'subscribed', name: 'ברוכים הבאים', title: 'ברוכים הבאים',
    body: 'שתי הודעות למי שמצטרף לרשימה: אחרי 3 ימים ואחרי שבוע. הודעת ברוכים הבאים ראשונה נשלחת ממילא עם אישור ההצטרפות, ואפשר לשנות אותה בהגדרות.',
    steps: [
      mail(3 * DAY, 'מה תמצאו אצלנו', ['כמה מילים עלינו: כאן תקבלו עדכונים, הודעות וקבצים, ישר לתיבה שלכם.', 'אם יש נושא שמעניין אתכם במיוחד, השיבו למייל הזה וספרו לנו.']),
      mail(7 * DAY, 'יש לכם שאלה? אנחנו כאן', ['כל שאלה או בקשה, פשוט השיבו למייל הזה. התשובה מגיעה אלינו ישירות.']),
    ] },
  { key: 'acquaint', trigger: 'subscribed', name: 'היכרות לפי עניין', title: 'היכרות לפי עניין',
    body: 'אחרי שבוע בודקים אם המצטרף ביקש קובץ. מי שביקש מקבל הודעת המשך, ומי שלא מקבל תזכורת שיש קבצים.',
    steps: [
      mail(2 * DAY, 'שמחים שאתם איתנו', ['מעכשיו תקבלו מאיתנו עדכונים ישר לתיבה.', 'חלק מההודעות כוללות קובץ. כדי לקבל אותו, פועלים לפי ההוראה שבהודעה.']),
      { kind: 'check', delayMinutes: 7 * DAY, ref: 'asked' },
      mail(7 * DAY, 'הקובץ הועיל לכם?', ['ראינו שביקשתם מאיתנו קובץ, ונשמח לדעת אם הועיל.', 'אם חסר לכם עוד משהו, השיבו למייל הזה.'], { ref: 'asked', path: 'yes' }),
      mail(7 * DAY, 'אפשר לקבל מאיתנו גם קבצים', ['רצינו להזכיר: כשיש בהודעה שלנו קובץ, אפשר לבקש אותו במייל והוא מגיע ישר לתיבה.', 'אם אתם מחפשים משהו מסוים, השיבו למייל הזה ונבדוק.'], { ref: 'asked', path: 'no' }),
    ] },
  { key: 'file', trigger: 'file_requested', name: 'מעקב אחרי בקשת קובץ', title: 'מעקב אחרי בקשת קובץ',
    body: 'שתי הודעות למי שביקש קובץ מסוים: אחרי יום ואחרי 5 ימים.',
    steps: [
      mail(DAY, 'קיבלתם את הקובץ?', ['ביקשתם מאיתנו קובץ, ורצינו לוודא שהוא הגיע כמו שצריך.', 'אם לא הגיע, או שלא נפתח, השיבו למייל הזה ונעזור.']),
      mail(5 * DAY, 'אפשר לעזור בעוד משהו?', ['אם משהו בקובץ לא ברור, או שאתם מחפשים מידע נוסף, השיבו למייל הזה.']),
    ] },
  { key: 'interested', trigger: 'any_file_requested', name: 'מתעניין חדש', title: 'מתעניין חדש',
    body: 'מישהו ביקש קובץ? תקבלו על כך עדכון, כדי שתוכלו להתקשר, והוא יקבל אחרי יומיים הודעה שמציעה עזרה.',
    steps: [
      { kind: 'notify_owner', delayMinutes: 0, note: 'ביקשו קובץ. כדאי ליצור קשר.' },
      mail(2 * DAY, 'נשמח לעזור', ['לפני יומיים ביקשתם מאיתנו קובץ.', 'אם יש לכם שאלה, או שתרצו לשמוע פרטים נוספים, השיבו למייל הזה ונחזור אליכם.']),
    ] },
  { key: 'group', trigger: 'joined_group', name: 'סדרה לקבוצה', title: 'סדרה לקבוצה',
    body: 'שתי הודעות למי שמצטרף לקבוצה: מיד ואחרי 4 ימים.',
    steps: [
      mail(0, 'שמחים שהצטרפתם', ['צירפנו אתכם לקבוצה, ומעתה תקבלו גם את ההודעות המיועדות לה.']),
      mail(4 * DAY, 'עוד משהו בשבילכם', ['נשמח לדעת מה יועיל לכם. השיבו למייל הזה ונשתדל להתאים.']),
    ] },
  { key: 'reminders', trigger: 'joined_group', name: 'תזכורות עד שמבקשים', title: 'תזכורות עד שמבקשים', stopsOnFile: true,
    body: 'שלוש תזכורות לחברי קבוצה, לאורך עשרה ימים. מי שביקש קובץ מפסיק לקבל אותן מיד.',
    steps: [
      mail(0, 'מחכה לכם קובץ', ['הכנו בשבילכם קובץ. כדי לקבל אותו, בקשו אותו במייל לפי ההוראה בהודעה ששלחנו.', 'לא מצאתם אותה? השיבו למייל הזה ונשלח שוב.']),
      mail(4 * DAY, 'תזכורת: הקובץ עדיין מחכה', ['עוד לא ביקשתם את הקובץ שהכנו בשבילכם.', 'אם משהו לא הסתדר, השיבו למייל הזה ונעזור.']),
      mail(10 * DAY, 'תזכורת אחרונה', ['זו התזכורת האחרונה שלנו על הקובץ.', 'אם הוא כבר לא מעניין אתכם, הכול בסדר. אם כן, השיבו למייל הזה.']),
    ] },
  { key: 'date', trigger: 'fixed_date', name: 'הודעה ביום שקבעתם', title: 'הודעה ביום שקבעתם',
    body: 'הודעת תודה לכל הרשימה בתאריך שתבחרו, ואחרי שבוע הזמנה לכתוב לכם. מתאים לחג, ליום שנה או לסוף עונה.',
    steps: [
      mail(0, 'תודה שאתם איתנו', ['רצינו לומר תודה. שמחים שאתם קוראים את ההודעות שלנו.', 'מאחלים לכם הרבה טוב.']),
      mail(7 * DAY, 'נשמח לשמוע מכם', ['מה הייתם רוצים לקבל מאיתנו בהמשך? השיבו למייל הזה בכמה מילים. אנחנו קוראים כל תשובה.']),
    ] },
  { key: 'halfyear', trigger: 'subscribed', name: 'חצי שנה יחד', title: 'חצי שנה יחד',
    body: 'הודעה אחת, חצי שנה אחרי ההצטרפות: תודה, ושאלה אם ההודעות מועילות.',
    steps: [mail(182 * DAY, 'חצי שנה שאתם איתנו', ['עברה חצי שנה מאז שהצטרפתם לרשימה שלנו, ורצינו לומר תודה.', 'ההודעות שלנו מועילות לכם? השיבו למייל הזה וספרו לנו מה לשפר.'])] },
  { key: 'yearly', trigger: 'yearly_date', name: 'ברכה אישית כל שנה', title: 'ברכה אישית כל שנה',
    body: 'ברכה לכל אדם ביום שלו, כל שנה מחדש. למשל ביום הולדת או ביום נישואין.',
    steps: [mail(0, 'ברכות ליום המיוחד שלכם', ['היום הוא יום מיוחד בשבילכם, ורצינו לברך.', 'שתהיה לכם שנה טובה ומלאה שמחה.'])] },
  { key: 'form', trigger: 'form_confirmed', name: 'המשך לטופס', title: 'המשך לטופס',
    body: 'שתי הודעות למי שאישר הצטרפות דרך טופס מסוים: מיד ואחרי 4 ימים. כך כל טופס יכול לקבל המשך משלו.',
    steps: [
      mail(0, 'תודה שנרשמתם', ['קיבלנו את ההרשמה שלכם, ושמחים שאתם איתנו.', 'אם יש משהו שחשוב לכם שנדע, השיבו למייל הזה.']),
      mail(4 * DAY, 'נשמח להכיר', ['מה הביא אתכם להירשם? השיבו בכמה מילים, וכך נדע מה לשלוח לכם.']),
    ] },
  { key: 'before', trigger: 'date_offset', days: -7, name: 'תזכורת לפני תאריך', title: 'תזכורת לפני תאריך',
    body: 'הודעה אישית שבוע לפני תאריך ששמור אצל כל נרשם, למשל סוף מנוי או מועד פגישה.',
    steps: [mail(0, 'תזכורת: התאריך מתקרב', ['התאריך ששמור אצלנו בשבילכם מתקרב, ורצינו להזכיר.', 'יש שאלה, או שהתאריך השתנה? השיבו למייל הזה.'])] },
  { key: 'quiet', trigger: 'quiet', days: 180, name: 'מזמן לא שמענו מכם', title: 'מזמן לא שמענו מכם',
    body: 'הודעה אחת למי שחצי שנה לא ביקש קובץ ולא כתב, ואחרי שבוע עדכון אליכם עם הכתובות, כדי שתוכלו להתקשר.',
    steps: [
      mail(0, 'מזמן לא שמענו מכם', ['עבר זמן מאז ששמענו מכם, ורצינו לבדוק שההודעות שלנו עדיין מתאימות לכם.', 'רוצים לקבל דברים אחרים? השיבו למייל הזה. וכדי להפסיק לקבל, פועלים לפי ההסבר שבסוף ההודעה.']),
      { kind: 'notify_owner', delayMinutes: 7 * DAY, note: 'לא שמענו מהם זמן רב. אולי כדאי להתקשר.' },
    ] },
  { key: 'left', trigger: 'left_group', name: 'מי יצא מקבוצה', title: 'מי יצא מקבוצה',
    body: 'כשמישהו יוצא מקבוצה חשובה, למשל לקוחות, תקבלו על כך עדכון. לאדם עצמו לא נשלח דבר.',
    steps: [{ kind: 'notify_owner', delayMinutes: 0, note: 'יצאו מהקבוצה.' }] },
];
