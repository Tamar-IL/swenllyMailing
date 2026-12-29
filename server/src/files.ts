/** Files people ask for by mail. The rules of docs/research/03 (section 2) are kept here:
    the sender must be proven, the file is chosen by the address alone, it goes only to that sender, someone who is
    not on the list first answers once, everything is limited, and every decision is written down. */
import { isYoung, YOUNG } from './opening.ts'
import { createHash, randomBytes } from 'node:crypto'
import { cleanName, cleanTitle, fileAddress, fileError, MAIL_MAX, titleOf, type FileRequest, type SharedFile } from '../../app/src/data/files.ts'
import { REFUSED } from '../../app/src/data/roles.ts'
import { MAILBOXES } from '../../app/src/data/domain.ts'
import { subjectIn } from '../../app/src/data/campaign.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import type { Database, Q } from './db.ts'
import { enqueue, toOwner, toRequester } from './mail.ts'
import { keepsFrom } from '../../app/src/data/trash.ts'
import { act, made, Problem, studio, TOO_LATE } from './studio.ts'

const ROOM = 200 * 2 ** 20, MANY = 200
/** `guests` and `house` are a day's room for people who are not on the list, in all and from one private mail domain: whoever owns a domain owns endless addresses, and all studios share one sending quota. */
export const FILE_LIMIT = { person: 10, asked: 3, strangers: 100, guests: 300, house: 20, unverified: 5, doubtful: 300, file: 3000, tenant: 10_000 }
const HOLD = 48 * 36e5
/** Five random bits a letter: 16 letters are far beyond guessing. */
const code = (n: number) => [...randomBytes(n)].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')
const print = (s: string) => createHash('sha256').update(s).digest('hex')
const audit = (q: Q, tenant: string, actor: string, action: string, detail: object, at: Date) => q('insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $3, $4, $5)', [tenant, at, actor, action, JSON.stringify(detail)])

