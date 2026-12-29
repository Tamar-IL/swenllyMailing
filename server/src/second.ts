/** The second step: codes of an authenticator app (RFC 6238), recovery codes, and the locked box the app's secret is kept in. */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { same } from './safe.ts'

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(b: Buffer) { let out = '', bits = 0, v = 0; for (const x of b) { v = (v << 8 | x) & 0xffff; bits += 8; while (bits >= 5) { out += ABC[v >> (bits - 5) & 31]; bits -= 5 } } return bits ? out + ABC[v << (5 - bits) & 31] : out }
export const totp = (secret: Buffer, step: number) => { const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', secret).update(n).digest(), at = h[19] & 15; return String((h.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, '0') }
export const stepAt = (now: Date) => Math.floor(now.getTime() / 30_000)
/** Which moment a code belongs to: now, or 30 seconds to either side. A code at or before `after` was already used. */
export const stepOf = (secret: Buffer, code: string, now: Date, after = 0) => [0, -1, 1].map((d) => stepAt(now) + d).find((s) => s > after && same(totp(secret, s), code))

const keyOf = (secret: string) => createHash('sha256').update('laiby second step\0' + secret).digest()
/** `owner` is bound in, so a box copied to another person's row does not open. */
export function lock(plain: Buffer, secret: string, owner: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keyOf(secret), iv).setAAD(Buffer.from(owner)); return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]).toString('base64') }
export function unlock(box: string, secret: string, owner: string) { const b = Buffer.from(box, 'base64'), d = createDecipheriv('aes-256-gcm', keyOf(secret), b.subarray(0, 12)).setAAD(Buffer.from(owner)); d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]) }

/** Ten codes to write down, each good for one use. 50 bits each, so a fast hash is enough. */
export const recoveryCodes = () => Array.from({ length: 10 }, () => { const s = base32(randomBytes(7)).slice(0, 10); return s.slice(0, 5) + '-' + s.slice(5) })
export const plainCode = (raw: unknown) => String(raw ?? '').slice(0, 40).toUpperCase().replace(/[\s-]/g, '')
