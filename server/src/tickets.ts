/** The tickets: every question to the people who run Laiby. They come from inside the app and by mail to support@, wait on one screen,
    and are answered from there. Nothing is mailed to whoever runs Laiby; the person who asked gets the answer by mail. */
import { randomBytes } from 'node:crypto'
import { cleanName, kindOf, MAIL_MAX } from '../../app/src/data/files.ts'
import type { Ticket, TicketChange, TicketLine } from '../../app/src/data/tickets.ts'
import { ANSWER_FILE_KINDS, ANSWER_MAX, ASK_FILES, askFileError, TICKET_FILE_KINDS } from '../../app/src/data/tickets.ts'
import type { Who } from './account.ts'
import { only } from './corrections.ts'
import type { Database, Q, Row } from './db.ts'
import { read, verified, weigh, type Resolver } from './inbound.ts'
import { enqueue, toOwner } from './mail.ts'
import { Problem } from './studio.ts'

/** Addresses of ours that people write to about Laiby itself. No studio can have them. */
const DESK = ['info', 'support', 'postmaster', 'abuse', 'security', 'hostmaster', 'webmaster']
export const isDesk = (at: string, domain: string) => { const [local, host] = at.toLowerCase().split('@'); return host === domain && DESK.includes(local.split('+')[0]) }
/** A flood waits outside instead of filling the screen. */
const LIMIT = { sender: 20, all: 200, doubt: 100 }
/** Room for files. People who are not our customers have room of their own, so they can never use up a customer's. */
const ROOM = { mine: 2 ** 30, strangers: 2 ** 28, strangersDay: 50 * 2 ** 20, day: 100 * 2 ** 20, hour: 30 }
export const FILE_GONE = 'קובץ שצורף כבר לא זמין. אפשר להסיר אותו ולצרף שוב'
export function fileIds(v: unknown): string[] {
  const ids = Array.isArray(v) ? [...new Set(v)] : []
  if (ids.length > ASK_FILES || ids.some((x) => typeof x !== 'string' || !/^f[0-9a-f]{32}$/.test(x))) throw new Problem(FILE_GONE, 400)
  return ids as string[]
}
const store = (q: Q, f: { line?: string; by?: string; name: string; bytes: Uint8Array; stranger: boolean }, now: Date) => q('insert into ticket_files (id, line_id, by, name, size, bytes, stranger, at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id', ['f' + randomBytes(16).toString('hex'), f.line ?? null, f.by ?? null, f.name, f.bytes.length, Buffer.from(f.bytes), f.stranger, now])
const used = async (q: Q, stranger: boolean) => Number((await q('select coalesce(sum(size), 0)::float8 as n from ticket_files where stranger = $1 and bytes is not null', [stranger]))[0].n)
/** Takes in one file from inside the app. It waits for its message for a day. */
export const upload = (db: Database, by: string, raw: string, bytes: Buffer, now: Date): Promise<{ id: string }> => db.system(async (q) => {
  const name = cleanName(raw), bad = askFileError(name, bytes.length); if (bad) throw new Problem(bad)
  await q("select pg_advisory_xact_lock(hashtext('ticket files'))")
  const [n] = await q("select count(*) filter (where at > $2)::int as hour, coalesce(sum(size), 0)::float8 as day from ticket_files where by = $1 and at > $3", [by, new Date(now.getTime() - 36e5), new Date(now.getTime() - 864e5)])
  if (n.hour >= ROOM.hour || n.day + bytes.length > ROOM.day) throw new Problem('צורפו הרבה קבצים. אפשר לנסות שוב מאוחר יותר', 429)
  // Anyone can open a business, so whoever only has a new one shares the room of strangers.
  const stranger = !(await q('select 1 from members m join tenants t on t.id = m.tenant_id where m.user_id = $1 and not (t.self and not t.trusted)', [by])).length
  if ((await used(q, stranger)) + bytes.length > (stranger ? ROOM.strangers : ROOM.mine)) throw new Problem('אין כרגע מקום לקבצים. אפשר לשלוח את ההודעה בלי הקובץ', 413)
  return { id: (await store(q, { by, name, bytes, stranger }, now))[0].id as string }
})
/** Pictures may be shown on the screen. Everything else is only ever downloaded, whatever it claims to be. */
const SHOWN: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
export async function ticketFile(db: Database, w: Who, founder: string | undefined, id: string): Promise<{ name: string; type?: string; bytes: Buffer }> {
  only(w, founder)
  const [f] = await db.system((q) => q('select name, bytes from ticket_files where id = $1 and line_id is not null', [id]))
  if (!f?.bytes) throw new Problem('הקובץ כבר לא שמור', 404)
  return { name: f.name, type: SHOWN[kindOf(f.name)], bytes: Buffer.from(f.bytes) }
}
/** The bytes of a file that goes out with an answer. */
export const answerBytes = async (db: Database, id: string) => { const [f] = await db.system((q) => q('select bytes from ticket_files where id = $1', [id])); return f?.bytes ? Buffer.from(f.bytes).toString('base64') : undefined }

