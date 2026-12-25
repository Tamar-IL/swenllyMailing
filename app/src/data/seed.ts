/** MOCK DATA. Deterministic, dated relative to today, addresses on reserved example domains only. */
import { dayClosed, instant, isEve, wall } from './calendar'
import type { Block } from '../workspace/model'
import type { Campaign, Db, Group, Source, Subscriber } from './types'

const FIRST = 'אברהם:avraham יעקב:yaakov משה:moshe דוד:david שלמה:shlomo יוסף:yosef מנחם:menachem חיים:chaim שמואל:shmuel אליהו:eliyahu ישראל:yisrael נחמן:nachman בנימין:binyamin אהרן:aharon מרדכי:mordechai פנחס:pinchas שרה:sara רבקה:rivka רחל:rachel לאה:lea מרים:miriam חנה:chana אסתר:ester יהודית:yehudit נעמי:naomi צפורה:tzipora ברכה:bracha טובה:tova חיה:chaya שושנה:shoshana מלכה:malka אילה:ayala'.split(' ').map((s) => s.split(':'))
const LAST = 'כהן:cohen לוי:levi פרידמן:friedman גולדברג:goldberg רוזנברג:rosenberg וייס:weiss שפירא:shapira ברגר:berger קליין:klein הורוביץ:horowitz אביטן:avitan מזרחי:mizrahi בן־דוד:bendavid אזולאי:azulay שטרן:stern הלפרין:halperin זילברמן:zilberman רוט:roth מלכה:malka אדלר:adler גרינוולד:greenwald ביטון:biton חדד:hadad פולק:pollak טננבוים:tenenbaum'.split(' ').map((s) => s.split(':'))
export const GROUPS: Group[] = [{ id: 'g1', name: 'לקוחות הסטודיו' }, { id: 'g2', name: 'סדנת צילום' }, { id: 'g3', name: 'צילום מוצרים' }, { id: 'g4', name: 'בתי דפוס ועיצוב' }]
export const COUNTS = { active: 1248, pending: 31, removed: 19, blocked: 8 }

/** Small seeded generator (mulberry32), so the demo looks the same on every machine. */
export function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
export const REQUEST_TEXT = { mail: 'מייל עם הנושא ״הצטרפות״ לכתובת ההרשמה', form: 'סימון ״אני רוצה לקבל עדכונים במייל״ בטופס', import: 'רשימה שיובאה, עם הצהרה על מקור ההסכמה', manual: 'הוספה ידנית, לבקשת הנמען' } satisfies Record<Source, string>
export const CONFIRM_TEXT = 'כן'

const DAY = 864e5
/** Requests arrive between 7:00 and 22:00, and never in the future. */
const daytime = (t: number, roll: number) => { const d = new Date(t); d.setHours(7, Math.floor(roll * 900), 0, 0); return d.getTime() > t ? d.getTime() - DAY : d.getTime() }
function people(now: number): Subscriber[] {
  const r = random(7), out: Subscriber[] = [], used = new Set<string>()
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]
  const statuses = [...Array(COUNTS.active).fill('active'), ...Array(COUNTS.pending).fill('pending'), ...Array(COUNTS.removed).fill('removed'), ...Array(COUNTS.blocked).fill('blocked')] as Subscriber['status'][]
  statuses.forEach((status, i) => {
    const f = pick(FIRST), l = pick(LAST), nameless = r() < .06
    let email = `${f[1]}.${l[1]}@example.${pick(['com', 'com', 'com', 'org', 'net'])}`
    for (let k = 2; used.has(email); k++) email = email.replace(/\d*@/, `${k}@`)
    used.add(email)
    // Most people joined over two years; pending requests are recent, because they expire.
    const age = status === 'pending' ? r() * 6 + .05 : status === 'active' ? Math.pow(r(), 1.35) * 700 + .1 : r() * 420 + 40
    const joined = daytime(now - age * DAY, r()), roll = r(), source: Source = roll < .52 ? 'mail' : roll < .82 ? 'form' : 'import'
    const groups = GROUPS.filter((_, g) => r() < [.42, .24, .17, .08][g]).map((g) => g.id)
    const request = { at: new Date(joined).toISOString(), text: REQUEST_TEXT[source] }
    out.push({
      id: 's' + i, email, name: nameless ? '' : `${f[0]} ${l[0]}`, status, groups, source, joined: request.at,
      consent: status === 'pending' ? { request } : { request, confirm: { at: new Date(Math.min(now, joined + (r() * 9 + .2) * 36e5)).toISOString(), text: CONFIRM_TEXT } },
      ...(status === 'removed' ? { ended: { at: new Date(joined + r() * 38 * DAY).toISOString(), reason: 'השיבו ״הסרה״ לדיוור' } } : {}),
      ...(status === 'blocked' ? { ended: { at: new Date(joined + r() * 38 * DAY).toISOString(), reason: i % 4 ? 'הכתובת אינה קיימת' : 'הדיוור סומן כדואר זבל' } } : {}),
    })
  })
  // Two pending requests with a slip in the domain: the confirmation mail could never arrive.
  const pending = out.filter((s) => s.status === 'pending')
  pending[2].email = pending[2].email.replace(/@.*/, '@example.con'); pending[5].email = pending[5].email.replace(/@.*/, '@exmaple.con')
  return out.sort((a, b) => b.joined.localeCompare(a.joined))
}

