/** Client store over a Repository, with loading and error states, one-step undo and live arrivals. */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from '../ui/overlay'
import { apply, inverse, type Action } from './actions'
import { api, ApiError, connected, owner as page } from './api'
import { joinByMail } from './ops'
import { DEMO_ME, may, mayDo, REFUSED, ROLES as TABLE, type Ability, type Role } from './roles'
import { seed, STUDIO } from './seed'
import { enterSpace } from './space'
import { JOURNAL, record, scrub } from './journal'
import { stamped } from './made'
import type { Db, Repository } from './types'
import { revert } from './undo'
import { brand } from '../workspace/model'
import type { Writes } from './plans'

const KEY = 'laiby.demo.v2', wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const flag = () => (connected ? null : new URLSearchParams(location.hash.split('?')[1] ?? '').get('state'))
const EMPTY: Db = { studio: STUDIO, held: [], subscribers: [], groups: [], campaigns: [], files: [], requests: [] }

/** MOCK. Data lives in this browser only. `?state=loading|error|empty` forces a state for review. */
export const mockRepository: Repository = {
  mock: true,
  async load() {
    await wait(280)
    if (flag() === 'loading') await new Promise(() => {})
    if (flag() === 'error') throw new Error('demo')
    if (flag() === 'empty') return EMPTY
    try { const s = localStorage.getItem(KEY); if (s) return { ...seed(), ...JSON.parse(s) } as Db } catch { /* unreadable copy: start from the seed */ }
    return seed()
  },
  async save(db) { if (flag() !== 'empty') localStorage.setItem(KEY, JSON.stringify(db)) },
  reset() { localStorage.removeItem(KEY); localStorage.removeItem(JOURNAL) },
}
/** Everything comes from the server. What is being written is joined to it, and saved, by drafts.ts. */
let spot = ''
/** The business on the screen. */
export const place = () => spot
export const apiRepository: Repository = {
  mock: false,
  async load() {
    const { owner, business, ...people } = await api.state(); spot = business
    if (enterSpace(people.me.id + '.' + business)) { location.reload(); await new Promise(() => {}) }
    page.space ||= people.me.id + '.' + business
    brand.name = people.studio.name; brand.mark = '　' + people.studio.name
    return { ...people, studio: { ...people.studio, owner } }
  },
  async save() {},
  reset() {},
}
/** Set by drafts.ts. `join` gets a list from the server and the moment it was asked for. */
export const bridge: { join?: (db: Db, asked: number) => Db; saved?: (d: { id: string; rev: number; by: string }) => void } = {}
const repo = connected ? apiRepository : mockRepository
export type Store = { status: 'idle' | 'loading' | 'error' | 'ready' | 'signedOut'; db: Db }
let store: Store = { status: 'idle', db: EMPTY }
const listeners = new Set<() => void>()
const set = (s: Store) => { store = s; listeners.forEach((l) => l()) }
export const db = () => store.db

/* Arrivals: people who joined while the owner was looking. Their rows light up once. */
const fresh = new Map<string, number>()
export const arrived = (id: string) => Date.now() - (fresh.get(id) ?? 0) < 4000
const live = new Set<(ids: string[]) => void>()
export const onArrival = (f: (ids: string[]) => void) => { live.add(f); return () => { live.delete(f) } }
function noteArrivals(before: Db, next: Db) {
  if (before === next || before.subscribers === next.subscribers) return
  const was = new Map(before.subscribers.map((s) => [s.id, s])), ids = next.subscribers.filter((s) => { const o = was.get(s.id); return s.source === 'mail' && s.status === 'active' && (!o || o.status !== 'active' || s.groups.length > o.groups.length) && Date.now() - Date.parse(s.joined) < 9e4 }).map((s) => s.id)
  if (!ids.length) return
  for (const id of ids) fresh.set(id, Date.now())
  live.forEach((f) => f(ids))
}

