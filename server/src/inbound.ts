/** A mail arrives at a join address. This is the whole joining process: verified sender, on the list, reply on its way. */
import { createHash } from 'node:crypto'
import { dkimVerify, dmarc } from 'mailauth'
import PostalMime, { addressParser } from 'postal-mime'
import { addressError, clean } from '../../app/src/data/email.ts'
import { localPart, ownText, safeName, wantsOut } from '../../app/src/data/join.ts'
import { cleanName } from '../../app/src/data/files.ts'
import type { Database, Q } from './db.ts'
import { credit } from './campaigns.ts'
import { fileAt, partsOf, serveFile } from './files.ts'
import { enqueue, toOwner, toSubscriber } from './mail.ts'
import { studio } from './studio.ts'
import { words } from './words.ts'
export { words }

export type Resolver = (name: string, type: string) => Promise<any>
export type Deps = { db: Database; domain: string; resolver?: Resolver; now?: () => Date; changed?: (tenant: string) => void; base?: string }
export type Outcome = 'joined' | 'returned' | 'grouped' | 'forwarded' | 'removed' | 'held' | 'ignored' | 'repeat' | 'unknown' | 'sent' | 'asked' | 'refused'
export const REASONS = { sender: 'לא ניתן לאמת שהמייל נשלח מהכתובת הזאת', hidden: 'כתובת ההצטרפות לא הופיעה בשורת הנמענים', old: 'המייל נחתם לפני יותר מיומיים', left: 'הכתובת הוסרה בעבר, ולא ניתן לאמת את הנמען של המייל', flood: 'הגיעו פניות רבות בזמן קצר' }
const LIMIT = { sender: 5, unverified: 200, tenant: 300, forward: 500 }

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex').slice(0, 40)
type Letter = { from: string; name: string; subject: string; text: string; id: string; messageId?: string; to: string[]; cc: string[]; automatic: boolean; answer: boolean; answers?: string; doubled: boolean; /** What was attached, as it came. */ files: { name: string; bytes: Uint8Array }[]; /** How many more there were. */ more: number }
const SINGLE = ['from', 'to', 'cc', 'subject', 'message-id', 'date', 'content-type']
export async function read(mime: Buffer): Promise<Letter | undefined> {
  const m = await PostalMime.parse(mime), head = (k: string) => m.headers.filter((h) => h.key === k).map((h) => h.value.toLowerCase())
  // Exactly one From header with exactly one address. Anything else is a trick or a broken program.
  if (head('from').length !== 1 || head('from')[0].length > 1000 || !m.from?.address || addressParser(head('from')[0]).filter((a) => a.address || a.group).length !== 1 || addressParser(head('from')[0])[0].group) return
  const from = clean(m.from.address)
  if (addressError(from)) return
  // The database cannot hold a NUL, and a mail that cannot be stored would come back forever.
  const bare = (s: string) => s.replace(/\u0000/g, ''), plain = bare(m.text ?? words(m.html ?? '')).slice(0, 50_000), list = (l: typeof m.to) => (l ?? []).slice(0, 200).flatMap((a) => ('address' in a && a.address ? [a.address] : ((a as { group?: { address?: string }[] }).group ?? []).map((x) => x.address ?? ''))).map((a) => a.toLowerCase())
  const auto = head('auto-submitted')[0], automatic = (!!auto && !auto.startsWith('no')) || head('precedence').some((v) => /bulk|junk|list|auto_reply/.test(v)) || head('x-autoreply').length > 0 || head('x-autorespond').length > 0 || head('list-id').length > 0 || head('content-type').some((v) => v.startsWith('multipart/report')) || /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)([+._-].*)?@/.test(from)
  return { from, name: safeName(bare(m.from.name ?? '').slice(0, 200)), subject: bare(m.subject ?? '').slice(0, 500), text: plain, messageId: /^<[^<>\s]{3,250}>$/.test(m.messageId ?? '') ? m.messageId : undefined, id: 'u' + sha(m.messageId ? from + m.messageId : mime),
    to: list(m.to), cc: list(m.cc), automatic, answers: /<[^<>\s]{3,250}>/.exec(m.inReplyTo ?? '')?.[0], answer: head('in-reply-to').length > 0 || head('references').length > 0, doubled: SINGLE.some((k) => head(k).length > 1), files: m.attachments.slice(0, 20).map((a) => ({ name: cleanName(a.filename ?? '') || 'קובץ.' + (/^(?:image|video|application)\/(png|jpeg|gif|webp|pdf|mp4)$/.exec(a.mimeType)?.[1] ?? 'bin'), bytes: typeof a.content === 'string' ? Buffer.from(a.content) : new Uint8Array(a.content as ArrayBuffer) })), more: Math.max(0, m.attachments.length - 20) }
}

