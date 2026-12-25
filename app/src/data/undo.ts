import type { Db } from './types'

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
      if (was === then || !then || c.status !== then.status || c.ended !== then.ended) return [c]
      if (!was) { changed = true; return [] }
      const fields = ([...new Set([...Object.keys(was), ...Object.keys(then)])] as (keyof T)[]).filter((k) => was[k] !== then[k] && c[k] === then[k])
      if (!fields.length) return [c]
      changed = true
      return [{ ...c, ...Object.fromEntries(fields.map((k) => [k, was[k]])) }]
    })
    before.forEach((x, i) => { if (!n.has(x.id) && !have.has(x.id)) { changed = true; out.splice(Math.min(i, out.length), 0, x) } })
    return changed ? out : cur
  }
  const r = { subscribers: one(cur.subscribers, before.subscribers, next.subscribers), groups: one(cur.groups, before.groups, next.groups), campaigns: one(cur.campaigns, before.campaigns, next.campaigns) }
  return r.subscribers === cur.subscribers && r.groups === cur.groups && r.campaigns === cur.campaigns ? cur : r
}