/** A mail to one of our own addresses. False when there is no room now: whoever holds the mail offers it again later. `key` names this mail, so it counts once. */
export async function arrive(db: Database, domain: string, mime: Buffer, to: string[], key: string, now: Date, resolver?: Resolver): Promise<boolean> {
  const m = await read(mime)
  if (!m || m.from.endsWith('@' + domain)) return true
  const token = to.map((a) => /^support\+(t[0-9a-f]{24})@/i.exec(a)?.[1].toLowerCase()).find(Boolean), report = to.some((a) => /^(abuse|postmaster|security)@/i.test(a))
  // "I am on holiday" is not a question. A complaint from a mail provider is written by a machine too, and matters.
  if (m.automatic && (token || !report)) return true
  const spam = /^X-SES-Spam-Verdict:\s*FAIL/im.test(mime.subarray(0, 8000).toString('latin1')), id = 'm' + key, words = m.text.trim().slice(0, 20_000) || '(המייל הגיע בלי טקסט)'
  // Anyone can write any address in a mail, or send an old one again. What is not proven is said on the screen, and never tied to a business.
  const proof = await verified(mime, m, resolver).catch(() => undefined), proven = to.some((a) => { const w = weigh(m, proof, a.toLowerCase(), now); return w.fresh(48) && (w.addressed || w.near) }), doubt = spam || !proven
  return db.system(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('tickets'))")
    if ((await q('select 1 from ticket_lines where id = $1', [id])).length) return true
    // An answer joins its ticket only when it comes from the person the ticket belongs to.
    const [was] = token ? await q('select id from tickets where id = $1 and email = $2', [token, m.from]) : []
    const [u] = !proven ? [] : await q("select x.tenant_id, t.self and not t.trusted as young from users u join members x on x.user_id = u.id join tenants t on t.id = x.tenant_id where u.email = $1 order by (x.tenant_id = u.last_tenant) desc nulls last limit 1", [m.from])
    const [n] = await q('select count(*) filter (where not l.doubt)::int as all, count(*) filter (where l.doubt)::int as doubt, count(*) filter (where t.email = $2)::int as mine from ticket_lines l join tickets t on t.id = l.ticket_id where l.at > $1 and not l.ours', [new Date(now.getTime() - 36e5), m.from])
    // A flood of strangers never closes the way to our own customers, or to someone in the middle of a conversation.
    if (n.mine >= LIMIT.sender || (!was && (!u || u.young) && (doubt ? n.doubt >= LIMIT.doubt : n.all >= LIMIT.all))) return false
    // What cannot be kept is at least named, so the person can be asked for it.
    if (m.files.length) await q("select pg_advisory_xact_lock(hashtext('ticket files'))")
    const stranger = !u || u.young; let room = m.files.length && !spam ? (stranger ? ROOM.strangers : ROOM.mine) - (await used(q, stranger)) : 0
    // One bad day must not take the room of the next ones.
    if (stranger && room > 0) room = Math.min(room, ROOM.strangersDay - Number((await q('select coalesce(sum(size), 0)::float8 as n from ticket_files where stranger and at > $1', [new Date(now.getTime() - 864e5)]))[0].n))
    const keep = m.files.filter((f) => { const ok = !!f.bytes.length && TICKET_FILE_KINDS.includes(kindOf(f.name)) && f.bytes.length <= room; if (ok) room -= f.bytes.length; return ok }), lost = m.files.filter((f) => !keep.includes(f))
    const text = words + (lost.length ? `\n\nקבצים שצורפו ולא נשמרו: ${lost.map((f) => f.name).join(', ')}${m.more ? ` ועוד ${m.more}` : ''}` : m.more ? `\n\nקבצים נוספים שצורפו ולא נשמרו: ${m.more}` : '')
    const ticket = (was?.id as string) ?? 't' + randomBytes(12).toString('hex')
    if (was) await q("update tickets set status = case when $3 and status = 'spam' then status else 'open' end, updated_at = $2, message_id = $4, proven = proven and $5 where id = $1", [ticket, now, spam, m.messageId ?? null, proven])
    else await q('insert into tickets (id, tenant_id, email, name, subject, status, at, updated_at, message_id, proven) values ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)', [ticket, u?.tenant_id ?? null, m.from, m.name, (m.subject.trim() || words.split('\n')[0]).slice(0, 200), spam ? 'spam' : 'open', now, m.messageId ?? null, proven])
    await q('insert into ticket_lines (id, ticket_id, at, ours, body, doubt) values ($1, $2, $3, false, $4, $5)', [id, ticket, now, text, doubt])
    for (const f of keep) await store(q, { line: id, name: f.name, bytes: f.bytes, stranger }, now)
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
  const files = await db.system((q) => q('select f.id, f.line_id, f.name, f.size, f.bytes is null as gone from ticket_files f join ticket_lines l on l.id = f.line_id where l.ticket_id = $1 order by f.at, f.name', [id]))
  const of = (line: string) => files.filter((f) => f.line_id === line).map((f) => ({ id: f.id as string, name: f.name as string, size: f.size as number, ...(f.gone ? { gone: true as const } : {}) }))
  return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), ours: r.ours, text: r.body, ...(of(r.id).length ? { files: of(r.id) } : {}), ...(r.ours && r.mail ? { mail: r.mail === 'sent' ? 'sent' as const : ['failed', 'cancelled'].includes(r.mail) ? 'failed' as const : 'waiting' as const } : {}) }))
}
export async function changeTicket(db: Database, w: Who, founder: string | undefined, domain: string, c: TicketChange, now: Date): Promise<void> {
  only(w, founder)
  const word = (v: unknown) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim() : ''), id = word(c.id)
  await db.system(async (q) => {
    const [t] = await q('select * from tickets where id = $1 for update', [id])
    if (!t) throw new Problem('הפנייה לא נמצאה', 404)
    if (c.do === 'close' || c.do === 'open') { await q('update tickets set status = $2, closed_at = $3 where id = $1', [id, c.do === 'close' ? 'closed' : 'open', c.do === 'close' ? now : null]); return }
    if (c.do !== 'answer') throw new Problem('פעולה לא מוכרת', 400)
    const text = word(c.text), key = word(c.key), ids = fileIds(c.files)
    if (!text) throw new Problem('התשובה ריקה', 400)
    if (text.length > ANSWER_MAX) throw new Problem('התשובה ארוכה מדי', 400)
    if (!/^[\w-]{1,80}$/.test(key)) throw new Problem('מזהה לא תקין', 400)
    if ((await q('select 1 from ticket_lines where id = $1', ['a' + key])).length) return // sent already, and the answer to that got lost
    const files = ids.length ? await q('select id, name, size from ticket_files where id = any($1) and by = $2 and line_id is null and bytes is not null order by at for update', [ids, w.id]) : []
    if (files.length !== ids.length) throw new Problem(FILE_GONE, 400)
    if (files.some((f) => !ANSWER_FILE_KINDS.includes(kindOf(f.name)))) throw new Problem('אי אפשר לשלוח במייל קובץ מהסוג הזה', 400)
    if (files.reduce((n, f) => n + f.size, 0) > MAIL_MAX) throw new Problem('הקבצים גדולים מדי יחד. אפשר לצרף לתשובה עד 7MB', 400)
    const mail = toOwner({ name: 'Laiby', email: 'support@' + domain }, t.email, /^re:/i.test(t.subject) ? t.subject : 'Re: ' + t.subject, text + '\n\n---\nאפשר להשיב למייל הזה.', { name: 'Laiby', email: `support+${id}@${domain}` })
    // A person wrote it, so it is not marked as automatic.
    await enqueue(q, null, 'ticket', { ...mail, ...(files.length ? { files: files.map((f) => ({ id: f.id, name: f.name })) } : {}), headers: t.message_id ? { 'In-Reply-To': t.message_id, References: t.message_id } : {} }, now)
    const [o] = await q("select currval(pg_get_serial_sequence('outbox', 'id')) as id")
    await q('insert into ticket_lines (id, ticket_id, at, ours, body, outbox_id) values ($1, $2, $3, true, $4, $5)', ['a' + key, id, now, text, o.id])
    if (ids.length) await q('update ticket_files set line_id = $2 where id = any($1)', [ids, 'a' + key])
    await q("update tickets set status = 'answered', updated_at = $2 where id = $1", [id, now])
  })
}
