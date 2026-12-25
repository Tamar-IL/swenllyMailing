/**
 * apps/web/src/i18n/heRules.ts — the Hebrew of a smart group's conditions: the choices in the builder, and a saved rule read
 * back as one sentence. A phrase with a number or a name in it is a whole function, so English can order it its own way.
 */
import { formatNumber as num } from '../lib/format.ts';

const count = (n: number, one: string, two: string, many: (n: string) => string): string => (n === 1 ? one : n === 2 ? two : many(num(n)));
const last = (n: number): string => count(n, 'ביום האחרון', 'ביומיים האחרונים', (x) => `ב־${x} הימים האחרונים`);
const days = (n: number): string => count(n, 'יום אחד', 'יומיים', (x) => `${x} ימים`);
const over = (n: number): string => count(n, 'מיום אחד', 'מיומיים', (x) => `מ־${x} ימים`);
const times = (n: number): string => count(n, 'פעם אחת', 'פעמיים', (x) => `${x} פעמים`);
const messages = (n: number): string => count(n, 'הודעה אחת', 'שתי הודעות', (x) => `${x} הודעות`);
const since = (n: number | null): string => (n === null ? '' : ` ${last(n)}`);
const HOW: Record<string, string> = { at_least: 'לפחות', at_most: 'לכל היותר', exactly: 'בדיוק' };
const never = (op: string, n: number): boolean => n === 0 && op !== 'at_least';

export const builder = {
  matchLead: 'אנשים שמתקיימים אצלם',
  matchLeadNone: 'אנשים שלא מתקיים אצלם',
  setLead: 'בסט הזה צריכים להתקיים', setLeadNone: 'בסט הזה לא מתקיים אצלם',
  noneNote: 'נכנסים רק מי שאף תנאי כאן לא נכון לגביהם. גם מי שאין לנו פרט עליהם נכנסים.',
  matchSetsLead: 'אנשים שמתאימים',
  matchSetsLabel: 'לכמה מהסטים צריך להתאים',
  matchSets: { any: 'לפחות לאחד מהסטים', all: 'לכל הסטים' },
  set: (n: number) => `סט ${n}`,
  joinSets: { any: 'או', all: 'וגם' },
  addSet: 'הוספת סט תנאים', addSetHelp: 'סט נוסף מאפשר לומר "או אלה, או אלה". למשל: תושבי צפת שקיבלו קובץ, או מי שהצטרף החודש.',
  duplicateSet: 'שכפול הסט', removeSet: 'הסרת הסט', removeSetOf: (n: number) => `הסרת הסט: סט ${n}`, duplicateSetOf: (n: number) => `שכפול הסט: סט ${n}`,
  maxConditions: (n: number) => `אפשר עד ${n} תנאים בסט.`, maxSets: (n: number) => `אפשר עד ${n} סטים.`,
  up: 'הזזה למעלה', down: 'הזזה למטה', duplicate: 'שכפול',
  upOf: (n: number) => `הזזה למעלה: תנאי ${n}`, downOf: (n: number) => `הזזה למטה: תנאי ${n}`, duplicateOf: (n: number) => `שכפול: תנאי ${n}`,
  atTop: 'התנאי כבר ראשון', atEnd: 'התנאי כבר אחרון',
  moved: (n: number) => `התנאי עבר למקום ${n}.`, duplicated: (n: number) => `התנאי שוכפל. העותק הוא תנאי ${n}.`, removed: 'התנאי הוסר.',
  missing: 'חסר כאן פרט. השלימו את התנאי או הסירו אותו.',
  summary: 'במילים', summaryEmpty: 'כשהתנאים יהיו מלאים, הם ייכתבו כאן במשפט אחד.',
  sample: 'למשל', sampleMore: (n: number) => (n === 1 ? 'ועוד אחד' : `ועוד ${num(n)}`),
  noName: 'בלי שם',
  start: 'להתחיל מדוגמה', startNone: 'בלי דוגמה', startHelp: 'הדוגמה ממלאת את התנאים. אפשר לשנות בהם הכול.',
  /** Said beside a condition that is a "no". */
  others: 'נכללים גם מי שאין אצלם שום פרט בעניין הזה.',
};