/** What a passing signature proves: who wrote it, when, which lines it covers, and a fingerprint nobody can change. */
export type Proof = { id: string; at: number; covers: (header: string) => boolean }
/** DMARC, checked here on the raw message instead of trusting a header that a sender could have written.
    Only a signature by the sender's own domain counts. Lines it does not cover can be added by anyone who holds a copy of the mail. */
export async function verified(mime: Buffer, m: Pick<Letter, 'from' | 'doubled'>, resolver?: Resolver): Promise<Proof | undefined> {
  if (m.doubled) return
  const opts = resolver ? { resolver: resolver as any } : {}, dkim = await dkimVerify(mime, opts)
  for (const r of dkim.results.slice(0, 6) as any[]) {
    if (r.status?.result !== 'pass' || !r.signingDomain || r.status.underSized) continue
    const d = (await dmarc({ headerFrom: dkim.headerFrom as any, spfDomains: [], dkimDomains: [{ id: r.id, domain: r.signingDomain }] as any, ...opts } as any)) as any
    if (!d || d.status.result !== 'pass' || String(d.status.header?.from).toLowerCase() !== m.from.split('@')[1]) continue
    const keys = new Set(String(r.signingHeaders?.keys ?? '').toLowerCase().split(':').map((k) => k.trim())), line = (r.signingHeaders?.headers as string[] | undefined)?.find((h) => /^date:/i.test(h))
    return { id: 'v' + sha(Buffer.from(String(r.signature).replace(/\s/g, ''), 'base64')), at: Date.parse(r.signTime ?? line?.slice(5) ?? ''), covers: (h) => keys.has(h) }
  }
}

/** Queues the reply the owner wrote for this address. */
export async function welcome(q: Q, d: { tenant: string; domain: string; now: Date }, audience: string, person: { id?: string; email: string; name: string }, messageId?: string, kind = 'welcome') {
  const s = await studio(q, d.tenant, d.domain), [j] = await q('select slug, subject, body from joins where audience = $1', [audience]), local = localPart(s.handle, j.slug)
  await enqueue(q, d.tenant, kind, toSubscriber({ studio: s.name, address: `${local}@${s.domain}`, exit: `${local}@${s.home}`, to: person.email, name: person.name, subject: j.subject, text: j.body, messageId }), d.now, person.id)
}

