/** People: how they come in, their second step, and where they are signed in. A person belongs to one business or more. */
import { randomBytes } from 'node:crypto'
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'
import { browserName, needsSecond, rights, type Account, type Role, type Rights } from '../../app/src/data/roles.ts'
import type { Database, Q, Row } from './db.ts'
import type { GooglePerson } from './google.ts'
import { enqueue, toOwner } from './mail.ts'
import { sha } from './safe.ts'
import { base32, lock, plainCode, recoveryCodes, stepOf, unlock } from './second.ts'
import { Problem } from './studio.ts'

const MIN = 6e4, HOUR = 36e5
/** A session ends after a week, or after twelve hours without use. What is sensitive asks for the second step again after half an hour. */
export const LIFE = 7 * 24 * HOUR, IDLE = 12 * HOUR, FRESH = 30 * MIN
/** Five wrong codes close the second step, each time for longer. A right one, or a passkey, starts over. */
const TRIES = 5, LOCKS = [15 * MIN, HOUR, 24 * HOUR], KEYS = 10
const tooMany = (left: number) => new Problem(`יותר מדי ניסיונות. אפשר לנסות שוב ${left <= 15 * MIN ? 'בעוד רבע שעה' : left <= HOUR ? 'בעוד שעה' : 'מחר'}`, 429)
export type Site = { db: Database; domain: string; /** The public address. Passkeys belong to its host. */ base: string; secret: string }
export type Stage = 'ready' | 'second' | 'setup'
export type Who = Rights & { hash: string; session: string; id: string; email: string; name: string; tenant: string; stage: Stage; /** When this session began. */ since: Date; /** Has a second step. */ has: boolean; secondAt?: Date }

const HAS = '(u.totp_on is not null or exists (select 1 from passkeys k where k.user_id = u.id))'
/** Who sends this request. Role and rights are read every time, so a change holds at once. */
export async function whoIs(db: Database, token: string | undefined, now: Date): Promise<Who | undefined> {
  if (!token) return
  const [s] = await db.system((q) => q(`select s.hash, s.id as session, s.tenant_id, s.second_at, s.seen_at, s.created_at, u.id, u.email, u.name, m.role, m.can, ${HAS} as has from sessions s join users u on u.id = s.user_id join members m on m.tenant_id = s.tenant_id and m.user_id = s.user_id where s.hash = $1 and s.expires_at > $2 and s.seen_at > $3`, [sha(token), now, new Date(now.getTime() - IDLE)]))
  if (!s) return
  if (now.getTime() - s.seen_at.getTime() > 5 * MIN) await db.system((q) => q('update sessions set seen_at = $2 where hash = $1 and seen_at < $2', [s.hash, now]))
  const r = rights(s.role as Role, s.can)
  return { ...r, hash: s.hash, session: s.session, id: s.id, email: s.email, name: s.name, tenant: s.tenant_id, since: s.created_at, has: s.has, secondAt: s.second_at ?? undefined, stage: s.has ? (s.second_at ? 'ready' : 'second') : needsSecond(r) ? 'setup' : 'ready' }
}
/** Which of these sessions still live. Looking does not keep them alive. */
export const living = async (db: Database, hashes: string[], now: Date) => (await db.system((q) => q('select hash from sessions where hash = any($1) and expires_at > $2 and seen_at > $3', [hashes, now, new Date(now.getTime() - IDLE)]))).map((s) => s.hash as string)
/** Refuses until the second step was done lately. The screen then asks for it and tries again. */
export function fresh(w: Who, now: Date) { if (w.has && !(w.secondAt && now.getTime() - w.secondAt.getTime() < FRESH)) throw new Problem('צריך לאמת שוב מי מבקש', 403, 'again') }
export const audit = (q: Q, tenant: string, actor: string, action: string, detail: object, now: Date) => q('insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $3, $4, $5)', [tenant, now, actor, action, JSON.stringify(detail)])
const notice = (q: Q, domain: string, to: string, subject: string, text: string, now: Date) => enqueue(q, null, 'notice', toOwner({ name: 'Laiby', email: `laiby@${domain}` }, to, subject, text), now)