export const kindGroups = { who: 'מי הם', choice: 'קבוצות ובחירות', sent: 'מה נשלח אליהם', did: 'מה הם עשו' };
export const kinds = {
  joined: 'מתי הצטרפו', source: 'איך הצטרפו', import: 'ייבוא מסוים', form: 'טופס הרשמה', address: 'כתובת המייל', name: 'שם', field: 'ערך בשדה',
  group: 'חברות בקבוצות', topic: 'נושא שבחרו', choice: 'הפסקה ועדכונים כלליים',
  broadcast: 'דיוור מסוים', mailed: 'דיוור או אוטומציה לאחרונה', mail_count: 'כמה הודעות נשלחו', automation: 'אוטומציה', bounce_count: 'הודעות שלא התקבלו זמנית',
  file: 'קובץ שביקשו וקיבלו', file_count: 'כמה פעמים קיבלו קבצים', wrote: 'כתבו לכתובות שלנו', activity: 'בלי סימן חיים',
};
const COUNT_OPS = { at_least: 'לפחות', at_most: 'לכל היותר', exactly: 'בדיוק' };
export const ops = {
  joined: { within: 'בימים האחרונים', before: 'לפני יותר מ־', ago: 'בדיוק לפני', between: 'בין תאריכים' },
  source: { is: 'הצטרפו', is_not: 'לא הצטרפו' },
  import: { from: 'נוספו בייבוא', not_from: 'לא נוספו בייבוא' },
  form: { joined: 'אישרו הרשמה דרך הטופס', not_joined: 'לא אישרו הרשמה דרך הטופס' },
  address: { domain: 'נגמרת בדומיין', not_domain: 'לא נגמרת בדומיין', contains: 'מכילה', not_contains: 'לא מכילה' },
  name: { is: 'הוא', is_not: 'הוא לא', contains: 'מכיל', not_contains: 'לא מכיל', starts: 'מתחיל ב־', not_starts: 'לא מתחיל ב־', not_empty: 'יש להם שם', empty: 'אין להם שם' },
  group: { any: 'שייכים לאחת הקבוצות', all: 'שייכים לכל הקבוצות', none: 'לא שייכים לאף אחת' },
  topic: { chosen: 'בחרו בנושא', not_chosen: 'לא בחרו בנושא', left_out: 'ענו על המייל ולא בחרו בו' },
  choice: { paused: 'בהפסקה עכשיו', not_paused: 'לא בהפסקה', general_off: 'ביקשו בלי עדכונים כלליים', general_on: 'לא ביטלו עדכונים כלליים' },
  broadcast: { received: 'נשלח אליהם', not_received: 'לא נשלח אליהם' },
  mailed: { within: 'נשלחו בימים האחרונים', not_within: 'לא נשלחו בימים האחרונים' },
  mail_count: COUNT_OPS, file_count: COUNT_OPS, bounce_count: COUNT_OPS,
  automation: { started: 'התחילו אותה', not_started: 'לא התחילו אותה', inside: 'נמצאים בה עכשיו', finished: 'סיימו אותה' },
  file: { requested: 'קיבלו', not_requested: 'לא קיבלו' },
  wrote: { within: 'כתבו בימים האחרונים', not_within: 'לא כתבו בימים האחרונים' },
};
export const sources = {
  inbound_email: 'במייל ששלחו', web_form: 'בטופס באתר', import: 'כל מי שאתם הוספתם', file: 'בייבוא של קובץ או רשימה', hand: 'בהוספה ידנית, אחד אחד', api: 'דרך ה־API',
};

