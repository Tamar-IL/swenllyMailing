/** Drafts on the server. The editor goes on working on its own copy in this page; this file saves it a moment after every change, brings in what others wrote,
    and stops when two people wrote at once. Nothing is thrown away: what was not chosen stays among the versions of the draft.
    What is not on the server yet stays whole in this browser. The conversation with Laiby always stays here, with the person who had it. */
import { closeDialog, confirmDialog, toast } from '../ui/overlay'
import { conflict } from '../workspace/dialogs'
import { initBlocks, type Block, type Doc } from '../workspace/model'
import { binned, checkpoint, dropDoc, emit, keeper, nameAll, newKey, refOf, save, setBin, writeVersion, ws } from '../workspace/store'
import { api, ApiError, connected, type Kept } from './api'
import { act, away, bridge, can, commit, db, isOut, load, me, signOut } from './db'
import { wall } from './calendar'
import { hosted, holdsPictures } from './pictures'
import { joinDocs } from './ops'
import { spaced } from './space'
import type { Campaign, Db } from './types'

const known = new WeakMap<Doc, { body: string; past: string; at: number }>(), saving = new Map<Doc, Promise<void>>(), clash = new WeakSet<Doc>(), turns = new WeakMap<Doc, number>()
/** Why the last try did not work, and for which words. The same words are not sent again and again to a server that refused them. */
const refused = new WeakMap<Doc, { why: string; body?: string; past?: string }>()
const blocksOf = (d: Doc) => d.blocks ?? initBlocks(d.kind, d.versions.at(-1) ?? [])
const bodyOf = (d: Doc) => JSON.stringify([d.title, blocksOf(d)])
const pastOf = (d: Doc) => JSON.stringify([d.versions, d.designHistory ?? {}, d.notes ?? {}, d.pending ?? null])
const learn = (d: Doc) => known.set(d, { body: bodyOf(d), past: pastOf(d), at: performance.now() })
const dirty = (d: Doc) => { if (d.partial || d.kind === 'talk') return false; const k = known.get(d); return !k || k.body !== bodyOf(d) || k.past !== pastOf(d) }
const ready = () => connected && !!me() && !isOut() && can('write')
/** Grows whenever someone else's words replace what is on the screen. Whoever approves a mail approves what they saw. */
export const turnOf = (d?: Doc) => (d && turns.get(d)) ?? 0

const DAYS = ['היום', 'אתמול', 'השבוע']
const dayOf = (iso: string) => { const day = (d: Date) => { const w = wall(d); return Date.UTC(w.getFullYear(), w.getMonth(), w.getDate()) / 864e5 }, n = day(new Date()) - day(new Date(iso)); return n < 1 ? DAYS[0] : n < 2 ? DAYS[1] : n < 7 ? DAYS[2] : 'מוקדם יותר' }
const slots = (list: Block[]) => { const v = ['', '', '', '']; for (const b of list) if (b.slot != null && b.slot < 60) { while (v.length <= b.slot) v.push(''); v[b.slot] = b.text } return v }
const OPENING = (title: string) => [`עריכת הדיוור ״${title}״`, 'הבאתי את הדיוור לכאן. אפשר להמשיך לערוך אותו.']

/* The conversation with Laiby belongs to this person, so it outlives a draft that was deleted, and returns with it. */
const SHELF = spaced('laiby.shelf.v1'), stub = (d: Doc): Doc => ({ id: d.id, key: d.key, rev: d.rev, title: d.title, ...(d.kind ? { kind: d.kind } : {}), day: d.day, msgs: d.msgs, ...(d.quotes ? { quotes: d.quotes } : {}), ...(d.pin ? { pin: true } : {}), ...(d.unread ? { unread: true } : {}), versions: [], partial: true })
type Shelved = { doc: Doc; at: number }
const shelf = (): Shelved[] => { try { return (JSON.parse(localStorage.getItem(SHELF) ?? '[]') as Shelved[]).filter((x) => x.at > Date.now() - 31 * 864e5) } catch { return [] } }
const setShelf = (l: Shelved[]) => { try { localStorage.setItem(SHELF, JSON.stringify(l.slice(0, 200))) } catch { /* only the conversation is lost, never the draft */ } }
const shelve = (d: Doc) => { if (!d.quiet && d.key) setShelf([{ doc: stub(d), at: Date.now() }, ...shelf().filter((x) => x.doc.key !== d.key)]) }
const unshelve = (key: string) => { const all = shelf(), x = all.find((s) => s.doc.key === key); if (x) setShelf(all.filter((s) => s !== x)); return x?.doc }

