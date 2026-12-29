/** Domain rules as pure functions: (db, input) => new db. The safety rules of PRD section 9 live here and in import.ts. */
import { bin, keepsFrom } from './trash'
import type { Block } from '../workspace/model'
import { NOTE_MAX } from './draft'
import { clean, addressError, suggestion } from './email'
import { instant, slotError, wall } from './calendar'
import { FORGOTTEN } from './forgotten'
import { contentError, GRACE, withExit } from './campaign'
import { cleanSlug, defaultJoin, freeSlug, slugError, type Join } from './join'
import { REQUEST_TEXT } from './seed'
import type { Campaign, Db, Source, Subscriber } from './types'

const iso = () => new Date().toISOString()
const uid = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const patch = (db: Db, ids: Iterable<string>, f: (s: Subscriber) => Subscriber): Db => { const set = new Set(ids); return { ...db, subscribers: db.subscribers.map((s) => (set.has(s.id) ? f(s) : s)) } }

/** Only active subscribers can ever receive a campaign (AC-S4). There is no parameter that widens this. */
export const recipients = (db: Db, audience: string) => db.subscribers.filter((s) => s.status === 'active' && (audience === 'all' || s.groups.includes(audience)))
export const groupName = (db: Db, id: string) => (id === 'all' ? 'כל המנויים' : !id ? 'לא נבחר קהל' : db.groups.find((g) => g.id === id)?.name ?? 'קבוצה שנמחקה')

