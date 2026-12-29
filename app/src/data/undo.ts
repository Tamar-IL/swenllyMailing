import type { Db } from './types'

/** Compared by content, not identity: with a server, every refresh replaces all objects, orders keys and groups its own way and stamps its own time. */
const canon = (v: unknown): unknown => (Array.isArray(v) ? (v.every((x) => typeof x === 'string') ? [...v].sort() : v.map(canon)) : v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)]) : v ?? null)
export const same = (a: unknown, b: unknown) => a === b || JSON.stringify(canon(a)) === JSON.stringify(canon(b))
const why = (x: { ended?: unknown }) => (x.ended as { reason?: string } | undefined)?.reason
type Item = { id: string; status?: string; ended?: unknown }
/** Reverses one change (before -> next) on top of the current state, record by record and field by field.
    Whatever happened to a record since then stays: a send that started or a person who left is never rolled back. */
export function revert(cur: Db, before: Db, next: Db): Db {
  const one = <T extends Item>(cur: T[], before: T[], next: T[]): T[] => {
    if (before === next) return cur
    const b = new Map(before.map((x) => [x.id, x])), n = new Map(next.map((x) => [x.id, x])), have = new Set(cur.map((x) => x.id))
    let changed = false
    const out = cur.flatMap((c) => {
      const was = b.get(c.id), then = n.get(c.id)
      if (was === then || !then || c.status !== then.status || why(c) !== why(then)) return [c]
      if (!was) { changed = true; return [] }
      const fields = ([...new Set([...Object.keys(was), ...Object.keys(then)])] as (keyof T)[]).filter((k) => !same(was[k], then[k]) && (k === 'ended' || same(c[k], then[k])))
      if (!fields.length) return [c]
      changed = true
      return [{ ...c, ...Object.fromEntries(fields.map((k) => [k, was[k]])) }]
    })
    before.forEach((x, i) => { if (!n.has(x.id) && !have.has(x.id)) { changed = true; out.splice(Math.min(i, out.length), 0, x) } })
    return changed ? out : cur
  }
  const studio = same(before.studio, next.studio) || !same(cur.studio, next.studio) ? cur.studio : before.studio
  const r = { ...cur, studio, held: one(cur.held, before.held, next.held), subscribers: one(cur.subscribers, before.subscribers, next.subscribers), groups: one(cur.groups, before.groups, next.groups), campaigns: one(cur.campaigns, before.campaigns, next.campaigns), files: one(cur.files, before.files, next.files), ...(cur.fields ? { fields: one(cur.fields, before.fields ?? [], next.fields ?? []) } : {}), ...(cur.views ? { views: one(cur.views, before.views ?? [], next.views ?? []) } : {}), ...(cur.trash ? { trash: one(cur.trash, before.trash ?? [], next.trash ?? []) } : {}) }
  return studio === cur.studio && r.subscribers === cur.subscribers && r.groups === cur.groups && r.campaigns === cur.campaigns && r.held === cur.held && r.files === cur.files && r.fields === cur.fields && r.views === cur.views && r.trash === cur.trash ? cur : r
}
