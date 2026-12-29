/** DEMO only: keeps what was done in this browser, in the same shape as the server's activity log. */
import type { Action } from './actions'
import { kindOf, nameOf, type Entry, type Kind, type Log } from './activity'
import { DEMO_ME, DEMO_NAMES } from './roles'
import { weekday } from './seed'
import { valueText } from './table'
import type { Db } from './types'

export const JOURNAL = 'laiby.log.v1'
const mine = (): Entry[] => { try { return JSON.parse(localStorage.getItem(JOURNAL) ?? '[]') as Entry[] } catch { return [] } }
/** One action in the words of the log. */
export function entryOf(before: Db, next: Db, a: Action, at: string, by: string): Entry {
  const id = 'id' in a ? a.id : 'ids' in a && a.ids.length === 1 ? a.ids[0] : '', both = <K extends 'subscribers' | 'groups' | 'files' | 'campaigns'>(k: K) => ({ was: (before[k] as { id: string }[]).find((x) => x.id === id) as Db[K][number] | undefined, now: (next[k] as { id: string }[]).find((x) => x.id === id) as Db[K][number] | undefined })
  if (a.do === 'exportList') return { id: at, at, by, do: a.do, facts: { count: a.count, name: a.name } }
  if (/Field$|View$/.test(a.do) && a.do !== 'setField') { const at_ = (db: Db) => [...(db.fields ?? []), ...(db.views ?? [])].find((x) => x.id === (a as { id: string }).id)?.name; return { id: at, at, by, do: a.do, facts: {}, on: at_(next) ?? at_(before) ?? before.trash?.find((x) => x.id === (a as { id: string }).id)?.title } }
  if (a.do === 'erase') return { id: at, at, by, do: 'erase', facts: {} }
  const p = both('subscribers'), g = both('groups'), f = both('files'), c = both('campaigns'), t = before.trash?.find((x) => x.id === id), group = 'group' in a ? (a.group === 'all' ? 'הרשימה הכללית' : next.groups.find((x) => x.id === a.group)?.name) : undefined, any = p.now ?? p.was
  const [on, to] = any ? [any.name || any.email, 'subscribers/' + any.id] : g.now ?? g.was ? [(g.now ?? g.was)!.name, g.now && 'groups/' + id] : f.now ?? f.was ? [(f.now ?? f.was)!.title, f.now && 'files/' + id] : c.now ?? c.was ? [(c.now ?? c.was)!.title, c.now && 'campaigns/' + id] : [t?.title, undefined]
  const change = a.do === 'rename' ? [p.was?.name, p.now?.name] : a.do === 'address' ? [p.was?.email, p.now?.email] : a.do === 'renameGroup' ? [g.was?.name, g.now?.name] : a.do === 'renameFile' ? [f.was?.title, f.now?.title] : undefined
  if (a.do === 'setField') { const f = before.fields?.find((x) => x.id === a.field), v = (d?: Db['subscribers'][number]) => (f ? valueText(f, d?.extra?.[f.id]) : ''); return { id: at, at, by, do: a.do, facts: { title: f?.name, was: v(p.was), now: v(p.now) }, on, to: to as string } }
  const count = 'ids' in a ? a.ids.length : a.do === 'import' ? a.people.length : undefined, sender = a.do === 'admit' || a.do === 'dismiss' ? before.held.find((h) => h.id === a.id)?.email : undefined
  return { id: at, at, by, do: nameOf(a.do, 'on' in a ? a.on : undefined), facts: { ...(a.do === 'face' && !a.face ? { note: 'התמונה הוסרה' } : {}), ...(change ? { was: change[0] ?? '', now: change[1] ?? '' } : {}), ...(count ? { count } : {}), ...(sender ? { sender } : {}), ...(group ? { group } : {}), ...(a.do === 'import' ? { source: a.source } : {}), ...(a.do === 'join' ? { fields: Object.keys(a.set) } : {}) }, ...(on ? { on } : {}), ...(to ? { to } : {}) }
}
export function record(before: Db, next: Db, a: Action) { try { localStorage.setItem(JOURNAL, JSON.stringify([entryOf(before, next, a, new Date().toISOString(), DEMO_ME.id), ...mine()].slice(0, 200))) } catch { /* the demo goes on without its log */ } }