export const labels = {
  groups: 'קבוצות', addGroup: 'הוספת קבוצה…', removeGroup: (name: string) => `הסרת הקבוצה ${name}`, maxGroups: (n: number) => `אפשר עד ${n} קבוצות בתנאי.`,
  import: 'ייבוא', automation: 'אוטומציה', topic: 'נושא', form: 'טופס', anyForm: 'כל טופס',
  domain: 'דומיין', domainPlaceholder: 'gmail.com', text: 'טקסט', from: 'מתאריך', to: 'עד תאריך', openEnd: 'אפשר להשאיר אחד מהם ריק.',
  count: 'כמה', withinDays: 'בכמה ימים אחרונים', ever: 'ריק: מאז ומעולם',
  noImports: 'עוד לא ייבאתם רשימה.', noAutomations: 'עוד אין לכם אוטומציות.', noForms: 'עוד אין לכם טפסים.', noTopics: 'עוד לא הגדרתם נושאים בדף ההעדפות.',
  /** `null`: the names were pasted. `undefined`: an editor is not told the file's name. */
  importOf: (name: string | null | undefined, when: string, people: number) => `${name === undefined ? '' : `${name ?? 'רשימה שהודבקה'} · `}${when} · ${count(people, 'אדם אחד', 'שני אנשים', (x) => `${x} אנשים`)}`,
};
/** What a kind counts, where it is easy to think otherwise. */
export const hints: Record<string, string> = {
  wrote: 'מייל לאחת הכתובות שקיבלתם כאן. תשובות לדיוורים מגיעות ישר לתיבה שלכם, ולכן הן לא נספרות. גם מענה אוטומטי לא נספר, וגם לא מייל שאי אפשר לוודא מי שלח אותו.',
  activity: 'רק מי שברשימה כבר כל הזמן הזה. מענה אוטומטי לא נחשב סימן חיים. אנחנו לא בודקים מי פתח מייל, ולכן ייתכן שהם קוראים.',
  import: 'רק מי שהייבוא הזה הוסיף לרשימה. מי שכבר היה בה לא נכלל.',
  mailed: 'דיוורים והודעות של אוטומציות. מיילים של הרשמה וקבצים שביקשו לא נספרים.', mail_count: 'דיוורים והודעות של אוטומציות. מיילים של הרשמה וקבצים שביקשו לא נספרים.',
  file: 'קובץ ששלחנו כי ביקשו אותו. בקשה שנדחתה או שעוד מחכה לא נספרת.', file_count: 'קבצים ששלחנו כי ביקשו אותם. בקשה שנדחתה או שעוד מחכה לא נספרת.',
  form: 'מי שמילא את הטופס ואישר במייל. גם מי שכבר היה ברשימה כשמילא.',
  bounce_count: 'התיבה הייתה מלאה או לא ענתה. כל הודעה נספרת פעם אחת, גם אם התקבלה בניסיון הבא. תיבה שלא קיימת יוצאת מהרשימה מעצמה.',
  automation: 'גם מי שיצא באמצע נחשב כמי שהתחיל.',
  choice: 'לפי מה שענו למייל ההעדפות.', topic: 'לפי מה שענו למייל ההעדפות.',
};