let run = 0, warned = false
/** Signed out, or the second step is still missing. The sign-in screen takes it from there. */
export const away = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.code === 'second' || e.code === 'setup')
export const signOut = () => set({ ...store, status: 'signedOut' })
/** What is left of the requests to Laiby, as the server just said. */
export const leftToWrite = (writes: Writes) => set({ ...store, db: { ...store.db, studio: { ...store.db.studio, writes } } })
export const isOut = () => store.status === 'signedOut'
/** In the demo `?as=viewer|staff|manager` shows the screens as that role, for review. */
const playing = connected ? undefined : (Object.keys(TABLE) as Role[]).find((r) => globalThis.location?.hash.includes('as=' + r))
export const me = () => (connected ? store.db.me : playing ? { ...DEMO_ME, role: playing } : DEMO_ME)
/** Whether the person may do this. The server checks again. */
export const can = (a: Ability) => may(me(), a)
/** Resolves when the newest load is in, even if that is a later one than this. */
export const load = (quiet = false): Promise<void> => (latest = bring(quiet))
let latest: Promise<void> = Promise.resolve(), newest = 0
/** A load that was overtaken waits for the one that replaces it. An action overtakes at once, but its load starts only when it is done; until then the newest load is this one, and it must not wait for itself. */
async function overtaken(me: number): Promise<void> { while (newest === me && waiting) await line; if (newest !== me) return latest }
async function bring(quiet: boolean): Promise<void> {
  const me = newest = ++run
  if (!quiet) set({ ...store, status: 'loading' })
  try {
    const asked = performance.now(), got = await repo.load()
    if (me !== run) return overtaken(me)
    const db = bridge.join?.(got, asked) ?? got
    const before = store.db
    const seen = quiet && store.status === 'ready'
    set({ status: 'ready', db })
    if (seen) noteArrivals(before, db)
  } catch (e) { if (me !== run) return overtaken(me); else { if (away(e)) set({ ...store, status: 'signedOut' }); else if (!quiet || store.status === 'loading') set({ ...store, status: 'error' }) } }
}
/** Saves the new state. With `message` it also shows a toast; `undo` adds the way back. */
export function commit(next: Db, message?: string, undo = false, onUndo?: () => void) {
  const before = store.db
  set({ ...store, db: next })
  repo.save(next).then(() => { warned = false }, () => { if (!warned) toast('אין מקום לשמירה במכשיר. השינויים יישמרו רק עד לסגירת העמוד'); warned = true })
  if (message) toast(message, undo ? { label: 'ביטול', run: () => { const back = revert(store.db, before, next); if (back === store.db) toast('הנתונים השתנו מאז, ולכן אי אפשר לבטל'); else { onUndo?.(); commit(back, 'השינוי בוטל') } } } : undefined)
}

let line: Promise<unknown> = Promise.resolve(), waiting = 0, stale = false
/** Sends actions one after another, so the server sees them in the order they were made. */
export function send(a: Action, got?: (answer: { barred?: number }) => void): Promise<boolean> {
  if (!connected) return Promise.resolve(true)
  waiting++; run++; stale = true // a list that is on its way was read before this change
  const turn = line.then(async () => {
    try { const answer = await api.act(a); got?.(answer); return true } catch (e) { stale = true; if (away(e)) set({ ...store, status: 'signedOut' }); else toast((e as Error).message); return false } finally { if (!--waiting && stale) { stale = false; void load(true) } }
  })
  line = turn
  return turn
}
/** Applies an action here and on the server. Returns the reason when the rules refuse it. */
export function act(a: Action, message?: string, undo = false): string | undefined {
  if (!mayDo(me(), a.do)) { toast(REFUSED); return REFUSED }
  const before = store.db, done = apply(before, a)
  if ('error' in done) return done.error
  const next = stamped(before, done, me()?.id, !/Group$/.test(a.do)); if (!connected) { if (a.do === 'erase') scrub(before, a.id); record(before, next, a) }
  const back = undo ? inverse(before, a) : []
  commit(next, message, undo, () => back.forEach((b) => { if (!connected) record(next, before, b); void send(b) }))
  void send(a)
}
/** DEMO only: a mail arrives at a join address, exactly as the server would handle it. */
export function simulateJoin(m: { email: string; name: string; group: string; text: string }) {
  if (connected) return
  const before = store.db, r = joinByMail(before, m)
  commit(r.db); noteArrivals(before, r.db)
  return r.id
}
export const newId = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

export function resetDemo() { repo.reset(); void load() }
export function useData(): Store {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => store)
  useEffect(() => { if (store.status === 'idle') void load() }, [])
  return s
}
if (connected) {
  // Changes made elsewhere, above all people joining by mail. A reload waits until our own changes were stored.
  let stop: (() => void) | undefined, timer = 0
  const refresh = () => { clearTimeout(timer); timer = window.setTimeout(() => { if (waiting) stale = true; else void load(true) }, 120) }
  listeners.add(() => { if (store.status === 'ready' && !stop) stop = api.listen(refresh, (c) => { if (store.db.campaigns.some((x) => x.id === c.id && x.status !== 'draft')) set({ ...store, db: { ...store.db, campaigns: store.db.campaigns.map((x) => (x.id === c.id ? { ...x, ...c } : x)) } }) }, (d) => bridge.saved?.(d)); if (store.status === 'signedOut' && stop) { stop(); stop = undefined } })
} else if (typeof window !== 'undefined') {
  // Another tab changed the demo data.
  window.addEventListener('storage', (e) => { if (e.key !== KEY || store.status !== 'ready') return; if (e.newValue) { const next = JSON.parse(e.newValue) as Db; const before = store.db; set({ ...store, db: next }); noteArrivals(before, next) } else void load() })
  let forced = flag()
  window.addEventListener('hashchange', () => { if (forced !== flag()) { forced = flag(); if (store.status !== 'idle') void load() } })
}