/* Subscribers */
export function addSubscriber(db: Db, input: { email: string; name: string; groups: string[]; source?: Source; id?: string }): { db: Db; id: string } | { error: string } {
  const email = clean(input.email), bad = addressError(email)
  if (bad) return { error: bad }
  const found = db.subscribers.find((s) => s.email === email)
  if (found) return { error: { active: 'הכתובת כבר ברשימה', removed: 'הכתובת הוסרה מהרשימה. רק בקשה חדשה מהנמען תחזיר אותה', blocked: 'הכתובת חסומה ולא ניתן להוסיף אותה' }[found.status] }
  if (isForgotten(db, email)) return { error: FORGOTTEN }
  const source = input.source ?? 'manual', id = input.id ?? uid('s'), at = iso()
  return { id, db: { ...db, subscribers: [{ id, email, name: input.name.trim(), status: 'active', groups: input.groups, source, joined: at, consent: { request: { at, text: REQUEST_TEXT[source] } } }, ...db.subscribers] } }
}
export const renameSubscriber = (db: Db, id: string, name: string) => patch(db, [id], (s) => ({ ...s, name }))
export const setFace = (db: Db, id: string, face: string) => patch(db, [id], ({ face: _, ...s }) => (face ? { ...s, face } : s))
/** The proof of the old address is kept beside it. */
export function changeAddress(db: Db, id: string, raw: string): { db: Db } | { error: string } {
  const email = clean(raw), bad = addressError(email)
  if (bad) return { error: bad }
  if (db.subscribers.some((s) => s.email === email && s.id !== id)) return { error: 'הכתובת כבר קיימת ברשימה' }
  if (isForgotten(db, email)) return { error: FORGOTTEN }
  // The same address in other letters is not a change, and a person who left cannot come back this way.
  if (db.subscribers.some((s) => s.id === id && (s.email === email || s.status === 'removed' || s.status === 'blocked'))) return { db }
  return { db: patch(db, [id], (s) => ({ ...s, email, consent: { past: [...(s.consent.past ?? []), { email: s.email, request: s.consent.request }], request: { at: iso(), text: 'הכתובת עודכנה על ידי הסטודיו' } } })) }
}
export const setGroup = (db: Db, ids: Iterable<string>, group: string, on: boolean) => patch(db, ids, (s) => (s.groups.includes(group) === on ? s : { ...s, groups: on ? [...s.groups, group] : s.groups.filter((g) => g !== group) }))
/** Leaving is always allowed; rejoining needs a new request from the subscriber, so there is no inverse operation. */
export const removeSubscribers = (db: Db, ids: Iterable<string>, at = iso()) => patch(db, ids, (s) => (s.status === 'active' ? { ...s, status: 'removed', ended: { at, reason: 'הוסרו על ידי הסטודיו', mine: true } } : s))
/** DEMO only: a short mark in place of the address. The server keeps a keyed fingerprint. */
const mark = (email: string) => { let h = 5381; for (const c of email) h = (h * 33) ^ c.charCodeAt(0); return (h >>> 0).toString(36) }
export const isForgotten = (db: Db, email: string) => !!db.forgotten?.includes(mark(email))
/** Everything about one person goes, except the mark that keeps an old file from bringing them back. */
export function erase(db: Db, id: string): Db {
  const p = db.subscribers.find((s) => s.id === id); if (!p) return db
  const mails = new Set([p.email, ...(p.consent.past ?? []).map((x) => x.email)]), theirs = (x: { email: string }) => mails.has(x.email)
  return { ...db, subscribers: db.subscribers.filter((s) => s !== p), held: db.held.filter((h) => !theirs(h)), requests: db.requests.filter((r) => !theirs(r)), ...(db.trash ? { trash: db.trash.filter((t) => !(t.was?.held && theirs(t.was.held))) } : {}), forgotten: [...new Set([...(db.forgotten ?? []), ...[...mails].map(mark)])] }
}
/** Undoes the studio's own removal, for thirty days. Whoever asked to leave stays out. */
export const restoreSubscribers = (db: Db, ids: Iterable<string>, from = keepsFrom().toISOString()) => patch(db, ids, ({ ended, ...s }) => (s.status === 'removed' && ended?.mine && ended.at > from ? { ...s, status: 'active' } : { ...s, ...(ended ? { ended } : {}) }))
export const slugs = (db: Db, except?: string) => db.groups.filter((g) => g.id !== except).map((g) => g.join.slug)
export const createGroup = (db: Db, name: string, id = uid('g'), slug = freeSlug(slugs(db))) => ({ id, db: { ...db, groups: [...db.groups, { id, name: name.trim(), join: defaultJoin(db.studio.name, name.trim(), slug) }] } })
export const renameGroup = (db: Db, id: string, name: string): Db => ({ ...db, groups: db.groups.map((g) => (g.id === id ? { ...g, name } : g)) })
/** Deleting a group keeps its people. A scheduled campaign aimed at it returns to draft instead of widening to everyone. */
export const deleteGroup = (db: Db, id: string): Db => ({ // mail already sent keeps the name of its audience
  ...bin(db, { kind: 'group', id, title: groupName(db, id), size: recipients(db, id).length, was: { group: db.groups.find((g) => g.id === id), members: db.subscribers.filter((s) => s.groups.includes(id)).map((s) => s.id) } }),
  groups: db.groups.filter((g) => g.id !== id), subscribers: db.subscribers.map((s) => (s.groups.includes(id) ? { ...s, groups: s.groups.filter((g) => g !== id) } : s)),
  campaigns: db.campaigns.map((c) => (c.audience !== id ? c : c.status === 'sent' || c.status === 'sending' ? { ...c, audienceName: groupName(db, id) } : { ...c, audience: '', status: 'draft', at: undefined, content: undefined })),
})
export const nameError = (db: Db, name: string, except?: string) => (!name.trim() ? 'חסר שם לקבוצה' : name.trim().length > 40 ? 'השם ארוך מדי. אפשר עד 40 תווים' : db.groups.some((g) => g.id !== except && g.name === name.trim()) ? 'כבר יש קבוצה בשם הזה' : undefined)

