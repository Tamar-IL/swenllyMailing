/** The tickets: every question to the people who run Laiby. They come from inside the app and by mail to support@, wait on one screen,
    and are answered from there. Nothing is mailed to whoever runs Laiby; the person who asked gets the answer by mail. */
import { randomBytes } from 'node:crypto'
import type { Ticket, TicketChange, TicketLine } from '../../app/src/data/tickets.ts'
import { ANSWER_MAX } from '../../app/src/data/tickets.ts'
import type { Who } from './account.ts'
import { only } from './corrections.ts'
import type { Database, Row } from './db.ts'
import { read, verified, weigh, type Resolver } from './inbound.ts'
import { enqueue, toOwner } from './mail.ts'
import { Problem } from './studio.ts'

/** Addresses of ours that people write to about Laiby itself. No studio can have them. */
const DESK = ['info', 'support', 'postmaster', 'abuse', 'security', 'hostmaster', 'webmaster']
export const isDesk = (at: string, domain: string) => { const [local, host] = at.toLowerCase().split('@'); return host === domain && DESK.includes(local.split('+')[0]) }
/** A flood waits outside instead of filling the screen. */
const LIMIT = { sender: 20, all: 200, doubt: 100 }

/** A mail to one of our own addresses. False when there is no room now: whoever holds the mail offers it again later. `key` names this mail, so it counts once. */
export async function arrive(db: Database, domain: string, mime: Buffer, to: string[], key: string, now: Date, resolver?: Resolver): Promise<boolean> {
  const m = await read(mime)
  if (!m || m.from.endsWith('@' + domain)) return true
  const token = to.map((a) => /^support\+(t[0-9a-f]{24})@/i.exec(a)?.[1].toLowerCase()).find(Boolean), report = to.some((a) => /^(abuse|postmaster|security)@/i.test(a))
  // "I am on holiday" is not a question. A complaint from a mail provider is written by a machine too, and matters.
  if (m.automatic && (token || !report)) return true
  const spam = /^X-SES-Spam-Verdict:\s*FAIL/im.test(mime.subarray(0, 8000).toString('latin1')), id = 'm' + key, text = (m.text.trim().slice(0, 20_000) || '(המייל הגיע בלי טקסט)') + (m.files.length ? `\n\nצורפו קבצים, והם לא נשמרו: ${m.files.join(', ')}` : '')
  // Anyone can write any address in a mail, or send an old one again. What is not proven is said on the screen, and never tied to a business.
  const proof = await verified(mime, m, resolver).catch(() => undefined), proven = to.some((a) => { const w = weigh(m, proof, a.toLowerCase(), now); return w.fresh(48) && (w.addressed || w.near) }), doubt = spam || !proven
  return db.system(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('tickets'))")
    if ((await q('select 1 from ticket_lines where id = $1', [id])).length) return true
    // An answer joins its ticket only when it comes from the person the ticket belongs to.
    const [was] = token ? await q('select id from tickets where id = $1 and email = $2', [token, m.from]) : []
    const [u] = !proven ? [] : await q("select x.tenant_id from users u join members x on x.user_id = u.id where u.email = $1 order by (x.tenant_id = u.last_tenant) desc nulls last limit 1", [m.from])
    const [n] = await q('select count(*) filter (where not l.doubt)::int as all, count(*) filter (where l.doubt)::int as doubt, count(*) filter (where t.email = $2)::int as mine from ticket_lines l join tickets t on t.id = l.ticket_id where l.at > $1 and not l.ours', [new Date(now.getTime() - 36e5), m.from])
    // A flood of strangers never closes the way to our own customers, or to someone in the middle of a conversation.
    if (n.mine >= LIMIT.sender || (!was && !u && (doubt ? n.doubt >= LIMIT.doubt : n.all >= LIMIT.all))) return false
    const ticket = (was?.id as string) ?? 't' + randomBytes(12).toString('hex')
    if (was) await q("update tickets set status = case when $3 and status = 'spam' then status else 'open' end, updated_at = $2, message_id = $4, proven = proven and $5 where id = $1", [ticket, now, spam, m.messageId ?? null, proven])
    else await q('insert into tickets (id, tenant_id, email, name, subject, status, at, updated_at, message_id, proven) values ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)', [ticket, u?.tenant_id ?? null, m.from, m.name, (m.subject.trim() || text.split('\n')[0]).slice(0, 200), spam ? 'spam' : 'open', now, m.messageId ?? null, proven])
    await q('insert into ticket_lines (id, ticket_id, at, ours, body, doubt) values ($1, $2, $3, false, $4, $5)', [id, ticket, now, text, doubt])
    return true
  })
}

