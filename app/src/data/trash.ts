/** What was deleted and can still come back. Pure, and shared with the server. */
import type { Db, Group, Held, Subscriber } from './types'
import type { SharedFile } from './files'
import type { OwnField } from './table'

export const KEEP_DAYS = 30
export const keepsFrom = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * 864e5)
export type Trashed = { kind: 'group' | 'file' | 'held' | 'field' | 'draft'; id: string; title: string; at: string; by?: string; /** Members of a group, or bytes of a file. */ size?: number
  /** What to put back at once on this screen. Never sent anywhere. */ was?: { group?: Group; members?: string[]; file?: SharedFile; held?: Held; field?: OwnField } }
/** Whole days until it is gone for good. */
export const daysLeft = (at: string, now = Date.now()) => Math.max(0, Math.ceil((Date.parse(at) + KEEP_DAYS * 864e5 - now) / 864e5))
export const daysText = (n: number) => (n <= 1 ? 'יום אחרון' : n === 2 ? 'עוד יומיים' : `עוד ${n} ימים`)

/** A name that is free: the same one, or with a number after it. */
export function freeName(name: string, taken: readonly string[], max = 40) {
  if (!taken.includes(name)) return name
  for (let n = 2; ; n++) { const next = `${name.slice(0, max - String(n).length - 1)} ${n}`; if (!taken.includes(next)) return next }
}
const drop = (db: Db, kind: Trashed['kind'], id: string) => (db.trash ?? []).filter((t) => t.kind !== kind || t.id !== id)
export const bin = (db: Db, t: Omit<Trashed, 'at'>): Db => ({ ...db, trash: [{ ...t, at: new Date().toISOString() }, ...drop(db, t.kind, t.id)] })
export const purge = (db: Db, kind: Trashed['kind'], id: string): Db => ({ ...db, trash: drop(db, kind, id), ...(kind === 'field' ? { subscribers: db.subscribers.map((s) => { if (!s.extra?.[id]) return s; const { [id]: _, ...extra } = s.extra; return { ...s, extra } }) } : {}) })
export function unbin(db: Db, kind: Trashed['kind'], id: string): Db {
  const was = db.trash?.find((t) => t.kind === kind && t.id === id)?.was, next = { ...db, trash: drop(db, kind, id) }
  if (was?.group) { const g = { ...was.group, name: freeName(was.group.name, db.groups.map((x) => x.name)) }, in_ = new Set(was.members); return { ...next, groups: [...db.groups, g], subscribers: db.subscribers.map((s) => (in_.has(s.id) && !s.groups.includes(id) ? { ...s, groups: [...s.groups, id] } : s)) } }
  if (was?.file) return { ...next, files: [was.file, ...db.files] }
  if (was?.field) return { ...next, fields: [...(db.fields ?? []), { ...was.field, name: freeName(was.field.name, (db.fields ?? []).map((f) => f.name)) }] }
  if (kind === 'draft') return next // the server knows what was in it, and the list is read again
  if (was?.held) return { ...next, held: [was.held, ...db.held] }
  return next
}
/** People the studio took off, one entry for each time. Whoever asked to leave is never here: only a new mail from them brings them back. */
export function removals(db: Db, now = new Date()): { at: string; people: Subscriber[] }[] {
  const from = keepsFrom(now).toISOString(), by = new Map<string, Subscriber[]>()
  for (const s of db.subscribers) if (s.status === 'removed' && s.ended?.mine && s.ended.at > from) { const l = by.get(s.ended.at); if (l) l.push(s); else by.set(s.ended.at, [s]) }
  return [...by].map(([at, people]) => ({ at, people })).sort((a, b) => b.at.localeCompare(a.at))
}
