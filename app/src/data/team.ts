/** The team and the person's own account: loads them, changes them, and in the demo keeps a made-up team in memory. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, connected } from './api'
import { away, signOut } from './db'
import { addressError, clean } from './email'
import { DEMO_ME, rights, type Ability, type Account, type Role, type Team } from './roles'

const ago = (days: number, hours = 0) => new Date(Date.now() - days * 864e5 - hours * 36e5).toISOString()
/** MOCK. Made-up people. Nothing here is sent or kept. */
const mock: { team: Team; account: Account } = {
  team: {
    notices: DEMO_ME.email,
    members: [{ ...DEMO_ME, second: true, since: ago(210), seen: ago(0) }, { id: 'u2', name: 'אסתר רוזן', email: 'esther@example.com', role: 'manager', second: true, since: ago(160), seen: ago(0, 3) }, { id: 'u3', name: 'נעמי ברקוביץ', email: 'naomi@example.com', role: 'staff', can: ['people', 'groups', 'files', 'write', 'import'], second: true, since: ago(75), seen: ago(1) }, { id: 'u4', name: 'משה לנדאו', email: 'moshe@example.com', role: 'viewer', second: false, since: ago(20), seen: ago(9) }],
    invitations: [{ id: 'i1', email: 'office@example.com', role: 'staff', at: ago(2), until: ago(-12) }],
  },
  account: { ...DEMO_ME, google: true, app: true, passkeys: [{ id: 'k1', name: 'Chrome · Windows', at: ago(90) }], recovery: 8, required: true, businesses: [{ id: 't1', name: 'סטודיו אגוז' }], invited: [], sessions: [{ id: 's1', agent: 'Chrome · Windows', at: ago(2), seen: ago(0), here: true }, { id: 's2', agent: 'Chrome · Android', at: ago(5), seen: ago(1), here: false }] },
}
export type TeamChange = { do: 'invite'; emails: string[]; role: Role; can?: Ability[] | null } | { do: 'cancel' | 'resend'; id: string } | { do: 'role'; user: string; role: Role; can?: Ability[] | null } | { do: 'remove' | 'reset' | 'notices'; user: string }
/** The demo's team after a change. Pure, and tested. */
export function change(t: Team, c: TeamChange, now = new Date()): Team {
  switch (c.do) {
    case 'invite': { const until = new Date(now.getTime() + 14 * 864e5).toISOString(); return { ...t, invitations: [...c.emails.map((email, i) => ({ id: 'i' + now.getTime() + i, email, ...rights(c.role, c.can), at: now.toISOString(), until })), ...t.invitations.filter((i) => !c.emails.includes(i.email))] } }
    case 'cancel': return { ...t, invitations: t.invitations.filter((i) => i.id !== c.id) }
    case 'resend': return t
    case 'role': return { ...t, members: t.members.map((m) => (m.id === c.user ? { ...m, ...rights(c.role, c.can) } : m)) }
    case 'remove': return { ...t, members: t.members.filter((m) => m.id !== c.user) }
    case 'reset': return { ...t, members: t.members.map((m) => (m.id === c.user ? { ...m, second: false } : m)) }
    case 'notices': return { ...t, notices: t.members.find((m) => m.id === c.user)?.email ?? t.notices }
  }
}
/** Many addresses at once, however they were pasted. */
export function readEmails(raw: string, team: Team): { emails: string[]; error?: string } {
  const emails = [...new Set(raw.split(/[\s,;]+/).map(clean).filter(Boolean))], bad = emails.map((e) => [e, addressError(e)] as const).find(([, why]) => why)
  if (!emails.length) return { emails, error: 'חסרה כתובת מייל' }
  if (bad) return { emails, error: emails.length > 1 ? `${bad[0]}: ${bad[1]}` : bad[1] }
  if (emails.length > 20) return { emails, error: 'אפשר להזמין עד 20 בבת אחת' }
  const here = emails.find((e) => team.members.some((m) => m.email === e))
  return here ? { emails, error: `${here} כבר בצוות` } : { emails }
}

const heard = new Set<() => void>()
/** Runs a change. Returns the reason when it was refused. */
export async function teamDo(c: TeamChange): Promise<string | undefined> {
  try { if (connected) await api.team.change(c); else mock.team = change(mock.team, c) } catch (e) { return (e as Error).message }
  heard.forEach((f) => f())
}
/** Reads something, and reads it again after every change. */
function useLoaded<T>(read: () => Promise<T>) {
  const [s, set] = useState<{ status: 'loading' | 'ready' | 'error'; value?: T }>({ status: 'loading' })
  const turn = useRef(0)
  const again = useCallback(() => { const mine = ++turn.current, last = () => mine === turn.current; read().then((value) => { if (last()) set({ status: 'ready', value }) }, (e: unknown) => { if (away(e)) signOut(); else if (last()) set((o) => (o.value ? o : { status: 'error' })) }) }, [read])
  useEffect(() => { again(); heard.add(again); window.addEventListener('focus', again); return () => { heard.delete(again); window.removeEventListener('focus', again) } }, [again])
  return { ...s, again }
}
const readTeam = () => (connected ? api.team.read() : Promise.resolve(mock.team)), readAccount = () => (connected ? api.account() : Promise.resolve(mock.account))
export const useTeam = () => useLoaded(readTeam)
export const useAccount = () => useLoaded(readAccount)
