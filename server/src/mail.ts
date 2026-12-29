/** Building outgoing mail, the queue that sends it, and the providers that carry it. */
import { EXIT, fill } from '../../app/src/data/join.ts'
import { bytesOf } from './files.ts'
import { answerBytes } from './tickets.ts'
import type { Database, Q } from './db.ts'

export type Mail = { from: { name: string; email: string }; to: string; replyTo?: { name?: string; email: string }; subject: string; text: string; html: string; headers?: Record<string, string>; /** The same key means the same mail: the provider refuses a second copy and names it in its reports. */ key?: string; /** Which of the studio's files go along. Their bytes are read just before the send. */ files?: { id: string; name: string }[]; attachments?: { name: string; content: string }[] }
/** Sends one mail and returns the provider's id for it. `Refused` means that trying again cannot help. */
export type Provider = (m: Mail) => Promise<string>
export class Refused extends Error {}
/** The provider took nothing: no connection, no credit, or too fast. Safe to try again later. */
export class Busy extends Error {}
/** The provider took nothing because this sender's own domain does not work now. Only this studio waits. */
export class Unready extends Error {}
/** Nobody knows whether it was sent. A report usually tells within minutes, so the next try waits for that. */
export class Unsure extends Error {}
/** The domain is looked at in the next round. What the provider said counts as the first miss. */
export const doubt = (db: Database, tenant: string, email: string) => db.system((q) => q("update domains set checked_at = 'epoch', fails = greatest(fails, 1) where tenant_id = $1 and domain = $2 and status = 'active'", [tenant, email.split('@')[1] ?? '']))

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim()
/** Plain and light on purpose: no images, no links, nothing a filtered connection could block. */
const page = (body: string, foot: string) => `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><body style="margin:0;padding:24px 16px;font-family:Arial,sans-serif;font-size:16px;line-height:1.75;color:#003e35"><div style="max-width:560px;margin:0 auto"><div style="white-space:pre-line">${esc(body)}</div>${foot ? `<p style="margin:28px 0 0;padding-top:14px;border-top:1px solid #dce6df;font-size:13px;color:#536b64">${esc(foot)}</p>` : ''}</div></body></html>`

/** A studio may lose its own domain, and then answers to it are lost too. So the way out also names our address, which always works. */
export const orTo = (exit: string | undefined, address: string) => (exit && exit !== address ? ` או כתבו אל ${exit}` : '')
/** Every mail to a subscriber is built here, so none can leave without the way out. */
export function toSubscriber(m: { studio: string; address: string; /** Where the mail program's own "unsubscribe" writes. */ exit?: string; to: string; name: string; subject: string; text: string; messageId?: string }): Mail {
  const body = fill(m.text, m.name).trim(), foot = `${m.studio} · ${EXIT}${orTo(m.exit, m.address)}`
  return {
    from: { name: oneLine(m.studio), email: m.address }, to: m.to, replyTo: { name: oneLine(m.studio), email: m.address }, subject: oneLine(fill(m.subject, m.name)),
    text: `${body}\n\n--\n${foot}`, html: page(body, foot),
    headers: { 'List-Unsubscribe': `<mailto:${m.exit ?? m.address}?subject=${encodeURIComponent('הסרה')}>`, 'Auto-Submitted': 'auto-replied', ...(m.messageId ? { 'In-Reply-To': m.messageId, References: m.messageId } : {}) },
  }
}
/** An answer to someone who asked for a file. They may not be on the list, so there is nothing to leave; the line says why it came. */
export const toRequester = (m: { studio: string; address: string; replyTo?: string; to: string; subject: string; text: string; messageId?: string }): Mail => {
  const name = oneLine(m.studio), foot = `${name} · המייל נשלח כי הגיעה בקשה מהכתובת הזאת`
  return { from: { name, email: m.address }, to: m.to, replyTo: { name, email: m.replyTo ?? m.address }, subject: oneLine(m.subject), text: `${m.text}\n\n--\n${foot}`, html: page(m.text, foot), headers: { 'Auto-Submitted': 'auto-replied', ...(m.messageId ? { 'In-Reply-To': m.messageId, References: m.messageId } : {}) } }
}
export const toOwner = (from: Mail['from'], to: string, subject: string, text: string, replyTo?: Mail['replyTo']): Mail => ({ from, to, replyTo, subject: oneLine(subject).slice(0, 200), text, html: page(text, ''), headers: { 'Auto-Submitted': 'auto-generated' } })

export const enqueue = async (q: Q, tenant: string | null, kind: string, mail: Mail, now: Date, subscriber?: string): Promise<string> => (await q('insert into outbox (tenant_id, subscriber_id, kind, mail, next_at, created_at) values ($1, $2, $3, $4, $5, $5) returning id', [tenant, subscriber ?? null, kind, JSON.stringify(mail), now]))[0].id

/** The files of a mail with their bytes, or nothing when one of them is gone. */
export async function attach(files: { id: string; name: string }[], read: (id: string) => Promise<string | undefined>): Promise<{ name: string; content: string }[] | undefined> {
  const out: { name: string; content: string }[] = []
  for (const f of files) { const content = await read(f.id); if (!content) return; out.push({ name: f.name, content }) }
  return out
}