/* Joining by mail */
export const joinOf = (db: Db, group: string) => (group === 'all' ? db.studio.join : db.groups.find((g) => g.id === group)?.join)
export const setJoin = (db: Db, group: string, p: Partial<Join>): Db => (group === 'all' ? { ...db, studio: { ...db.studio, join: { ...db.studio.join, ...p, slug: '' } } } : { ...db, groups: db.groups.map((g) => (g.id === group ? { ...g, join: { ...g.join, ...p, ...(p.slug == null ? {} : { slug: cleanSlug(p.slug) }) } } : g)) })
export const joinSlugError = (db: Db, group: string, slug: string) => slugError(slug, slugs(db, group))
/** One mail to a join address is the whole process: the sender is on the list. Someone who had left returns the same way,
    because writing again is a new request. The server applies the same rule in server/src/inbound.ts. */
export function joinByMail(db: Db, m: { email: string; name: string; group: string; text: string; at?: string }): { db: Db; id: string; outcome: 'joined' | 'returned' | 'grouped' | 'known' } {
  const email = clean(m.email), at = m.at ?? iso(), groups = m.group === 'all' ? [] : [m.group], old = db.subscribers.find((s) => s.email === email), request = { at, text: m.text }
  if (!old) { const id = uid('s'); return { id, outcome: 'joined', db: { ...db, subscribers: [{ id, email, name: m.name, status: 'active', groups, source: 'mail', joined: at, consent: { request } }, ...db.subscribers] } } }
  const missing = groups.filter((g) => !old.groups.includes(g))
  if (old.status === 'active') return missing.length ? { id: old.id, outcome: 'grouped', db: patch(db, [old.id], (s) => ({ ...s, groups: [...s.groups, ...missing] })) } : { id: old.id, outcome: 'known', db }
  return { id: old.id, outcome: 'returned', db: patch(db, [old.id], ({ ended: _, ...s }) => ({ ...s, name: s.name || m.name, status: 'active', groups: [...s.groups, ...missing], source: 'mail', joined: at, consent: { past: [...(s.consent.past ?? []), { email: s.email, request: s.consent.request }], request } })) }
}
/** The owner accepts a mail whose sender could not be verified, or drops it. */
export const admit = (db: Db, id: string): Db => { const h = db.held.find((x) => x.id === id); return h && !(isForgotten(db, h.email) && !db.subscribers.some((s) => s.email === h.email)) ? { ...joinByMail(db, h).db, held: db.held.filter((x) => x.id !== id) } : db }
export const dismissHeld = (db: Db, id: string): Db => { const h = db.held.find((x) => x.id === id); return h ? { ...bin(db, { kind: 'held', id, title: h.name || h.email, was: { held: h } }), held: db.held.filter((x) => x.id !== id) } : db }
export const joinedIn = (db: Db, group: string, days: number, now = Date.now()) => { const from = new Date(now - days * 864e5).toISOString(); return recipients(db, group).filter((s) => s.joined > from).length }

/** Active people at the end of each of the last months, for the growth line. */
export function growth(db: Db, months = 12, now = new Date()) {
  const w = wall(now)
  return Array.from({ length: months }, (_, i) => {
    const back = months - 1 - i, end = back ? instant(new Date(w.getFullYear(), w.getMonth() - back + 1, 1)) : now, at = end.toISOString()
    return { label: new Date(w.getFullYear(), w.getMonth() - back, 1).toLocaleDateString('he-IL', { month: 'long', ...(back > w.getMonth() ? { year: 'numeric' } : {}) }), n: db.subscribers.filter((s) => s.joined <= at && (s.status === 'active' || !!s.ended && s.ended.at > at)).length }
  })
}
/** Replies out of a hundred mails that arrived. */
export const initials = (name: string) => name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2)
export const replyRate = (c: Campaign) => c.results!.replies / (c.results!.delivered || c.results!.sent || 1) * 100
/** This mail and the ones before it to the same audience, oldest first. */
export const replyHistory = (db: Db, c: Campaign, max = 7) => db.campaigns.filter((x) => x.status === 'sent' && x.audience === c.audience && (x.id === c.id || x.at! < c.at!)).sort((a, b) => a.at!.localeCompare(b.at!)).slice(-max)
export const suspicious = (db: Db) => db.subscribers.filter((s) => s.status === 'active' && suggestion(s.email))
/** What was sent to one person, from the recipient list saved with each send. Group changes later do not rewrite it. */
export const deliveries = (db: Db, s: Subscriber) => db.campaigns.filter((c) => c.status === 'sent' && c.to?.includes(s.id)).sort((a, b) => b.at!.localeCompare(a.at!))

