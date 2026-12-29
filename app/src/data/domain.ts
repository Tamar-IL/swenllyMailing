/** Connecting the studio's own domain: what to buy, what to write in the DNS, and how to say it. Pure, and shared with the server. */

/** One DNS record. `edit`: a record like it exists already and has to be changed, because there may be only one. */
export type Line = { type: 'TXT' | 'MX' | 'CNAME'; name: string; value: string; priority?: number; ok: boolean; edit?: boolean }
/** waiting: the records are not all there. lost: it worked, and the records are gone, so mail leaves from our domain meanwhile. */
export type OwnDomain = { domain: string; status: 'waiting' | 'active' | 'lost'; lines: Line[]; checked?: string }

const HOST = /^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/
export const MAILBOXES = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'walla.co.il', 'walla.com', 'icloud.com', 'live.com', 'zoho.com']
/** People paste an address of a site or of a mailbox; the domain is what is left. */
export const cleanDomain = (raw: string) => raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^.*@/, '').replace(/[/?#:].*$/, '').replace(/^www\./, '').replace(/\.$/, '')
export function domainError(d: string, home: string): string | undefined {
  if (!d) return 'חסר שם דומיין'
  if (/[^\x00-\x7f]/.test(d) || /(^|\.)xn--/.test(d)) return 'דומיין בעברית לא מתאים למייל. צריך דומיין באותיות באנגלית'
  if (!HOST.test(d)) return 'כותבים רק את הדומיין, למשל studio.co.il'
  if (d === home || d.endsWith('.' + home) || MAILBOXES.includes(d)) return 'צריך דומיין שרשום על שמך'
}
/** A domain that already has mailboxes keeps them. Laiby then works on a name beside it. */
export const besideOf = (d: string) => 'mail.' + d

export const CLOUDFLARE = { buy: 'https://domains.cloudflare.com', records: 'https://dash.cloudflare.com/?to=/:account/:zone/dns/records' }
export const BUY = [
  'נכנסים ל־domains.cloudflare.com ופותחים חשבון, עם כתובת מייל שתישאר שלך.',
  'מחפשים שם קצר באותיות באנגלית, שקל להכתיב בטלפון. הסיומות \u200e.com ו־\u200e.net הן המומלצות.',
  'רושמים את הדומיין על שמך או על שם העסק, ולא על שם מי שבנה את האתר.',
  'משלמים ומשאירים את החידוש האוטומטי פעיל. דומיין שלא חודש מפסיק לקבל מיילים.',
  'מאשרים את המייל שיגיע מ־Cloudflare. בלי האישור הדומיין יושהה.',
] as const
export const WHY_CLOUDFLARE = 'Cloudflare מוכרת במחיר עלות, בלי התייקרות בחידוש, ומוסיפים שם את כל הרשומות בקובץ אחד.'
/** Checked on 2026-12-29: .il is not on Cloudflare's list of endings. */
export const IL = 'סיומת \u200e.co.il\u200e לא נמכרת ב־Cloudflare. קונים אותה אצל רשם ישראלי מורשה, ומחברים באותה דרך.'

/** Everything in one file, as Cloudflare's "Import and Export" reads it. Records that must be edited by hand stay out. */
export function zoneFile(lines: Line[]): string {
  const quoted = (v: string) => (v.match(/.{1,250}/g) ?? []).map((p) => `"${p.replace(/["\\]/g, '\\$&')}"`).join(' '), full = (h: string) => h.replace(/\.?$/, '.')
  return lines.filter((l) => !l.ok && !l.edit).map((l) => `${full(l.name)}\t3600\tIN\t${l.type}\t${l.type === 'TXT' ? quoted(l.value) : `${l.type === 'MX' ? (l.priority ?? 10) + ' ' : ''}${full(l.value)}`}`).join('\n') + '\n'
}
/** What to type in the "name" box. Cloudflare and most others add the domain by themselves. */
export function shortName(name: string, domain: string) {
  const parts = domain.split('.'), ending = /^(co|org|net|ac|gov|muni|k12)$/.test(parts.at(-2) ?? '') && parts.at(-1)!.length === 2 ? 3 : 2, root = parts.slice(-ending).join('.')
  return name === root ? '@' : name.endsWith('.' + root) ? name.slice(0, -root.length - 1) : name
}
