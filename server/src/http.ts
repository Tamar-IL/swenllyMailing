/** The web server: sign-in, the owner's actions, live updates, and the two hooks the mail providers call. */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join as path, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { clean } from '../../app/src/data/email.ts'
import { contentIn, mailsTo, report, type Report, type Tally } from './campaigns.ts'
import { check, connect, disconnect, type Carriers } from './domains.ts'
import { FILE_MAX } from '../../app/src/data/files.ts'
import { storeFile } from './files.ts'
import { receive, type Deps } from './inbound.ts'
import { store as keep, picture } from './media.ts'
import { enqueue, toOwner } from './mail.ts'
import { perform, Problem, state } from './people.ts'
import type { Guard } from './rest.ts'
import { askSupport } from './support.ts'

export type Config = { mailgunKey: string; brevoHook: string; publicUrl: string; app: string; proxies?: number; carriers?: Carriers; kick?: () => void; support?: string; /** False while no mail may leave. */ may?: Guard }
const MB = 2 ** 20, WEEK = 7 * 864e5, TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.png': 'image/png' }
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const same = (a: string, b: string) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return timingSafeEqual(x, y) }

let held = 0 // bytes of all requests being read right now
async function body(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = []
  let n = 0
  try {
    for await (const c of req as AsyncIterable<Buffer>) { n += c.length; held += c.length; if (n > max) throw new Problem('too large', 413); if (held > 150 * MB) throw new Problem('busy', 503); parts.push(c) }
    return Buffer.concat(parts)
  } finally { held -= n }
}
/** Finds the fields of a form without decoding them, so an unsigned request costs almost nothing. Bytes stay as they are: old Hebrew mail is not UTF-8. */
export function form(raw: Buffer, type: string): (k: string) => string {
  const s = raw.toString('latin1'), at = new Map<string, [number, number]>(), mark = /^multipart\/form-data;.*boundary="?([^";]{1,100})"?/i.exec(type)?.[1]
  if (mark) {
    const sep = '--' + mark
    for (let p = s.indexOf(sep), n = 0; p >= 0 && n < 60; n++) {
      const start = s.indexOf('\r\n\r\n', p), next = s.indexOf('\r\n' + sep, p + sep.length)
      if (start < 0 || next < 0) break
      const k = /name="([^"\r\n]{1,60})"/.exec(s.slice(p, Math.min(start, p + 1000)))?.[1]
      if (k && !at.has(k)) at.set(k, [Math.min(start + 4, next), next])
      p = next + 2
    }
    return (k) => { const v = at.get(k); return v ? s.slice(...v) : '' }
  }
  const d = (t: string) => t.replace(/\+/g, ' ').replace(/%([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))
  for (let p = 0, n = 0; p < s.length && n < 60; n++) { let end = s.indexOf('&', p); if (end < 0) end = s.length; const eq = s.indexOf('=', p); if (eq > p && eq < end && eq - p < 100) { const k = d(s.slice(p, eq)); if (!at.has(k)) at.set(k, [eq + 1, end]) } p = end + 1 }
  return (k) => { const v = at.get(k); return v ? d(s.slice(...v)) : '' }
}