/* The owner's side */
/** Stores a file, or a new version of one: the address stays, so mail that was already sent leads to the new version. */
export async function storeFile(q: Q, tenant: string, f: { id: string; name: string; bytes: Buffer }, now: Date, by = 'owner', replace = true): Promise<{ id: string }> {
  const name = cleanName(f.name), bad = fileError(name, f.bytes.length)
  if (!/^[\w-]{4,60}$/.test(f.id)) throw new Problem('מזהה לא תקין', 400)
  if (bad) throw new Problem(bad)
  await q('select pg_advisory_xact_lock(hashtext($1))', ['files ' + tenant]) // two uploads at once must not both take the last room
  const [old] = await q('select deleted_at from files where id = $1', [f.id]), [all] = await q('select count(*) filter (where deleted_at is null)::int as n, coalesce(sum(size), 0)::float8 as used from files where bytes is not null and id <> $1', [f.id])
  if (old?.deleted_at) throw new Problem('הקובץ נמחק. אפשר לשחזר אותו מסל המחזור')
  if (old && !replace) throw new Problem(REFUSED, 403)
  if (all.n >= MANY || all.used + f.bytes.length > ((await isYoung(q, tenant)) ? YOUNG.room : ROOM)) throw new Problem('אין מקום לקבצים נוספים. אפשר למחוק קבצים ישנים, גם מסל המחזור', 413)
  await act(q, by)
  if (old) await q('update files set name = $2, size = $3, bytes = $4, updated_at = $5 where id = $1', [f.id, name, f.bytes.length, f.bytes, now])
  else await q('insert into files (tenant_id, id, code, title, name, size, bytes, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $8)', [tenant, f.id, code(16), titleOf(name), name, f.bytes.length, f.bytes, now])
  await audit(q, tenant, by, old ? 'replaceFile' : 'addFile', { id: f.id, name, size: f.bytes.length }, now)
  return { id: f.id }
}
export async function renameFile(q: Q, id: string, raw: string) {
  const title = cleanTitle(raw)
  if (!title) throw new Problem('חסר שם לקובץ')
  await q('update files set title = $2 where id = $1 and deleted_at is null', [id, title])
}
export async function deleteFile(q: Q, id: string, now: Date, by?: string) {
  const [c] = await q("select title from campaigns where status in ('scheduled', 'sending') and content @> $1::jsonb limit 1", [JSON.stringify([{ type: 'file', file: id }])])
  if (c) throw new Problem(`הקובץ נמצא בדיוור ״${c.title}״ שעוד לא נשלח`)
  await q('update files set deleted_at = $2, deleted_by = $3 where id = $1 and deleted_at is null', [id, now, by ?? null])
}
export async function restoreFile(q: Q, tenant: string, id: string, now: Date) {
  await q('select pg_advisory_xact_lock(hashtext($1))', ['files ' + tenant])
  const [n] = await q('select count(*)::int as n from files where deleted_at is null'); if (n.n >= MANY) throw new Problem('אין מקום לקבצים נוספים. אפשר למחוק קבצים ישנים', 413)
  if (!(await q('update files set deleted_at = null, deleted_by = null where id = $1 and bytes is not null and deleted_at > $2 returning 1', [id, keepsFrom(now)])).length) throw new Problem(TOO_LATE, 404)
}
export async function filesFor(q: Q): Promise<{ files: SharedFile[]; requests: FileRequest[] }> {
  const files = await q("select id, code, title, name, size, updated_at, created_by, edited_by, edited_at, (select count(*)::int from (select r.email from file_requests r left join outbox o on o.id = r.outbox_id where r.tenant_id = files.tenant_id and r.file_id = files.id and r.outcome = 'sent' and coalesce(o.status, 'sent') not in ('failed', 'cancelled') union select d.email from deliveries d join campaigns c on c.tenant_id = d.tenant_id and c.id = d.campaign_id where c.tenant_id = files.tenant_id and d.status in ('sent', 'delivered') and c.content @> jsonb_build_array(jsonb_build_object('type', 'file', 'file', files.id)) and exists (select 1 from jsonb_array_elements(c.content) b where b->>'file' = files.id and b->>'ask' is null)) people) as got from files where deleted_at is null order by created_at desc, id")
  // A mail that could not be sent is shown as such, not as a file that arrived.
  const requests = await q("select r.id, r.file_id, r.email, r.name, r.at, r.reason, case when r.outcome = 'sent' and o.status in ('failed', 'cancelled') then 'failed' else r.outcome end as outcome from file_requests r join files f on f.tenant_id = r.tenant_id and f.id = r.file_id left join outbox o on o.id = r.outbox_id where f.deleted_at is null and r.outcome <> 'ignored' order by r.at desc, r.id limit 2000")
  return { files: files.map(({ updated_at, created_by, edited_by, edited_at, ...f }) => ({ ...f, updated: updated_at.toISOString(), ...made({ created_by, edited_by, edited_at }) }) as SharedFile), requests: requests.map((r) => ({ id: r.id, file: r.file_id, email: r.email, name: r.name, at: r.at.toISOString(), outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}) })) }
}

/** The files a mail speaks of: attached to it, or asked for by a button. */
export type Files = Map<string, { id: string; title: string; address: string; name: string; size: number }>
export async function filesIn(q: Q, tenant: string, content: Block[], s: { handle: string; domain: string }): Promise<Files> {
  const ids = content.flatMap((b) => (b.type === 'file' && b.file ? [b.file] : []))
  return new Map(ids.length ? (await q('select id, title, code, name, size from files where tenant_id = $1 and id = any($2) and deleted_at is null', [tenant, ids])).map((f) => [f.id, { id: f.id, title: f.title, address: fileAddress(s, f.code), name: f.name, size: f.size }]) : [])
}
/** Those that travel inside the mail, each once. */
export const attachedIn = (content: Block[], files?: Files) => [...new Set(content.flatMap((b) => (b.type === 'file' && b.file && !b.ask ? [b.file] : [])))].flatMap((id) => files?.get(id) ?? [])
/** A mail cannot be approved with a file that is gone, or with more than a mailbox will take. */
export async function needFiles(q: Q, tenant: string, content: Block[]) {
  const there = await filesIn(q, tenant, content, { handle: '', domain: '' })
  if (content.some((b) => b.type === 'file' && !there.has(b.file!))) throw new Problem(`הקובץ בדיוור ״${subjectIn(content)}״ נמחק. יש לבחור קובץ אחר`)
  if (attachedIn(content, there).reduce((n, f) => n + f.size, 0) > MAIL_MAX) throw new Problem('הקבצים המצורפים גדולים מדי יחד. אפשר לצרף עד 7MB, ולשלוח את השאר לפי בקשה')
}
export const bytesOf = async (db: Database, tenant: string, id: string): Promise<string | undefined> => {
  const [f] = await db.system((q) => q('select bytes from files where tenant_id = $1 and id = $2 and deleted_at is null', [tenant, id]))
  return f?.bytes ? Buffer.from(f.bytes).toString('base64') : undefined
}

