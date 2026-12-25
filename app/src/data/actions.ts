/** Every change the owner makes to people and groups is one small named action. The screen applies it at once;
    with a server it is also sent there, where the same rules are checked again before anything is stored. */
import * as ops from './ops'
import type { Join } from './join'
import type { Db } from './types'

export type Action =
  | { do: 'add'; id: string; email: string; name: string; groups: string[] }
  | { do: 'rename'; id: string; name: string }
  | { do: 'address'; id: string; email: string }
  | { do: 'group'; ids: string[]; group: string; on: boolean }
  | { do: 'remove' | 'restore'; ids: string[] }
  | { do: 'createGroup'; id: string; name: string; slug: string }
  | { do: 'renameGroup'; id: string; name: string }
  | { do: 'deleteGroup' | 'restoreGroup'; id: string }
  | { do: 'join'; group: string; set: Partial<Join> }
  | { do: 'admit' | 'dismiss'; id: string }
  | { do: 'import'; people: { id: string; email: string; name: string }[]; group: string; source: string; at: string }
  | { do: 'test'; group: string }

export function apply(db: Db, a: Action): Db | { error: string } {
  switch (a.do) {
    case 'add': { const r = ops.addSubscriber(db, a); return 'error' in r ? r : r.db }
    case 'rename': return ops.renameSubscriber(db, a.id, a.name)
    case 'address': { const r = ops.changeAddress(db, a.id, a.email); return 'error' in r ? r : r.db }
    case 'group': return ops.setGroup(db, a.ids, a.group, a.on)
    case 'remove': return ops.removeSubscribers(db, a.ids)
    case 'createGroup': { const bad = ops.nameError(db, a.name); return bad ? { error: bad } : ops.createGroup(db, a.name, a.id, a.slug).db }
    case 'renameGroup': { const bad = ops.nameError(db, a.name, a.id); return bad ? { error: bad } : ops.renameGroup(db, a.id, a.name) }
    case 'deleteGroup': return ops.deleteGroup(db, a.id)
    case 'join': return ops.setJoin(db, a.group, a.set)
    case 'admit': return ops.admit(db, a.id)
    case 'dismiss': return ops.dismissHeld(db, a.id)
    default: return db // imports are applied by importBatch; the rest happens on the server only
  }
}

/** What to ask the server for when the owner presses undo. Computed from the state before the change. */
export function inverse(db: Db, a: Action): Action[] {
  const s = 'id' in a ? db.subscribers.find((x) => x.id === a.id) : undefined, g = 'id' in a ? db.groups.find((x) => x.id === a.id) : undefined
  switch (a.do) {
    case 'rename': return s ? [{ ...a, name: s.name }] : []
    case 'address': return s ? [{ ...a, email: s.email }] : []
    case 'group': { const set = new Set(a.ids), ids = db.subscribers.filter((x) => set.has(x.id) && x.groups.includes(a.group) !== a.on).map((x) => x.id); return ids.length ? [{ ...a, ids, on: !a.on }] : [] }
    case 'remove': { const set = new Set(a.ids); return [{ do: 'restore', ids: db.subscribers.filter((x) => set.has(x.id) && x.status === 'active').map((x) => x.id) }] }
    case 'renameGroup': return g ? [{ ...a, name: g.name }] : []
    case 'deleteGroup': return [{ do: 'restoreGroup', id: a.id }]
    case 'join': { const was = ops.joinOf(db, a.group); return was ? [{ ...a, set: Object.fromEntries(Object.keys(a.set).map((k) => [k, was[k as keyof Join]])) }] : [] }
    default: return []
  }
}
