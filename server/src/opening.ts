/** Opening a business from the sign-in screen, and what whoever runs Laiby sees and decides about all of them. */
import { randomBytes } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { MAILBOXES } from '../../app/src/data/domain.ts'
import { addressError } from '../../app/src/data/email.ts'
import { businessError, cleanBusiness, cleanHandle, dayRoom, handleError, PAUSED, unhealthy, type Business, type BusinessChange, type Businesses, type NewBusiness, type Offer, type Pause } from '../../app/src/data/opening.ts'
import { isTier, PLANS } from '../../app/src/data/plans.ts'
import { audit, enter, fresh, type Visit, type Who } from './account.ts'
import { look } from './domains.ts'
import { only } from './corrections.ts'
import type { Database, Q } from './db.ts'
import type { Resolver } from './inbound.ts'
import { enqueue, toOwner } from './mail.ts'
import { createStudio } from './people.ts'
import { trialEnd } from './plans.ts'
import { sha } from './safe.ts'
import { Problem } from './studio.ts'

const HOUR = 36e5
/** Opened by itself and not yet trusted by whoever runs Laiby. Such a business has less of everything that all businesses share. */
const NEW = 'self and not trusted'
export const isYoung = async (q: Q, tenant: string) => (await q(`select 1 from tenants where id = $1 and ${NEW}`, [tenant])).length > 0
export const isPaused = async (q: Q, tenant: string) => (await q('select 1 from tenants where id = $1 and paused_at is not null', [tenant])).length > 0
/** What a new business may have: people, room for files and for pictures, people it lets in by hand in a day, invitations in a day. */
export const YOUNG = { people: 5000, room: 40 * 2 ** 20, admits: 10, invites: 10 }
export const YOUNG_FULL = 'עסק חדש מוגבל בהתחלה. כדי להגדיל אפשר לכתוב לתמיכה'
/** All new businesses in a day, together. More than this is not people. */
const DAY_MAX = 100, FROM_ONE_PLACE = 10, FROM_ONE_DOMAIN = 3
export const signupOpen = async (q: Q) => (await q("select 1 from switches where name = 'signup' and is_on")).length > 0
/** Whether this address may open a business now. Whoever runs Laiby always may. */
export const mayOpen = async (q: Q, email: string, founder?: string) => (!!founder && email === founder) || (!addressError(email) && (await signupOpen(q)))
/** Someone who proved their address and belongs nowhere. An invitation from a business we know settles it. One from a business that opened itself is only an offer:
    otherwise anyone could invite a whole market and catch each person as they come to open their own. */
export async function isNew(q: Q, email: string, founder: string | undefined, now: Date) {
  return !(await q('select 1 from users u join members m on m.user_id = u.id where u.email = $1 union all select 1 from invitations i join tenants t on t.id = i.tenant_id where i.email = $1 and i.expires_at > $2 and not (t.self and not t.trusted) limit 1', [email, now])).length && (await mayOpen(q, email, founder))
}
/** Where someone comes from. A home on the new internet has endless addresses, so it counts as one. */
export function place(ip: string): string {
  if (!isIPv6(ip)) return ip
  const v4 = /^::ffff:([\d.]+)$/i.exec(ip); if (v4) return v4[1]
  const [a, b] = ip.split('%')[0].split('::'), left = a.split(':').filter(Boolean), right = b === undefined ? [] : b.split(':').filter(Boolean)
  return [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right].slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::'
}
/** Whether the domain of an address takes mail at all. When nobody can tell, it does. */
export async function takesMail(resolver: Resolver | undefined, email: string): Promise<boolean> {
  const host = email.split('@')[1]; if (!host || addressError(email)) return false
  if (MAILBOXES.includes(host)) return true
  let t: NodeJS.Timeout | undefined
  try { return await Promise.race([look(resolver, host, 'MX').then((mx) => mx.some((m) => m.exchange)), new Promise<boolean>((ok) => { t = setTimeout(ok, 3000, true) })]) } catch { return true } finally { clearTimeout(t) }
}
/** Remembers for an hour, in this browser alone, that the address was proven. Nothing else exists until the business does. */
export async function give(q: Q, p: { email: string; name?: string; google?: string }, now: Date): Promise<string> {
  const t = randomBytes(32).toString('base64url'); await q('delete from openings where expires_at < $1', [now])
  await q('insert into openings (hash, email, name, google_sub, expires_at) values ($1, $2, $3, $4, $5)', [sha(t), p.email, p.name ?? '', p.google ?? null, new Date(now.getTime() + HOUR)]); return t
}
const held = async (q: Q, token: string | undefined, now: Date) => (token ? (await q('select * from openings where hash = $1 and expires_at > $2', [sha(token), now]))[0] : undefined) as { hash: string; email: string; name: string; google_sub: string | null } | undefined
export const openingOf = (db: Database, token: string | undefined, now: Date) => db.system(async (q) => { const p = await held(q, token, now); return p && { email: p.email, invites: (await q('select t.id, t.name from invitations i join tenants t on t.id = i.tenant_id where i.email = $1 and i.expires_at > $2 order by i.created_at limit 5', [p.email, now])) as { id: string; name: string }[] } })
export const forget = (db: Database, token: string | undefined) => db.system((q) => q('delete from openings where hash = $1', [sha(token ?? '')]))
const used = async (q: Q, handle: string) => (await q('select 1 from tenants where handle = $1 union all select 1 from addresses where local_part = $1', [handle])).length > 0
const LATE = 'עבר יותר מדי זמן. צריך להיכנס שוב', TAKEN = 'הכתובת הזאת כבר תפוסה'