/* Coming in */
/** Whether a code may be sent: to someone who belongs somewhere, or was invited. */
export const known = async (q: Q, email: string, now: Date) => !!(await q('select 1 from users u join members m on m.user_id = u.id where u.email = $1 union all select 1 from invitations where email = $1 and expires_at > $2 limit 1', [email, now])).length
export type Visit = { agent: string; /** A lasting mark of this browser. */ browser: string; how: 'code' | 'google' }
const waiting = (q: Q, email: string, now: Date) => q('select tenant_id, role, can, created_by from invitations where email = $1 and expires_at > $2 for update', [email, now])
async function join(q: Q, user: string, email: string, invited: Row[], now: Date) {
  for (const i of invited) {
    await q('insert into members (tenant_id, user_id, role, can, created_at, created_by, updated_at, updated_by) values ($1, $2, $3, $4, $5, $6, $5, $6) on conflict do nothing', [i.tenant_id, user, i.role, i.can, now, i.created_by])
    await audit(q, i.tenant_id, user, 'member.joined', { user, email, role: i.role }, now)
  }
  await q('delete from invitations where email = $1 and tenant_id = any($2)', [email, invited.map((i) => i.tenant_id)])
}
/** Opens a session for whoever proved this address. Holding the mailbox is the proof. The first invitation is accepted by signing in;
    someone who already belongs somewhere is asked first, because a second business changes what they must do and who can help them. */
export async function enter(q: Q, site: Pick<Site, 'domain'>, email: string, visit: Visit, now: Date, name = '', /** Of several invitations, the one that was chosen. */ only?: string): Promise<string> {
  let [u] = await q('select id, name, last_tenant from users where email = $1 for update', [email])
  const invited = (await waiting(q, email, now)).filter((i) => !only || i.tenant_id === only)
  if (!u && invited.length) [u] = await q('insert into users (email, name, created_at, updated_at) values ($1, $2, $3, $3) returning id, name, last_tenant', [email, name, now])
  if (!u) throw new Problem('אין חשבון לכתובת הזאת. אפשר לבקש הזמנה ממי שמנהלים את הצוות', 401)
  if (!u.name && name) await q('update users set name = $2, updated_at = $3 where id = $1', [u.id, name, now])
  if (invited.length && !(await q('select 1 from members where user_id = $1 limit 1', [u.id])).length) await join(q, u.id, email, invited, now)
  const places = await q('select tenant_id from members where user_id = $1 order by created_at, tenant_id', [u.id]), tenant = places.find((p) => p.tenant_id === u.last_tenant)?.tenant_id ?? places[0]?.tenant_id
  if (!tenant) throw new Problem('אין חשבון לכתובת הזאת. אפשר לבקש הזמנה ממי שמנהלים את הצוות', 401)
  const t = randomBytes(32).toString('base64url'), agent = visit.agent.replace(/[^\x20-\x7e]/g, '').slice(0, 300)
  await q('insert into sessions (hash, tenant_id, user_id, created_at, seen_at, expires_at, agent) values ($1, $2, $3, $4, $4, $5, $6)', [sha(t), tenant, u.id, now, new Date(now.getTime() + LIFE), agent])
  await audit(q, tenant, u.id, 'login', { how: visit.how, agent: browserName(agent) }, now)
  const [before] = await q('select count(*)::int as n, count(*) filter (where hash = $2)::int as here from browsers where user_id = $1', [u.id, sha(visit.browser)])
  if (visit.browser) await q('insert into browsers values ($1, $2, $3) on conflict (user_id, hash) do update set at = excluded.at', [u.id, sha(visit.browser), now])
  if (before.n && (!visit.browser || !before.here)) await notice(q, site.domain, email, 'כניסה ל־Laiby מדפדפן חדש', `הייתה כניסה לחשבון שלך מדפדפן שעוד לא הכרנו: ${browserName(agent)}.\n\nאם זה היה אצלך, אין מה לעשות. אם לא, אפשר להיכנס, לפתוח את ״החשבון שלי״ וללחוץ על ״ניתוק כל האחרים״.`, now)
  return t
}
/** Google knows this person: by their number when it was linked, or by an address that Google itself runs. */
export async function enterWithGoogle(q: Q, site: Pick<Site, 'domain'>, p: GooglePerson, visit: Visit, now: Date): Promise<string> {
  const [linked] = await q('select email from users where google_sub = $1', [p.sub])
  if (linked) return enter(q, site, linked.email, visit, now, p.name)
  if (!p.sure) throw new Problem('בכניסה הראשונה צריך קוד במייל. אחר כך אפשר לחבר את Google במסך ״החשבון שלי״', 401)
  const before = (await q('select 1 from users where email = $1', [p.email])).length, t = await enter(q, site, p.email, visit, now, p.name)
  // An account that is linked to another Google number keeps it. This one still proved the address.
  const added1 = await q('update users set google_sub = $2, updated_at = $3 where email = $1 and google_sub is null returning 1', [p.email, p.sub, now])
  if (before && added1.length) await notice(q, site.domain, p.email, ...LINKED, now)
  return t
}

