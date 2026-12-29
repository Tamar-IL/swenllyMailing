/** Pictures of people on the list. Unlike a picture inside a mail, nobody outside the business may see them: they are read only by whoever is signed in to it.
    A picture that was replaced or removed waits one day, so that undo works, and is then deleted. One that was uploaded and never used goes the same way. */
import { randomBytes } from 'node:crypto'
import type { Q } from './db.ts'
import { kindOf } from './media.ts'
import { isYoung, YOUNG } from './opening.ts'
import { Problem } from './studio.ts'

export const FACE_MAX = 300 * 1024
const SIDE = 1024, ROOM = 200 * 2 ** 20
/** Width and height, read from the bytes themselves. */
export function sizeOf(b: Buffer): [number, number] | undefined {
  if (kindOf(b) === 'image/png') return b.length > 24 && b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : undefined
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const mark = b[i + 1]
    if (mark === 0xff) { i++; continue }
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]
    i += 2 + b.readUInt16BE(i + 2)
  }
}
/** Keeps the bytes for one person. The person gets the picture only with the action `face`, which the log and undo know. */
export async function storeFace(q: Q, tenant: string, person: string, bytes: Buffer, now: Date): Promise<string> {
  const type = kindOf(bytes), size = type && sizeOf(bytes)
  if (!type || !size || !size[0] || !size[1]) throw new Problem('הקובץ אינו תמונה', 400)
  if (bytes.length > FACE_MAX || size[0] > SIDE || size[1] > SIDE) throw new Problem('התמונה גדולה מדי', 413)
  if (!/^[\w.@+-]{1,80}$/.test(person) || !(await q('select 1 from subscribers where id = $1', [person])).length) throw new Problem('המנוי לא נמצא', 404)
  if ((await q('select coalesce(sum(length(bytes)), 0)::float8 as n from faces'))[0].n + bytes.length > ((await isYoung(q, tenant)) ? YOUNG.room : ROOM)) throw new Problem('אין מקום לתמונות נוספות', 413)
  const id = randomBytes(16).toString('base64url')
  await q('insert into faces (tenant_id, id, subscriber_id, type, bytes, created_at, loose_at) values ($1, $2, $3, $4, $5, $6, $6)', [tenant, id, person, type, bytes, now])
  return id
}
/** Gives the person this picture, or none. Only a picture that was uploaded for this same person counts. */
export async function setFace(q: Q, person: string, face: string, now: Date): Promise<void> {
  if (!(await q('select 1 from subscribers where id = $1 for update', [person])).length) throw new Problem('המנוי לא נמצא', 404)
  if (face && !(await q('update faces set loose_at = null where id = $1 and subscriber_id = $2 returning 1', [face, person])).length) throw new Problem('התמונה כבר לא שמורה', 404)
  await q('update faces set loose_at = $3 where subscriber_id = $1 and id <> $2 and loose_at is null', [person, face, now])
  await q('update subscribers set face = $2 where id = $1', [person, face || null])
}
export async function readFace(q: Q, id: string): Promise<{ type: string; bytes: Buffer } | undefined> {
  const [f] = await q('select type, bytes from faces where id = $1', [id])
  return f && { type: f.type, bytes: Buffer.from(f.bytes) }
}
