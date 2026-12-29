import type { Q } from './db.ts'

/** A refusal the owner can read. */
export class Problem extends Error { status: number; constructor(message: string, status = 422) { super(message); this.status = status } }
/** Who acts, when, and where the site is. `base` is the public address, for pictures in mail. */
export type Day = { tenant: string; domain: string; now: Date; base?: string }
/** `domain` is the one people see: the studio's own when it is connected, or else ours. `home` is always ours, and always works. */
export async function studio(q: Q, tenant: string, home: string) {
  const [t] = await q("select t.id, t.name, t.handle, t.owner_email, d.domain from tenants t left join domains d on d.tenant_id = t.id and d.status = 'active' where t.id = $1", [tenant])
  return { id: t.id as string, name: t.name as string, handle: t.handle as string, owner: t.owner_email as string, domain: (t.domain ?? home) as string, home }
}