/** Puts a person on the list because they wrote. Used for verified mail, and when the owner accepts a held one. */
export async function join(q: Q, d: { tenant: string; domain: string; now: Date }, m: { id: string; email: string; name: string; audience: string; text: string; messageId?: string }): Promise<'joined' | 'returned' | 'grouped' | 'known'> {
  const id = 's' + m.id.slice(0, 20), fresh = await q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ($1, $2, $3, $4, 'active', 'mail', $5) on conflict do nothing returning id", [d.tenant, id, m.email, m.name, d.now])
  const [s] = await q('select id, name, status from subscribers where email = $1 for update', [m.email])
  if (!s) throw new Error('subscriber was not stored')
  let how: 'joined' | 'returned' | 'grouped' | 'known' = fresh.length ? 'joined' : s.status === 'active' ? 'known' : 'returned'
  if (how === 'returned') await q("update subscribers set status = 'active', source = 'mail', joined_at = $2, name = case when name = '' then $3 else name end, ended_at = null, ended_by = null, ended_reason = null where id = $1", [s.id, d.now, m.name])
  if (m.audience !== 'all') { const added = await q('insert into memberships values ($1, $2, $3) on conflict do nothing returning 1', [d.tenant, s.id, m.audience]); if (added.length && how === 'known') how = 'grouped' }
  if (how === 'known') return how
  await q("insert into consents (tenant_id, subscriber_id, email, at, source, body, message_id) values ($1, $2, $3, $4, 'mail', $5, $6)", [d.tenant, s.id, m.email, d.now, m.text, m.messageId ?? null])
  await welcome(q, d, m.audience, { id: s.id, email: m.email, name: s.name || m.name }, m.messageId)
  return how
}
const audit = (q: Q, tenant: string, action: string, detail: object, at: Date) => q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, 'mail', $3, $4)", [tenant, at, action, JSON.stringify(detail)])

/** Whether a signed mail was meant for this address, and is new. A copy of an old mail, or of one sent to someone else, proves nothing. */
export function weigh(m: Letter, proof: Proof | undefined, at: string, now: Date) {
  const age = proof ? now.getTime() - proof.at : NaN, fresh = (hours: number) => age > -36e5 && age < hours * 36e5
  // Our address must be in a line the signature covers. Outlook does not sign the recipients, so there the mail must also be very recent.
  return { fresh, addressed: !!proof && ((m.to.includes(at) && proof.covers('to')) || (m.cc.includes(at) && proof.covers('cc'))), near: !!proof && !proof.covers('to') && fresh(1) && [...m.to, ...m.cc].includes(at) }
}
/** Someone asks for a file. This never adds anyone to the list, and never answers a sender who is not proven. */
async function requested(deps: Deps, at: string, wanted: NonNullable<ReturnType<typeof partsOf>>, mime: Buffer, own: Set<string> | undefined, ours: (from: string) => boolean, now: Date): Promise<Outcome> {
  const { db, domain } = deps, file = await fileAt(db, wanted)
  if (!file || (own && !own.has(file.tenant_id))) return 'unknown'
  const m = await read(mime)
  if (!m || m.automatic || ours(m.from)) return 'ignored'
  if (wantsOut(m.subject, m.text)) return receive(deps, `${wanted.handle}@${at.split('@')[1]}`, mime) // leaving works from every address
  const proof = await verified(mime, m, deps.resolver).catch(() => undefined), { fresh, addressed, near } = weigh(m, proof, at, now)
  const doubt = !proof ? REASONS.sender : !fresh(48) ? REASONS.old : !addressed && !near ? REASONS.hidden : undefined
  const outcome = await db.tenant(file.tenant_id, (q) => serveFile(q, { tenant: file.tenant_id, domain, now }, file.id, { id: sha((proof?.id ?? m.id) + at), email: m.from, name: m.name, messageId: m.messageId, doubt, pass: wanted.pass, answers: m.answers, subject: m.subject, text: m.text }))
  if (outcome !== 'repeat' && outcome !== 'ignored') deps.changed?.(file.tenant_id)
  return outcome
}