/* The second step. The count of wrong tries must outlive a refusal, so refusals are returned and thrown after the transaction. */
/** A new token after every rise in rights, so one that leaked before is worth nothing. */
async function rise(q: Q, w: Who, now: Date) {
  const t = randomBytes(32).toString('base64url')
  await q('update sessions set hash = $2, second_at = $3, challenge = null where hash = $1', [w.hash, sha(t), now])
  return t
}
export async function secondCode(site: Site, w: Who, raw: unknown, now: Date): Promise<string> {
  const code = plainCode(raw), out = await site.db.system(async (q) => {
    const [u] = await q('select totp, totp_on, totp_step, second_fails, second_locked, second_locks from users where id = $1 for update', [w.id])
    if (u.second_locked && u.second_locked > now) return tooMany(u.second_locked.getTime() - now.getTime())
    let ok = false
    if (/^\d{6}$/.test(code) && u.totp_on) { const step = stepOf(unlock(u.totp, site.secret, w.id), code, now, Number(u.totp_step)); if (step) { ok = true; await q('update users set totp_step = $2 where id = $1', [w.id, step]) } }
    else if (/^[A-Z2-7]{10}$/.test(code)) {
      ok = !!(await q('update recovery_codes set used_at = $3 where user_id = $1 and hash = $2 and used_at is null returning 1', [w.id, sha(code), now])).length
      if (ok) { const [l] = await q('select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null', [w.id]); await audit(q, w.tenant, w.id, 'second.recovery', { left: l.n }, now); await notice(q, site.domain, w.email, 'קוד שחזור שימש לכניסה', `בכניסה לחשבון שלך השתמשו בקוד שחזור. נשארו ${l.n}.\n\nאם זה לא היה אצלך, כדאי להיכנס ולהחליף את הקודים במסך ״החשבון שלי״.`, now) }
    }
    if (ok) { await q('update users set second_fails = 0, second_locked = null, second_locks = 0 where id = $1', [w.id]); return rise(q, w, now) }
    const fails = u.second_fails + 1, shut = fails >= TRIES
    const wait = LOCKS[Math.min(u.second_locks, LOCKS.length - 1)]
    await q('update users set second_fails = $2, second_locked = $3, second_locks = second_locks + $4 where id = $1', [w.id, shut ? 0 : fails, shut ? new Date(now.getTime() + wait) : null, shut ? 1 : 0]); await audit(q, w.tenant, w.id, shut ? 'second.locked' : 'second.wrong', {}, now)
    if (shut) { await notice(q, site.domain, w.email, 'ניסיונות כניסה לחשבון שלך', 'מישהו נכנס עם המייל שלך, וטעה חמש פעמים בקוד האימות הנוסף. החשבון נשאר סגור, והכניסה עם קוד נעצרה לזמן מה.\n\nאם זה לא היה אצלך, ייתכן שיש למישהו גישה לתיבת המייל שלך. כדאי להחליף בה סיסמה.', now); return tooMany(wait) }
    return new Problem('הקוד לא נכון. אפשר לנסות את הקוד הבא באפליקציה', 422)
  })
  if (out instanceof Problem) throw out
  return out
}
const hostOf = (site: Site) => new URL(site.base).hostname
const ask = (q: Q, w: Who, challenge: string, now: Date) => q('update sessions set challenge = $2, challenge_at = $3 where hash = $1', [w.hash, challenge, now])
/** A question is answered once, within five minutes, by the session it was put to. */
const asked = async (site: Site, w: Who, kind: string, now: Date) => {
  const [s] = await site.db.system((q) => q('update sessions s set challenge = null from (select hash, challenge, challenge_at from sessions where hash = $1 for update) o where s.hash = o.hash returning o.challenge, o.challenge_at', [w.hash]))
  if (!s?.challenge?.startsWith(kind) || now.getTime() - s.challenge_at.getTime() > 5 * MIN) throw new Problem('הבקשה פגה. אפשר לנסות שוב', 422)
  return s.challenge.slice(kind.length) as string
}
export async function passkeyAsk(site: Site, w: Who, now: Date) {
  const keys = await site.db.system((q) => q('select id, transports from passkeys where user_id = $1', [w.id]))
  if (!keys.length) throw new Problem('אין מפתח גישה בחשבון הזה')
  const o = await generateAuthenticationOptions({ rpID: hostOf(site), userVerification: 'required', allowCredentials: keys.map((k) => ({ id: k.id, transports: k.transports })) })
  await site.db.system((q) => ask(q, w, 'in:' + o.challenge, now)); return o
}
export async function passkeyAnswer(site: Site, w: Who, response: any, now: Date): Promise<string> {
  const expectedChallenge = await asked(site, w, 'in:', now), wrong = new Problem('מפתח הגישה לא אומת. אפשר לנסות שוב', 422), [k] = await site.db.system((q) => q('select id, public_key, counter, transports from passkeys where id = $1 and user_id = $2', [String(response?.id ?? '').slice(0, 1000), w.id]))
  if (!k) throw wrong
  const v = await verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin: new URL(site.base).origin, expectedRPID: hostOf(site), requireUserVerification: true, credential: { id: k.id, publicKey: new Uint8Array(k.public_key), counter: Number(k.counter), transports: k.transports } }).catch(() => undefined)
  if (!v?.verified) throw wrong
  return site.db.system(async (q) => { await q('update passkeys set counter = $2, used_at = $3 where id = $1', [k.id, v.authenticationInfo.newCounter, now]); await q('update users set second_fails = 0, second_locks = 0 where id = $1', [w.id]); return rise(q, w, now) })
}

