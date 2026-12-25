/** Joining by mail: addresses, the automatic reply, and reading what a person wrote. Pure, and shared with the server. */
export type Join = { slug: string; subject: string; text: string }

/** Closes every reply. The owner edits everything above it, and nothing can remove it (AC-B3). */
export const EXIT = 'להסרה מהרשימה השיבו ״הסרה״'
export const NAME = '{שם}'
export const LIMITS = { subject: 120, text: 4000 }

/** `egoz@…` joins the whole list; `egoz.sadna@…` joins one group as well. A handle never holds a dot, so two studios cannot collide. */
export const localPart = (handle: string, slug: string) => (slug ? `${handle}.${slug}` : handle)
export const addressOf = (s: { handle: string; domain: string }, slug: string) => `${localPart(s.handle, slug)}@${s.domain}`
export const defaultJoin = (studio: string, group: string, slug: string): Join => ({
  slug, subject: group ? `הצטרפת לרשימת ${group}` : `הצטרפת לרשימה של ${studio}`,
  text: `שלום ${NAME},\n\nההצטרפות ${group ? `לרשימת ${group}` : 'לרשימה'} של ${studio} הצליחה. מעכשיו העדכונים יגיעו ישר לתיבת המייל.\n\nיש שאלה? אפשר פשוט להשיב למייל הזה.`,
})
export const cleanSlug = (s: string) => s.trim().toLowerCase()
export function slugError(raw: string, taken: string[]): string | undefined {
  const s = cleanSlug(raw)
  if (!s) return 'חסר שם לכתובת'
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(s) || s.length > 30) return 'אפשר להשתמש באותיות באנגלית, בספרות ובמקף'
  if (taken.includes(s)) return 'הכתובת הזאת כבר בשימוש בקבוצה אחרת'
}
/** A new group gets the next free number: easy to dictate by phone, and the owner can change it. */
export function freeSlug(taken: string[]) { let n = 1; while (taken.includes(String(n))) n++; return String(n) }
export const replyError = (j: { subject: string; text: string }) => (!j.subject.trim() ? 'חסרה שורת נושא' : /[\r\n]/.test(j.subject) || j.subject.length > LIMITS.subject ? 'שורת הנושא ארוכה מדי' : !j.text.trim() ? 'המייל ריק' : j.text.length > LIMITS.text ? 'המייל ארוך מדי' : undefined)

/** Puts the person's name in, or closes the gap when there is none: "שלום {שם}," becomes "שלום,". */
export const fill = (text: string, name: string) => text.replace(/([ \t]?)\{שם\}/g, (_, gap: string) => (name ? gap + name : '')).replace(/^[ ,]+/, '')
/** A name comes from the sender, so anything that could carry a link or an instruction is dropped. */
export function safeName(raw: string) {
  const s = raw.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s+/g, ' ')
  return s.length > 60 || /[@/\\<>{}[\]:]|www\.|\.\p{L}{2,}/iu.test(s) ? '' : s
}

const QUOTE = [/^>/, /^on\b.*wrote:$/i, /^(בתאריך|ב)[^:]{0,40}.*(כתב|מאת).*:$/, /^-{2,} ?(original message|הודעה מקורית)/i, /^_{8,}/, /^(from|מאת):/i]
/** What the person wrote, without the mail it answers. */
export function ownText(body: string) {
  const lines = body.replace(/\r/g, '').split('\n'), cut = lines.findIndex((l) => { const t = l.slice(0, 400).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim(); return QUOTE.some((q) => q.test(t)) })
  return (cut < 0 ? lines : lines.slice(0, cut)).join('\n').trim()
}
const SOFT = 'נא|אנא|בבקשה|תודה|תודה רבה|מראש|please|thanks|thank you'
const LIST = 'מהרשימה|מרשימת התפוצה|מרשימת הדיוור|מרשימת המיילים|מהתפוצה|מהדיוור|מהעדכונים'
/** The whole first line is the request: "הסרה", "נא להסיר אותי, תודה". */
const LINE = new RegExp(`^(?:(?:${SOFT}) )*(?:ל?הסרה|הסר|הסירו|הסירי|להסיר|תסירו|תסיר|תסירי|unsubscribe|remove|remove me|stop)(?: (?:אותי|אותנו|${LIST}|${SOFT}))*$`, 'i')
/** The request inside a sentence. It must name the writer or the list, so "להוריד את הקובץ" is not one. */
const PHRASE = new RegExp(`(?:^|[^\\p{L}])(?:הסירו|הסירי|הסר|תסירו|תסיר|תסירי|להסיר|הורידו|תורידו|תוריד|תורידי|להוריד|הוציאו|תוציאו|להוציא) (?:(?:אותי|אותנו)(?: (?:בבקשה|נא))?(?: (?:${LIST})|(?=$|[\\s]*[.,!\\n]))|(?:את )?(?:הכתובת|המייל|הכתובת שלי|המייל שלי|השם שלי) (?:${LIST})|(?:${LIST}))|(?:הפסיקו|תפסיקו|תפסיק|להפסיק|די) לשלוח|(?:לא|איני|אינני) (?:מעוניין|מעוניינת|מעוניינים|רוצה|רוצים)(?: יותר)? (?:לקבל|מיילים|דיוורים)|(?:אל|לא) (?:תשלחו|תשלח|לשלוח)(?: לי| אליי| לנו)? יותר|unsubscribe me|remove me from`, 'iu')
/** "Do not remove me" and "how do I remove me from the photo" are the opposite, or a question. */
const NOT = /(?:^|[^\p{L}])(?:אל|לא|איך|למה|מדוע) (?:נא )?(?:הסר|הסיר|תסיר|תסירו|תסירי|להסיר|תוריד|תורידו|תורידי|להוריד|תוציאו|להוציא|הסרתם|הורדתם|להפסיק|תפסיקו|תפסיק)/u
const GREETING = /^(?:שלום|שלום רב|שלום וברכה|היי|הי|בוקר טוב|ערב טוב|צהריים טובים|לכבוד|בסד|בעזהי|hi|hello)(?: .{0,25})?$/i
const bare = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e"'״׳“”]/g, '').replace(/[.,!*:;\-–]+/g, ' ').replace(/\s+/g, ' ').trim()
/** True when a mail asks to leave. The subject counts because the mail program's own unsubscribe button uses it. */
export function wantsOut(subject: string, body: string) {
  const own = ownText(body), lines = own.split('\n', 40).map((l) => bare(l.slice(0, 200))).filter(Boolean), first = lines.find((l) => LINE.test(l) || !GREETING.test(l)) ?? ''
  if (LINE.test(first) || LINE.test(bare(subject))) return true
  return own.length < 400 && !NOT.test(own) && PHRASE.test(own)
}
