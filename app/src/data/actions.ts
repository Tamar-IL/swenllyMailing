/** Every change the owner makes to people and groups is one small named action. The screen applies it at once;
    with a server it is also sent there, where the same rules are checked again before anything is stored. */
import * as ops from './ops'
import type { Join } from './join'
import { bin, purge, unbin } from './trash'
import { FORGOTTEN } from './forgotten'
import { cleanValue, LIMITS, type FieldType, type Spec } from './table'
import { deleteField, editField, addField, saveView } from './fields'
import type { Block } from '../workspace/block'
import type { Campaign, Db } from './types'

/** `content` is what the owner approved, frozen at that moment. `try` sends it to the owner only. */
export type CampaignAction =
  | { do: 'plan'; id: string; title: string; audience: string; at: string; content: Block[]; /** The save that was on the screen. The server refuses when the draft has moved on since. */ rev?: number }
  | { /** Another time or audience for a planned mail. What was approved stays as it is. */ do: 'move'; id: string; audience: string; at: string }
  | { do: 'send'; id: string; title: string; audience: string; content: Block[]; rev?: number }
  | { do: 'content'; id: string; title: string; content: Block[]; rev?: number }
  | { do: 'unplan' | 'discard' | 'restoreDraft' | 'purgeDraft'; id: string }
  | { /** The writer asks whoever may send to look and send. */ do: 'handDraft'; id: string; audience: string; note: string }
  | { do: 'returnDraft'; id: string; note: string }
  | { do: 'archive'; id: string; on: boolean }
  | { do: 'try'; content: Block[] }
export type Action =
  | CampaignAction
  | { do: 'add'; id: string; email: string; name: string; groups: string[] }
  | { do: 'rename'; id: string; name: string }
  | { do: 'address'; id: string; email: string }
  | { /** An empty `face` takes the picture off. */ do: 'face'; id: string; face: string }
  | { do: 'group'; ids: string[]; group: string; on: boolean }
  | { do: 'remove' | 'restore'; ids: string[] }
  | { /** Everything about one person, at their request. There is no way back. */ do: 'erase'; id: string }
  | { do: 'createGroup'; id: string; name: string; slug: string }
  | { do: 'renameGroup'; id: string; name: string }
  | { do: 'deleteGroup' | 'restoreGroup'; id: string }
  | { do: 'join'; group: string; set: Partial<Join> }
  | { do: 'admit' | 'dismiss'; id: string }
  | { do: 'import'; people: { id: string; email: string; name: string; extra?: Record<string, string> }[]; group: string; source: string; at: string }
  | { do: 'renameFile'; id: string; title: string }
  | { do: 'deleteFile' | 'restoreFile' | 'recall' | 'purgeFile' | 'purgeGroup' | 'purgeHeld'; id: string }
  | { do: 'test'; group: string }
  | { do: 'addField'; id: string; name: string; type: FieldType; options?: string[] }
  | { do: 'editField'; id: string; name: string; options?: string[] }
  | { do: 'deleteField' | 'restoreField' | 'purgeField' | 'deleteView'; id: string }
  | { do: 'setField'; id: string; field: string; value: string; /** Puts back what stood there, even a choice that the field no longer offers. */ back?: true }
  | { do: 'saveView'; id: string; name: string; spec: Spec }
  | { /** Only written down: the list itself is already on the screen. */ do: 'exportList'; count: number; name: string }