/* Campaigns */
const mapCampaign = (db: Db, id: string, f: (c: Campaign) => Campaign): Db => ({ ...db, campaigns: db.campaigns.map((c) => (c.id === id ? f(c) : c)) })
export const audienceOf = (db: Db, c: Campaign) => c.audienceName ?? groupName(db, c.audience)
/** Send transitions check the status at the moment they run, not when a menu or dialog was opened.
    When the change is no longer allowed they return the same db. */
const from = (db: Db, id: string, allowed: Campaign['status'][], f: (c: Campaign) => Campaign): Db => (db.campaigns.some((c) => c.id === id && allowed.includes(c.status)) ? mapCampaign(db, id, f) : db)
export const canPlan = (c?: Campaign) => c?.status === 'draft' || c?.status === 'scheduled'
/** The reason this mail cannot go out at `at`, or nothing when it can. */
export const sendError = (db: Db, audience: string, content: Block[], at = new Date(), now = new Date()) => (!audience ? 'יש לבחור קהל' : !recipients(db, audience).length ? 'אין נמענים בקהל הזה' : contentError(content) ?? slotError(at, now))
/** Freezes the content the owner approved. Later edits stay in the draft until updateContent. */
export const schedule = (db: Db, id: string, at: Date, audience: string, content: Block[], now = new Date()) => (sendError(db, audience, content, at, now) ? db : from(db, id, ['draft', 'scheduled'], (c) => ({ ...c, status: 'scheduled', at: at.toISOString(), audience, content: structuredClone(withExit(content, db.studio.name)), missed: undefined, hand: undefined })))
export const updateContent = (db: Db, id: string, content: Block[]) => (contentError(content) ? db : from(db, id, ['scheduled'], (c) => ({ ...c, content: structuredClone(withExit(content, db.studio.name)) })))
export const unschedule = (db: Db, id: string) => from(db, id, ['scheduled'], (c) => ({ ...c, status: 'draft', at: undefined, content: c.docId == null ? c.content : undefined, updated: iso() }))
export const archive = (db: Db, id: string, archived: boolean) => mapCampaign(db, id, (c) => ({ ...c, archived }))
export const removeCampaign = (db: Db, id: string): Db => ({ ...db, campaigns: db.campaigns.filter((c) => c.id !== id || c.status !== 'draft'), ...(db.pieces ? { pieces: db.pieces.filter((c) => c.id !== id) } : {}) })
/** Passes a draft on to whoever may send it, or back to its writer. */

