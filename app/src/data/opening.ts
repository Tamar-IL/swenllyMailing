/** Opening a business: its name, its address, and what a new one may send. Pure, and shared with the server. */
import { cleanSlug, slugError } from './join.ts'
import type { PlanId } from './plans.ts'

export type Offer = { handle: string; free: boolean; error?: string }
export type NewBusiness = { name: string; handle: string; /** They promised to write only to people who asked. */ agreed: boolean }
/** What `whoever runs Laiby` sees about each business. */
export type Business = { id: string; name: string; handle: string; owner: string; at: string; /** Opened by itself, so it starts with a daily limit. */ self: boolean; trusted: boolean; /** Without one, nothing is limited. */ plan?: PlanId; tier?: number; trial?: string; people: number; /** In the last seven days. */ sent: number; bounced: number; complaints: number; paused?: Pause; mine?: true }
export type Pause = 'bounce' | 'spam' | 'founder'
export type Businesses = { open: boolean; list: Business[] }
export type BusinessChange = { do: 'signup'; on: boolean } | { do: 'pause' | 'resume' | 'remove'; id: string } | { do: 'trust'; id: string; on: boolean } | { do: 'plan'; id: string; plan?: PlanId; tier?: number }

/** Names that belong to Laiby, or that would make a stranger look like someone in charge. */
const RESERVED = ['admin', 'administrator', 'postmaster', 'abuse', 'support', 'info', 'security', 'hostmaster', 'webmaster', 'login', 'billing', 'root', 'mail', 'www', 'noreply', 'no-reply', 'help', 'service', 'system', 'bounce', 'contact', 'office', 'news', 'team', 'account', 'accounts', 'payments', 'dmarc', 'mailer-daemon', 'privacy', 'legal', 'sales', 'gov', 'police', 'bank', 'leumi', 'bankleumi', 'hapoalim', 'poalim', 'bankhapoalim', 'discount', 'mizrahi', 'mizrahi-tefahot', 'paypal', 'google', 'gmail', 'amazon', 'cloudflare', 'btl', 'isracard', 'max', 'cal']
/** Look-alikes of our name, such as 1aiby, l-aiby and lalby. */
const likeUs = (h: string) => /[l1]a[i1][b8][yi]|lalby|iaiby/.test(h.replace(/[^a-z0-9]/g, ''))
export const cleanHandle = cleanSlug
export function handleError(raw: string): string | undefined {
  const h = cleanSlug(raw)
  if (!h) return 'חסר שם לכתובת'
  if (slugError(h, [])) return slugError(h, [])
  if (h.length < 2) return 'צריך לפחות שתי אותיות'
  if (RESERVED.includes(h) || likeUs(h)) return 'השם הזה שמור. אפשר לבחור שם אחר'
}
export const NAME_MAX = 60
export const cleanBusiness = (raw: string) => raw.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[\p{Cc}<>"]/gu, ' ').replace(/\s+/g, ' ').trim()
export function businessError(raw: string): string | undefined {
  const n = cleanBusiness(raw)
  if (!n) return 'חסר שם העסק'
  if (n.length > NAME_MAX) return 'השם ארוך מדי'
  if (/[^\p{Script=Hebrew}\p{Script=Latin}\P{L}]/u.test(n)) return 'אפשר להשתמש באותיות בעברית ובאנגלית'
  if (n.toLowerCase().split(' ').some(likeUs) || /(?<![א-ת])ל(יי|אי|איי)בי(?![א-ת])/.test(n) || /@|:\/\/|www\.|[a-z0-9]\.[a-z]{2,}/i.test(n)) return 'השם הזה לא מתאים. כותבים את שם העסק, בלי כתובת'
}
/** A first idea for the address: the name when it is in English, and otherwise the mail address of whoever opens. */
export function firstHandle(name: string, email: string): string {
  const tidy = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, ''), own = /[א-ת]/.test(name) ? '' : tidy(name)
  for (const h of [own, tidy(email.split('@')[0].split('+')[0])]) if (h && !handleError(h)) return h
  return ''
}

/** A new business starts small: a mail service trusts a sender slowly, and all businesses share one sender. Each good day doubles the next. */
export const FIRST_DAY = 200, MOST = 20_000
export const dayRoom = (best: number) => Math.min(MOST, Math.max(FIRST_DAY, best * 2))
/** How many days a mail to so many people takes. */
export function daysFor(people: number, day: number, left: number): number { let n = 1, rest = people - left, d = day; while (rest > 0) { n++; d = dayRoom(d); rest -= d } return n }
/** Too many addresses that do not exist, or people who marked it as spam. Amazon stops everyone at about half of this. */
export const unhealthy = (sent: number, bounced: number, spam: number): Pause | undefined => (spam >= 3 && spam / sent > 0.003 ? 'spam' : sent >= 50 && bounced / sent > 0.1 ? 'bounce' : undefined)
export const PAUSED: Record<Pause, string> = { bounce: 'הרבה כתובות ברשימה לא קיימות', spam: 'נמענים סימנו את הדיוור כדואר זבל', founder: 'השליחה נעצרה לבדיקה' }
