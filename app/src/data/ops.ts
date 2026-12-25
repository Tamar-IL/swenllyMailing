/** Domain rules as pure functions: (db, input) => new db. The safety rules of PRD section 9 live here and in import.ts. */
import type { Block } from '../workspace/model'
import { clean, addressError, suggestion } from './email'
import { REQUEST_TEXT } from './seed'
import type { Campaign, Db, Source, Subscriber } from './types'

const iso = () => new Date().toISOString()
const uid = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const patch = (db: Db, ids: Iterable<string>, f: (s: Subscriber) => Subscriber): Db => { const set = new Set(ids); return { ...db, subscribers: db.subscribers.map((s) => (set.has(s.id) ? f(s) : s)) } }

/** Only confirmed subscribers can ever receive a campaign (AC-S4). There is no parameter that widens this. */
export const recipients = (db: Db, audience: string) => db.subscribers.filter((s) => s.status === 'active' && (audience === 'all' || s.groups.includes(audience)))
export const waitingIn = (db: Db, audience: string) => db.subscribers.filter((s) => s.status === 'pending' && (audience === 'all' || s.groups.includes(audience))).length
export const groupName = (db: Db, id: string) => (id === 'all' ? 'כל המנויים' : db.groups.find((g) => g.id === id)?.name ?? 'קבוצה שנמחקה')

/* Subscribers */
export function addSubscriber(db: Db, input: { email: string; name: string; groups: string[]; source?: Source }): { db: Db; id: string } | { error: string } {
  const email = clean(input.email), bad = addressError(email)
  if (bad) return { error: bad }
  const found = db.subscribers.find((s) => s.email === email)
  if (found) return { error: { active: 'הכתובת כבר ברשימה', pending: 'הכתובת כבר ממתינה לאישור', removed: 'הנמען ביקש הסרה. רק בקשה חדשה ממנו תחזיר אותו', blocked: 'הכתובת חסומה ולא ניתן להוסיף אותה' }[found.status] }
  const source = input.source ?? 'manual', id = uid('s'), at = iso()
  return { id, db: { ...db, subscribers: [{ id, email, name: input.name.trim(), status: 'pending', groups: input.groups, source, joined: at, consent: { request: { at, text: REQUEST_TEXT[source] } } }, ...db.subscribers] } }
}
export const renameSubscriber = (db: Db, id: string, name: string) => patch(db, [id], (s) => ({ ...s, name }))
/** A new address was never confirmed, so the subscriber goes back to pending until it answers "כן". */
export function changeAddress(db: Db, id: string, raw: string): { db: Db } | { error: string } {
  const email = clean(raw), bad = addressError(email)
  if (bad) return { error: bad }
  if (db.subscribers.some((s) => s.email === email && s.id !== id)) return { error: 'הכתובת כבר קיימת ברשימה' }
  return { db: patch(db, [id], (s) => ({ ...s, email, status: 'pending', consent: { request: { at: iso(), text: 'שינוי כתובת. נשלחה בקשת אישור לכתובת החדשה' } } })) }
}
export const setGroup = (db: Db, ids: Iterable<string>, group: string, on: boolean) => patch(db, ids, (s) => (s.groups.includes(group) === on ? s : { ...s, groups: on ? [...s.groups, group] : s.groups.filter((g) => g !== group) }))
/** Leaving is always allowed; rejoining needs a new request from the subscriber, so there is no inverse operation. */
export const removeSubscribers = (db: Db, ids: Iterable<string>) => patch(db, ids, (s) => (s.status === 'active' || s.status === 'pending' ? { ...s, status: 'removed', ended: { at: iso(), reason: 'הוסרו על ידי הסטודיו' } } : s))
export const createGroup = (db: Db, name: string) => { const id = uid('g'); return { id, db: { ...db, groups: [...db.groups, { id, name: name.trim() }] } } }
export const renameGroup = (db: Db, id: string, name: string): Db => ({ ...db, groups: db.groups.map((g) => (g.id === id ? { ...g, name } : g)) })
/** Deleting a group keeps its people. A scheduled campaign aimed at it returns to draft instead of widening to everyone. */
export const deleteGroup = (db: Db, id: string): Db => ({
  groups: db.groups.filter((g) => g.id !== id), subscribers: db.subscribers.map((s) => (s.groups.includes(id) ? { ...s, groups: s.groups.filter((g) => g !== id) } : s)),
  campaigns: db.campaigns.map((c) => (c.audience !== id || c.status === 'sent' || c.status === 'sending' ? c : { ...c, audience: 'all', status: 'draft', at: undefined })),
})
export const nameError = (db: Db, name: string, except?: string) => (!name.trim() ? 'חסר שם לקבוצה' : db.groups.some((g) => g.id !== except && g.name === name.trim()) ? 'כבר יש קבוצה בשם הזה' : undefined)