const TRIES = 6, LEASE = 2 * 6e4
/** Sends what is due. A row is claimed before the provider is called, so two workers never take the same one.
    If the process dies during a send, the row is tried again after the lease: a rare second copy is better than a lost reply. */
export async function flush(db: Database, send: Provider, now = new Date()): Promise<number> {
  const due = await db.system((q) => q(`with due as materialized (select id as this from outbox where status in ('queued', 'sending') and next_at <= $1 order by (kind = 'login') desc, id limit 20 for update skip locked) update outbox set status = 'sending', tries = tries + 1, next_at = $2 from due where id = this returning id, tenant_id, subscriber_id, kind, mail, tries, created_at`, [now, new Date(now.getTime() + LEASE)]))
  const read = new Map<string, Promise<string | undefined>>() // many people asking for one file share one copy in memory
  await Promise.all(due.map(async (m) => {
    const done = (status: string, extra: { id?: string; error?: string; at?: Date } = {}) => db.system((q) => q("update outbox set status = $2, provider_id = $3, error = $4, next_at = coalesce($5, next_at) where id = $1 and status = 'sending'", [m.id, status, extra.id ?? null, extra.error ?? null, extra.at ?? null]))
    // Someone who left between the queue and the send gets nothing.
    if (m.subscriber_id && !(await db.system((q) => q("select 1 from subscribers where tenant_id = $1 and id = $2 and status = 'active'", [m.tenant_id, m.subscriber_id]))).length) return done('cancelled')
    const { files, ...mail } = m.mail as Mail
    try {
      if (files?.length) {
        const found = await attach(files, (id) => { const k = m.tenant_id + '/' + id; return read.get(k) ?? read.set(k, m.kind === 'ticket' ? answerBytes(db, id) : bytesOf(db, m.tenant_id, id)).get(k)! })
        if (!found) return done('cancelled') // deleted a moment ago
        mail.attachments = found
      }
      await done('sent', { id: await send(mail) })
    } catch (e) {
      const error = (e as Error).message.slice(0, 300)
      // The provider took nothing from anyone. That is not this mail's fault, so it waits up to a day instead of using up its tries.
      if (e instanceof Busy && now.getTime() - m.created_at.getTime() < (m.kind === 'login' ? 15 * 6e4 : 864e5)) { await db.system((q) => q("update outbox set status = 'queued', tries = tries - 1, error = $2, next_at = $3 where id = $1 and status = 'sending'", [m.id, error, new Date(now.getTime() + (m.kind === 'login' ? 15e3 : 5 * 6e4))])); return }
      if (e instanceof Unready && now.getTime() - m.created_at.getTime() < 864e5) { await doubt(db, m.tenant_id, mail.from.email); await db.system((q) => q("update outbox set status = 'queued', tries = tries - 1, error = $2, next_at = $3 where id = $1 and status = 'sending'", [m.id, error, new Date(now.getTime() + 5 * 6e4)])); return }
      const last = e instanceof Refused || m.tries >= TRIES
      if (last) console.error(`mail ${m.id} (${m.kind}) was not sent: ${error}`)
      await done(last ? 'failed' : 'queued', { error, at: new Date(now.getTime() + 15e3 * 4 ** (m.tries - 1)) })
    }
  }))
  return due.length
}

export const OFFLINE = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']
/** Who opened or clicked is never asked for. Brevo honours this once "per-contact tracking consent" is on in the account; see deploy/README.md. */
export const brevo = (key: string): Provider => async (m) => {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', signal: AbortSignal.timeout(m.attachments ? 6e4 : 15e3), headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: m.from, to: [{ email: m.to, contactPixelTrackingConsent: false }], replyTo: m.replyTo, subject: m.subject, htmlContent: m.html, textContent: m.text, ...(m.attachments ? { attachment: m.attachments } : {}), headers: { ...m.headers, ...(m.key ? { idempotencyKey: m.key } : {}) }, ...(m.key ? { tags: [m.key] } : {}) }) })
    .catch((e) => { const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code; throw OFFLINE.includes(code) ? new Busy(`Brevo cannot be reached: ${code}`) : e })
  if (r.ok) return ((await r.json()) as { messageId: string }).messageId
  const said = (await r.text()).slice(0, 200), why = `Brevo ${r.status}: ${said}`
  if (m.key && said.includes('duplicate_parameter')) return '' // an earlier try did arrive
  throw [401, 402, 403, 429].includes(r.status) ? new Busy(why) : r.status >= 400 && r.status < 500 && r.status !== 408 ? new Refused(why) : new Error(why)
}
/** For development: prints the mail instead of sending it. */
export const printer: Provider = async (m) => { console.log(`\n--- mail to ${m.to} (not sent) ---\n${m.subject}\n\n${m.text}${(m.attachments ?? []).map((a) => `\n[${a.name}]`).join('')}\n---`); return 'printed-' + Date.now() }