/** Which ways this person can prove themselves with. */
export const ways = async (db: Database, user: string) => (await db.system((q) => q('select totp_on is not null as app, exists (select 1 from passkeys where user_id = u.id) as passkey from users u where id = $1', [user])))[0] as { app: boolean; passkey: boolean }
/** Someone who still owes a second step may set the first one, and nobody else may add one before proving the one they have. */
function mayAdd(w: Who, now: Date) { if (w.stage === 'second') throw new Problem('צריך לאמת קודם', 403, 'second'); fresh(w, now) }
/** The first way also brings recovery codes, shown this one time. */
async function added(q: Q, site: Site, w: Who, what: string, now: Date) {
  await audit(q, w.tenant, w.id, 'second.added', { what }, now)
  if (w.has) await notice(q, site.domain, w.email, 'נוספה דרך אימות לחשבון', 'לחשבון שלך ב־Laiby נוספה דרך אימות. אם זה לא היה אצלך, כדאי להיכנס ולהסיר אותה במסך ״החשבון שלי״.', now)
  const [n] = await q('select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null', [w.id])
  return { token: await rise(q, w, now), codes: n.n ? undefined : await newRecovery(q, w.id) }
}
async function newRecovery(q: Q, user: string) { const codes = recoveryCodes(); await q('delete from recovery_codes where user_id = $1', [user]); await q('insert into recovery_codes (user_id, hash) select $1, h from unnest($2::text[]) as x(h)', [user, codes.map((c) => sha(plainCode(c)))]); return codes }
export async function appStart(site: Site, w: Who, now: Date) {
  mayAdd(w, now); const secret = randomBytes(20)
  await site.db.system((q) => q('update users set totp_new = $2 where id = $1', [w.id, lock(secret, site.secret, w.id)]))
  const key = base32(secret); return { key, uri: `otpauth://totp/${encodeURIComponent('Laiby:' + w.email)}?secret=${key}&issuer=Laiby&algorithm=SHA1&digits=6&period=30` }
}
export async function appConfirm(site: Site, w: Who, raw: unknown, now: Date) {
  mayAdd(w, now)
  return site.db.system(async (q) => {
    const [u] = await q('select totp_new from users where id = $1 for update', [w.id]), step = u.totp_new && stepOf(unlock(u.totp_new, site.secret, w.id), plainCode(raw), now)
    if (!step) throw new Problem('הקוד לא נכון. אפשר לנסות את הקוד הבא באפליקציה')
    await q('update users set totp = totp_new, totp_new = null, totp_on = $2, totp_step = $3, updated_at = $2 where id = $1', [w.id, now, step])
    return added(q, site, w, 'app', now)
  })
}
export async function passkeyNew(site: Site, w: Who, now: Date) {
  mayAdd(w, now); const keys = await site.db.system((q) => q('select id, transports from passkeys where user_id = $1', [w.id]))
  if (keys.length >= KEYS) throw new Problem(`אפשר לשמור עד ${KEYS} מפתחות גישה`)
  const o = await generateRegistrationOptions({ rpName: 'Laiby', rpID: hostOf(site), userName: w.email, userDisplayName: w.name || w.email, userID: new Uint8Array(Buffer.from(w.id)), attestationType: 'none', excludeCredentials: keys.map((k) => ({ id: k.id, transports: k.transports })), authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' } })
  await site.db.system((q) => ask(q, w, 'new:' + o.challenge, now)); return o
}
export async function passkeyAdd(site: Site, w: Who, response: any, agent: string, now: Date) {
  mayAdd(w, now); const expectedChallenge = await asked(site, w, 'new:', now)
  const v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: new URL(site.base).origin, expectedRPID: hostOf(site), requireUserVerification: true }).catch(() => undefined)
  if (!v?.verified) throw new Problem('מפתח הגישה לא נשמר. אפשר לנסות שוב')
  const c = v.registrationInfo.credential
  return site.db.system(async (q) => {
    if (!(await q('insert into passkeys (id, user_id, name, public_key, counter, transports, created_at) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning 1', [c.id, w.id, browserName(agent), Buffer.from(c.publicKey), c.counter, c.transports ?? [], now])).length) throw new Problem('מפתח הגישה הזה כבר שמור')
    return added(q, site, w, 'passkey', now)
  })
}

