/** Keeps the corrections: on the server when there is one, and otherwise in this browser. */
import { useEffect, useSyncExternalStore } from 'react'
import { api, connected } from './api'
import { change, type Correction, type CorrectionChange } from './corrections'

const KEY = 'laiby.fixes.v1'
let state: { status: 'loading' | 'ready' | 'error'; list: Correction[] } = { status: 'loading', list: [] }
const listeners = new Set<() => void>(), set = (s: typeof state) => { state = s; listeners.forEach((l) => l()) }
export async function readFixes() {
  try { set({ status: 'ready', list: connected ? await api.corrections.read() : (JSON.parse(localStorage.getItem(KEY) ?? '[]') as Correction[]) }) } catch { set({ ...state, status: state.list.length ? 'ready' : 'error' }) }
}
/** Shown at once, and taken back when the server refuses. Returns the reason. */
export async function fix(c: CorrectionChange): Promise<string | undefined> {
  if (state.status !== 'ready') await readFixes() // the first note after a reload must join the others, not replace them
  if (state.status !== 'ready') return 'התיקונים לא נטענו. אפשר לנסות שוב'
  const before = state.list, next = change(before, c); set({ ...state, list: next })
  try { if (connected) await api.corrections.change(c); else localStorage.setItem(KEY, JSON.stringify(next)) } catch (e) { set({ ...state, list: before }); return connected ? (e as Error).message : 'אין מקום לשמירה במכשיר' }
  if (connected && c.do === 'add') void readFixes()
}
export function useFixes() {
  useEffect(() => { void readFixes() }, [])
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state)
}
