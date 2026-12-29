/** Keeps the tickets: from the server when there is one, and otherwise invented ones that live until the page closes. */
import { useEffect, useSyncExternalStore } from 'react'
import { api, connected } from './api'
import type { Box } from './attach'
import { away, signOut, useData } from './db'
import { DEMO_ME } from './roles'
import { changed, type Ticket, type TicketChange, type TicketFile, type TicketLine } from './tickets'

const ago = (h: number) => new Date(Date.now() - h * 36e5).toISOString()
const talk: Record<string, TicketLine[]> = connected ? {} : {
  t1: [{ id: 'l1', at: ago(3), ours: false, text: 'העליתי קובץ Excel עם 240 כתובות, ואחרי הבחירה הייבוא נעצר.\nמה אפשר לעשות?', files: [{ id: 'd1', name: 'הייבוא נעצר.png', size: 184_000 }] }],
  t2: [{ id: 'l2', at: ago(27), ours: false, text: 'שלום,\nאפשר לחבר דומיין שקניתי במקום אחר, לא ב־Cloudflare?' }],
  t3: [{ id: 'l3', at: ago(76), ours: false, text: 'איך משנים את השם שמופיע אצל מי שמקבל את המייל?' }, { id: 'l4', at: ago(74), ours: true, text: 'השם הוא שם העסק. אפשר לשנות אותו במסך הסקירה.', mail: 'sent' }],
}
let state: { status: 'loading' | 'ready' | 'error'; list: Ticket[]; lines: Record<string, TicketLine[] | 'error'> } = { status: connected ? 'loading' : 'ready', lines: talk, list: connected ? [] : [
  { id: 't1', email: 'rivka@example.com', name: 'רבקה לוין', business: 'גן הדובדבן', subject: 'הייבוא נעצר באמצע', status: 'open', at: ago(3), updated: ago(3), page: 'import' },
  { id: 't2', email: 'yosef@example.com', name: 'יוסף מזרחי', subject: 'חיבור דומיין', status: 'open', at: ago(27), updated: ago(27), unproven: true },
  { id: 't3', email: 'dina@example.com', name: 'דינה פרץ', business: 'חוגי דינה', subject: 'שינוי שם השולח', status: 'answered', at: ago(76), updated: ago(74), page: 'home' },
] }
const listeners = new Set<() => void>(), set = (s: typeof state) => { state = s; listeners.forEach((l) => l()); if (!connected) DEMO_ME.tickets = s.list.filter((t) => t.status === 'open').length }
if (!connected) set(state)
let turn = 0
export async function readTickets() {
  if (!connected) return
  const mine = ++turn
  try { const list = await api.tickets.read(); if (mine === turn) set({ ...state, status: 'ready', list }) } catch (e) { if (away(e)) signOut(); else if (mine === turn) set({ ...state, status: state.list.length ? 'ready' : 'error' }) }
}
export async function readTalk(id: string) {
  if (!connected) return
  try { const lines = await api.tickets.lines(id); set({ ...state, lines: { ...state.lines, [id]: lines } }) } catch (e) { if (away(e)) signOut(); else if (!Array.isArray(state.lines[id])) set({ ...state, lines: { ...state.lines, [id]: 'error' } }) }
}
/** Shown once the server has it: an answer that did not leave must not look as if it did. Returns the reason when refused. */
export async function changeTicket(c: TicketChange, files: TicketFile[] = []): Promise<string | undefined> {
  try { if (connected) await api.tickets.change(c) } catch (e) { return (e as Error).message }
  const now = new Date().toISOString(), was = state.lines[c.id]
  turn++ // a list that is on its way was read before this change
  set({ ...state, list: changed(state.list, c, now), lines: c.do === 'answer' && Array.isArray(was) && !was.some((l) => l.id === 'a' + c.key) ? { ...state.lines, [c.id]: [...was, { id: 'a' + c.key, at: now, ours: true, text: c.text.trim(), ...(files.length ? { files } : {}), mail: 'waiting' }] } : state.lines })
  void readTickets()
}
/** The list, read again whenever the server says that something changed. */
export function useTickets(open?: string) {
  const { status, db: data } = useData()
  useEffect(() => { if (status === 'ready') void readTickets() }, [status, data])
  useEffect(() => { if (status === 'ready' && open) void readTalk(open) }, [status, data, open])
  const now = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state), talk = open ? now.lines[open] : undefined
  // An answer on its way is asked about until it left, or did not.
  useEffect(() => { if (!connected || !open || !Array.isArray(talk) || !talk.some((l) => l.mail === 'waiting')) return; const t = setTimeout(() => { void readTalk(open); void readTickets() }, 8000); return () => clearTimeout(t) }, [open, talk])
  return now
}
/** Unfinished answers, one for each ticket. They wait while another one is read. */
export const drafts = new Map<string, { key: string; text: string; box: Box }>()
