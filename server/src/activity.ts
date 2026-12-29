/** Reads the activity log of one business: a page at a time, only what this person may know, with today's names beside the ids. */
import { actionsOf, KINDS, known, kindOf, mayRead, nameOf, type Entry, type Facts, type Kind, type Log } from '../../app/src/data/activity.ts'
import { REFUSED, type Role } from '../../app/src/data/roles.ts'
import type { Q, Row } from './db.ts'
import { Problem } from './studio.ts'

const PAGE = 60
const str = (v: unknown, max = 300) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const role = (v: any) => { const r = str(v?.role); return r ? { role: r } : undefined }
/** Only these leave the server. A detail that a future action stores is not shown until it is listed here. */
function facts(d: Row): Facts {
  const set = d.set && typeof d.set === 'object' ? Object.keys(d.set) : undefined, reason = str(d.reason)
  const all: Facts = { name: str(d.name), title: str(d.title), email: str(d.email), sender: str(d.sender), note: str(d.note), was: typeof d.was === 'string' ? d.was : undefined, now: typeof d.now === 'string' ? d.now : undefined, count: typeof d.count === 'number' ? d.count : undefined, source: str(d.source), role: str(d.role), agent: str(d.agent), how: str(d.how), domain: str(d.domain), fields: set, from: role(d.from), to: role(d.to), reason: reason && /[א-ת]/.test(reason) ? reason : undefined, erased: d.erased === true ? true : undefined, barred: typeof d.barred === 'number' && d.barred ? d.barred : undefined }
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined))
}

export type Ask = { kind?: string; by?: string; before?: string }
export async function activity(q: Q, who: Role, ask: Ask): Promise<Log> {
  const kind = ask.kind && Object.hasOwn(KINDS, ask.kind) && ask.kind !== 'all' ? (ask.kind as Kind) : undefined
  if (!mayRead(who, kind)) throw new Problem(REFUSED, 403)
  const names = known.map((a) => a.replace(/^(group|archive)\.(on|off)$/, '$1'))
  // Someone who is not a full manager sees only what is known to be harmless; an action nobody listed yet stays hidden from them.
  const only = kind ? actionsOf(kind) : who === 'admin' ? null : names.filter((_, i) => kindOf(known[i]) !== 'team'), rest = kind === 'other' && who === 'admin'
  const rows = await q('select id::text, at, actor, action, detail from audit where ($1::text[] is null or action = any($1) or ($2 and action <> all($3))) and ($4::text is null or actor = $4) and ($5::bigint is null or id < $5) order by audit.id desc limit $6',
    [only, rest, names, ask.by?.slice(0, 80) || null, /^\d{1,18}$/.test(ask.before ?? '') ? ask.before : null, PAGE + 1])
  return { items: await entries(q, rows.slice(0, PAGE)), more: rows.length > PAGE }
}
/** Rows of the log as a screen may see them, with today's names. */
export async function entries(q: Q, page: Row[]): Promise<Entry[]> {
  const pick = (f: (d: Row, a: string) => unknown) => [...new Set(page.map((r) => str(f(r.detail, r.action))).filter(Boolean))]
  const person = (d: Row, a: string) => (['add', 'rename', 'address', 'setField', 'face'].includes(a) ? d.id : d.subscriber ?? (Array.isArray(d.ids) && d.count === 1 ? d.ids[0] : undefined))
  const group = (d: Row, a: string) => (/Group$/.test(a) ? d.id : d.group ?? d.audience), file = (d: Row, a: string) => (/File$/.test(a) ? d.id : a.startsWith('file.') ? d.file : undefined), mail = (d: Row, a: string) => (kindOf(nameOf(a)) === 'mail' ? d.id : undefined)
  const [people, groups, files, mails] = await Promise.all([ // one connection, so they run one after another all the same
    q('select id, name, email from subscribers where id = any($1)', [pick(person)]), q('select id, name, deleted_at is null as live from groups where id = any($1)', [pick(group)]),
    q('select id, title as name, deleted_at is null as live from files where id = any($1)', [pick(file)]), q("select id, title as name, kind is null and deleted_at is null as live from campaigns where id = any($1)", [pick(mail)])])
  const find = (list: Row[], id: unknown) => list.find((x) => x.id === id)
  return page.map((r): Entry => {
    const d = r.detail as Row, p = find(people, person(d, r.action)), g = find(groups, group(d, r.action)), f = find(files, file(d, r.action)), c = find(mails, mail(d, r.action)), about = facts(d)
    const [on, to] = p ? [p.name || p.email, 'subscribers/' + p.id] : f ? [f.name, f.live && 'files/' + f.id] : c ? [c.name, c.live && 'campaigns/' + c.id] : g && /Group$/.test(r.action) ? [g.name, g.live && 'groups/' + g.id] : []
    const where = d.group === 'all' || (r.action === 'join' && d.group === 'all') ? 'הרשימה הכללית' : g && !/Group$/.test(r.action) ? g.name : undefined
    return { id: r.id, at: r.at.toISOString(), by: r.actor, do: nameOf(r.action, d.on), facts: { ...about, ...(where ? { group: where } : {}) }, ...(on ? { on } : {}), ...(to ? { to } : {}) }
  })
}

/** Whose id is this. Managers get the whole team, and an address where there is no name; everyone else only the names that stand on records they see. */
export async function namesOf(q: Q, tenant: string, ids: Iterable<string>, manages: boolean): Promise<Record<string, string>> {
  const rows = await q('select id, name, email from users where id = any($1) or ($3 and id in (select user_id from members where tenant_id = $2))', [[...new Set(ids)], tenant, manages])
  return Object.fromEntries(rows.filter((u) => u.name || manages).map((u) => [u.id, u.name || u.email]))
}
