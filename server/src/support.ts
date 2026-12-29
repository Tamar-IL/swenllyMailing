/** A message from an owner to the people who run Laiby. It becomes a ticket on their screen; no mail is sent to them. See tickets.ts. */
import type { Q } from './db.ts'
import { FILE_GONE, fileIds } from './tickets.ts'
import { Problem, studio } from './studio.ts'

export const SUPPORT_MAX = 4000
const word = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '')
export async function askSupport(q: Q, d: { tenant: string; domain: string; by?: { id: string; email: string } }, input: { id?: unknown; text?: unknown; page?: unknown; files?: unknown }, now: Date): Promise<void> {
  const id = word(input.id, 81), text = word(input.text, SUPPORT_MAX + 1), page = word(input.page, 60), files = fileIds(input.files)
  if (!/^[\w-]{1,80}$/.test(id)) throw new Problem('מזהה לא תקין', 400)
  if (!text) throw new Problem('ההודעה ריקה', 400)
  if (text.length > SUPPORT_MAX) throw new Problem('ההודעה ארוכה מדי', 400)
  const [n] = await q('select count(*)::int as n from support where at > $1', [new Date(now.getTime() - 36e5)])
  if (n.n >= 10) throw new Problem('נשלחו הרבה הודעות. אפשר לנסות שוב בעוד שעה', 429)
  const s = await studio(q, d.tenant, d.domain)
  // The same message sent twice, after a lost connection, is one message.
  if (!(await q('insert into support (tenant_id, id, at, page, body, email, name, by, files) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id', [d.tenant, id, now, page, text, d.by?.email ?? s.owner, s.name, d.by?.id ?? null, files]).catch((e) => { throw e?.code === 'LF001' ? new Problem(FILE_GONE, 400) : e })).length) return
  await q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $4, 'support', $3)", [d.tenant, now, JSON.stringify({ id, page }), d.by?.id ?? 'owner'])
}
