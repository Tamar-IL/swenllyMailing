/** Client store over a Repository, with loading and error states and one-step undo. */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from '../ui/overlay'
import { seed } from './seed'
import type { Db, Repository } from './types'

const KEY = 'laiby.demo.v1', wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const flag = () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('state')

/** MOCK. Data lives in this browser only. `?state=loading|error|empty` forces a state for review. */
export const mockRepository: Repository = {
  mock: true,
  async load() {
    await wait(280)
    if (flag() === 'loading') await new Promise(() => {})
    if (flag() === 'error') throw new Error('demo')
    if (flag() === 'empty') return { subscribers: [], groups: [], campaigns: [] }
    try { const s = localStorage.getItem(KEY); if (s) return JSON.parse(s) as Db } catch { /* unreadable copy: start from the seed */ }
    return seed()
  },
  async save(db) { if (flag() !== 'empty') localStorage.setItem(KEY, JSON.stringify(db)) },
  reset() { localStorage.removeItem(KEY) },
}
const repo = mockRepository
export type Store = { status: 'idle' | 'loading' | 'error' | 'ready'; db: Db }
let store: Store = { status: 'idle', db: { subscribers: [], groups: [], campaigns: [] } }
const listeners = new Set<() => void>()
const set = (s: Store) => { store = s; listeners.forEach((l) => l()) }
export const db = () => store.db

let run = 0, warned = false
export async function load() {
  const me = ++run
  set({ ...store, status: 'loading' })
  try { const db = await repo.load(); if (me === run) set({ status: 'ready', db }) } catch { if (me === run) set({ ...store, status: 'error' }) }
}
/** Saves the new state. With `message` it also shows a toast; `undo` adds the way back. */
export function commit(next: Db, message?: string, undo = false) {
  const before = store.db
  // Undo restores only the parts this change touched, so a send in progress is never rolled back with it.
  const changed = Object.fromEntries((Object.keys(before) as (keyof Db)[]).filter((k) => before[k] !== next[k]).map((k) => [k, before[k]])) as Partial<Db>
  set({ ...store, db: next })
  repo.save(next).then(() => { warned = false }, () => { if (!warned) toast('אין מקום לשמירה במכשיר. השינויים יישמרו רק עד לסגירת העמוד'); warned = true })
  if (message) toast(message, undo ? { label: 'ביטול', run: () => { commit({ ...store.db, ...changed }, 'השינוי בוטל') } } : undefined)
}
export function resetDemo() { repo.reset(); void load() }
export function useData(): Store {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => store)
  useEffect(() => { if (store.status === 'idle') void load() }, [])
  return s
}
let forced = flag()
window.addEventListener('hashchange', () => { if (forced !== flag()) { forced = flag(); if (store.status !== 'idle') void load() } })