/** Takes one person out of the log, as the server does when they are erased. */
export function scrub(db: Db, id: string) {
  const p = db.subscribers.find((s) => s.id === id), mails = p ? [p.email, ...(p.consent.past ?? []).map((x) => x.email)] : []
  try { localStorage.setItem(JOURNAL, JSON.stringify(mine().map((e) => (e.to === 'subscribers/' + id || [e.facts.sender, e.facts.email, e.facts.was, e.facts.now].some((x) => x && mails.includes(x)) ? { id: e.id, at: e.at, by: e.by, do: e.do, facts: { erased: true } } : e)))) } catch { /* the demo goes on without its log */ }
}
/** MOCK. Made-up history, so the screen has something to show. */
function past(db: Db, now: number): Entry[] {
  const ago = (h: number) => new Date(now - h * 36e5).toISOString(), day = (d: number, hour: number) => new Date(Date.parse(weekday(now, -d, hour)) + ((d * 37 + hour * 13) % 60) * 6e4).toISOString(), g = (id: string) => db.groups.find((x) => x.id === id)?.name ?? '', by = { mail: 'mail', laiby: 'system' }, who = db.subscribers.filter((s) => s.status === 'active' && s.source === 'mail'), sent = db.campaigns.filter((c) => c.status === 'sent')
  const p = (i: number) => (who[i] ? { on: who[i].name || who[i].email, to: 'subscribers/' + who[i].id } : {}), c = (i: number) => (sent[i] ? { on: sent[i].title, to: 'campaigns/' + sent[i].id } : {})
  const list: [[number, number] | number, string, string, Entry['facts'], Partial<Entry>?][] = [
    [.2, DEMO_ME.id, 'login', { how: 'code', agent: 'Chrome · Windows' }], [5, by.mail, 'held', { sender: 'office@example.org', reason: 'לא ניתן לאמת שהמייל נשלח מהכתובת הזאת' }], [[1, 15], 'u2', 'rename', { was: who[3]?.email ?? '', now: who[3]?.name ?? '' }, p(3)], [[1, 12], 'u3', 'content', {}, { on: 'מפגש ייעוץ לפני סדנה' }],
    [[1, 11], by.mail, 'joined', { sender: who[0]?.email, group: g('g1') }, p(0)], [[1, 9], 'u2', 'login', { how: 'google', agent: 'Safari · iPhone' }], [[2, 16], 'u2', 'group.on', { count: 14, group: g('g2') }], [[2, 10], by.laiby, 'started', {}, c(0)], [[2, 13], by.mail, 'left', {}, p(6)], [[3, 14], 'u2', 'renameGroup', { was: 'סדנאות', now: g('g2') }, { on: g('g2'), to: 'groups/g2' }],
    [[3, 11], DEMO_ME.id, 'member.invited', { email: 'office@example.com', role: 'staff' }], [[4, 12], 'u2', 'deleteGroup', {}, { on: 'ערב פתיחה' }], [[4, 10], DEMO_ME.id, 'member.role', { email: 'naomi@example.com', from: { role: 'viewer' }, to: { role: 'staff' } }], [[5, 9], by.laiby, 'bounce', {}, p(9)], [[6, 13], 'u1', 'addFile', {}, { on: 'מחירון 2027', to: 'files/f1' }], [[7, 10], 'u3', 'import', { count: 86, source: 'נרשמו ביריד' }], [[8, 12], 'u1', 'domain.active', { domain: 'egoz.example' }],
  ]
  return list.map(([h, who, act, facts, more], i) => ({ id: 'p' + i, at: typeof h === 'number' ? ago(h) : day(...h), by: who, do: act, facts, ...more }))
}
/** Reads the demo's log as the server would. */
export function readJournal(db: Db, ask: { kind?: Kind; by?: string; team: boolean }, now = Date.now()): Log {
  const all = [...mine(), ...(db.subscribers.length ? past(db, now) : [])].filter((e) => (ask.team || kindOf(e.do) !== 'team') && (!ask.kind || kindOf(e.do) === ask.kind) && (!ask.by || e.by === ask.by))
  return { items: all.sort((a, b) => b.at.localeCompare(a.at)), more: false, names: DEMO_NAMES }
}
