/** What the bell holds, read again whenever the data changes. In the demo it is read from this browser's log. */
import { useEffect, useSyncExternalStore } from 'react'
import { api, connected } from './api'
import { away, db, me, signOut, useData } from './db'
import { readJournal } from './journal'
import { actionsFor, firstSeen, NOTICE_DAYS, type NoticeChange, type Notices } from './notices'
import type { Db } from './types'

const KEY = 'laiby.notices.v1', listeners = new Set<() => void>()
let value: Notices | undefined, failed = false, of: Db | undefined, turn = 0
const set = (v: Notices | undefined, bad = false) => { value = v; failed = bad; listeners.forEach((l) => l()) }
const kept = (): Pick<Notices, 'seen' | 'off'> => { try { return { seen: firstSeen(new Date()), off: [], ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return { seen: firstSeen(new Date()), off: [] } } }
function demo(): Notices {
  const mine = kept(), who = me(), wanted = actionsFor(who?.role, mine.off), from = new Date(Date.now() - NOTICE_DAYS * 864e5).toISOString(), log = readJournal(db(), { team: true })
  return { ...mine, items: log.items.filter((e) => e.by !== who?.id && e.at > from && wanted.includes(e.do)), names: log.names }
}
export async function readNotices() {
  const mine = ++turn; of = db()
  try { const v = connected ? await api.notices.read() : demo(); if (mine === turn) set(v) } catch (e) { if (mine !== turn) return; if (away(e)) signOut(); else set(value, !value) }
}
/** Changes at once here. When the server refuses, what it holds is read again. */
export async function changeNotices(c: NoticeChange) {
  if (!value) return
  set({ ...value, ...(c.do === 'seen' ? { seen: c.at } : { off: c.off as Notices['off'] }) })
  if (!connected) { try { localStorage.setItem(KEY, JSON.stringify({ seen: value.seen, off: value.off })) } catch { /* until the page closes */ } if (c.do === 'off') void readNotices(); return }
  turn++ // an answer that is on its way was read before this change
  try { await api.notices.change(c); if (c.do === 'off') await readNotices() } catch { await readNotices() }
}
export function useNotices() {
  const { status, db: now } = useData(), v = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => value)
  // Many people may join in one second. One reading a moment later is enough.
  useEffect(() => { if (status !== 'ready' || of === now) return; const t = setTimeout(() => void readNotices(), value ? 400 : 0); return () => clearTimeout(t) }, [status, now])
  return { value: status === 'ready' ? v : undefined, failed }
}
