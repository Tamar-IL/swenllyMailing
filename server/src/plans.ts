/** The package of a business, and what is left of it. The rules themselves are shared with the screens: app/src/data/plans.ts */
import { limitsOf, overLimit, TRIAL, type Allowance, type PlanId } from '../../app/src/data/plans.ts'
import type { Q } from './db.ts'
import { Problem } from './studio.ts'

/** Every month by the calendar in Israel. */
const MONTH = "date_trunc('month', $2::timestamptz at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem'"
export async function allowance(q: Q, tenant: string, now: Date): Promise<Allowance | undefined> {
  const [t] = await q(`select plan, tier, trial_until, (date_trunc('month', $2::timestamptz at time zone 'Asia/Jerusalem') + interval '1 month') at time zone 'Asia/Jerusalem' as renews from tenants where id = $1`, [tenant, now])
  if (!t?.plan) return
  const [p] = await q("select count(*)::int as n from subscribers where tenant_id = $1 and status = 'active'", [tenant])
  const [m] = await q(`select count(*)::int as n from deliveries where tenant_id = $1 and (sent_at >= ${MONTH} or status in ('queued', 'sending'))`, [tenant, now])
  return { ...limitsOf({ plan: t.plan as PlanId, tier: t.tier, trialUntil: t.trial_until ?? undefined }, now), people: p.n, mails: m.n, renews: t.renews.toISOString() }
}
/** Before a send is closed, or given a time: then by the package as it will be on that day. One at a time in a business, so two together cannot both take what is left. */
export async function needRoom(q: Q, tenant: string, now: Date, audience: number): Promise<void> {
  await q('select pg_advisory_xact_lock(hashtext($1))', ['plan ' + tenant])
  const bad = overLimit(await allowance(q, tenant, now), audience); if (bad) throw new Problem(bad, 402)
}
/** Before people are added by hand or from a list. Whoever joins by mail is always let in: they asked. */
export async function needPlaces(q: Q, tenant: string, now: Date, more: number): Promise<void> {
  await q('select pg_advisory_xact_lock(hashtext($1))', ['plan ' + tenant])
  const a = await allowance(q, tenant, now)
  if (a && more > 0 && a.people + more > a.mostPeople) throw new Problem(`המסלול כולל עד ${a.mostPeople.toLocaleString('en-US')} מנויים, וברשימה כבר ${a.people.toLocaleString('en-US')}. כדי להוסיף צריך מסלול גדול יותר`, 402)
}
export async function needSeats(q: Q, tenant: string, now: Date, more: number): Promise<void> {
  const a = await allowance(q, tenant, now); if (a?.mostSeats === undefined) return
  const [n] = await q('select (select count(*) from members where tenant_id = $1)::int + (select count(*) from invitations where tenant_id = $1 and expires_at > $2)::int as n', [tenant, now])
  if (n.n + more > a.mostSeats) throw new Problem(`המסלול כולל עד ${a.mostSeats} אנשים בצוות. כדי להזמין עוד צריך מסלול גדול יותר`, 402)
}
export const trialEnd = (now: Date) => new Date(now.getTime() + TRIAL.days * 864e5)