const deleteFile = (db: Db, id: string): Db => { const f = db.files.find((x) => x.id === id); return f ? { ...bin(db, { kind: 'file', id, title: f.title, size: f.size, was: { file: f } }), files: db.files.filter((x) => x.id !== id) } : db }
/** The rules answer with the same data when a mail has moved on since the screen was drawn. */
const moved = (db: Db, next: Db) => (next === db ? { error: 'מצב הדיוור השתנה, והפעולה לא בוצעה' } : next)
export function apply(db: Db, a: Action): Db | { error: string } {
  switch (a.do) {
    case 'add': { const r = ops.addSubscriber(db, a); return 'error' in r ? r : r.db }
    case 'rename': return ops.renameSubscriber(db, a.id, a.name)
    case 'face': return ops.setFace(db, a.id, a.face)
    case 'address': { const r = ops.changeAddress(db, a.id, a.email); return 'error' in r ? r : r.db }
    case 'group': return ops.setGroup(db, a.ids, a.group, a.on)
    case 'remove': return ops.removeSubscribers(db, a.ids)
    case 'createGroup': { const bad = ops.nameError(db, a.name); return bad ? { error: bad } : ops.createGroup(db, a.name, a.id, a.slug).db }
    case 'renameGroup': { const bad = ops.nameError(db, a.name, a.id); return bad ? { error: bad } : ops.renameGroup(db, a.id, a.name) }
    case 'deleteGroup': return ops.deleteGroup(db, a.id)
    case 'join': return ops.setJoin(db, a.group, a.set)
    case 'admit': { const next = ops.admit(db, a.id); return next === db && db.held.some((h) => h.id === a.id) ? { error: FORGOTTEN } : next }
    case 'renameFile': return { ...db, files: db.files.map((f) => (f.id === a.id ? { ...f, title: a.title } : f)) }
    case 'deleteFile': { const c = db.campaigns.find((x) => (x.status === 'scheduled' || x.status === 'sending') && x.content?.some((b) => b.type === 'file' && b.file === a.id)); return c ? { error: `הקובץ נמצא בדיוור ״${c.title}״ שעוד לא נשלח` } : deleteFile(db, a.id) }
    case 'restore': return ops.restoreSubscribers(db, a.ids)
    case 'erase': return ops.erase(db, a.id)
    case 'restoreGroup': return unbin(db, 'group', a.id)
    case 'restoreFile': return unbin(db, 'file', a.id)
    case 'recall': return unbin(db, 'held', a.id)
    case 'purgeGroup': return purge(db, 'group', a.id)
    case 'purgeFile': return purge(db, 'file', a.id)
    case 'addField': return addField(db, a)
    case 'editField': return editField(db, a)
    case 'deleteField': return deleteField(db, a.id)
    case 'restoreField': return (db.fields?.length ?? 0) >= LIMITS.fields ? { error: `עד ${LIMITS.fields} שדות` } : unbin(db, 'field', a.id)
    case 'purgeField': return purge(db, 'field', a.id)
    case 'setField': { const f = db.fields?.find((x) => x.id === a.field), v = f && cleanValue(a.back && f.type === 'choice' ? { type: 'text' } : f, a.value); return !f ? { error: 'השדה לא נמצא' } : 'error' in v! ? v : { ...db, subscribers: db.subscribers.map((s) => { if (s.id !== a.id) return s; const { [a.field]: _, ...rest } = s.extra ?? {}; return { ...s, extra: v!.value ? { ...rest, [a.field]: v!.value } : rest } }) } }
    case 'saveView': return saveView(db, a)
    case 'deleteView': return { ...db, views: db.views?.filter((v) => v.id !== a.id) }
    case 'purgeHeld': return purge(db, 'held', a.id)
    case 'dismiss': return ops.dismissHeld(db, a.id)
    case 'plan': { const bad = ops.sendError(db, a.audience, a.content, new Date(a.at)); return bad ? { error: bad } : moved(db, ops.schedule(db, a.id, new Date(a.at), a.audience, a.content)) }
    case 'move': { const c = db.campaigns.find((x) => x.id === a.id && x.status === 'scheduled'), bad = c?.content && ops.sendError(db, a.audience, c.content, new Date(a.at)); return bad ? { error: bad } : moved(db, c?.content ? ops.schedule(db, a.id, new Date(a.at), a.audience, c.content) : db) }
    case 'send': { const bad = ops.sendError(db, a.audience, a.content); return bad ? { error: bad } : moved(db, ops.beginSend(db, a.id, a.audience, a.content)) }
    case 'content': { const bad = ops.contentError(a.content); return bad ? { error: bad } : moved(db, ops.updateContent(db, a.id, a.content)) }
    case 'unplan': return moved(db, ops.unschedule(db, a.id))
    case 'discard': { const c = db.campaigns.find((x) => x.id === a.id), next = ops.removeCampaign(db, a.id); return c?.stored && next !== db ? bin(next, { kind: 'draft', id: a.id, title: c.title }) : next }
    case 'handDraft': case 'returnDraft': return moved(db, ops.hand(db, a.id, a.note, a.do === 'returnDraft', 'audience' in a ? a.audience : undefined))
    case 'restoreDraft': return unbin(db, 'draft', a.id)
    case 'purgeDraft': return purge(db, 'draft', a.id)
    case 'archive': return ops.archive(db, a.id, a.on)
    default: return db // imports are applied by importBatch; the rest happens on the server only
  }
}