export const waiting = async (db: Database): Promise<number> => (await db.system((q) => q("select count(*)::int as n from tickets where status = 'open'")))[0].n
const shape = (r: Row): Ticket => ({ id: r.id, email: r.email, name: r.name, subject: r.subject, status: r.status, at: r.at.toISOString(), updated: r.updated_at.toISOString(), ...(r.page ? { page: r.page } : {}), ...(r.business ? { business: r.business } : {}), ...(r.proven ? {} : { unproven: true }) })
export async function tickets(db: Database, w: Who, founder?: string): Promise<Ticket[]> {
  only(w, founder)
  return (await db.system((q) => q("select * from (select t.*, x.name as business from tickets t left join tenants x on x.id = t.tenant_id order by (t.status = 'open') desc, (t.tenant_id is not null) desc, t.updated_at desc limit 1000) s order by updated_at desc, id"))).map(shape)
}
export async function ticketLines(db: Database, w: Who, founder: string | undefined, id: string): Promise<TicketLine[]> {
  only(w, founder)
  const rows = await db.system((q) => q('select l.*, o.status as mail from ticket_lines l left join outbox o on o.id = l.outbox_id where l.ticket_id = $1 order by l.at, l.ours, l.id limit 500', [id]))
  return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), ours: r.ours, text: r.body, ...(r.ours && r.mail ? { mail: r.mail === 'sent' ? 'sent' as const : ['failed', 'cancelled'].includes(r.mail) ? 'failed' as const : 'waiting' as const } : {}) }))
}
export async function changeTicket(db: Database, w: Who, founder: string | undefined, domain: string, c: TicketChange, now: Date): Promise<void> {
  only(w, founder)
  const word = (v: unknown) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim() : ''), id = word(c.id)
  await db.system(async (q) => {
    const [t] = await q('select * from tickets where id = $1 for update', [id])
    if (!t) throw new Problem('הפנייה לא נמצאה', 404)
    if (c.do === 'close' || c.do === 'open') { await q('update tickets set status = $2 where id = $1', [id, c.do === 'close' ? 'closed' : 'open']); return }
    if (c.do !== 'answer') throw new Problem('פעולה לא מוכרת', 400)
    const text = word(c.text), key = word(c.key)
    if (!text) throw new Problem('התשובה ריקה', 400)
    if (text.length > ANSWER_MAX) throw new Problem('התשובה ארוכה מדי', 400)
    if (!/^[\w-]{1,80}$/.test(key)) throw new Problem('מזהה לא תקין', 400)
    if ((await q('select 1 from ticket_lines where id = $1', ['a' + key])).length) return // sent already, and the answer to that got lost
    const mail = toOwner({ name: 'Laiby', email: 'support@' + domain }, t.email, /^re:/i.test(t.subject) ? t.subject : 'Re: ' + t.subject, text + '\n\n---\nאפשר להשיב למייל הזה.', { name: 'Laiby', email: `support+${id}@${domain}` })
    // A person wrote it, so it is not marked as automatic.
    await enqueue(q, null, 'ticket', { ...mail, headers: t.message_id ? { 'In-Reply-To': t.message_id, References: t.message_id } : {} }, now)
    const [o] = await q("select currval(pg_get_serial_sequence('outbox', 'id')) as id")
    await q('insert into ticket_lines (id, ticket_id, at, ours, body, outbox_id) values ($1, $2, $3, true, $4, $5)', ['a' + key, id, now, text, o.id])
    await q("update tickets set status = 'answered', updated_at = $2 where id = $1", [id, now])
  })
}