/** One condition, said. They stand in a list after "who is in the group". */
export const said = {
  joinedWithin: (n: number) => `הצטרפו ${last(n)}`, joinedBefore: (n: number) => `הצטרפו לפני יותר ${over(n)}`, joinedAgo: (n: number) => `הצטרפו בדיוק לפני ${days(n)}`,
  joinedBetween: (from: string | null, to: string | null) => (from === null ? `הצטרפו עד ${to}` : to === null ? `הצטרפו מ־${from} והלאה` : `הצטרפו בין ${from} ל־${to}`),
  mailedWithin: (n: number) => `נשלח אליהם דיוור או מייל של אוטומציה ${last(n)}`, mailedNotWithin: (n: number) => `לא נשלח אליהם דיוור או מייל של אוטומציה ${last(n)}`,
  source: (value: keyof typeof SOURCE_SAID, not: boolean) => `${not ? 'לא ' : ''}${SOURCE_SAID[value]}`,
  import: (name: string, not: boolean) => `${not ? 'לא נוספו' : 'נוספו'} בייבוא ${name}`,
  anyFile: 'קיבלו קובץ שביקשו', noFile: 'לא קיבלו אף קובץ שביקשו', file: (name: string, not: boolean) => `${not ? 'לא קיבלו' : 'קיבלו'} את הקובץ ${name} לפי בקשתם`,
  /** Added to a sentence about something that happened. */
  since,
  mailCount: (op: string, n: number, d: number | null) => (never(op, n) ? `לא נשלחה אליהם אף הודעה של דיוור או אוטומציה${since(d)}` : `נשלחו אליהם ${HOW[op]} ${messages(n)} של דיוור או אוטומציה${since(d)}`),
  fileCount: (op: string, n: number, d: number | null) => (never(op, n) ? `לא קיבלו אף קובץ שביקשו${since(d)}` : `קיבלו קבצים שביקשו ${HOW[op]} ${times(n)}${since(d)}`),
  bounceCount: (op: string, n: number, d: number | null) => (never(op, n) ? `אף הודעה אליהם לא נדחתה זמנית${since(d)}` : `מההודעות אליהם נדחו זמנית ${HOW[op]} ${messages(n)}${since(d)}`),
  group: (op: string, names: string[]) => (names.length === 1 ? `${op === 'none' ? 'לא שייכים' : 'שייכים'} לקבוצה ${names[0]}`
    : `${op === 'any' ? 'שייכים לאחת הקבוצות' : op === 'all' ? 'שייכים לכל הקבוצות' : 'לא שייכים לאף אחת מהקבוצות'} ${names.join(', ')}`),
  form: (name: string | null, not: boolean) => `${not ? 'לא אישרו' : 'אישרו'} הרשמה דרך ${name === null ? (not ? 'אף טופס' : 'טופס כלשהו') : `הטופס ${name}`}`,
  silent: (n: number) => `הצטרפו לפני יותר ${over(n)} ולא ביקשו קובץ ולא כתבו לכתובות שלנו ${last(n)}`,
  broadcast: (name: string, not: boolean) => `${not ? 'לא נשלח' : 'נשלח'} אליהם הדיוור ${name}`,
  automation: (op: string, name: string) => `${({ started: 'התחילו את האוטומציה', not_started: 'לא התחילו את האוטומציה', inside: 'נמצאים עכשיו באוטומציה', finished: 'סיימו את האוטומציה' } as Record<string, string>)[op]} ${name}`,
  address: (op: string, v: string) => `הכתובת שלהם ${({ domain: 'נגמרת ב־', not_domain: 'לא נגמרת ב־', contains: 'מכילה ', not_contains: 'לא מכילה ' } as Record<string, string>)[op]}${v}`,
  name: (op: string, v: string) => (op === 'empty' ? 'אין להם שם' : op === 'not_empty' ? 'יש להם שם'
    : `השם שלהם ${({ is: 'הוא ', is_not: 'הוא לא ', contains: 'מכיל ', not_contains: 'לא מכיל ', starts: 'מתחיל ב־', not_starts: 'לא מתחיל ב־' } as Record<string, string>)[op]}${v}`),
  wrote: (n: number, not: boolean) => `${not ? 'לא כתבו' : 'כתבו'} לכתובות שלנו ${last(n)}`,
  topic: (op: string, name: string) => (op === 'chosen' ? `בחרו בנושא ${name}` : op === 'not_chosen' ? `לא בחרו בנושא ${name}` : `ענו על מייל ההעדפות ולא בחרו בנושא ${name}`),
  choice: { paused: 'בהפסקה עכשיו', not_paused: 'לא בהפסקה', general_off: 'ביקשו בלי עדכונים כלליים', general_on: 'לא ביטלו עדכונים כלליים' },
  /** A name the owner gave, and what to say when the thing is gone. */
  named: (name: string) => `"${name}"`, gone: (name: string) => `"${name}" (כבר לא בשימוש)`, unknown: '(נמחק)',
  /** The whole rule. The conditions of a set are already joined. */
  joined: (match: 'all' | 'any' | 'none', parts: string[]) => (match === 'none' ? `לא נכון לגביהם: ${parts.join('; וגם לא: ')}` : parts.join(match === 'all' ? ', וגם ' : ', או ')),
  sentence: (match: 'all' | 'any', sets: string[]) => `מי ייכנס לקבוצה: ${sets.length === 1 ? sets[0] : sets.map((x) => `(${x})`).join(match === 'all' ? ' וגם ' : ' או ')}.`,
};
const SOURCE_SAID = {
  inbound_email: 'הצטרפו במייל ששלחו', web_form: 'הצטרפו בטופס באתר', import: 'נוספו על ידכם', file: 'נוספו בייבוא של קובץ או רשימה', hand: 'נוספו ידנית, אחד אחד', api: 'נוספו דרך ה־API',
};
