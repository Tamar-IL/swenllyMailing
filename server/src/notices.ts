/** The bell of one person in one business. It adds nothing to the log: it reads what others did, and remembers up to when this person looked. */
import { actionsFor, firstSeen, isSort, MANY, NOTICE_DAYS, type Notices } from '../../app/src/data/notices.ts'
import type { Role } from '../../app/src/data/roles.ts'
import { entries } from './activity.ts'
import type { Q } from './db.ts'
import { Problem } from './studio.ts'

type Who = { tenant: string; id: string; role: Role }
export async function notices(q: Q, w: Who, now: Date): Promise<Notices> {
  const [m] = await q('select seen_at, off from notice_marks where user_id = $1', [w.id]), off = ((m?.off ?? []) as string[]).filter(isSort)
  const wanted = actionsFor(w.role, off), alike = Object.keys(MANY), from = new Date(now.getTime() - NOTICE_DAYS * 864e5)
  // What is alike comes as one row for each day, with its number. The rest comes one by one.
  const many = await q("select max(id)::text as id, count(*)::int as n from audit where action = any($1) and actor <> $2 and at > $3 group by action, (at at time zone 'Asia/Jerusalem')::date", [wanted.filter((a) => alike.includes(a)), w.id, from]), n = new Map(many.map((r) => [r.id as string, r.n as number]))
  const rows = await q('select id::text, at, actor, action, detail from audit where id = any($1::bigint[]) union all (select id::text, at, actor, action, detail from audit where action = any($2) and actor <> $3 and at > $4 order by audit.id desc limit 60)', [[...n.keys()], wanted.filter((a) => !alike.includes(a)), w.id, from])
  const items = (await entries(q, rows)).map((e) => ((n.get(e.id) ?? 1) > 1 ? { ...e, n: n.get(e.id) } : e)).sort((a, b) => b.at.localeCompare(a.at))
  return { items, seen: m ? (m.seen_at as Date).toISOString() : firstSeen(now), off }
}
/** `seen` only moves forward, and never past this moment. The database and the server may differ by a little, hence the minute. */
export async function markNotices(q: Q, w: Who, input: Record<string, unknown>, now: Date) {
  const put = (seen: Date, off: string[] | null) => q(`insert into notice_marks values ($1, $2, $3, coalesce($4::text[], '{}')) on conflict (tenant_id, user_id) do update set seen_at = greatest(notice_marks.seen_at, excluded.seen_at), off = coalesce($4::text[], notice_marks.off)`, [w.tenant, w.id, seen, off])
  if (input.do === 'seen') { const at = new Date(typeof input.at === 'string' ? input.at : ''); if (isNaN(at.getTime())) throw new Problem('מועד לא תקין', 400); await put(new Date(Math.min(at.getTime(), now.getTime() + 6e4)), null) }
  else if (input.do === 'off') { if (!Array.isArray(input.off) || !input.off.every(isSort)) throw new Problem('בחירה לא תקינה', 400); await put(new Date(firstSeen(now)), [...new Set(input.off)]) }
  else throw new Problem('פעולה לא מוכרת', 400)
}