/* Bringing in what the server has */
function install(d: Doc, k: Kept) {
  const seen = d.partial ? d.rev !== k.rev : known.has(d)
  Object.assign(d, { title: k.title, blocks: structuredClone(k.blocks), rev: k.rev, by: k.by, edited: k.edited, versions: k.history?.versions.length ? k.history.versions : [slots(k.blocks)], designHistory: k.history?.designHistory, notes: k.history?.notes, pending: k.history?.pending })
  delete d.partial; delete d.undoStack; learn(d); refused.delete(d); clash.delete(d)
  if (seen) turns.set(d, turnOf(d) + 1)
  // The editor's own undo would bring back words from before the other person wrote.
  if (ws.current === d) { ws.past = []; ws.next = []; ws.typing = false; ws.codeBlock = null; ws.target = null; ws.ix = Math.max(0, Math.min(ws.ix, d.blocks!.length - 1)) }
}
/** Someone who never wrote anything here before has a name that this page does not know yet. */
const meetName = (k: Kept) => { const names = db().names ?? {}, now = k.names ?? {}; if (Object.keys(now).some((id) => names[id] !== now[id])) commit({ ...db(), names: { ...names, ...now } }) }
const patch = (d: Doc) => { const c = db().campaigns.find((x) => x.id === d.key); if (c) commit({ ...db(), campaigns: db().campaigns.map((x) => (x === c ? { ...x, title: d.title, edited: d.edited ?? x.edited, updated: d.edited?.at ?? x.updated, rev: d.rev } : x)) }) }
const opening = new Map<Doc, Promise<void>>()
/** Reads one draft whole. */
function bring(d: Doc): Promise<void> {
  const on = opening.get(d); if (on) return on
  const p = (async () => {
    try {
      const k = await api.draft.read(d.key!); meetName(k)
      if (k.deleted) { shelve(d); dropDoc(d); toast('הטיוטה נמחקה'); return }
      if (!d.partial && (saving.has(d) || dirty(d) || k.rev <= (d.rev ?? 0))) return // what is written here is saved first, and the server says if it met something newer
      install(d, k); patch(d); emit(); save()
    } catch (e) { if (away(e)) return signOut(); if (d.partial) { refused.set(d, { why: (e as Error).message }); emit() } } finally { opening.delete(d) }
  })()
  opening.set(d, p); return p
}
/** Why a draft that was opened did not arrive, when it did not. */
export const missing = (d: Doc) => (d.partial ? refused.get(d)?.why : undefined)
export const again = (d: Doc) => { refused.delete(d); emit(); void bring(d) }

