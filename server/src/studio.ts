import type { Q } from './db.ts'

/** A refusal the owner can read. */
export class Problem extends Error { status: number; constructor(message: string, status = 422) { super(message); this.status = status } }
/** Who acts, when, and where the site is. `base` is the public address, for pictures in mail. */
export type Day = { tenant: string; domain: string; now: Date; base?: string }
export async function studio(q: Q, tenant: string, domain: string) { const [t] = await q('select id, name, handle, owner_email from tenants where id = $1', [tenant]); return { id: t.id as string, name: t.name as string, handle: t.handle as string, owner: t.owner_email as string, domain } }