export const FOOT: Block = { type: 'footer', text: 'סטודיו אגוז　·　להסרה השיבו ״הסרה״' }
export const mail = (subject: string, title: string, text: string, cta: string): Block[] => [{ type: 'subject', text: subject }, { type: 'cover', text: title, caption: 'EGOZ　/　STUDIO', photo: true }, { type: 'text', text }, { type: 'cta', text: cta }, structuredClone(FOOT)]

type Sent = [title: string, daysAgo: number, audience: string, sent: number, bounced: number, replies: number, removed: number, archived: boolean, content: Block[]]
const SENT: Sent[] = [
  ['סדנת ערב לצילום מוצרים', 4, 'g3', 208, 1, 23, 0, false, mail('נשארו שישה מקומות לסדנת הערב', 'ערב אחד, שולחן אחד.', 'שלום,\n\nביום רביעי נפגשים בסטודיו לערב של צילום מוצרים קטנים. כל משתתף עובד ליד שולחן משלו, עם תאורה ורקעים שמחכים במקום.', 'לשמירת מקום השיבו ״מקום״.')],
  ['ניוזלטר נובמבר', 27, 'all', 1236, 3, 41, 2, false, mail('שלושה רקעים שיש בכל בית', 'הרקע כבר אצלכם.', 'שלום,\n\nקרש חיתוך ישן, מפת פשתן ונייר אריזה חום. שלושתם עובדים מצוין מתחת למוצר קטן, וכל אחד נותן תחושה אחרת. במייל הזה הסבר קצר מתי לבחור בכל אחד.', 'יש לכם רקע אהוב? השיבו וספרו לנו.')],
  ['הזמנה לשיחת ייעוץ', 41, 'g1', 512, 0, 36, 1, false, mail('רבע שעה על הצילומים שלכם', 'נעבור יחד על התמונות.', 'שלום,\n\nלקוחות הסטודיו מוזמנים לשיחת ייעוץ קצרה בטלפון. שלחו מראש עד חמש תמונות, ונציע מה אפשר לשפר בתאורה ובסידור.', 'לתיאום השיבו עם מספר טלפון ושעה נוחה.')],
  ['ניוזלטר אוקטובר', 58, 'all', 1221, 4, 29, 3, false, mail('אור של סתיו, בלי ציוד נוסף', 'השעה הרכה של היום.', 'שלום,\n\nבשעות אחר הצהריים האור נמוך ורך יותר. במייל הזה שתי דרכים פשוטות להשתמש בו, גם כשהחלון קטן.', 'שאלות? השיבו למייל הזה.')],
  ['מחירון לבתי דפוס', 73, 'g4', 97, 0, 12, 0, false, mail('המחירון המעודכן לבתי דפוס', 'כל המחירים בעמוד אחד.', 'שלום,\n\nצירפנו את המחירון לצילום קטלוגים וחוברות, כולל זמני אספקה והנחת כמות.', 'לקבלת המחירון המלא השיבו ״מחירון״.')],
  ['ניוזלטר ספטמבר', 92, 'all', 1187, 6, 33, 2, false, mail('איך מסדרים שולחן לצילום', 'פחות חפצים, יותר מוצר.', 'שלום,\n\nהשאירו על השולחן רק מה שמסביר את המוצר. במייל הזה שלוש דוגמאות לפני ואחרי.', 'רוצים שנסתכל על הסידור שלכם? השיבו עם תמונה.')],
  ['תודה למשתתפי הסדנה', 118, 'g2', 287, 0, 48, 0, false, mail('תודה שהייתם איתנו', 'היה ערב מלא אור.', 'שלום,\n\nתודה על ערב נעים ומלא שאלות טובות. ריכזנו את עיקרי הדברים כדי שיהיה קל לחזור עליהם בבית.', 'לקבלת הסיכום השיבו ״סיכום״.')],
  ['ניוזלטר יולי', 154, 'all', 1102, 5, 26, 4, true, mail('צילום בקיץ, בצל', 'לא חייבים שמש ישירה.', 'שלום,\n\nבקיץ האור חזק מאוד. מעבר למקום מוצל, ליד קיר בהיר, נותן תוצאה רכה ונקייה.', 'שאלות? השיבו למייל הזה.')],
  ['שעות קיץ בסטודיו', 171, 'all', 1088, 2, 9, 1, true, mail('שעות הפעילות בחופש', 'גם בחופש אנחנו כאן.', 'שלום,\n\nבשבועות הקרובים הסטודיו פתוח בימים ראשון עד חמישי, בין 9:00 ל־14:00.', 'לתיאום ביקור השיבו עם שעה נוחה.')],
]
/** Days from `now` to a sendable slot: Sunday to Thursday at the given hour. */
export function weekday(now: number, days: number, hour: number) {
  const d = wall(new Date(now + days * DAY)); d.setHours(hour, 0, 0, 0)
  while (d.getDay() > 4 || dayClosed(d) || isEve(d)) d.setDate(d.getDate() + (days < 0 ? -1 : 1))
  return instant(d).toISOString()
}
export function seed(now = Date.now()): Db {
  const all = people(now)
  const sent: Campaign[] = SENT.map(([title, ago, audience, count, bounced, replies, removed, archived, content], i) => {
    const at = weekday(now, -ago, [10, 9, 11, 9, 12, 9, 18, 9, 8][i])
    return { id: 'c' + i, title, status: 'sent', archived, audience, at, updated: at, content, results: { sent: count, delivered: count - bounced, bounced, replies, removed, complaints: i === 3 ? 1 : 0 },
      to: all.filter((s) => s.consent.confirm && s.consent.confirm.at < at && (!s.ended || s.ended.at > at) && (audience === 'all' || s.groups.includes(audience))).map((s) => s.id) }
  })
  // The workspace's own mail drafts join the list by docId (see syncDrafts); two of them are already scheduled.
  const drafts = ([[0, 3], [1, 7], [4, 70], [5, 96]] as const).map(([docId, hours]): Campaign => ({ id: 'd' + docId, docId, title: '', status: 'draft', audience: 'all', updated: new Date(now - hours * 36e5).toISOString() }))
  const planned: Campaign[] = [
    { id: 'd3', docId: 3, title: '', status: 'scheduled', audience: 'g2', at: weekday(now, 2, 18), updated: new Date(now - DAY).toISOString() },
    { id: 'd2', docId: 2, title: '', status: 'scheduled', audience: 'all', at: weekday(now, 5, 9), updated: new Date(now - 1.2 * DAY).toISOString() },
  ]
  return { subscribers: all, groups: structuredClone(GROUPS), campaigns: [...planned, ...drafts, ...sent] }
}
