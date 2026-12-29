/* Sending is closed on Shabbat and on festival days as observed in Israel, and from 14:00 on the day before.
   This is a product default for this audience, to be confirmed by the owner. */
export const EVE_CLOSE = 14

/* Every send time is Israel time, wherever the owner's computer is. A "wall" date is a Date whose local fields show the Israeli clock. */
const IL = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
export function wall(d: Date) { const p = Object.fromEntries(IL.formatToParts(d).map((x) => [x.type, Number(x.value)])); return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) }
export function instant(w: Date) {
  const utc = Date.UTC(w.getFullYear(), w.getMonth(), w.getDate(), w.getHours(), w.getMinutes(), w.getSeconds())
  const offset = (t: number) => { const x = wall(new Date(t)); return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate(), x.getHours(), x.getMinutes(), x.getSeconds()) - Math.floor(t / 1000) * 1000 }
  return new Date(utc - offset(utc - offset(utc)))
}
const hebrew = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long' }), monthsHe = new Intl.DateTimeFormat('he-u-ca-hebrew', { month: 'long', year: 'numeric' })
type HebrewDay = { day: number; month: string; name: string; year: number }
const known = new Map<number, HebrewDay>()
/** The Hebrew day of a wall date. It is the day of the daylight hours: a new one is not begun at sunset. */
export function hebrewDay(w: Date): HebrewDay {
  const key = w.getFullYear() * 416 + w.getMonth() * 32 + w.getDate(); let d = known.get(key)
  if (!d) {
    const noon = new Date(w.getFullYear(), w.getMonth(), w.getDate(), 12), p = hebrew.formatToParts(noon), h = monthsHe.formatToParts(noon), of = (l: Intl.DateTimeFormatPart[], t: string) => l.find((x) => x.type === t)?.value ?? ''
    known.set(key, d = { day: Number(of(p, 'day')), month: of(p, 'month'), name: of(h, 'month'), year: Number(of(h, 'year').replace(/\D/g, '')) })
  }
  return d
}
/** What day it is on the Hebrew calendar as kept in Israel. `closed` days have no sending; the others are only named. */
export function holiday(w: Date): { name: string; closed?: true } | undefined {
  const { day, month } = hebrewDay(w), back = (n: number) => hebrewDay(new Date(w.getFullYear(), w.getMonth(), w.getDate() - n)), sunday = w.getDay() === 0, sabbath = w.getDay() === 6, on = (m: string, d: number) => month === m && day === d
  const closed = { Tishri: { 1: 'ראש השנה', 2: 'ראש השנה', 10: 'יום כיפור', 15: 'סוכות', 22: 'שמחת תורה' }, Nisan: { 15: 'פסח', 21: 'שביעי של פסח' }, Sivan: { 6: 'שבועות' } }[month] as Record<number, string> | undefined
  if (closed?.[day]) return { name: closed[day], closed: true }
  /** A fast that would fall on Shabbat moves to Sunday. */
  const fast = (m: string, d: number) => (on(m, d) && !sabbath) || (sunday && on(m, d + 1))
  if (fast('Tishri', 3)) return { name: 'צום גדליה' }
  if (month === 'Tishri' && day > 15 && day < 22) return { name: day === 21 ? 'הושענא רבה' : 'חול המועד סוכות' }
  for (let n = 0; n < 8; n++) { const d = back(n); if (d.month === 'Kislev' && d.day === 25) return { name: 'חנוכה' } }
  if (on('Tevet', 10)) return { name: 'עשרה בטבת' }
  if (on('Shevat', 15)) return { name: 'ט״ו בשבט' }
  if (month === 'Adar' || month === 'Adar II') { if ((day === 13 && !sabbath) || (day === 11 && w.getDay() === 4)) return { name: 'תענית אסתר' }; if (day === 14) return { name: 'פורים' }; if (day === 15) return { name: 'שושן פורים' } }
  if (month === 'Nisan' && day > 15 && day < 21) return { name: 'חול המועד פסח' }
  if (on('Iyar', 18)) return { name: 'ל״ג בעומר' }
  if (fast('Tamuz', 17)) return { name: 'שבעה עשר בתמוז' }
  if (fast('Av', 9)) return { name: 'תשעה באב' }
  if (on('Av', 15)) return { name: 'ט״ו באב' }
  const eve = { Elul: { 29: 'ראש השנה' }, Tishri: { 9: 'יום כיפור', 14: 'סוכות' }, Nisan: { 14: 'פסח' }, Sivan: { 5: 'שבועות' } }[month] as Record<number, string> | undefined
  if (eve?.[day]) return { name: `ערב ${eve[day]}` }
  if (day === 30 || day === 1) return { name: 'ראש חודש' }
}
/** Takes a wall date. */
export function dayClosed(d: Date) {
  if (d.getDay() === 6) return 'אין שליחה בשבת'
  const h = holiday(d)
  if (h?.closed) return `אין שליחה ב${h.name}`
}
export const isEve = (d: Date) => { const t = new Date(d); t.setDate(t.getDate() + 1); return !dayClosed(d) && !!dayClosed(t) }
export function slotError(d: Date, now = new Date()) {
  const w = wall(d), closed = dayClosed(w)
  if (closed) return closed
  if (isEve(w) && w.getHours() >= EVE_CLOSE) return `בערב שבת וחג שולחים עד ${EVE_CLOSE}:00`
  if (d.getTime() < now.getTime() - 6e4) return 'השעה הזאת כבר עברה'
}

