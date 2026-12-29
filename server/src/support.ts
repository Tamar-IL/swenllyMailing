/** A message from an owner to the people who run Laiby. It is kept here, and mailed to the support address. */
import type { Q } from './db.ts'
import { enqueue, toOwner } from './mail.ts'
import { Problem, studio } from './studio.ts'

export const SUPPORT_MAX = 4000
const word = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '')
export async function askSupport(q: Q, d: { tenant: string; domain: string; to: string; by?: { id: string; email: string } }, input: { id?: unknown; text?: unknown; page?: unknown }, now: Date): Promise<void> {
  const id = word(input.id, 81), text = word(input.text, SUPPORT_MAX + 1), page = word(input.page, 60)
  if (!/^[\w-]{1,80}$/.test(id)) throw new Problem('מזהה לא תקין', 400)
  if (!text) throw new Problem('ההודעה ריקה', 400)
  if (text.length > SUPPORT_MAX) throw new Problem('ההודעה ארוכה מדי', 400)
  const [n] = await q('select count(*)::int as n from support where at > $1', [new Date(now.getTime() - 36e5)])
  if (n.n >= 10) throw new Problem('נשלחו הרבה הודעות. אפשר לנסות שוב בעוד שעה', 429)
  // The same message sent twice, after a lost connection, is one message.
  if (!(await q('insert into support (tenant_id, id, at, page, body) values ($1, $2, $3, $4, $5) on conflict do nothing returning id', [d.tenant, id, now, page, text])).length) return
  const s = await studio(q, d.tenant, d.domain)
  const from = d.by?.email ?? s.owner
  await enqueue(q, d.tenant, 'support', toOwner({ name: 'Laiby', email: `laiby@${d.domain}` }, d.to, `הודעה לתמיכה: ${s.name}`, `${text}\n\n---\nסטודיו: ${s.name} (${s.handle})\nמסך: ${page || 'לא ידוע'}\nתשובה למייל הזה מגיעה אל ${from}`, { name: s.name, email: from }), now)
  await q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $4, 'support', $3)", [d.tenant, now, JSON.stringify({ id, page }), d.by?.id ?? 'owner'])
}
