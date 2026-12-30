/** The team of a business: who belongs, what each may do, and who is invited. Only full managers get here. */
import { needSeats } from './plans.ts'
import { businessError } from '../../app/src/data/opening.ts'
import { YOUNG } from './opening.ts'
import { randomUUID } from 'node:crypto'
import { addressError, clean } from '../../app/src/data/email.ts'
import { abilities, isRole, rights, ROLES, type Rights, type Role, type Team } from '../../app/src/data/roles.ts'
import { audit, clearSecond, fresh, type Site, type Who } from './account.ts'
import type { Q, Row } from './db.ts'
import { enqueue, toOwner } from './mail.ts'
import { Problem } from './studio.ts'

const DAYS = 14, DAY = 864e5
export type TeamChange = { do: 'invite'; emails: string[]; role: Role; can?: string[] | null } | { do: 'cancel' | 'resend'; id: string } | { do: 'role'; user: string; role: Role; can?: string[] | null } | { do: 'remove' | 'reset' | 'notices'; user: string }
const only = (w: Who) => { if (w.role !== 'admin') throw new Problem('רק מי שבניהול מלא יכולים לשנות את הצוות', 403) }
const said = (r: Rights) => ROLES[r.role].label + (r.can ? ' (מותאם)' : '')
function wanted(role: unknown, can: unknown): Rights { if (!isRole(role) || (can != null && (!Array.isArray(can) || can.length > 20))) throw new Problem('תפקיד לא מוכר', 400); return rights(role, can as unknown[] | null) }

export async function team(site: Site, w: Who): Promise<Team> {
  only(w)
  return site.db.system(async (q) => {
    const members = await q(`select u.id, u.email, u.name, m.role, m.can, m.created_at, (u.totp_on is not null or exists (select 1 from passkeys k where k.user_id = u.id)) as second, (select max(s.seen_at) from sessions s where s.user_id = u.id and s.tenant_id = m.tenant_id) as seen from members m join users u on u.id = m.user_id where m.tenant_id = $1 order by m.created_at, u.email`, [w.tenant])
    const invitations = await q('select id, email, role, can, created_at, expires_at from invitations where tenant_id = $1 order by created_at desc, email', [w.tenant]), [t] = await q('select owner_email from tenants where id = $1', [w.tenant])
    return { notices: t.owner_email, members: members.map((m) => ({ id: m.id, email: m.email, name: m.name, ...rights(m.role, m.can), second: m.second, since: m.created_at.toISOString(), ...(m.seen ? { seen: m.seen.toISOString() } : {}) })), invitations: invitations.map((i) => ({ id: i.id, email: i.email, ...rights(i.role, i.can), at: i.created_at.toISOString(), until: i.expires_at.toISOString() })) }
  })
}
/** The other full managers hear about every change in who may do what. */
export async function tellOthers(q: Q, site: Site, w: Who, subject: string, now: Date) {
  for (const a of await q("select u.email from members m join users u on u.id = m.user_id where m.tenant_id = $1 and m.role = 'admin' and u.id <> $2", [w.tenant, w.id])) await enqueue(q, w.tenant, 'notice', toOwner({ name: 'Laiby', email: `laiby@${site.domain}` }, a.email, subject, `${subject}.\n\nהשינוי נעשה על ידי ${w.name || w.email}.\n\nלצוות: ${site.base}/#/team`), now)
}
const invitation = (site: Site, w: Who, studio: string, to: string, r: Rights) => toOwner({ name: 'Laiby', email: `laiby@${site.domain}` }, to, `הזמנה לצוות של ${studio} ב־Laiby`, `קיבלת הזמנה מ־${w.name && !businessError(w.name) ? w.name : w.email} להצטרף לצוות של ${studio} ב־Laiby, בתפקיד ״${ROLES[r.role].label}״.\n\nנכנסים בכתובת הזאת, עם המייל ${to}:\n${site.base}/#/enter\n\nמי שכבר נמצאים בעסק אחר יאשרו את ההזמנה במסך ״החשבון שלי״.\n\nההזמנה תקפה לשבועיים. אם לא ציפית לה, אפשר להתעלם.`, { name: w.name || w.email, email: w.email })