/** Whether an address is free. With `near` it looks for the closest free one. */
export async function offer(db: Database, token: string | undefined, raw: string, near: boolean, now: Date): Promise<Offer> {
  return db.system(async (q) => {
    if (!(await held(q, token, now))) throw new Problem(LATE, 401)
    const handle = cleanHandle(raw).slice(0, 40), error = handleError(handle); if (error) return { handle, free: false, error }
    if (!(await used(q, handle))) return { handle, free: true }
    if (near) for (let i = 2; i < 30; i++) { const h = `${handle.slice(0, 26)}-${i}`; if (!handleError(h) && !(await used(q, h))) return { handle: h, free: true } }
    return { handle, free: false, error: TAKEN }
  })
}
/** Opens the business and signs its owner in. Returns the session. */
export async function open(db: Database, site: { domain: string }, token: string | undefined, c: Partial<NewBusiness>, visit: Visit, founder: string | undefined, ip: string, now: Date): Promise<string> {
  const name = cleanBusiness(String(c.name ?? '').slice(0, 300)), handle = cleanHandle(String(c.handle ?? '').slice(0, 60)), bad = businessError(name) ?? handleError(handle)
  if (bad) throw new Problem(bad)
  if (c.agreed !== true) throw new Problem('כדי לפתוח עסק צריך להתחייב לשלוח רק למי שביקש')
  return db.system(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('openings'))") // two people must not take one address, nor one person open twice
    const p = await held(q, token, now); if (!p) throw new Problem(LATE, 401)
    const own = p.email === founder
    if (await isNew(q, p.email, founder, now)) {
      const house = p.email.split('@')[1], [n] = await q("select count(*)::int as n, count(*) filter (where opened_from = $2)::int as here, count(*) filter (where split_part(owner_email, '@', 2) = $3)::int as house from tenants where self and created_at > $1", [new Date(now.getTime() - 24 * HOUR), sha(ip), house])
      if (!own && (n.n >= DAY_MAX || n.here >= FROM_ONE_PLACE || (!MAILBOXES.includes(house) && n.house >= FROM_ONE_DOMAIN))) throw new Problem('נפתחו היום הרבה עסקים. אפשר לנסות שוב מחר', 429)
      if (await used(q, handle)) throw new Problem(TAKEN)
      const tenant = await createStudio(q, { name, handle, owner: p.email })
      await q('update tenants set self = $2, created_at = $3, opened_from = $4, plan = $5, trial_until = $6 where id = $1', [tenant, !own, now, sha(ip), own ? null : 'free', own ? null : trialEnd(now)])
      if (p.google_sub) await q('update users set google_sub = $2 where email = $1 and google_sub is null and not exists (select 1 from users where google_sub = $2)', [p.email, p.google_sub])
      const [u] = await q('select id from users where email = $1', [p.email])
      await audit(q, tenant, u.id, 'opened', { name, agreed: true }, now)
      // An invitation that waits is not accepted here. It stays on the account screen.
    } else if (!(await q('select 1 from users u join members m on m.user_id = u.id where u.email = $1 union all select 1 from invitations where email = $1 and expires_at > $2 limit 1', [p.email, now])).length) throw new Problem('ההרשמה סגורה כרגע', 403)
    await q('delete from openings where email = $1', [p.email])
    return enter(q, site, p.email, visit, now, p.name)
  })
}