export const hand = (db: Db, id: string, note: string, back: boolean, audience?: string) => from(db, id, ['draft'], (c) => { const { hand: _, ...rest } = c; return { ...rest, ...(audience ? { audience } : {}), hand: { at: iso(), ...(db.me ? { by: db.me.id } : {}), ...(note.trim() ? { note: note.trim().slice(0, NOTE_MAX) } : {}), ...(back ? { back: true as const } : {}) } } })
/** Starts a send, fixing its content and its recipients. Refuses closed times and anything already sent. */
export function beginSend(db: Db, id: string, audience: string, content: Block[], now = new Date()): Db {
  if (sendError(db, audience, content, now, now)) return db
  const to = recipients(db, audience).map((s) => s.id)
  return from(db, id, ['draft', 'scheduled'], (c) => ({ ...c, audience, status: 'sending', at: now.toISOString(), missed: undefined, hand: undefined, content: structuredClone(withExit(content, db.studio.name)), to, results: { sent: to.length, delivered: 0, bounced: 0, replies: 0, removed: 0, complaints: 0 } }))
}
/** A scheduled mail whose time has come. If it can no longer go out on time it returns to draft, and the owner decides. */
export function runDue(db: Db, id: string, now = new Date()): Db {
  const c = db.campaigns.find((x) => x.id === id)
  if (c?.status !== 'scheduled' || !c.content || Date.parse(c.at!) > now.getTime()) return db
  const next = now.getTime() - Date.parse(c.at!) > GRACE ? db : beginSend(db, id, c.audience, c.content, now)
  return next !== db ? next : from(db, id, ['scheduled'], (x) => ({ ...x, status: 'draft', at: undefined, missed: x.at, content: undefined }))
}
export function advanceSend(db: Db, id: string, step = .13): Db {
  return mapCampaign(db, id, (c) => {
    if (c.status !== 'sending') return c
    const r = c.results!, bounced = Math.floor(r.sent * .002), delivered = Math.min(r.sent - bounced, r.delivered + Math.max(1, Math.ceil(r.sent * step)))
    return delivered < r.sent - bounced ? { ...c, results: { ...r, delivered } } : { ...c, status: 'sent', results: { ...r, delivered: r.sent - bounced, bounced } }
  })
}

/** Drafts are the workspace's own mail conversations; this keeps the campaign list in step with them.
    One conversation is one campaign: after it was sent, only "שכפול" makes a new draft. Only drafts disappear with their conversation. */
export function syncDrafts(db: Db, docs: { id: number; kind?: string; title: string }[]): Db {
  const mails = new Map(docs.filter((d) => !d.kind).map((d) => [d.id, d])), known = new Set(db.campaigns.map((c) => c.docId))
  const added = [...mails.values()].filter((d) => !known.has(d.id)).map((d): Campaign => ({ id: 'd' + d.id + '-' + Date.now().toString(36), docId: d.id, title: d.title, status: 'draft', audience: 'all', updated: iso() }))
  const kept = db.campaigns.filter((c) => c.docId == null || c.status !== 'draft' || mails.has(c.docId)).map((c) => { const title = canPlan(c) ? mails.get(c.docId!)?.title : undefined; return title == null || title === c.title ? c : { ...c, title } })
  return !added.length && kept.length === db.campaigns.length && kept.every((c, i) => c === db.campaigns[i]) ? db : { ...db, campaigns: [...added, ...kept] }
}

/** With a server: which conversation of this browser belongs to which mail, and the mails that were not stored yet. Nothing that is stored ever disappears here. */
export function joinDocs(db: Db, docs: { id: number; key?: string; kind?: string; title: string; partial?: boolean }[], audience: (id: number) => string = () => 'all'): Db {
  const by = new Map(docs.filter((d) => d.key).map((d) => [d.key!, d])), known = new Set([...db.campaigns, ...(db.pieces ?? [])].map((c) => c.id)), added = docs.filter((d) => !d.kind && d.key && !d.partial && !known.has(d.key)).map((d): Campaign => ({ id: d.key!, docId: d.id, title: d.title, status: 'draft', audience: audience(d.id), updated: iso() }))
  const kept = db.campaigns.filter((c) => c.stored || by.has(c.id)).map((c) => { const d = by.get(c.id), title = d && !d.partial && canPlan(c) ? d.title : c.title; return c.docId === d?.id && c.title === title ? c : { ...c, docId: d?.id, title } })
  return !added.length && kept.length === db.campaigns.length && kept.every((c, i) => c === db.campaigns[i]) ? db : { ...db, campaigns: [...added, ...kept] }
}

export * from './calendar'

export { contentError, filterCheck, type Warning } from './campaign'