function join(next: Db, asked: number): Db {
  const rows = [...next.campaigns, ...(next.pieces ?? [])], by = new Map(ws.data.flatMap((d) => (d.key ? [[d.key, d] as const] : []))), mine = next.me?.id, live = new Set(rows.map((r) => r.id)), gone: Doc[] = []
  for (const r of rows) {
    const d = by.get(r.id), list = r.doc ?? r.content, past = r.status === 'sent' || r.status === 'sending', made = { by: r.by, edited: r.edited }
    if (!d) { if (past || !list) continue; const old = unshelve(r.id); if (old) { ws.data.push({ ...old, id: ws.data.some((x) => x.id === old.id) ? ws.seq++ : old.id, rev: r.rev ?? 0, title: r.title, blocks: list, versions: [slots(list)], partial: true, ...made }); continue } ws.data.push({ id: ws.seq++, key: r.id, rev: r.rev ?? 0, title: r.title, ...(r.kind ? { kind: r.kind } : {}), day: dayOf(r.updated), blocks: list, versions: [slots(list)], msgs: OPENING(r.title), partial: true, ...(r.by === mine ? {} : { quiet: true as const }), ...made }); continue }
    if (d.partial) { if ((r.rev ?? 0) > (d.rev ?? 0)) turns.set(d, turnOf(d) + 1); Object.assign(d, { ...made, title: r.title, rev: r.rev ?? 0 }); if (list) { d.blocks = list; d.versions = [slots(list)] } if (d === ws.current) void bring(d); continue }
    if (saving.has(d) || clash.has(d) || (r.rev ?? 0) <= (d.rev ?? 0) || dirty(d)) continue
    void bring(d)
  }
  // Deleted by someone else. A copy with unsaved words stays: saving it says what happened. So does one that was saved after this list was asked for.
  for (const d of ws.data) if (d.key && !live.has(d.key) && !saving.has(d) && (d.partial || (known.has(d) && !dirty(d) && known.get(d)!.at < asked))) gone.push(d)
  if (gone.length) { gone.forEach(shelve); const open = gone.includes(ws.current!); ws.data = ws.data.filter((d) => !gone.includes(d)); if (open) { ws.current = null; ws.ed = null; toast('הטיוטה נמחקה') } }
  queueMicrotask(() => { emit(); save() })
  return joinDocs(next, ws.data)
}

/* Saving */
let timer = 0, waits = 4000, first = 0, resume = 0
const later = (ms: number) => { clearTimeout(timer); timer = window.setTimeout(() => void round(), ms) }
/** A moment after the last change, and at least every six seconds during a long stretch of writing. */
function changed() { if (!ready()) return; first ||= Date.now(); later(Math.max(0, resume - Date.now(), Math.min(1000, first + 6000 - Date.now()))) }
let moved = 0
async function round() {
  first = 0; if (!ready()) return
  const todo = ws.data.filter((d) => d.key && !saving.has(d) && !clash.has(d) && dirty(d) && !stuck(d)), old = todo.filter((d) => !d.rev && !known.has(d) && before.has(d.id)).length
  for (const d of todo) await push(d)
  if (old) { moved = todo.filter((d) => before.has(d.id) && d.rev).length; if (moved) toast(moved === 1 ? 'טיוטה אחת מהמכשיר הזה נשמרה לעסק' : `${moved} טיוטות מהמכשיר הזה נשמרו לעסק`) }
  await emptyBin()
}
const stuck = (d: Doc) => { const r = refused.get(d); return !!r?.body && r.body === bodyOf(d) && r.past === pastOf(d) }
/** What was here when the page opened: drafts from before there was a server for them. */
let before = new Set<number>(), audiences = new Map<string, string>()

