/** Writes on each record that a change touched who did it, as the server will. Pure. */
import type { Db, Made } from './types'

type Row = Made & { id: string }
/** `people` is false when a group is deleted or returns: that changes the group, not its members. */
export function stamped(before: Db, next: Db, by?: string, people = true, at = new Date().toISOString()): Db {
  if (!by) return next
  const one = <T extends Row>(was: T[], now: T[]): T[] => {
    if (was === now) return now
    const old = new Map(was.map((x) => [x.id, x]))
    // Something that came back from the trash already has a name on it.
    return now.map((x) => { const o = old.get(x.id); return o === x ? x : !o ? (x.by ? x : { ...x, by }) : { ...x, edited: { at, by } } })
  }
  return { ...next, subscribers: people ? one(before.subscribers, next.subscribers) : next.subscribers, groups: one(before.groups, next.groups), files: one(before.files, next.files), campaigns: one(before.campaigns, next.campaigns), ...(next.trash && next.trash !== before.trash ? { trash: next.trash.map((t) => (before.trash?.includes(t) ? t : { ...t, by })) } : {}) }
}