/** A send that was stopped by a closed day goes on at 8:00 on the next open one. Undefined while sending is open. */
export function resumesAt(now: Date): Date | undefined {
  const w = wall(now), before = new Date(w); before.setDate(w.getDate() - 1)
  const early = w.getHours() < 8 && !!dayClosed(before)
  if (!early && !slotError(now, now)) return
  const d = new Date(w.getFullYear(), w.getMonth(), w.getDate() + (early && !dayClosed(w) ? 0 : 1), 8)
  while (dayClosed(d)) d.setDate(d.getDate() + 1)
  return instant(d)
}

const DAY = 864e5, dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const DAY_MONTH = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long' }), DAY_MONTH_YEAR = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })
/** Short relative date for lists: "היום, 10:20", "אתמול, 9:00", "23 בדצמבר", and the year when it differs. */
export function when(iso: string, time = false, now = new Date()) {
  const d = wall(new Date(iso)), today = wall(now), days = Math.round((dayStart(d) - dayStart(today)) / DAY), clock = ', ' + hour(iso)
  const word = { 0: 'היום', [-1]: 'אתמול', 1: 'מחר' }[days]
  if (word) return word + clock
  return (d.getFullYear() === today.getFullYear() ? DAY_MONTH : DAY_MONTH_YEAR).format(d) + (time ? clock : '')
}
/** How far away a coming time is, in days on the calendar. */
export function until(iso: string, now = new Date()) {
  const a = wall(now), b = wall(new Date(iso)), n = Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime() - new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()) / 864e5)
  return n <= 0 ? 'היום' : n === 1 ? 'מחר' : n === 2 ? 'בעוד יומיים' : `בעוד ${n} ימים`
}
export const dayMonth = (iso: string) => { const d = wall(new Date(iso)); return `${d.getDate()}.${d.getMonth() + 1}` }
export const hour = (iso: string) => { const d = wall(new Date(iso)); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` }
const MONTH = new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric' }), months = new Map<string, string>()
/** "דצמבר 2026". Cached, because lists ask for it for every row on every update. */
export function month(iso: string) {
  let label = months.get(iso)
  if (!label) months.set(iso, label = MONTH.format(wall(new Date(iso))))
  return label
}
export const fullDate = (d: Date) => wall(d).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })
const UNITS = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט']
const letters = (n: number) => { const s = n === 15 ? 'טו' : n === 16 ? 'טז' : ['', 'י', 'כ', 'ל'][Math.floor(n / 10)] + UNITS[n % 10]; return s.length > 1 ? s[0] + '״' + s[1] : s + '׳' }
/** 5787 is תשפ״ז. The thousands are left out, as is usual. */
export function hebrewYear(y: number) {
  let n = y % 1000, s = ''
  for (const [v, l] of [[400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל']] as const) while (n >= v) { s += l; n -= v }
  s += n === 15 ? 'טו' : n === 16 ? 'טז' : ['', 'י', 'כ'][Math.floor(n / 10)] + UNITS[n % 10]
  return s.length > 1 ? s.slice(0, -1) + '״' + s.at(-1) : s + '׳'
}
/** "י״ט", for the small line in a day of the month grid. */
export const hebrewNumeral = (w: Date) => letters(hebrewDay(w).day)
const hebrewOf = (w: Date, year = false) => { const h = hebrewDay(w); return `${letters(h.day)} ב${h.name}${year ? ' ' + hebrewYear(h.year) : ''}` }
export const hebrewDate = (d: Date) => hebrewOf(wall(d))
/** As `when`, by the Hebrew calendar: "היום, 10:20", "י״ט בטבת", and the year when it differs. */
export function whenHebrew(iso: string, time = false, now = new Date()) {
  const plain = when(iso, time, now), d = wall(new Date(iso))
  if (/^(היום|אתמול|מחר),/.test(plain)) return plain
  return hebrewOf(d, hebrewDay(d).year !== hebrewDay(wall(now)).year) + (time ? ', ' + hour(iso) : '')
}
/** The Hebrew months that a month covers: "כסלו–טבת תשפ״ז". */
export function hebrewMonths(year: number, month: number) {
  const a = hebrewDay(new Date(year, month, 1)), b = hebrewDay(new Date(year, month + 1, 0))
  return a.name === b.name ? `${a.name} ${hebrewYear(a.year)}` : a.year === b.year ? `${a.name}–${b.name} ${hebrewYear(b.year)}` : `${a.name} ${hebrewYear(a.year)}–${b.name} ${hebrewYear(b.year)}`
}
const hebrewOfMonth = new Map<string, string>()
/** By the name of the month, which `month` already remembers. */
export const monthHebrew = (iso: string) => { const key = month(iso); let v = hebrewOfMonth.get(key); if (!v) { const w = wall(new Date(iso)); hebrewOfMonth.set(key, v = hebrewMonths(w.getFullYear(), w.getMonth())) } return v }
export const num = (n: number) => n.toLocaleString('he-IL')