export function serve(deps: Deps, config: Config) {
  const { db, domain } = deps, now = () => deps.now?.() ?? new Date(), secure = config.publicUrl.startsWith('https:'), streams = new Map<string, Set<ServerResponse>>(), used = new Map<string, number>(), knocks = new Map<string, { n: number; at: number }>()
  const tell = (tenant: string, event: 'change' | 'campaign', data: object = {}) => streams.get(tenant)?.forEach((r) => r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  const changed = (tenant: string) => { config.kick?.(); tell(tenant, 'change') }
  /** New numbers for one campaign. Sent alone, so a long send does not make every open page load the whole list again and again. */
  const counted = ({ tenant, ...c }: Tally) => tell(tenant, 'campaign', c)
  const inside: Deps = { ...deps, changed }, base = config.publicUrl || 'http://localhost'
  const beat = setInterval(() => { streams.forEach((s) => s.forEach((r) => r.write(': \n\n'))); knocks.clear(); used.forEach((t, k) => { if (Date.now() - t > 32 * 6e4) used.delete(k) }) }, 25_000); beat.unref()

  const reply = (req: IncomingMessage, res: ServerResponse, status: number, data: object) => {
    let out: Buffer = Buffer.from(JSON.stringify(data)); const zip = out.length > 2000 && /gzip/.test(String(req.headers['accept-encoding']))
    if (zip) out = gzipSync(out)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(zip ? { 'content-encoding': 'gzip' } : {}) }).end(out)
  }
  const token = (req: IncomingMessage) => /(?:^|; )laiby=([\w-]{40,60})/.exec(req.headers.cookie ?? '')?.[1]
  const who = async (req: IncomingMessage) => { const t = token(req), [s] = t ? await db.system((q) => q('select tenant_id from sessions where hash = $1 and expires_at > $2', [sha(t), now()])) : []; if (!s) throw new Problem('צריך להיכנס מחדש', 401); return s.tenant_id as string }
  const cookie = (v: string, age: number, name = 'laiby') => `${name}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`

  /** The address of the visitor. Behind a proxy it is read from the end of the list, because the visitor can write the beginning. */
  const visitor = (req: IncomingMessage) => (config.proxies ? String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).at(-config.proxies) : '') || String(req.socket.remoteAddress)
  /** Returns the secret this browser must hold for the code to work. The answer never tells whether the address has an account. */
  async function start(raw: unknown, ip: string) {
    const email = clean(String(raw ?? '')).slice(0, 254), browser = randomBytes(32).toString('base64url')
    await db.system(async (q) => {
      const t0 = now(), since = (h: number) => new Date(t0.getTime() - h * 36e5)
      if (!(await q('select 1 from tenants where owner_email = $1', [email])).length) return
      const [n] = await q('select count(*) filter (where created_at > $2)::int as hour, count(*) filter (where created_at > $2 and ip = $3)::int as here, count(*)::int as day from login_codes where email = $1 and created_at > $4', [email, since(1), sha(ip), since(24)])
      if (n.hour >= 20 || n.here >= 5 || n.day >= 60) return
      const code = String(randomInt(1e8)).padStart(8, '0'), shown = `${code.slice(0, 4)} ${code.slice(4)}`
      await q('insert into login_codes (browser, email, ip, hash, created_at, expires_at) values ($1, $2, $3, $4, $5, $6)', [sha(browser), email, sha(ip), sha(email + code), t0, new Date(t0.getTime() + 6e5)])
      await enqueue(q, null, 'login', toOwner({ name: 'Laiby', email: `laiby@${domain}` }, email, `${shown} הוא קוד הכניסה ל־Laiby`, `קוד הכניסה: ${shown}\n\nהקוד תקף לעשר דקות, ורק בדפדפן שבו ביקשו אותו. אם לא ביקשת להיכנס, אפשר להתעלם מהמייל הזה.`), t0)
    })
    config.kick?.()
    return browser
  }
  async function verify(req: IncomingMessage, email: string, code: string) {
    const browser = /(?:^|; )laiby_code=([\w-]{40,60})/.exec(req.headers.cookie ?? '')?.[1] ?? ''
    const [c] = await db.system((q) => q('update login_codes set tries = tries + 1 where browser = $1 and email = $2 and tries < 5 and expires_at > $3 returning hash', [sha(browser), email, now()]))
    if (!c || !same(c.hash, sha(email + code))) throw new Problem('הקוד שגוי או שתוקפו פג', 401)
    const t = randomBytes(32).toString('base64url')
    await db.system(async (q) => { await q('update login_codes set expires_at = $2 where browser = $1', [sha(browser), new Date(0)]); await q('insert into sessions select $1, id, $3 from tenants where owner_email = $2', [sha(t), email, new Date(now().getTime() + WEEK)]) })
    return t
  }

  /** Mailgun route: forward to <publicUrl>/hooks/mail/mime. The "mime" ending makes it send the raw message, which the signature check needs. */
  async function mailHook(req: IncomingMessage, res: ServerResponse) {
    const get = form(await body(req, 30 * MB), String(req.headers['content-type'] ?? '')), stamp = get('timestamp'), sign = createHmac('sha256', config.mailgunKey).update(stamp + get('token')).digest('hex')
    if (!config.mailgunKey || !same(sign, get('signature')) || !/^\d{9,11}$/.test(stamp) || Math.abs(now().getTime() / 1000 - Number(stamp)) > 900) return reply(req, res, 401, { error: 'bad signature' })
    if (used.has(sign)) return reply(req, res, 200, { outcomes: ['repeat'] })
    const mime = Buffer.from(get('body-mime'), 'latin1')
    if (!mime.length) return reply(req, res, 406, { error: 'raw message missing' })
    const outcomes = []
    for (const to of [...new Set(get('recipient').split(','))].slice(0, 20)) outcomes.push(await receive(inside, to, mime))
    used.set(sign, Date.now())
    reply(req, res, 200, { outcomes })
  }
  async function brevoHook(req: IncomingMessage, res: ServerResponse) {
    if (!config.brevoHook || !same(String(req.headers.authorization ?? ''), 'Bearer ' + config.brevoHook)) return reply(req, res, 401, { error: 'not allowed' })
    const e = JSON.parse((await body(req, MB)).toString()) as Record<string, unknown>, kind = ({ delivered: 'delivered', soft_bounce: 'soft', blocked: 'soft', error: 'soft', hard_bounce: 'bounce', invalid_email: 'bounce', spam: 'spam', complaint: 'spam', unsubscribed: 'left' } as Record<string, Report['kind']>)[String(e.event)]
    if (kind) { const tenant = await report(db, { id: String(e['message-id'] ?? ''), key: Array.isArray(e.tags) ? String(e.tags[0] ?? '') : undefined, email: String(e.email ?? ''), kind }, now()); if (tenant) changed(tenant); else config.kick?.() }
    reply(req, res, 200, { ok: true })
  }

  async function api(req: IncomingMessage, res: ServerResponse, route: string) {
    if (req.method === 'POST') {
      // Another site cannot act for a signed-in owner: the browser states where a request came from.
      const type = String(req.headers['content-type']), image = route === '/media' && /^image\/(png|jpeg)$/.test(type), upload = route === '/files' && type === 'application/octet-stream'
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host || !(image || upload || type.startsWith('application/json'))) throw new Problem('not allowed', 403)
      if (image) { const tenant = await who(req), bytes = await body(req, 2 * MB); return reply(req, res, 200, { src: await db.tenant(tenant, (q) => keep(q, tenant, bytes, now())) }) }
      if (upload) {
        const tenant = await who(req), about = new URL(req.url!, 'http://x').searchParams, bytes = await body(req, FILE_MAX).catch((e) => { throw e instanceof Problem && e.status === 413 ? new Problem('הקובץ גדול מדי. אפשר לשלוח במייל קובץ עד 4MB', 413) : e })
        const r = await db.tenant(tenant, (q) => storeFile(q, tenant, { id: about.get('id') ?? '', name: about.get('name') ?? '', bytes }, now())); changed(tenant); return reply(req, res, 200, r)
      }
      const input = JSON.parse((await body(req, 2 * MB)).toString() || '{}') ?? {}
      if (route === '/auth/start' || route === '/auth/verify') {
        const ip = visitor(req), k = knocks.get(ip) ?? { n: 0, at: 0 }; knocks.set(ip, { ...k, n: k.n + 1 })
        if (k.n > 40) throw new Problem('יותר מדי ניסיונות. אפשר לנסות שוב בעוד דקה', 429)
        // A code would arrive after it expired. The answer is the same for every address.
        if (route === '/auth/start' && config.may && !(await config.may(now()))) throw new Problem('בשבת ובחג לא נשלחים מיילים, וגם לא קוד כניסה. אפשר להיכנס אחר כך', 503)
        if (route === '/auth/start') { res.setHeader('set-cookie', cookie(await start(input.email, ip), 900, 'laiby_code')); return reply(req, res, 200, { ok: true }) }
        res.setHeader('set-cookie', cookie(await verify(req, clean(String(input.email ?? '')), String(input.code ?? '')), WEEK / 1000)); return reply(req, res, 200, { ok: true })
      }
      if (route === '/auth/leave') { const t = token(req); if (t) await db.system((q) => q('delete from sessions where hash = $1', [sha(t)])); res.setHeader('set-cookie', cookie('', 0)); return reply(req, res, 200, { ok: true }) }
      if (route === '/domain') {
        const tenant = await who(req), site = { db, home: domain, carriers: config.carriers!, resolver: deps.resolver }
        if (input.do === 'off') await disconnect(site, tenant, now())
        else if (!config.carriers) throw new Problem('חיבור דומיין עוד לא נפתח בשרת הזה', 503)
        else if (input.do === 'connect') await connect(site, tenant, input.domain, now())
        else if (input.do === 'check') await check(site, tenant, now())
        else throw new Problem('פעולה לא מוכרת', 400)
        changed(tenant); return reply(req, res, 200, { ok: true })
      }
      if (route === '/support') { const tenant = await who(req); await db.tenant(tenant, (q) => askSupport(q, { tenant, domain, to: config.support ?? `support@${domain}` }, input, now())); config.kick?.(); return reply(req, res, 200, { ok: true }) }
      if (route === '/act') { const tenant = await who(req); await db.tenant(tenant, (q) => perform(q, { tenant, domain, now: now(), base }, input)); changed(tenant); return reply(req, res, 200, { ok: true }) }
    } else if (req.method === 'GET') {
      if (route === '/state') { const tenant = await who(req); return reply(req, res, 200, { ...(await db.tenant(tenant, (q) => state(q, tenant, domain))), canConnect: !!config.carriers }) }
      const [, kind, id] = /^\/(campaigns|people)\/([\w-]{1,80})$/.exec(route) ?? []
      if (kind) { const tenant = await who(req), found = await db.tenant<object | undefined>(tenant, async (q) => { if (kind === 'people') return { mails: await mailsTo(q, id) }; const content = await contentIn(q, id); return content && { content } }); if (!found) throw new Problem('הדיוור לא נמצא', 404); return reply(req, res, 200, found) }
      if (route === '/events') {
        const tenant = await who(req), set = streams.get(tenant) ?? new Set(); streams.set(tenant, set)
        if (set.size >= 20) throw new Problem('too many open pages', 429)
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 2000\nevent: hello\ndata: {}\n\n'); set.add(res)
        res.on('close', () => { set.delete(res); if (!set.size) streams.delete(tenant) }); return
      }
    }
    throw new Problem('not found', 404)
  }

  const root = resolve(config.app)
  function file(req: IncomingMessage, res: ServerResponse, name: string) {
    let at: string
    try { at = resolve(path(root, decodeURIComponent(name === '/' ? '/index.html' : name))) } catch { throw new Problem('not found', 404) }
    if (!['GET', 'HEAD'].includes(req.method!) || !(at + sep).startsWith(root + sep) || !existsSync(at) || !statSync(at).isFile()) throw new Problem('not found', 404)
    let data: Buffer = readFileSync(at)
    if (at.endsWith('index.html')) data = Buffer.from(data.toString().replace('<head>', '<head><meta name="laiby-api" content="/api">'))
    res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream', 'cache-control': name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" }).end(req.method === 'HEAD' ? undefined : data)
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'same-origin'); if (secure) res.setHeader('strict-transport-security', 'max-age=31536000')
    try {
      const pathname = (req.url ?? '/').split('?')[0]
      if (pathname === '/health') return reply(req, res, 200, { ok: (await db.system((q) => q('select 1 as ok'))).length === 1 })
      if (pathname === '/hooks/mail/mime' && req.method === 'POST') return await mailHook(req, res)
      if (pathname === '/hooks/brevo' && req.method === 'POST') return await brevoHook(req, res)
      if (pathname.startsWith('/media/') && req.method === 'GET') {
        const p = await picture(db, pathname.slice(7))
        if (!p) throw new Problem('not found', 404)
        return void res.writeHead(200, { 'content-type': p.type, 'cache-control': 'public, max-age=31536000, immutable', 'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'cross-origin' }).end(p.bytes)
      }
      if (pathname.startsWith('/api/')) return await api(req, res, pathname.slice(4))
      file(req, res, pathname)
    } catch (e) {
      const known = e instanceof Problem, status = known ? e.status : e instanceof SyntaxError ? 400 : 500
      if (status === 500) console.error(e)
      if (res.headersSent) res.destroy(); else reply(req, res, status, { error: known ? e.message : 'השרת לא הצליח לבצע את הפעולה' })
    }
  })
  server.requestTimeout = 60_000
  server.on('close', () => clearInterval(beat))
  return { server, changed, counted, tell, close: () => { streams.forEach((s) => s.forEach((r) => r.end())); return new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections() }) } }
}
