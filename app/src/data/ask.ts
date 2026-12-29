/** What Laiby can answer from the owner's own data. Every figure is counted here and now; nothing is guessed. */
import * as ops from './ops'
import { IL, shortName, WHY_CLOUDFLARE, type Line } from './domain'
import type { Db } from './types'

export type Answer = { text: string; /** A screen, or `support` for the message to the people behind Laiby. */ to?: string; action?: string; /** DNS records to show under the words, each ready to copy. */ lines?: Line[]; domain?: string }
export const QUESTIONS = { next: 'מתי הדיוור הבא?', last: 'איך היה הדיוור האחרון?', month: 'כמה הצטרפו החודש?', typos: 'יש כתובות שגויות?', biggest: 'איזו קבוצה הכי גדולה?', buy: 'איפה קונים דומיין?', domain: 'איך מחברים דומיין?', records: 'אילו רשומות DNS להוסיף?', file: 'איך שולחים קובץ?', support: 'איך פונים לתמיכה?' } as const
export type Topic = keyof typeof QUESTIONS
/** What is worth asking on each screen. */
export const topicsFor = (path: string): Topic[] => (path === 'subscribers' || path === 'import' ? ['month', 'typos'] : path === 'groups' ? ['biggest', 'month'] : path === 'domain' ? ['records', 'domain', 'buy'] : path === 'files' ? ['file', 'domain'] : ['next', 'last'])
export function topicOf(t: string): Topic | undefined {
  const makes = /(?:^|\s)(?:כתבי|תכתבי|תכתוב|נסחי|תנסחי|צרי|תצרי|הכיני|תכיני|הוסיפי|תוסיפי|קצרי)(?=\s|$)/.test(t) // a request to write, not a question
  if (!makes && /תמיכה|נציג|תקלה|לא עובד/.test(t)) return 'support'
  if (!makes && /רשומ(?:ה|ות).*(?:DNS|דומיי?ן|להוסיף|חסר)|\b(?:DNS|MX|SPF|DKIM|DMARC)\b/i.test(t)) return 'records'
  if (!makes && /דומיי?ן|domain|cloudflare|קלאודפלר/i.test(t)) return /קונים|לקנות|קני(?:ה|יה|ית)(?=\s|$|\?)|לרכוש|רכיש|איפה|היכן|עולה|מחיר|\bbuy\b/i.test(t) ? 'buy' : 'domain'
  if (!makes && /(?:איך|אפשר|רוצה|להוסיף|לשלוח|לצרף).*(?:קובץ|קבצים|PDF)/i.test(t)) return 'file'
  if (/(?:מתי|מה).*(?:הבא|מתוזמ)/.test(t)) return 'next'
  if (/(?:איך|מה|כמה).*(?:אחרון|תשובות|תוצאות)/.test(t)) return 'last'
  if (/כמה.*(?:הצטרפ|מנוי|חדשים)/.test(t)) return 'month'
  if (/שגוי|שגיא|הקלדה/.test(t)) return 'typos'
  if (/קבוצה.*גדול/.test(t)) return 'biggest'
}
const pct = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 1 }) + '%'
export function answer(db: Db, topic: Topic, now = new Date()): Answer {
  if (topic === 'support') return { text: 'אפשר לכתוב כאן הודעה. היא מגיעה לאנשים שמפעילים את Laiby, והתשובה חוזרת למייל שלך.', to: 'support', action: 'כתיבת הודעה' }
  if (topic === 'buy') return { text: `${WHY_CLOUDFLARE} זו ההמלצה שלי.\n\nבוחרים שם קצר באותיות באנגלית, רושמים אותו על שמך, ומשאירים חידוש אוטומטי.\n\n${IL}`, to: 'domain', action: 'למדריך המלא' }
  if (topic === 'domain') {
    const own = db.studio.own, missing = own?.lines.filter((l) => !l.ok).length ?? 0
    if (own?.status === 'active') return { text: `הדומיין ${own.domain} מחובר, והמיילים יוצאים ממנו.`, to: 'domain', action: 'לדומיין' }
    if (own) return { text: own.status === 'lost' ? `ל־${own.domain} חסרות רשומות, ולכן המיילים יוצאים בינתיים מהכתובת הרגילה. במסך הדומיין רואים מה להחזיר.` : `התחלנו לחבר את ${own.domain}. ${missing === 1 ? 'חסרה עוד רשומה אחת' : `חסרות עוד ${missing} רשומות`}. מוסיפים אותן במקום שבו מנהלים את הדומיין, ואז לוחצים על ״בדיקת הרשומות״.`, to: 'domain', action: 'להמשך החיבור' }
    return { text: '1. כותבים את הדומיין במסך ״דומיין״.\n2. אני מכינה את הרשומות שצריך. ב־Cloudflare מוסיפים את כולן בקובץ אחד, ובמקום אחר מעתיקים אותן אחת אחת.\n3. לוחצים על ״בדיקת הרשומות״.\n\nתיבות מייל ואתר שכבר עובדים בדומיין לא ייפגעו. עוד אין דומיין? אפשר לשאול אותי איפה קונים.', to: 'domain', action: 'לחיבור הדומיין' }
  }
  if (topic === 'records') {
    const own = db.studio.own
    if (!own) return { text: 'כתבו לי את הדומיין, למשל ״חברי את studio.com״, ואכין את הרשומות שלו. הן שונות בכל דומיין.', to: 'domain', action: 'למסך הדומיין' }
    const left = own.lines.filter((l) => !l.ok)
    if (!left.length) return { text: own.status === 'active' ? `אין מה להוסיף. ${own.domain} מחובר וכל הרשומות במקומן.` : 'כל הרשומות נמצאו. האישור הסופי לוקח עוד כמה דקות.', to: 'domain', action: 'לדומיין' }
    return { text: `${left.length === 1 ? 'זו הרשומה שצריך' : `אלה ${left.length} הרשומות שצריך`} להוסיף ל־${own.domain}. ב־Cloudflare נכנסים ל־DNS ואז ל־Records, ומשאירים את הענן אפור (DNS only).${left.some((l) => l.edit) ? ' רשומה שמסומנת ״יש לעדכן״ כבר קיימת: מחליפים את הערך שלה, ולא מוסיפים עוד אחת.' : ''}`, lines: left, domain: own.domain, to: 'domain', action: 'לבדיקה ולקובץ להורדה' }
  }
  if (topic === 'file') return { text: 'מעלים את הקובץ ומוסיפים לדיוור בלוק ״קובץ מצורף״. הוא מגיע בתוך המייל לכל הנמענים, בלי אתר ובלי הורדה.\n\nאפשר לבחור בהגדרות הבלוק שהקובץ יישלח רק למי שמבקשים.', to: 'files', action: 'לקבצים' }
  if (topic === 'next') {
    const c = db.campaigns.filter((x) => x.status === 'scheduled').sort((a, b) => a.at!.localeCompare(b.at!))[0]
    return c ? { text: `״${c.title}״ יישלח ${ops.until(c.at!, now)}, ב${ops.fullDate(new Date(c.at!))} בשעה ${ops.hour(c.at!)}, ל־${ops.num(ops.recipients(db, c.audience).length)} נמענים.`, to: 'campaigns/' + c.id, action: 'פתיחת הדיוור' } : { text: 'אין כרגע דיוור מתוזמן.', to: 'campaigns', action: 'לדיוורים' }
  }
  if (topic === 'last') {
    const c = db.campaigns.filter((x) => x.status === 'sent').sort((a, b) => b.at!.localeCompare(a.at!))[0]
    if (!c) return { text: 'עוד לא נשלח דיוור.' }
    const r = c.results!; return { text: `״${c.title}״ נמסר ל־${ops.num(r.delivered)} נמענים, ו־${ops.num(r.replies)} מהם השיבו (${pct(ops.replyRate(c))}).`, to: 'campaigns/' + c.id, action: 'לתוצאות' }
  }
  if (topic === 'month') { const [before, today] = ops.growth(db, 2, now).map((x) => x.n), joined = db.subscribers.filter((s) => ops.month(s.joined) === ops.month(now.toISOString())).length; return { text: `${ops.num(joined)} הצטרפו מתחילת החודש. ברשימה יש עכשיו ${ops.num(today)} מנויים פעילים, לעומת ${ops.num(before)} בסוף החודש הקודם.`, to: 'subscribers', action: 'למנויים' } }
  if (topic === 'typos') { const l = ops.suspicious(db); return l.length ? { text: l.length === 1 ? 'בכתובת אחת יש כנראה שגיאת הקלדה.' : `ב־${l.length} כתובות יש כנראה שגיאת הקלדה.`, to: 'subscribers/' + l[0].id, action: 'לכתובת הראשונה' } : { text: 'לא מצאתי כתובות שנראות שגויות.' } }
  const g = [...db.groups].sort((a, b) => ops.recipients(db, b.id).length - ops.recipients(db, a.id).length)[0]
  return g ? { text: `״${g.name}״, עם ${ops.num(ops.recipients(db, g.id).length)} מנויים.`, to: 'groups/' + g.id, action: 'לקבוצה' } : { text: 'עוד אין קבוצות.' }
}
/** The same records in words, for a conversation that shows only text. */
export const recordsText = (a: Answer) => (a.lines ?? []).map((l) => `${l.type}\nשם: ${shortName(l.name, a.domain!)}\nערך: ${l.value}${l.priority != null ? `\nעדיפות: ${l.priority}` : ''}`).join('\n\n')
/** A domain someone wrote inside a request to connect it. */
export const domainIn = (t: string) => (/חבר|לחבר|connect|רשומ|DNS/i.test(t) ? /(?:^|[\s"״/@])((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[\s"״/?,.!])/i.exec(t)?.[1].toLowerCase().replace(/^www\./, '') : undefined)