export type Filter = { view: SubscriberView; q: string; group: string; source: string }
export type SubscriberView = 'active' | 'pending' | 'removed' | 'blocked' | 'all'
export function filterSubscribers(db: Db, f: Filter) {
  const q = f.q.trim().toLowerCase()
  return db.subscribers.filter((s) => (f.view === 'all' || s.status === f.view) && (!f.group || (f.group === 'none' ? !s.groups.length : s.groups.includes(f.group))) && (!f.source || s.source === f.source) && (!q || s.email.includes(q) || s.name.toLowerCase().includes(q)))
}
export const suspicious = (db: Db) => db.subscribers.filter((s) => s.status === 'pending' && suggestion(s.email))
/** What reached one person: every campaign sent to their groups after they confirmed and before they left. */
export function deliveries(db: Db, s: Subscriber) {
  const from = s.consent.confirm?.at
  if (!from) return []
  return db.campaigns.filter((c) => c.status === 'sent' && c.at! > from && (!s.ended || c.at! <= s.ended.at) && (c.audience === 'all' || s.groups.includes(c.audience))).sort((a, b) => b.at!.localeCompare(a.at!))
}

/* Campaigns */
const mapCampaign = (db: Db, id: string, f: (c: Campaign) => Campaign): Db => ({ ...db, campaigns: db.campaigns.map((c) => (c.id === id ? f(c) : c)) })
export const setAudience = (db: Db, id: string, audience: string) => mapCampaign(db, id, (c) => ({ ...c, audience }))
export const schedule = (db: Db, id: string, at: Date, audience: string) => mapCampaign(db, id, (c) => ({ ...c, status: 'scheduled', at: at.toISOString(), audience }))
export const unschedule = (db: Db, id: string) => mapCampaign(db, id, (c) => ({ ...c, status: 'draft', at: undefined, updated: iso() }))
export const archive = (db: Db, id: string, archived: boolean) => mapCampaign(db, id, (c) => ({ ...c, archived }))
export const removeCampaign = (db: Db, id: string): Db => ({ ...db, campaigns: db.campaigns.filter((c) => c.id !== id) })
/** Freezes the content and the recipient count at the moment the owner approved the send. */
export const beginSend = (db: Db, id: string, content: Block[], title: string) => mapCampaign(db, id, (c) => ({ ...c, title, status: 'sending', at: iso(), content: structuredClone(content), results: { sent: recipients(db, c.audience).length, delivered: 0, bounced: 0, replies: 0, removed: 0, complaints: 0 } }))
export function advanceSend(db: Db, id: string, step = .13): Db {
  return mapCampaign(db, id, (c) => {
    if (c.status !== 'sending') return c
    const r = c.results!, bounced = Math.floor(r.sent * .002), delivered = Math.min(r.sent - bounced, r.delivered + Math.max(1, Math.ceil(r.sent * step)))
    return delivered < r.sent - bounced ? { ...c, results: { ...r, delivered } } : { ...c, status: 'sent', docId: undefined, results: { ...r, delivered: r.sent - bounced, bounced } }
  })
}

/** Drafts are the workspace's own mail conversations; this keeps the campaign list in step with them. */
export function syncDrafts(db: Db, docs: { id: number; kind?: string; title: string }[]): Db {
  const mails = docs.filter((d) => !d.kind), ids = new Set(mails.map((d) => d.id)), known = new Set(db.campaigns.map((c) => c.docId))
  const kept = db.campaigns.filter((c) => c.docId == null || ids.has(c.docId) || c.status === 'sending'), added = mails.filter((d) => !known.has(d.id))
  if (!added.length && kept.length === db.campaigns.length && kept.every((c) => c.docId == null || c.title === (mails.find((d) => d.id === c.docId)?.title ?? c.title))) return db
  return { ...db, campaigns: [...added.map((d): Campaign => ({ id: 'd' + d.id + '-' + Date.now().toString(36), docId: d.id, title: d.title, status: 'draft', audience: 'all', updated: iso() })), ...kept.map((c) => ({ ...c, title: mails.find((d) => d.id === c.docId)?.title ?? c.title }))] }
}

export * from './calendar'

/** Filter-safety check (AC-B4): links and images are what filtered connections most often block. */
export type Warning = { block: number; kind: 'link' | 'image' | 'html'; text: string }
export function filterCheck(blocks: Block[]): Warning[] {
  const out: Warning[] = [], URL = /https?:\/\/|www\./i
  blocks.forEach((b, block) => {
    if (b.type === 'html') { if (/<img|<a\s|https?:/i.test(b.text)) out.push({ block, kind: 'html', text: 'קוד HTML עם קישור או תמונה חיצונית' }) }
    else if (URL.test([b.text, b.url, b.rich].join(' '))) out.push({ block, kind: 'link', text: b.type === 'button' ? 'כפתור שמוביל לאתר חיצוני' : 'קישור לאתר חיצוני בתוך הטקסט' })
    if ((b.src?.length ?? 0) > 400_000) out.push({ block, kind: 'image', text: 'תמונה כבדה, מעל ‎300KB' })
  })
  return out
}