/** Old versions make room when a draft holds too many. The newest always stay, and their numbers begin again from one. */
export function trimmed(d: Pick<Doc, 'versions' | 'designHistory' | 'notes' | 'pending'>, max = 1_200_000): NonNullable<Kept['history']> {
  let { versions, designHistory = {}, notes = {} } = d
  const size = () => new Blob([JSON.stringify([versions, designHistory, notes, d.pending])]).size, shift = <T,>(o: Record<number, T>, n: number, from = 1) => Object.fromEntries(Object.entries(o).filter(([k]) => +k - n >= from).map(([k, v]) => [+k - n, v])) as Record<number, T>
  while (versions.length > 1 && (versions.length > 200 || size() > max)) { const n = Math.max(1, versions.length > 200 ? versions.length - 200 : Math.ceil(versions.length / 10)); versions = versions.slice(n); designHistory = shift(designHistory, n, 2); notes = shift(notes, n) }
  return { versions, designHistory, notes, ...(d.pending ? { pending: d.pending } : {}) }
}
async function host(d: Doc) {
  const lists = () => [d.blocks, d.pending, ...Object.values(d.designHistory ?? {})].filter((x): x is Block[] => !!x)
  for (let i = 0; i < 4 && lists().some(holdsPictures); i++) for (const l of lists()) await hosted(l)
  if (lists().some(holdsPictures)) throw new ApiError(0, 'התמונות עוד בהעלאה')
}
/** After a failure every next try waits longer, whatever is typed meanwhile. */
const rest = () => { resume = Date.now() + waits; later(waits); waits = Math.min(60_000, waits * 2) }
function push(d: Doc): Promise<void> {
  const on = saving.get(d); if (on) return on
  const p = (async () => {
    let body: string | undefined, past: string | undefined
    try {
      await host(d); d.blocks ??= blocksOf(d)
      const cut = trimmed(d); if (cut.versions.length !== d.versions.length) { Object.assign(d, cut); delete d.undoStack }
      body = bodyOf(d); past = pastOf(d)
      const { rev } = await api.draft.save({ id: d.key!, rev: d.rev ?? 0, title: d.title, ...(d.kind ? { kind: d.kind } : {}), blocks: d.blocks, ...(known.get(d)?.past === past ? {} : { history: cut }), ...(d.rev ? {} : { audience: audiences.get(d.key!) ?? 'all' }) })
      if (d.rev) d.edited = { at: new Date().toISOString(), by: me()?.id }; else d.by ??= me()?.id
      d.rev = rev; known.set(d, { body, past, at: performance.now() }); refused.delete(d); waits = 4000; resume = 0
    } catch (e) {
      const x = e as ApiError
      if (away(e)) return signOut()
      if (x.code === 'gone') { rename(d); return }
      if (x.code === 'changed') { await meet(d); return }
      // No connection, or a server that is busy: tried again by itself. Anything else waits until the words change.
      const soon = !(x instanceof ApiError) ? false : x.status === 0 || x.status === 429 || x.status >= 500
      refused.set(d, { why: x.message, ...(soon ? {} : { body: body ?? bodyOf(d), past: past ?? pastOf(d) }) }); if (soon) rest()
    }
  })().finally(() => { saving.delete(d); emit(); save() })
  saving.set(d, p); emit(); return p
}
/** Someone deleted it while it was being written here. These words become a draft of their own. */
function rename(d: Doc) { d.key = newKey(); delete d.rev; delete d.by; delete d.edited; known.delete(d); if (location.hash.startsWith('#/write/') && ws.current === d) location.replace('#/write/' + refOf(d)); toast('הטיוטה נמחקה בינתיים. מה שכתבת נשמר כטיוטה חדשה') }