/** Accepts one of the invitations instead of opening a business. */
export async function accept(db: Database, site: { domain: string }, token: string | undefined, tenant: string, visit: Visit, now: Date): Promise<string> {
  return db.system(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('openings'))")
    const p = await held(q, token, now); if (!p) throw new Problem(LATE, 401)
    if (!(await q('select 1 from invitations where email = $1 and tenant_id = $2 and expires_at > $3', [p.email, tenant, now])).length) throw new Problem('ההזמנה כבר לא מחכה', 404)
    await q('delete from openings where email = $1', [p.email])
    return enter(q, site, p.email, visit, now, p.name, tenant)
  })
}

/* What a business may send */
/** How much is left for today. Undefined: no limit. */
export async function room(q: Q, tenant: string, now: Date): Promise<{ day: number; left: number } | undefined> {
  const [t] = await q('select self and not trusted as new from tenants where id = $1', [tenant]); if (!t?.new) return
  const day = new Date(now.getTime() - 24 * HOUR)
  const [s] = await q('select count(*)::int as n from deliveries where tenant_id = $1 and sent_at > $2', [tenant, day])
  const [b] = await q("select coalesce(max(n), 0)::int as n from (select count(*) as n from deliveries where tenant_id = $1 and sent_at > $2 and sent_at <= $3 group by floor(extract(epoch from ($3::timestamptz - sent_at)) / 86400)) x", [tenant, new Date(now.getTime() - 30 * 24 * HOUR), day])
  const most = dayRoom(b.n); return { day: most, left: Math.max(0, most - s.n) }
}
const week = `select count(*) filter (where d.status in ('sent', 'delivered', 'bounced'))::int as sent, count(*) filter (where d.status = 'bounced')::int as bounced, count(d.spam_at)::int as complaints from deliveries d where d.tenant_id = t.id and d.sent_at > greatest($1::timestamptz, t.cleared_at)`
/** Stops a business whose mail comes back or is marked as spam, before it stops everyone. Returns true when it was stopped now. */
export async function watch(db: Database, domain: string, tenant: string, now: Date): Promise<boolean> {
  return db.system(async (q) => {
    const [t] = await q(`select t.id, t.name, t.handle, t.owner_email, x.* from tenants t, lateral (${week}) x where t.id = $2 and t.paused_at is null for update of t`, [new Date(now.getTime() - 7 * 24 * HOUR), tenant])
    const why = t && unhealthy(t.sent, t.bounced, t.complaints); if (!why) return false
    await stop(q, domain, t as any, why, now)
    // It waits among the tickets, and an answer from there reaches the business.
    const id = 't' + randomBytes(12).toString('hex')
    await q('insert into tickets (id, tenant_id, email, name, subject, at, updated_at) values ($1, $2, $3, $4, $5, $6, $6)', [id, tenant, t.owner_email, t.name, `השליחה של ״${t.name}״ נעצרה`, now])
    await q('insert into ticket_lines (id, ticket_id, at, ours, body) values ($1, $1, $2, false, $3)', [id, now, `הודעה אוטומטית: ${PAUSED[why]}.\nבשבוע האחרון נשלחו ${t.sent}, חזרו ${t.bounced}, וסומנו כזבל ${t.complaints}.\nאפשר לחדש את השליחה במסך ״עסקים״, אחרי שמבררים מאיפה הרשימה.`])
    return true
  })
}
async function stop(q: Q, domain: string, t: { id: string; name: string; handle: string; owner_email: string }, why: Pause, now: Date) {
  await q('update tenants set paused_at = $2, paused_why = $3 where id = $1', [t.id, now, why]); await audit(q, t.id, 'system', 'stopped', { reason: PAUSED[why] }, now)
  await enqueue(q, t.id, 'notice', toOwner({ name: 'Laiby', email: `laiby@${domain}` }, t.owner_email, 'שליחת הדיוורים נעצרה', `שליחת הדיוורים של ״${t.name}״ נעצרה: ${PAUSED[why]}.\n\nמיילי ההצטרפות ממשיכים לצאת כרגיל. כדי לחדש את השליחה אפשר להשיב למייל הזה, ולספר איך נבנתה הרשימה.`, { name: 'Laiby', email: `support@${domain}` }), now)
}