/** Returns the people whose open pages must close or load again. */
export async function changeTeam(site: Site, w: Who, c: TeamChange, now: Date): Promise<string[]> {
  only(w); fresh(w, now)
  return site.db.system(async (q) => {
    // One change at a time in a business, and only by someone who is a full manager at this very moment: two of them cannot remove each other.
    const [t] = await q('select name, self, trusted, paused_at from tenants where id = $1 for update', [w.tenant])
    if (!(await q("select 1 from members where tenant_id = $1 and user_id = $2 and role = 'admin'", [w.tenant, w.id])).length) throw new Problem('רק מי שבניהול מלא יכולים לשנות את הצוות', 403)
    const other = async (id: unknown): Promise<Row> => {
      if (id === w.id) throw new Problem('את עצמך אי אפשר לשנות. אפשר לבקש ממישהו אחר שבניהול מלא')
      const [m] = await q('select u.id, u.email, u.name, m.role, m.can from members m join users u on u.id = m.user_id where m.tenant_id = $1 and u.id = $2', [w.tenant, String(id ?? '').slice(0, 80)])
      if (!m) throw new Problem('האדם הזה כבר לא בצוות', 404)
      return m
    }
    const young = t.self && !t.trusted, most = young ? YOUNG.invites : 50, [n] = await q("select count(*)::int as n from audit where tenant_id = $1 and action = 'member.invited' and at > $2", [w.tenant, new Date(now.getTime() - (young ? DAY : 36e5))])
    if (t.paused_at && (c?.do === 'invite' || c?.do === 'resend')) throw new Problem('השליחה מהעסק נעצרה. אפשר לכתוב לתמיכה כדי לחדש אותה', 403)
    switch (c?.do) {
      case 'invite': {
        const r = wanted(c.role, c.can), emails = Array.isArray(c.emails) ? [...new Set(c.emails.slice(0, 21).map((e) => clean(String(e).slice(0, 300))))].filter(Boolean) : []
        if (!emails.length) throw new Problem('חסרה כתובת מייל')
        if (emails.length > 20) throw new Problem('אפשר להזמין עד 20 בבת אחת')
        if (n.n + emails.length > most) throw new Problem('נשלחו הרבה הזמנות. אפשר לנסות שוב מאוחר יותר', 429)
        for (const e of emails) { const bad = addressError(e); if (bad) throw new Problem(`${e}: ${bad}`) }
        const [here] = await q('select u.email from members m join users u on u.id = m.user_id where m.tenant_id = $1 and u.email = any($2) limit 1', [w.tenant, emails])
        if (here) throw new Problem(`${here.email} כבר בצוות`)
        await needSeats(q, w.tenant, now, emails.length - (await q('select count(*)::int as n from invitations where tenant_id = $1 and email = any($2) and expires_at > $3', [w.tenant, emails, now]))[0].n)
        for (const e of emails) {
          await q('insert into invitations (tenant_id, id, email, role, can, created_at, created_by, expires_at) values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (tenant_id, email) do update set role = excluded.role, can = excluded.can, created_at = excluded.created_at, created_by = excluded.created_by, expires_at = excluded.expires_at', [w.tenant, randomUUID(), e, r.role, r.can ?? null, now, w.id, new Date(now.getTime() + DAYS * DAY)])
          await enqueue(q, w.tenant, 'invite', invitation(site, w, t.name, e, r), now); await audit(q, w.tenant, w.id, 'member.invited', { email: e, role: r.role, can: abilities(r) }, now)
          if (r.role === 'admin') await tellOthers(q, site, w, `הזמנה לניהול מלא של ${t.name} נשלחה אל ${e}`, now)
        }
        return []
      }
      case 'cancel': case 'resend': {
        const [i] = await q('select id, email, role, can, expires_at from invitations where tenant_id = $1 and id = $2', [w.tenant, String(c.id ?? '').slice(0, 80)])
        if (!i) throw new Problem('ההזמנה כבר לא מחכה', 404)
        if (c.do === 'cancel') { await q('delete from invitations where tenant_id = $1 and id = $2', [w.tenant, i.id]); await audit(q, w.tenant, w.id, 'member.uninvited', { email: i.email }, now); return [] }
        if (n.n >= most) throw new Problem('נשלחו הרבה הזמנות. אפשר לנסות שוב מאוחר יותר', 429)
        if (i.expires_at <= now) await needSeats(q, w.tenant, now, 1)
        await q('update invitations set created_at = $3, expires_at = $4 where tenant_id = $1 and id = $2', [w.tenant, i.id, now, new Date(now.getTime() + DAYS * DAY)])
        await enqueue(q, w.tenant, 'invite', invitation(site, w, t.name, i.email, rights(i.role, i.can)), now); await audit(q, w.tenant, w.id, 'member.invited', { email: i.email, again: true }, now); return []
      }
      case 'role': {
        const m = await other(c.user), was = rights(m.role, m.can), r = wanted(c.role, c.can)
        await q('update members set role = $3, can = $4, updated_at = $5, updated_by = $6 where tenant_id = $1 and user_id = $2', [w.tenant, m.id, r.role, r.can ?? null, now, w.id])
        await audit(q, w.tenant, w.id, 'member.role', { user: m.id, email: m.email, from: { role: was.role, can: abilities(was) }, to: { role: r.role, can: abilities(r) } }, now)
        if (was.role === 'admin' && r.role !== 'admin') await q('delete from invitations where tenant_id = $1 and created_by = $2', [w.tenant, m.id])
        if (was.role !== r.role) await tellOthers(q, site, w, `התפקיד של ${m.name || m.email} ב${t.name}: ${said(r)}`, now)
        return [m.id]
      }
      case 'remove': {
        const m = await other(c.user)
        await q('delete from members where tenant_id = $1 and user_id = $2', [w.tenant, m.id]); await q('delete from sessions where tenant_id = $1 and user_id = $2', [w.tenant, m.id])
        // Nor may an invitation of theirs to an address of their own bring them back.
        await q('delete from invitations where tenant_id = $1 and created_by = $2', [w.tenant, m.id])
        // The notices of the business must not go on to someone who left it.
        await q('update tenants set owner_email = $2 where id = $1 and owner_email = $3', [w.tenant, w.email, m.email])
        await audit(q, w.tenant, w.id, 'member.removed', { user: m.id, email: m.email }, now); await tellOthers(q, site, w, `${m.name || m.email} כבר לא בצוות של ${t.name}`, now); return [m.id]
      }
      case 'reset': {
        const m = await other(c.user), [o] = await q('select count(*)::int as n from members where user_id = $1', [m.id])
        // The second step also guards the other businesses of this person, and those are not ours to open.
        if (o.n > 1) throw new Problem('האדם הזה שייך לעוד עסק, ולכן האיפוס נעשה דרך התמיכה')
        await clearSecond(q, m.id, now); await audit(q, w.tenant, w.id, 'second.reset', { user: m.id, email: m.email }, now)
        await enqueue(q, w.tenant, 'notice', toOwner({ name: 'Laiby', email: `laiby@${site.domain}` }, m.email, 'האימות הנוסף בחשבון שלך אופס', `האימות הנוסף שלך ב־Laiby אופס על ידי ${w.name || w.email}. בכניסה הבאה בוחרים דרך חדשה.`), now)
        await tellOthers(q, site, w, `האימות הנוסף של ${m.name || m.email} אופס`, now); return [m.id]
      }
      case 'notices': {
        const [m] = await q('select u.email from members m join users u on u.id = m.user_id where m.tenant_id = $1 and u.id = $2', [w.tenant, String(c.user ?? '').slice(0, 80)])
        if (!m) throw new Problem('האדם הזה כבר לא בצוות', 404)
        await q('update tenants set owner_email = $2 where id = $1', [w.tenant, m.email]); await audit(q, w.tenant, w.id, 'notices', { email: m.email }, now); return []
      }
      default: throw new Problem('פעולה לא מוכרת', 400)
    }
  })
}
