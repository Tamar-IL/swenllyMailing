/** Pictures the owner puts in a mail. Mail programs do not show pictures that are written into the mail, so they are read from here. */
import { isYoung, YOUNG } from './opening.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { Database, Q } from './db.ts'
import { Problem } from './studio.ts'

const ROOM = 300 * 2 ** 20
/** What the bytes are, whatever the sender called them. */
export const kindOf = (b: Buffer) => (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png' : b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg' : undefined)
export async function store(q: Q, tenant: string, bytes: Buffer, now: Date) {
  const type = kindOf(bytes), hash = createHash('sha256').update(bytes).digest('hex')
  if (!type) throw new Problem('הקובץ אינו תמונה', 400)
  const [old] = await q('select id from media where hash = $1', [hash])
  if (old) return `/media/${old.id}`
  const [used] = await q('select coalesce(sum(length(bytes)), 0)::float8 as n from media')
  if (used.n + bytes.length > ((await isYoung(q, tenant)) ? YOUNG.room : ROOM)) throw new Problem('אין מקום לתמונות נוספות', 413)
  await q('insert into media (id, tenant_id, hash, type, bytes, created_at) values ($1, $2, $3, $4, $5, $6) on conflict do nothing', [randomBytes(16).toString('base64url'), tenant, hash, type, bytes, now])
  return `/media/${(await q('select id from media where hash = $1', [hash]))[0].id}`
}
export async function picture(db: Database, id: string): Promise<{ type: string; bytes: Buffer } | undefined> {
  if (!/^[\w-]{22}$/.test(id)) return
  const [p] = await db.system((q) => q('select type, bytes from media where id = $1', [id]))
  return p && { type: p.type, bytes: Buffer.from(p.bytes) }
}