/* For whoever runs Laiby */
export async function businesses(db: Database, w: Who, founder: string | undefined, now: Date): Promise<Businesses> {
  only(w, founder)
  return db.system(async (q) => {
    const rows = await q(`select t.*, (select count(*)::int from subscribers s where s.tenant_id = t.id and s.status = 'active') as people, x.* from tenants t, lateral (${week}) x order by (t.paused_at is not null) desc, t.created_at desc limit 2000`, [new Date(now.getTime() - 7 * 24 * HOUR)])
    return { open: await signupOpen(q), list: rows.map((t): Business => ({ id: t.id, name: t.name, handle: t.handle, owner: t.owner_email, at: t.created_at.toISOString(), self: t.self, trusted: t.trusted, ...(t.plan ? { plan: t.plan, tier: t.tier, ...(t.trial_until > now ? { trial: t.trial_until.toISOString() } : {}) } : {}), people: t.people, sent: t.sent, bounced: t.bounced, complaints: t.complaints, ...(t.paused_at ? { paused: t.paused_why } : {}), ...(t.owner_email === founder ? { mine: true as const } : {}) })) }
  })
}
/** Returns the business that changed. */
export async function changeBusiness(db: Database, w: Who, founder: string | undefined, domain: string, c: BusinessChange, now: Date): Promise<string | undefined> {
  only(w, founder); fresh(w, now)
  return db.system(async (q) => {
    if (c?.do === 'signup') { await q("insert into switches (name, is_on) values ('signup', $1) on conflict (name) do update set is_on = excluded.is_on", [c.on === true]); return }
    const [t] = await q('select id, name, handle, owner_email, paused_at from tenants where id = $1 for update', [String((c as { id?: unknown })?.id ?? '')]); if (!t) throw new Problem('העסק לא נמצא', 404)
    if (c.do === 'pause') { if (!t.paused_at) await stop(q, domain, t as any, 'founder', now) }
    else if (c.do === 'resume') { if (t.paused_at) { await q('update tenants set paused_at = null, paused_why = null, cleared_at = $2 where id = $1', [t.id, now]); await audit(q, t.id, 'operator', 'resumed', {}, now) } }
    else if (c.do === 'plan') {
      // Until paying is connected, whoever runs Laiby sets it after the money came in.
      const plan = c.plan ?? null; if (plan !== null && !(Object.hasOwn(PLANS, String(plan)) && (plan === 'free' || isTier(c.tier)))) throw new Problem('המסלול לא תקין', 400)
      await q('update tenants set plan = $2, tier = $3, trial_until = null where id = $1', [t.id, plan, plan && plan !== 'free' ? c.tier : 0]); await audit(q, t.id, 'operator', 'package', { plan, tier: c.tier }, now)
    } else if (c.do === 'trust') await q('update tenants set trusted = $2 where id = $1', [t.id, c.on === true])
    else if (c.do === 'remove') {
      // Only one that never had anything in it: somebody took a name and left.
      if (!(await q("select 1 from tenants t where id = $1 and self and owner_email <> $2 and not exists (select 1 from subscribers s where s.tenant_id = t.id) and not exists (select 1 from campaigns c where c.tenant_id = t.id)", [t.id, founder ?? ''])).length) throw new Problem('אפשר למחוק רק עסק שנפתח לבד ואין בו כלום')
      await q('delete from tenants where id = $1', [t.id]); return
    } else throw new Problem('פעולה לא מוכרת', 400)
    return t.id as string
  })
}