const again = (c?: Campaign): Action[] => (c?.status === 'scheduled' && c.content ? [{ do: 'plan', id: c.id, title: c.title, audience: c.audience, at: c.at!, content: c.content }] : [])
/** What to ask the server for when the owner presses undo. Computed from the state before the change. */
export function inverse(db: Db, a: Action): Action[] {
  const c = 'id' in a ? db.campaigns.find((x) => x.id === a.id) : undefined, s = 'id' in a ? db.subscribers.find((x) => x.id === a.id) : undefined, g = 'id' in a ? db.groups.find((x) => x.id === a.id) : undefined
  switch (a.do) {
    case 'rename': return s ? [{ ...a, name: s.name }] : []
    case 'face': return s ? [{ ...a, face: s.face ?? '' }] : []
    case 'address': return s ? [{ ...a, email: s.email }] : []
    case 'group': { const set = new Set(a.ids), ids = db.subscribers.filter((x) => set.has(x.id) && x.groups.includes(a.group) !== a.on).map((x) => x.id); return ids.length ? [{ ...a, ids, on: !a.on }] : [] }
    case 'remove': { const set = new Set(a.ids); return [{ do: 'restore', ids: db.subscribers.filter((x) => set.has(x.id) && x.status === 'active').map((x) => x.id) }] }
    case 'renameGroup': return g ? [{ ...a, name: g.name }] : []
    case 'renameFile': { const f = db.files.find((x) => x.id === a.id); return f ? [{ ...a, title: f.title }] : [] }
    case 'restore': return [{ do: 'remove', ids: a.ids }]
    case 'deleteFile': return [{ do: 'restoreFile', id: a.id }]
    case 'discard': return [{ do: 'restoreDraft', id: a.id }]
    case 'dismiss': return [{ do: 'recall', id: a.id }]
    case 'deleteGroup': return [{ do: 'restoreGroup', id: a.id }, ...db.campaigns.filter((x) => x.audience === a.id).flatMap(again)]
    case 'join': { const was = ops.joinOf(db, a.group); return was ? [{ ...a, set: Object.fromEntries(Object.keys(a.set).map((k) => [k, was[k as keyof Join]])) }] : [] }
    case 'plan': return c?.status === 'scheduled' ? again(c) : [{ do: 'unplan', id: a.id }]
    case 'move': return c?.status === 'scheduled' ? [{ ...a, audience: c.audience, at: c.at! }] : []
    case 'unplan': return again(c)
    case 'content': return c?.content ? [{ ...a, title: c.title, content: c.content }] : []
    case 'archive': return [{ ...a, on: !a.on }]
    case 'setField': return [{ ...a, value: s?.extra?.[a.field] ?? '', back: true }]
    case 'deleteField': return [{ do: 'restoreField', id: a.id }]
    case 'editField': { const f = db.fields?.find((x) => x.id === a.id); return f ? [{ do: 'editField', id: f.id, name: f.name, ...(f.options ? { options: f.options } : {}) }] : [] }
    case 'deleteView': case 'saveView': { const v = db.views?.find((x) => x.id === a.id); return v ? [{ do: 'saveView', id: v.id, name: v.name, spec: v.spec }] : a.do === 'saveView' ? [{ do: 'deleteView', id: a.id }] : [] }
    default: return []
  }
}
