/** Shared test tools: a studio on a fresh database, mail with real signatures, and a DNS that lives in memory. */
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { dkimSign } from 'mailauth'
import { openDatabase } from '../src/db.ts'
import { base32, lock, stepAt, totp } from '../src/second.ts'
import { sha } from '../src/safe.ts'
import type { Mail } from '../src/mail.ts'
import { createStudio } from '../src/people.ts'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const KEY = 'v=DKIM1; k=rsa; p=' + publicKey.replace(/-----[^-]+-----|\s/g, '')
export const DOMAIN = 'laiby.example'
export const resolver = async (name: string, type: string) => {
  if (type === 'TXT' && name.startsWith('k1._domainkey.')) return [[KEY]]
  if (type === 'TXT' && /^_dmarc\.[^.]+\./.test(name) && !name.includes('nodmarc')) return [['v=DMARC1; p=none']]
  if (type === 'MX' && name === 'post.example') return [{ priority: 1, exchange: 'mx.' + name }]
  throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' })
}
let count = 0
export async function letter(o: { from?: string; name?: string; to?: string; subject?: string; text?: string; id?: string; sign?: string | false; head?: string[]; fromLine?: string; at?: Date; covers?: string } = {}): Promise<Buffer> {
  const from = o.from ?? 'miriam@post.example', b64 = (s: string) => Buffer.from(s).toString('base64')
  const mime = [o.fromLine ?? `From: ${o.name ? `=?UTF-8?B?${b64(o.name)}?= ` : ''}<${from}>`, `To: ${o.to ?? 'egoz@' + DOMAIN}`, `Subject: =?UTF-8?B?${b64(o.subject ?? 'הצטרפות')}?=`, `Message-ID: <${o.id ?? 'm' + ++count}@post.example>`, 'Date: Fri, 25 Dec 2026 08:00:00 +0200', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', ...(o.head ?? []), '', b64(o.text ?? 'שלום, אשמח להצטרף'), ''].join('\r\n')
  if (o.sign === false) return Buffer.from(mime)
  const s = await dkimSign(Buffer.from(mime), { canonicalization: 'relaxed/relaxed', algorithm: 'rsa-sha256', signTime: o.at ?? new Date(), ...(o.covers ? { headerList: o.covers.split(':') } : {}), signatureData: [{ signingDomain: o.sign ?? from.split('@')[1], selector: 'k1', privateKey }] } as any)
  return Buffer.from(s.signatures + mime)
}
/** One database for the whole file, emptied before every test: starting one takes over a second. */
let shared: ReturnType<typeof openDatabase> | undefined
export async function setup() {
  const db = { ...(await (shared ??= openDatabase(process.env.TEST_DATABASE_URL))), close: async () => {} }
  await db.system((q) => q('truncate tenants, users, login_codes, outbox, openings, switches cascade'))
  const tenant = await db.system((q) => createStudio(q, { name: 'סטודיו אגוז', handle: 'egoz', owner: 'owner@studio.example' }))
  const sent: Mail[] = [], provider = async (m: Mail) => { sent.push(m); return 'p' + sent.length }
  return { db, tenant, sent, provider, deps: { db, domain: DOMAIN, resolver } }
}

export const SECRET = 'development only'
type Kit = Awaited<ReturnType<typeof setup>>
export const userOf = async (k: Pick<Kit, 'db'>, email = 'owner@studio.example') => (await k.db.system((q) => q('select id from users where email = $1', [email])))[0]?.id as string
/** Gives a person an authenticator app, and returns the code it shows at a moment. */
export async function giveApp(k: Pick<Kit, 'db'>, email = 'owner@studio.example') {
  const id = await userOf(k, email), secret = randomBytes(20)
  await k.db.system((q) => q('update users set totp = $2, totp_on = now() where id = $1', [id, lock(secret, SECRET, id)]))
  return { key: base32(secret), code: (at = new Date(), later = 0) => totp(secret, stepAt(at) + later) }
}
/** Someone who is already in, second step included. */
export async function signedIn(k: Pick<Kit, 'db' | 'tenant'>, email = 'owner@studio.example', tenant = k.tenant, now = new Date()) {
  const t = randomBytes(32).toString('base64url'), id = await userOf(k, email)
  await giveApp(k, email)
  await k.db.system((q) => q('insert into sessions (hash, tenant_id, user_id, created_at, seen_at, second_at, expires_at) values ($1, $2, $3, $4, $4, $4, $5)', [sha(t), tenant, id, now, new Date(now.getTime() + 864e5)]))
  return 'laiby=' + t
}
/** Puts someone straight into a business. */
export async function join(k: Pick<Kit, 'db' | 'tenant'>, email: string, role: string, can: string[] | null = null, tenant = k.tenant) {
  await k.db.system(async (q) => { await q('insert into users (email) values ($1) on conflict do nothing', [email]); await q('insert into members (tenant_id, user_id, role, can) select $1, id, $3, $4 from users where email = $2', [tenant, email, role, can]) })
  return userOf(k, email)
}