export async function receive(deps: Deps, recipient: string, mime: Buffer): Promise<Outcome> {
  const { db, domain } = deps, now = deps.now?.() ?? new Date(), at = clean(recipient), [local, host] = at.split('@')
  // A mail to a studio's own domain counts only for that studio. A domain that was taken off still brings mail in: its address may be printed somewhere.
  const own = host === domain || !host ? undefined : new Set((await db.system((q) => q('select tenant_id from domains where domain = $1 and active_at is not null', [host]))).map((r) => r.tenant_id as string))
  if (host !== domain && !own?.size) return 'unknown'
  const ours = (from: string) => { const h = from.split('@')[1]; return h === domain || (!!own && h === host) }
  const wanted = partsOf(local ?? '')
  if (wanted) return requested(deps, at, wanted, mime, own, ours, now)
  const [target] = await db.system((q) => q('select a.tenant_id, case when g.deleted_at is null then a.audience else \'all\' end as audience from addresses a left join groups g on g.tenant_id = a.tenant_id and g.id = a.audience where local_part = $1', [local]))
  if (!target || (own && !own.has(target.tenant_id))) return 'unknown'
  const m = await read(mime)
  if (!m || ours(m.from)) return 'ignored'
  const tenant = target.tenant_id as string, audience = target.audience as string, d = { tenant, domain, now }
  const leaving = wantsOut(m.subject, m.text), said = (ownText(m.text) || m.subject).slice(0, 1000), proof = m.automatic ? undefined : await verified(mime, m, deps.resolver).catch(() => undefined)
  const { fresh, addressed, near } = weigh(m, proof, at, now)
  const id = sha((proof?.id ?? m.id) + audience)

  const outcome = await db.tenant(tenant, async (q): Promise<Outcome> => {
    // Locked, so a restore that is happening right now is finished first and cannot win over this wish.
    if (leaving && (await q('select status from subscribers where email = $1 for update', [m.from]))[0]?.status !== 'active') {
      // Already taken off by the owner: now it is the person's own wish too, and undo cannot bring them back.
      if (!m.automatic) await q("update subscribers set ended_by = 'person', ended_reason = 'ביקשו הסרה במייל' where email = $1 and status = 'removed' and ended_by = 'owner'", [m.from])
      return 'ignored'
    }
    // Mail nobody vouches for is counted apart, so a forger can neither use up a real person's share nor fill the studio's records.
    if (!proof && !leaving) { const [n] = await q('select count(*)::int as n, count(*) filter (where sender = $1)::int as mine from inbound where not verified and at > $2', [m.from, new Date(now.getTime() - 864e5)]); if (n.mine >= LIMIT.sender || n.n >= LIMIT.unverified) return 'ignored' }
    const seen = await q("insert into inbound (tenant_id, id, at, sender, name, audience, body, outcome, verified) values ($1, $2, $3, $4, $5, $6, $7, 'new', $8) on conflict do nothing returning 1", [tenant, id, now, m.from, m.name, audience, said, !!proof])
    if (!seen.length) return 'repeat'
    const end = async (o: Outcome, reason?: string) => { await q('update inbound set outcome = $2, reason = $3 where id = $1', [id, o, reason ?? null]); await audit(q, tenant, o, { sender: m.from, audience, verified: !!proof, ...(reason ? { reason } : {}) }, now); return o }
    // Leaving is honoured even when the sender cannot be verified: the worst a forger achieves is less mail.
    if (leaving) {
      const gone = m.automatic ? [] : await q("update subscribers set status = 'removed', ended_at = $2, ended_by = 'person', ended_reason = $3 where email = $1 and status = 'active' returning id", [m.from, now, proof ? 'ביקשו הסרה במייל' : 'ביקשו הסרה במייל. לא ניתן היה לאמת את השולח'])
      if (gone.length) await credit(q, gone[0].id, 'left_at', m.answers, now)
      return end(gone.length ? 'removed' : 'ignored')
    }
    if (m.automatic) return end('ignored', 'automatic mail')
    if (!proof) return end('held', REASONS.sender)
    const [mine] = await q("select count(*)::int as n from inbound where verified and sender = $1 and at > $2 and outcome <> 'removed'", [m.from, new Date(now.getTime() - 864e5)])
    if (mine.n > LIMIT.sender) return end('ignored', 'too many from one sender')
    // A copy of a signed mail that someone else received can be sent here again. It is old, or does not name this address.
    if (!fresh(48)) return end('held', REASONS.old)
    if (!addressed && !near) return end('held', REASONS.hidden)
    const [past] = await q("select status from subscribers where email = $1 and status <> 'active'", [m.from])
    if (past && !addressed) return end('held', REASONS.left)
    const [all] = await q("select count(*)::int as n from inbound where outcome in ('joined', 'returned', 'grouped') and at > $1", [new Date(now.getTime() - 36e5)])
    if (all.n >= LIMIT.tenant) return end('held', REASONS.flood)
    // Someone who left and then answers one of our mails ("thank you") is talking, not joining. Only a new mail brings them back.
    if (!(past && m.answer)) { const how = await join(q, d, { id, email: m.from, name: m.name, audience, text: said, messageId: m.messageId }); if (how !== 'known') return end(how) }
    // A message to the studio. The owner gets it and can answer the person directly.
    if (m.answer) { const [p] = await q('select id from subscribers where email = $1', [m.from]); if (p) await credit(q, p.id, 'replied_at', m.answers, now) }
    const [passed] = await q("select count(*)::int as n from inbound where outcome = 'forwarded' and at > $1", [new Date(now.getTime() - 864e5)])
    if (passed.n >= LIMIT.forward) return end('ignored', 'too many forwarded')
    const s = await studio(q, tenant, domain)
    await enqueue(q, tenant, 'forward', toOwner({ name: 'Laiby', email: `${s.handle}@${domain}` }, s.owner, m.subject || `הודעה מ־${m.name || m.from}`, `${m.name ? m.name + ' ' : ''}(${m.from}) כתב/ה לרשימה:\n\n${m.text.slice(0, 20_000)}`, { email: m.from }), now)
    return end('forwarded')
  })
  if (outcome !== 'repeat' && outcome !== 'ignored') deps.changed?.(tenant)
  return outcome
}

