/** Talking to Amazon: signing a request (Signature Version 4) and reading the answer. */
import { createHash, createHmac } from 'node:crypto'

export type Account = { key: string; secret: string; region: string; /** Twelve digits. */ account: string }
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex'), mac = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s).digest()
const safe = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

/** The headers that prove who asks. The secret itself is never sent. */
export function sign(a: Pick<Account, 'key' | 'secret' | 'region'>, service: string, r: { method: string; url: string; headers?: Record<string, string>; body?: string | Buffer }, now: Date): Record<string, string> {
  const u = new URL(r.url), at = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = at.slice(0, 8), body = hash(r.body ?? '')
  const headers: Record<string, string> = { ...r.headers, 'x-amz-date': at, ...(service === 's3' ? { 'x-amz-content-sha256': body } : {}) }, all: Record<string, string> = { ...headers, host: u.host }
  const names = Object.keys(all).sort(), query = [...u.searchParams].map(([k, v]) => `${safe(k)}=${safe(v)}`).sort().join('&'), scope = `${day}/${a.region}/${service}/aws4_request`
  const text = ['AWS4-HMAC-SHA256', at, scope, hash([r.method, u.pathname, query, ...names.map((n) => `${n}:${all[n].trim()}`), '', names.join(';'), body].join('\n'))].join('\n')
  const key = mac(mac(mac(mac('AWS4' + a.secret, day), a.region), service), 'aws4_request')
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${a.key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${mac(key, text).toString('hex')}` }
}

/** What Amazon answered when it did not do as asked. */
export class AwsError extends Error { status: number; kind: string; constructor(status: number, kind: string, said: string) { super(`Amazon ${status} ${kind}: ${said}`.slice(0, 300)); this.status = status; this.kind = kind } }
export async function ask(a: Account, service: string, r: { method?: string; url: string; headers?: Record<string, string>; body?: string | Buffer; wait?: number }): Promise<Response> {
  const method = r.method ?? 'GET', x = await fetch(r.url, { method, headers: sign(a, service, { ...r, method }, new Date()), body: r.body as BodyInit | undefined, redirect: 'error', signal: AbortSignal.timeout(r.wait ?? 2e4) })
  if (x.ok) return x
  const text = (await x.text()).slice(0, 4000), kind = (x.headers.get('x-amzn-errortype') ?? /<Code>([^<]+)/.exec(text)?.[1] ?? /"__type"\s*:\s*"([^"]+)/.exec(text)?.[1] ?? 'error').split(':')[0].split('#').at(-1)!
  throw new AwsError(x.status, kind, /<Message>([^<]+)/.exec(text)?.[1] ?? /"message"\s*:\s*"((?:[^"\\]|\\.)*)/i.exec(text)?.[1] ?? '')
}
/** Amazon SES, version 2 of its API. */
export const ses = async (a: Account, method: string, path: string, body?: object, wait?: number): Promise<Record<string, any>> => { const text = await (await ask(a, 'ses', { method, url: `https://email.${a.region}.amazonaws.com/v2/email/${path}`, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), wait })).text(); return text ? JSON.parse(text) : {} }
/** The older services take a form and answer in XML. */
export const form = async (a: Account, service: 'ses' | 'sns' | 'sts', fields: Record<string, string>): Promise<string> => {
  const go = () => ask(a, service, { method: 'POST', url: `https://${service === 'ses' ? 'email' : service}.${a.region}.amazonaws.com/`, headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: new URLSearchParams({ Version: { ses: '2010-12-01', sns: '2010-03-31', sts: '2011-06-15' }[service], ...fields }).toString() })
  // The receiving side of SES takes one request a second.
  for (let i = 0; ; i++) try { return await (await go()).text() } catch (e) { if (i > 4 || !(e instanceof AwsError && /^Throttl/.test(e.kind))) throw e; await new Promise((r) => setTimeout(r, 1200)) }
}

/** The names of what Laiby owns in the account. `amazon-setup.ts` creates them. */
export const SET = 'laiby', RULE = 'laiby-in', INBOX = 'in/'
export const topicOf = (a: Account) => `arn:aws:sns:${a.region}:${a.account}:laiby-mail`
export const bucketOf = (a: Account) => `laiby-mail-${a.account}`
export const storeOf = (a: Account) => `https://${bucketOf(a)}.s3.${a.region}.amazonaws.com/`
