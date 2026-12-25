/* Sending is closed on Shabbat and on festival days as observed in Israel, and from 14:00 on the day before.
   This is a product default for this audience, to be confirmed by the owner. */
export const EVE_CLOSE = 14
const FESTIVALS: Record<string, number[]> = { Tishri: [1, 2, 10, 15, 22], Nisan: [15, 21], Sivan: [6] }

/* Every send time is Israel time, wherever the owner's computer is. A "wall" date is a Date whose local fields show the Israeli clock. */
const IL = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
export function wall(d: Date) { const p = Object.fromEntries(IL.formatToParts(d).map((x) => [x.type, Number(x.value)])); return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) }
export function instant(w: Date) {
  const utc = Date.UTC(w.getFullYear(), w.getMonth(), w.getDate(), w.getHours(), w.getMinutes(), w.getSeconds())
  const offset = (t: number) => { const x = wall(new Date(t)); return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate(), x.getHours(), x.getMinutes(), x.getSeconds()) - Math.floor(t / 1000) * 1000 }
  return new Date(utc - offset(utc - offset(utc)))
}
const hebrew = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long' })
/** Takes a wall date. */
export function dayClosed(d: Date) {
  if (d.getDay() === 6) return 'אין שליחה בשבת'
  const p = hebrew.formatToParts(d), day = Number(p.find((x) => x.type === 'day')!.value), month = p.find((x) => x.type === 'month')!.value
  if (FESTIVALS[month]?.includes(day)) return 'אין שליחה בחג'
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
export const hebrewDate = (d: Date) => new Intl.DateTimeFormat('he-u-ca-hebrew', { day: 'numeric', month: 'long' }).format(wall(d)).replace(/\d+/, (n) => letters(Number(n)))
export const num = (n: number) => n.toLocaleString('he-IL')