/** The words of a mail are kept only while they are needed; the consent record has its own copy. */
export const tidy = (db: Database, now = new Date()) => db.system(async (q) => {
  const old = (days: number) => new Date(now.getTime() - days * 864e5)
  await q("update inbound set body = null, name = '' where at < $1 and body is not null", [old(30)])
  await q("update inbound set outcome = 'expired' where at < $1 and outcome = 'held'", [old(30)])
  await q("update file_requests r set outcome = 'failed' from outbox o where o.id = r.outbox_id and r.outcome = 'sent' and o.status in ('failed', 'cancelled')")
  await q('delete from ticket_files where line_id is null and at < $1', [old(1)])
  await q('delete from faces where loose_at < $1', [old(1)])
  await q("update ticket_files f set bytes = null from ticket_lines l join tickets t on t.id = l.ticket_id where f.line_id = l.id and f.bytes is not null and t.status = 'closed' and t.closed_at < case when f.stranger then $2::timestamptz else $1::timestamptz end", [old(90), old(7)])
  await q("delete from tickets where status = 'spam' and updated_at < $1", [old(30)])
  await q("delete from outbox where status in ('sent', 'failed', 'cancelled') and created_at < $1", [old(90)])
  await q("delete from file_requests where (outcome in ('ignored', 'refused') or (outcome = 'asked' and used_at is null)) and at < $1", [old(30)])
  for (const f of await q('delete from fields where deleted_at < $1 returning tenant_id, id', [old(30)])) await q('update subscribers set extra = extra - $2::text where tenant_id = $1 and extra ? $2', [f.tenant_id, f.id])
  // Deleted thirty days ago: gone for good. The row stays, because its address may be printed somewhere.
  await q('update files set bytes = null, size = 0 where deleted_at < $1 and bytes is not null', [old(30)])
  await q('with gone as (update groups set purged_at = $2 where deleted_at < $1 and purged_at is null returning tenant_id, id) delete from memberships m using gone where m.tenant_id = gone.tenant_id and m.group_id = gone.id', [old(30), now])
  await q("delete from campaigns where status = 'draft' and deleted_at < $1", [old(30)])
  await q('delete from sessions where expires_at < $1 or seen_at < $2', [now, old(1)]); await q('delete from invitations where expires_at < $1', [now]); await q('delete from browsers where at < $1', [old(400)]); await q('delete from login_codes where created_at < $1', [old(1)])
})