/* The account screen */
export async function account(site: Site, w: Who, now: Date): Promise<Account> {
  return site.db.system(async (q) => {
    const [u] = await q('select google_sub is not null as google, totp_on is not null as app, (select count(*)::int from recovery_codes where user_id = u.id and used_at is null) as recovery from users u where id = $1', [w.id])
    const passkeys = await q('select id, name, created_at from passkeys where user_id = $1 order by created_at', [w.id]), sessions = await q('select id, agent, created_at, seen_at from sessions where user_id = $1 order by seen_at desc limit 50', [w.id])
    return { ...me(w), google: u.google, app: u.app, recovery: u.recovery, required: await owes(q, w.id), passkeys: passkeys.map((k) => ({ id: k.id, name: k.name, at: k.created_at.toISOString() })),
      sessions: sessions.map((s) => ({ id: s.id, agent: browserName(s.agent), at: s.created_at.toISOString(), seen: s.seen_at.toISOString(), here: s.id === w.session })), businesses: await q('select t.id, t.name from tenants t join members m on m.tenant_id = t.id where m.user_id = $1 order by t.name', [w.id]) as { id: string; name: string }[],
      invited: (await q('select t.id, t.name, i.role from invitations i join tenants t on t.id = i.tenant_id where i.email = $1 and i.expires_at > $2 order by t.name', [w.email, now])) as { id: string; name: string; role: Role }[] }
  })
}
export const me = (w: Who) => ({ id: w.id, name: w.name, email: w.email, role: w.role, can: w.can })
/** One business that asks for a second step is enough. */
const owes = async (q: Q, user: string) => (await q('select role, can from members where user_id = $1', [user])).some((m) => needsSecond(rights(m.role, m.can)))
export type Change = { do: 'name'; name: string } | { do: 'end'; id: string } | { do: 'others' } | { do: 'switch' | 'join' | 'decline'; tenant: string } | { do: 'dropApp' } | { do: 'dropPasskey'; id: string } | { do: 'recovery' } | { do: 'unlinkGoogle' }
export async function change(site: Site, w: Who, c: Change, now: Date): Promise<object> {
  const id = (v: unknown) => String(v ?? '').slice(0, 1000)
  return site.db.system(async (q): Promise<object> => {
    switch (c?.do) {
      case 'name': { const name = id(c.name).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80); if (!name) throw new Problem('חסר שם'); await q('update users set name = $2, updated_at = $3 where id = $1', [w.id, name, now]); return {} }
      case 'end': await q('delete from sessions where id = $1 and user_id = $2 and hash <> $3', [id(c.id), w.id, w.hash]); return {}
      case 'others': await q('delete from sessions where user_id = $1 and hash <> $2', [w.id, w.hash]); await q('delete from browsers where user_id = $1', [w.id]); await audit(q, w.tenant, w.id, 'sessions.ended', {}, now); return {}
      case 'switch': {
        if (!(await q('update sessions set tenant_id = $2 where hash = $1 and exists (select 1 from members where tenant_id = $2 and user_id = $3) returning 1', [w.hash, id(c.tenant), w.id])).length) throw new Problem('אין לך גישה לעסק הזה', 403)
        await q('update users set last_tenant = $2 where id = $1', [w.id, id(c.tenant)]); await audit(q, id(c.tenant), w.id, 'login', { how: 'switch' }, now); return {}
      }
      case 'join': {
        const invited = (await waiting(q, w.email, now)).filter((i) => i.tenant_id === id(c.tenant)); if (!invited.length) throw new Problem('ההזמנה כבר לא תקפה', 404)
        await join(q, w.id, w.email, invited, now); return {}
      }
      case 'decline': await q('delete from invitations where email = $1 and tenant_id = $2', [w.email, id(c.tenant)]); return {}
      case 'recovery': fresh(w, now); if (!w.has) throw new Problem('קודם מוסיפים דרך אימות'); await audit(q, w.tenant, w.id, 'second.codes', {}, now); return { codes: await newRecovery(q, w.id) }
      case 'unlinkGoogle': fresh(w, now); await q('update users set google_sub = null, updated_at = $2 where id = $1', [w.id, now]); return {}
      case 'dropApp': case 'dropPasskey': {
        fresh(w, now); await q('select 1 from users where id = $1 for update', [w.id])
        if (c.do === 'dropApp') await q('update users set totp = null, totp_new = null, totp_on = null, updated_at = $2 where id = $1', [w.id, now]); else await q('delete from passkeys where id = $1 and user_id = $2', [id(c.id), w.id])
        const [left] = await q(`select ${HAS} as has from users u where id = $1`, [w.id])
        if (!left.has && (await owes(q, w.id))) throw new Problem('זו דרך האימות האחרונה, ולתפקיד שלך חייבים אחת. אפשר להוסיף אחרת ואז להסיר')
        if (!left.has) await q('delete from recovery_codes where user_id = $1', [w.id])
        await audit(q, w.tenant, w.id, 'second.removed', { what: c.do }, now); await notice(q, site.domain, w.email, 'הוסרה דרך אימות מהחשבון', 'מהחשבון שלך ב־Laiby הוסרה דרך אימות. אם זה לא היה אצלך, כדאי לכתוב לנו מיד.', now); return {}
      }
      default: throw new Problem('פעולה לא מוכרת', 400)
    }
  })
}
const LINKED = ['חשבון Google חובר ל־Laiby', 'מעכשיו אפשר להיכנס לחשבון שלך ב־Laiby גם עם Google.\n\nאם זה לא היה אצלך, כדאי להיכנס, לפתוח את ״החשבון שלי״ ולנתק אותו.'] as const
export async function linkGoogle(q: Q, site: Pick<Site, 'domain'>, w: Who, p: GooglePerson, now: Date) {
  // A new lasting way in. Without a second step to ask for, the sign-in itself must be recent.
  fresh(w, now); if (!w.has && now.getTime() - w.since.getTime() > FRESH) throw new Problem('כדי לחבר את Google צריך כניסה מהזמן האחרון. יוצאים, נכנסים שוב ומחברים', 403)
  if ((await q('select 1 from users where google_sub = $1 and id <> $2', [p.sub, w.id])).length) throw new Problem('חשבון Google הזה כבר מחובר לאדם אחר')
  await q('update users set google_sub = $2, updated_at = $3 where id = $1', [w.id, p.sub, now]); await audit(q, w.tenant, w.id, 'google.linked', {}, now); await notice(q, site.domain, w.email, ...LINKED, now)
}
/** Takes every second step off, and the Google link with it. For the operator, and for a full manager whose teammate lost theirs. */
export async function clearSecond(q: Q, user: string, now: Date) {
  await q('update users set totp = null, totp_new = null, totp_on = null, google_sub = null, second_fails = 0, second_locked = null, second_locks = 0, updated_at = $2 where id = $1', [user, now])
  await q('delete from passkeys where user_id = $1', [user]); await q('delete from recovery_codes where user_id = $1', [user]); await q('delete from sessions where user_id = $1', [user])
}