/* Two people at once */
const theirs = new WeakMap<Doc, Kept>()
async function meet(d: Doc) {
  const k = await api.draft.read(d.key!).catch(() => undefined)
  if (k) meetName(k)
  if (!k) { refused.set(d, { why: 'אין חיבור לשרת. השינויים שמורים במכשיר הזה' }); return rest() }
  if (k.deleted) return rename(d)
  // An answer that was lost on its way: the same words are already there.
  if (JSON.stringify([k.title, k.blocks]) === JSON.stringify([d.title, blocksOf(d)]) || same(k.blocks, blocksOf(d)) && k.title === d.title) { d.rev = k.rev; const past = pastOf(d); known.set(d, { body: bodyOf(d), past: k.history && past === JSON.stringify([k.history.versions, k.history.designHistory ?? {}, k.history.notes ?? {}, k.history.pending ?? null]) ? past : '', at: performance.now() }); return }
  theirs.set(d, k); clash.add(d); if (ws.current === d) ask(d)
}
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v)
/** The database keeps the fields of a block in an order of its own. */
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const nameOf = (id?: string) => (id === me()?.id ? 'במקום אחר' : (id && db().names?.[id]) || 'מישהו מהצוות')
function ask(d: Doc) { const k = theirs.get(d); if (k) conflict({ who: nameOf(k.edited?.by ?? k.by), self: (k.edited?.by ?? k.by) === me()?.id, at: k.updated, mine: blocksOf(d), theirs: k.blocks, pick: (keep) => void settle(d, keep) }) }
/** Both stay: the one that was not chosen becomes a version of the draft. */
export function merge(d: Doc, k: Kept, keepMine: boolean, names: { mine: string; other: string }) {
  const own = structuredClone(blocksOf(d)), title = d.title, mine = { v: d.versions, h: d.designHistory ?? {}, n: d.notes ?? {}, p: d.pending && structuredClone(d.pending) }
  // Versions that were made here since the two parted. The last one is what is on the screen.
  const theirs = k.history?.versions ?? []; let part = 0; while (part < mine.v.length && JSON.stringify(mine.v[part]) === JSON.stringify(theirs[part])) part++
  const between = part ? mine.v.slice(part, mine.p ? undefined : -1).map((_, i) => { const n = part + i + 1; return { title: mine.n[n]?.title ?? names.mine, blocks: n === mine.v.length ? mine.p! : mine.h[n + 1] } }).filter((x) => x.blocks) : []
  install(d, k)
  if (d.pending) { const from = d.pending; delete d.pending; writeVersion(d.blocks!, 'עריכה ידנית', from, d) }
  for (const x of between) writeVersion(structuredClone(x.blocks), x.title, structuredClone(d.blocks!), d)
  writeVersion(own, names.mine, structuredClone(d.blocks!), d)
  if (keepMine) d.title = title; else writeVersion(structuredClone(k.blocks), names.other, own, d)
}
async function settle(d: Doc, keepMine: boolean) {
  closeDialog()
  // Read once more: the other person may have gone on writing while the question stood open.
  const k = await api.draft.read(d.key!).catch(() => theirs.get(d))
  if (!k) return
  if (k.deleted) { clash.delete(d); rename(d); save(); return }
  merge(d, k, keepMine, { mine: 'הגרסה שלך', other: `הגרסה של ${nameOf(k.edited?.by ?? k.by)}` }); theirs.delete(d)
  patch(d); emit(); save(); await push(d)
  toast(keepMine ? 'הגרסה שלך נשמרה. האחרת נמצאת בהיסטוריית הגרסאות' : 'הגרסה שלך נמצאת בהיסטוריית הגרסאות')
}

/** Waits until the words on the screen are on the server. Returns the reason when they are not. */
export async function settled(d: Doc): Promise<string | undefined> {
  if (!connected || !can('write') || d.kind === 'talk') return
  if (d.partial) await bring(d)
  if (ws.current === d) checkpoint()
  for (let i = 0; i < 4 && !clash.has(d) && (saving.has(d) || dirty(d)); i++) await push(d)
  if (clash.has(d)) { ask(d); return 'הטיוטה נשמרה בינתיים במקום אחר. צריך לבחור גרסה' }
  if (dirty(d) || d.partial) return refused.get(d)?.why ?? 'הטיוטה עוד לא נשמרה. אפשר לנסות שוב'
}
/** Moves a draft to the bin of the business, with a way back. Says whether it went. */
export async function toBin(d: Doc | undefined, id: string): Promise<boolean> {
  const drop = () => { const bad = act({ do: 'discard', id }, 'הטיוטה נמחקה', true); if (!bad && d) { shelve(d); dropDoc(d) } return !bad }
  // What goes to the bin is what was written, to the last word. Nothing is deleted while some of it is only here.
  const bad = d && await settled(d); if (!bad || !d) return drop()
  if (clash.has(d)) return false
  if (!refused.get(d)?.body) { toast(`${bad.replace(/\.$/, '')}. הטיוטה לא נמחקה`); return false }
  confirmDialog({ title: 'השינויים האחרונים לא נשמרו', text: `${bad}. אם מוחקים עכשיו, הם לא יהיו בסל המחזור.`, action: 'מחיקת הטיוטה', run: () => { if (d.rev) drop(); else dropDoc(d) } })
  return false
}

