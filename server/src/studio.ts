import type { Q, Row } from './db.ts'

/** A refusal the owner can read. */
export class Problem extends Error { status: number; /** Tells the screen what to ask for: `again`, `second` or `setup`. */ code?: string; constructor(message: string, status = 422, code?: string) { super(message); this.status = status; this.code = code } }
/** Who acts, when, and where the site is. `base` is the public address, for pictures in mail. */
export type Day = { tenant: string; domain: string; now: Date; base?: string; /** Keys the fingerprints of whoever was erased. */ secret?: string; /** The person who acts. Tests by mail go to them. */ by?: { id: string; email: string } }
/** `domain` is the one people see: the studio's own when it is connected, or else ours. `home` is always ours, and always works. */
export async function studio(q: Q, tenant: string, home: string) {
  const [t] = await q("select t.id, t.name, t.handle, t.owner_email, d.domain from tenants t left join domains d on d.tenant_id = t.id and d.status = 'active' where t.id = $1", [tenant])
  return { id: t.id as string, name: t.name as string, handle: t.handle as string, owner: t.owner_email as string, domain: (t.domain ?? home) as string, home }
}
export const TOO_LATE = 'כבר אי אפשר לשחזר את זה'
/** Names who acts for the rest of this transaction. The database writes it on every record that changes. */
export const act = (q: Q, by?: string) => q("select set_config('app.actor', $1, true)", [by ?? ''])
/** Who added a record and who changed it last. */
export const made = (r: Row) => ({ ...(r.created_by ? { by: r.created_by as string } : {}), ...(r.edited_at ? { edited: { at: (r.edited_at as Date).toISOString(), by: r.edited_by as string } } : {}) })
