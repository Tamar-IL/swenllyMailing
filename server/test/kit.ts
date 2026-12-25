/** Shared test tools: a studio on a fresh database, mail with real signatures, and a DNS that lives in memory. */
import { generateKeyPairSync } from 'node:crypto'
import { dkimSign } from 'mailauth'
import { openDatabase } from '../src/db.ts'
import type { Mail } from '../src/mail.ts'
import { createStudio } from '../src/people.ts'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const KEY = 'v=DKIM1; k=rsa; p=' + publicKey.replace(/-----[^-]+-----|\s/g, '')
export const DOMAIN = 'laiby.example'
export const resolver = async (name: string, type: string) => {
  if (type === 'TXT' && name.startsWith('k1._domainkey.')) return [[KEY]]
  if (type === 'TXT' && /^_dmarc\.[^.]+\./.test(name) && !name.includes('nodmarc')) return [['v=DMARC1; p=none']]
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
  await db.system((q) => q('truncate tenants, login_codes, outbox cascade'))
  const tenant = await db.system((q) => createStudio(q, { name: 'סטודיו אגוז', handle: 'egoz', owner: 'owner@studio.example' }))
  const sent: Mail[] = [], provider = async (m: Mail) => { sent.push(m); return 'p' + sent.length }
  return { db, tenant, sent, provider, deps: { db, domain: DOMAIN, resolver } }
}