/* What was deleted in this browser before there was one bin for the business */
let emptying = false
async function emptyBin() {
  if (emptying) return; emptying = true
  try {
    for (const x of binned().filter((b) => b.doc.kind !== 'talk' && !b.doc.partial && !b.doc.rev)) {
      const d = x.doc; await host(d); d.blocks ??= blocksOf(d)
      try { await api.draft.save({ id: d.key!, rev: 0, title: d.title, ...(d.kind ? { kind: d.kind } : {}), blocks: d.blocks, history: trimmed(d), audience: x.mail?.audience ?? 'all', gone: x.at }) } catch (e) { if (!['changed', 'gone'].includes((e as ApiError).code ?? '')) throw e } // it is there already
      setBin(binned().filter((b) => b !== x))
    }
  } catch { /* it stays here, and is tried again after the next change */ } finally { emptying = false }
}

const mark = (d: Doc) => {
  if (d.kind === 'talk') return
  if (!can('write')) return undefined
  const go = () => { refused.delete(d); resume = 0; void settled(d).then((bad) => { if (bad && !clash.has(d)) toast(bad) }) }, r = refused.get(d)
  if (clash.has(d)) return { text: 'יש גרסה חדשה יותר · לבחירה', tip: 'הטיוטה נשמרה גם במקום אחר', bad: true, run: () => ask(d) }
  if (r && dirty(d)) return { text: 'לא נשמר · ניסיון נוסף', tip: r.why, bad: true, run: go }
  if (saving.has(d) || dirty(d)) return { text: 'שמירה…', tip: 'נשמר לעסק', run: go }
  return { text: '', tip: d.edited?.by && d.edited.by !== me()?.id ? `נשמר לעסק. עריכה אחרונה: ${nameOf(d.edited.by)}` : 'נשמר לעסק, ופתוח לכל הצוות', run: go }
}
/** Called once, when the page starts. */
export function startDrafts() {
  if (!connected) return
  before = new Set(ws.data.filter((d) => !d.rev && d.kind !== 'talk').map((d) => d.id))
  try { audiences = new Map((JSON.parse(localStorage.getItem(spaced('laiby.mails.v1')) ?? '[]') as Campaign[]).map((c) => [c.id, c.audience])) } catch { /* everyone, until it is chosen */ }
  bridge.join = join
  let told = 0
  const news = new Map<string, number>()
  // Someone saved a draft. Several saves in a row are read once.
  bridge.saved = ({ id, rev, by }) => {
    clearTimeout(news.get(id))
    news.set(id, window.setTimeout(() => {
      news.delete(id); const d = ws.data.find((x) => x.key === id); if (!d) return void load(true)
      if ((d.rev ?? 0) >= rev || saving.has(d) || clash.has(d) || dirty(d)) return
      void bring(d).then(() => { if (ws.current === d && by !== me()?.id && Date.now() - told > 6e4) { told = Date.now(); toast(`הטיוטה עודכנה על ידי ${nameOf(by)}`) } })
    }, 350))
  }
  keeper.changed = changed; keeper.mark = mark
  keeper.opened = (d) => { delete d.quiet; if (d.partial && d.key) void bring(d); else if (clash.has(d)) setTimeout(() => ask(d)) }
  // A draft that is safe on the server leaves only its conversation here. One that is not stays whole.
  keeper.local = () => ws.data.flatMap((d): Doc[] => (d.quiet ? [] : !d.rev || dirty(d) || clash.has(d) ? [d] : [stub(d)]))
  nameAll(); setBin(binned()); save()
  const leave = () => { if (ready() && ws.data.some((d) => !d.partial && dirty(d) && !clash.has(d))) void round() }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave() }); window.addEventListener('pagehide', leave); window.addEventListener('online', () => { waits = 4000; resume = 0; later(0) })
}
