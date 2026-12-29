/** The import in progress. It lives outside the screen, so leaving and returning finds it where it was,
    and a running import survives a reload: every batch is recorded and importing a row twice is harmless. */
import { spaced } from './space'
import { useSyncExternalStore } from 'react'
import { connected } from './api'
import { commit, db, newId, send } from './db'
import { importBatch, type Role, type Row } from './importer'
import type { Sheet } from './parse'

export type Step = 'file' | 'columns' | 'review' | 'confirm' | 'run'
export type Run = { rows: Row[]; done: number; group: string; source: string; at: string; state: 'running' | 'paused' | 'failed' | 'done'; known: number; skipped: Row[]; /** With a server: people who were erased, and stayed out. */ barred?: number; dropped?: boolean }
export type Job = { step: Step; sheet?: Sheet; header: boolean; roles: Role[]; fixes: Record<number, string | null>; kept: number[]; group: string; origin: string; note: string; agreed: boolean; run?: Run }
const KEY = spaced('laiby.import.v2')
const fresh = (): Job => ({ step: 'file', header: true, roles: [], fixes: {}, kept: [], group: '', origin: '', note: '', agreed: false })
const restore = (): Job => {
  try { const run = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Run | null; if (run) return { ...fresh(), step: 'run', run: { ...run, state: run.state === 'running' ? 'paused' : run.state } } } catch { /* nothing to restore */ }
  return fresh()
}
let job = restore(), timer = 0
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
export const useImport = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => job)
export function put(p: Partial<Job>) { job = { ...job, ...p }; notify() }
export function restart() { clearTimeout(timer); localStorage.removeItem(KEY); job = fresh(); notify() }

function setRun(p: Partial<Run>) {
  put({ run: { ...job.run!, ...p } })
  try { if (job.run!.state === 'done') localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(job.run)) } catch { /* too large to keep: the import still finishes in this tab */ }
}
export function begin(rows: Row[], group: string, source: string, skipped: Row[]) {
  const known = rows.filter((r) => r.verdict === 'known').length
  put({ step: 'run' }); setRun({ rows, done: 0, group, source, at: new Date().toISOString(), state: 'running', known, skipped }); tick() }
/** One batch at a time. With a server, each batch is stored before the next one starts. In the demo, `?fail` drops the connection once, at about 40%, to show recovery. */
function tick() {
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    const r = job.run
    if (!r || r.state !== 'running') return
    if (!r.dropped && location.hash.includes('fail') && r.done / r.rows.length > .4) return setRun({ state: 'failed', dropped: true })
    const size = Math.min(2000, Math.max(12, Math.ceil(r.rows.length / 24))), batch = r.rows.slice(r.done, r.done + size)
    const before = db(), next = importBatch(before, batch, r.group, r.source, r.at), had = new Set(before.subscribers.map((x) => x.id)), ids = new Map(next.subscribers.filter((x) => !had.has(x.id)).map((x) => [x.email, x.id]))
    commit(next)
    const step = () => { const now = job.run; if (now?.at !== r.at) return; const done = r.done + batch.length; setRun({ done, state: done >= r.rows.length ? 'done' : now.state }); if (job.run!.state === 'running') tick() }
    if (!connected) return step()
    void send({ do: 'import', people: batch.map((x) => ({ id: ids.get(x.email) ?? newId('i'), email: x.email, name: x.name, ...(x.extra ? { extra: x.extra } : {}) })), group: r.group, source: r.source, at: r.at }, (x) => { if (x.barred && job.run?.at === r.at) setRun({ barred: (job.run.barred ?? 0) + x.barred }) }).then((ok) => { if (ok) step(); else if (job.run?.at === r.at) setRun({ state: 'failed' }) })
  }, connected ? 0 : 170)
}
export const pause = () => setRun({ state: 'paused' })
export const resume = () => { setRun({ state: 'running' }); tick() }