/* The automation */
/** Splits `egoz+code` and `egoz+code.pass`. With the longest handle (30) this is exactly the 64 letters allowed before the @. */
export const partsOf = (local: string) => { const m = /^([a-z0-9-]{2,30})\+([a-z2-7]{16})(?:\.([a-z2-7]{16}))?$/.exec(local); return m ? { handle: m[1], code: m[2], pass: m[3] as string | undefined } : undefined }
export const fileAt = async (db: Database, p: { handle: string; code: string }) => (await db.system((q) => q('select f.tenant_id, f.id from files f join tenants t on t.id = f.tenant_id where f.code = $1 and t.handle = $2', [p.code, p.handle])))[0] as { tenant_id: string; id: string } | undefined

export type Asked = { id: string; email: string; name: string; messageId?: string; /** Why the sender is not proven, when that is so. */ doubt?: string; pass?: string; /** The mail this one answers, and its words. */ answers?: string; subject?: string; text?: string }
/** Decides about one request. Nothing the mail says is used, except who proved to have sent it. */
export async function serveFile(q: Q, d: { tenant: string; domain: string; now: Date }, file: string, m: Asked): Promise<'sent' | 'asked' | 'refused' | 'ignored' | 'repeat' | 'forwarded'> {
  const since = (h: number) => new Date(d.now.getTime() - h * 36e5), { tenant, now } = d
  await q('select pg_advisory_xact_lock(hashtext($1))', ['asks ' + tenant]) // requests to one studio wait for each other, so the limits hold
  if (m.doubt) {
    // Counted apart, so a forger cannot use up a real person's share.
    const [n] = await q('select count(*) filter (where email = $1)::int as mine, count(*)::int as n from file_requests where not verified and at > $2', [m.email, since(24)])
    if (n.mine >= FILE_LIMIT.unverified || n.n >= FILE_LIMIT.doubtful) return 'ignored'
  }
  if (!(await q("insert into file_requests (tenant_id, id, file_id, email, name, at, verified, outcome) values ($1, $2, $3, $4, $5, $6, $7, 'ignored') on conflict do nothing returning 1", [tenant, m.id, file, m.email, m.name, now, !m.doubt])).length) return 'repeat'
  const end = async (outcome: 'sent' | 'asked' | 'refused' | 'ignored', o: { reason?: string; outbox?: string; pass?: string; how?: string } = {}) => {
    await q('update file_requests set outcome = $2, reason = $3, outbox_id = $4, pass = $5 where id = $1', [m.id, outcome, o.reason ?? null, o.outbox ?? null, o.pass ? print(o.pass) : null])
    await audit(q, tenant, 'mail', 'file.' + outcome, { file, sender: m.email, verified: !m.doubt, ...(o.how ? { allowed: o.how } : {}), ...(o.reason ? { reason: o.reason } : {}) }, now)
    return outcome
  }
  if (m.doubt) return end('refused', { reason: m.doubt })
  const [n] = await q("select count(*) filter (where email = $1 and at > $2)::int as mine, count(*) filter (where email = $1 and at > $2 and outcome = 'asked')::int as asked, count(*) filter (where file_id = $3 and at > $4)::int as file, count(*) filter (where outcome = 'asked' and at > $4)::int as strangers, count(*) filter (where at > $2)::int as n from file_requests where verified and id <> $5", [m.email, since(24), file, since(1), m.id])
  if (n.mine >= FILE_LIMIT.person) return end('ignored', { reason: 'too many from one sender' })
  if (n.file >= FILE_LIMIT.file || n.n >= FILE_LIMIT.tenant) return end('refused', { reason: 'הגיעו בקשות רבות בזמן קצר' })
  const [f] = await q('select title, name, code, deleted_at from files where id = $1', [file])
  const [on] = await q("select id from subscribers where email = $1 and status = 'active'", [m.email])
  const s = await studio(q, tenant, d.domain), base = { studio: s.name, to: m.email, messageId: m.messageId, address: `${s.handle}@${s.domain}` }
  // "Thank you" to a mail that brought a file is a message to the owner. It asks for nothing, and does not put anyone on the list.
  if (!m.pass && m.answers && (await q("select 1 from outbox where provider_id = $1 and kind = 'file'", [m.answers])).length) {
    await enqueue(q, tenant, 'forward', toOwner({ name: 'Laiby', email: `${s.handle}@${d.domain}` }, s.owner, m.subject || `הודעה מ־${m.name || m.email}`, `${m.name ? m.name + ' ' : ''}(${m.email}) השיב/ה למייל עם הקובץ:\n\n${(m.text ?? '').slice(0, 20_000)}`, { email: m.email }), now)
    await end('ignored', { reason: 'answer' }); return 'forwarded'
  }
  // The pass went to one mailbox. Only a mail from there, within two days and once, can use it.
  const passed = !on && !!m.pass && (await q("update file_requests set used_at = $4 where pass = $1 and email = $2 and file_id = $3 and used_at is null and at > $5 returning 1", [print(m.pass), m.email, file, now, since(HOLD / 36e5)])).length > 0
  if (!on && !passed) {
    const house = m.email.split('@')[1], [g] = await q("select count(*)::int as n, count(*) filter (where split_part(email, '@', 2) = $2)::int as house from file_requests where at > $1 and outcome = 'asked'", [since(24), house])
    if (!MAILBOXES.includes(house) && g.house >= FILE_LIMIT.house) return end('ignored', { reason: 'too many from one domain' })
    if (g.n >= FILE_LIMIT.guests || n.strangers >= FILE_LIMIT.strangers) return end('refused', { reason: 'הגיעו בקשות רבות בזמן קצר' })
    if (n.asked >= FILE_LIMIT.asked) return end('ignored', { reason: 'too many from one sender' })
    if (f.deleted_at) return end('ignored', { reason: 'deleted' })
    const pass = code(16), outbox = await enqueue(q, tenant, 'file', toRequester({ ...base, replyTo: fileAddress(s, `${f.code}.${pass}`), subject: `עוד צעד אחד: ״${f.title}״`, text: `ביקשת את ״${f.title}״.\n\nכדי לקבל אותו צריך רק להשיב למייל הזה. אין צורך לכתוב דבר, והקובץ יגיע מיד.\n\nלא ביקשת? אפשר להתעלם.` }), now)
    return end('asked', { outbox, pass })
  }
  const how = on ? 'list' : 'confirmed', replyTo = on ? undefined : fileAddress(s, f.code)
  if (f.deleted_at) { await enqueue(q, tenant, 'file', toRequester({ ...base, replyTo, subject: `״${f.title}״ כבר לא זמין`, text: `הקובץ ״${f.title}״ הוסר ואינו זמין יותר.\n\nאפשר להשיב למייל הזה ולשאול.` }), now, on?.id); return end('refused', { reason: 'הקובץ נמחק', how }) }
  return end('sent', { how, outbox: await enqueue(q, tenant, 'file', { ...toRequester({ ...base, replyTo, subject: `הקובץ שביקשת: ״${f.title}״`, text: `הקובץ ״${f.title}״ מצורף למייל הזה.` }), files: [{ id: file, name: f.name }] }, now, on?.id) })
}
