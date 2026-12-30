/** The web server: sign-in, the owner's actions, live updates, and the two hooks the mail providers call. */
import { createHmac, randomBytes, randomInt } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join as path, resolve, sep } from 'node:path'
import { gzip } from 'node:zlib'
import { clean } from '../../app/src/data/email.ts'
import { contentIn, mailsTo, report, type Report, type Tally } from './campaigns.ts'
import { may, mayDo, needs, REFUSED, type Ability } from '../../app/src/data/roles.ts'
import * as account from './account.ts'
import { mayRead } from '../../app/src/data/activity.ts'
import { readDraft, saveDraft } from './drafts.ts'
import { markNotices, notices } from './notices.ts'
import { activity, namesOf } from './activity.ts'
import { changeCorrection, corrections } from './corrections.ts'
import { askExport, writeExport } from './export.ts'
import { changeTeam, team } from './team.ts'
import type { Hand, Made } from '../../app/src/data/types.ts'
import type { Google } from './google.ts'
import { write, type Writer } from './laiby.ts'
import type { Listener, Post } from './amazon.ts'
import { report as alarm } from './monitor.ts'
import { same, sha } from './safe.ts'
import { check, connect, disconnect, type Carriers } from './domains.ts'
import { FILE_MAX } from '../../app/src/data/files.ts'
import { ASK_FILE_BIG, ASK_FILE_MAX } from '../../app/src/data/tickets.ts'
import { storeFile } from './files.ts'
import { receive, type Deps } from './inbound.ts'
import { FACE_MAX, readFace, storeFace } from './faces.ts'
import { store as keep, picture } from './media.ts'
import { enqueue, toOwner } from './mail.ts'
import { perform, Problem, state } from './people.ts'
import type { Guard } from './rest.ts'
import * as opening from './opening.ts'
import type { Q } from './db.ts'
import { askSupport } from './support.ts'
import { arrive, changeTicket, isDesk, ticketFile, ticketLines, tickets, upload as takeFile, waiting } from './tickets.ts'

export type Config = { /** Laiby writes. Without it the workspace shows examples. */ writer?: Writer; /** Amazon, when it carries the mail. Then the two hooks below are closed. */ amazon?: Post; mailgunKey: string; brevoHook: string; publicUrl: string; app: string; proxies?: number; carriers?: Carriers; kick?: () => void; secret?: string; /** The address of whoever runs Laiby. Only they see the tickets and the corrections. */ founder?: string; /** "Sign in with Google": the public client ID, and the reader of its tokens. */ google?: { client: string; read: Google }; sentry?: { dsn: string; pass: (b: Buffer) => Promise<boolean> }; release?: string; /** Whether each job is alive. */ checks?: () => Record<string, boolean>; /** False while no mail may leave. */ may?: Guard }
const MB = 2 ** 20, TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.png': 'image/png' }
export { same }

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
  const { db, domain } = deps, now = () => deps.now?.() ?? new Date(), secure = config.publicUrl.startsWith('https:'), streams = new Map<string, Map<ServerResponse, account.Who>>(), used = new Map<string, number>(), knocks = new Map<string, { n: number; at: number }>()
  const tell = (tenant: string, event: 'change' | 'campaign' | 'draft', data: object = {}) => streams.get(tenant)?.forEach((_, r) => r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  const changed = (tenant: string) => { config.kick?.(); tell(tenant, 'change') }
  /** A ticket came or changed: the open pages of whoever runs Laiby show it. */
  const asked = () => streams.forEach((s) => s.forEach((w, r) => { if (config.founder && w.email === config.founder) r.write('event: change\ndata: {}\n\n') }))
  /** New numbers for one campaign. Sent alone, so a long send does not make every open page load the whole list again and again. */
  const counted = ({ tenant, ...c }: Tally) => tell(tenant, 'campaign', c)
  const inside: Deps = { ...deps, changed }, base = config.publicUrl || 'http://localhost'
  /** Exports on their way out. They stop when the session or the role behind them ends. */
  const downloads = new Map<ServerResponse, account.Who>()
  /** Closes open pages. They connect again, and are asked who they are. */
  const hang = (which: (w: account.Who) => boolean) => { streams.forEach((s) => s.forEach((w, r, all) => { if (which(w)) { all.delete(r); r.end() } })); downloads.forEach((w, r) => { if (which(w)) r.destroy() }) }
  /** A page stays connected only as long as its session lives: it may have ended elsewhere, run out, or been replaced. */
  const sweep = async () => { const open = [...[...streams.values()].flatMap((s) => [...s.values()]), ...downloads.values()].map((w) => w.hash); if (!open.length) return; const live = new Set(await account.living(db, open, now())); hang((w) => open.includes(w.hash) && !live.has(w.hash)) }
  const beat = setInterval(() => { void sweep().catch((e) => alarm('streams', e)); streams.forEach((s) => s.forEach((_, r) => r.write(': \n\n'))); knocks.clear(); turns.clear(); used.forEach((t, k) => { if (Date.now() - t > 32 * 6e4) used.delete(k) }) }, 25_000); beat.unref()

  const reply = (req: IncomingMessage, res: ServerResponse, status: number, data: object) => {
    const all = Buffer.from(JSON.stringify(data)), send = (out: Buffer, zip = false) => { if (!res.destroyed && !res.headersSent) res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(zip ? { 'content-encoding': 'gzip' } : {}) }).end(out) }
    // Off the main thread: a long list must not hold up everyone else.
    if (all.length > 2000 && /gzip/.test(String(req.headers['accept-encoding']))) gzip(all, (e, out) => (e ? send(all) : send(out, true))); else send(all)
  }
  /** Only words are words. Anything else someone sends reads as nothing. */
  const word = (v: unknown) => (typeof v === 'string' ? v : '')
  const token = (req: IncomingMessage) => /(?:^|; )laiby=([\w-]{40,60})/.exec(req.headers.cookie ?? '')?.[1]
  const crumb = (req: IncomingMessage, name: string) => new RegExp(`(?:^|; )${name}=([\\w-]{40,60})`).exec(req.headers.cookie ?? '')?.[1]
  const turns = new Map<string, number>()
  /** Permits to download everything: one use, two minutes, and only in the session that asked. */
  const permits = new Map<string, { hash: string; until: number }>()
  /** Whoever asks, at whatever stage of signing in. */
  async function someone(req: IncomingMessage) {
    const w = await account.whoIs(db, token(req), now()); if (!w) throw new Problem('צריך להיכנס מחדש', 401)
    const n = (turns.get(w.id) ?? 0) + 1; turns.set(w.id, n); if (n > 400) throw new Problem('יותר מדי בקשות. אפשר לנסות שוב בעוד רגע', 429)
    return w
  }
  /** Someone who is fully signed in and may do this. Every route that touches a business begins here. */
  async function who(req: IncomingMessage, ability?: Ability) {
    const w = await someone(req); if (w.stage !== 'ready') throw new Problem('צריך להשלים את הכניסה', 403, w.stage)
    // The page says for whom it was opened. When the session has moved to another business since, nothing from that page may land here.
    const page = req.headers['x-laiby-space']; if (page !== undefined && page !== `${w.id}.${w.tenant}`) throw new Problem('נכנסתם לעסק אחר בלשונית אחרת. הדף נטען מחדש', 409, 'space')
    if (ability && !may(w, ability)) throw new Problem(REFUSED, 403)
    return w
  }
  const site = { db, domain, get base() { return base }, secret: config.secret ?? 'development only' }
  const shut = (tenant: string, ids: string[]) => hang((w) => w.tenant === tenant && ids.includes(w.id))
  const cookie = (v: string, age: number, name = 'laiby') => `${name}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`

  /** The address of the visitor. Behind a proxy it is read from the end of the list, because the visitor can write the beginning. */
  const visitor = (req: IncomingMessage) => opening.place((config.proxies ? String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).at(-config.proxies) : '') || String(req.socket.remoteAddress))
  /** Returns the secret this browser must hold for the code to work. The answer never tells whether the address has an account. */
  async function start(raw: string, ip: string) {
    const email = clean(raw).slice(0, 254), browser = randomBytes(32).toString('base64url'), real = email === config.founder || (await opening.takesMail(deps.resolver, email))
    await db.system(async (q) => {
      const t0 = now(), since = (h: number) => new Date(t0.getTime() - h * 36e5)
      const stranger = !(await account.known(q, email, t0))
      if (stranger) {
        if (!real || !(await opening.mayOpen(q, email, config.founder))) return
        // Anyone may ask for a code to any address, so what goes to people we do not know is counted apart. Many people can share one address of a filter.
        const [s] = await q('select count(*) filter (where email = $1 and ip = $2)::int as mine, count(*) filter (where email = $1)::int as same, count(*) filter (where ip = $2 and created_at > $3)::int as here, count(*)::int as all from login_codes where stranger and created_at > $4', [email, sha(ip), since(1), since(24)])
        // Mail to addresses that do not exist harms the name of everyone who sends from here.
        const [back] = await q("select count(*)::int as n from outbox where kind = 'login' and error = 'bounced' and created_at > $1", [since(24)])
        if (s.all >= 400 || back.n >= 25) { alarm('sign-up', new Error('no more codes to new people today')); return }
        if (s.mine >= 5 || s.same >= 10 || s.here >= 20) return
      }
      const [n] = await q('select count(*) filter (where created_at > $2)::int as hour, count(*) filter (where created_at > $2 and ip = $3)::int as here, count(*)::int as day from login_codes where email = $1 and created_at > $4', [email, since(1), sha(ip), since(24)])
      if (n.hour >= 20 || n.here >= 5 || n.day >= 60) return
      const code = String(randomInt(1e8)).padStart(8, '0'), shown = `${code.slice(0, 4)} ${code.slice(4)}`
      await q('insert into login_codes (browser, email, ip, hash, created_at, expires_at, stranger) values ($1, $2, $3, $4, $5, $6, $7)', [sha(browser), email, sha(ip), sha(email + code), t0, new Date(t0.getTime() + 6e5), stranger])
      await enqueue(q, null, 'login', toOwner({ name: 'Laiby', email: `laiby@${domain}` }, email, `${shown} הוא קוד הכניסה ל־Laiby`, `קוד הכניסה: ${shown}\n\nהקוד תקף לעשר דקות, ורק בדפדפן שבו ביקשו אותו. אם לא ביקשת להיכנס, אפשר להתעלם מהמייל הזה.`), t0)
    })
    config.kick?.()
    return browser
  }
  /** Signs a proven address in. Whoever has no business yet gets a place to open one instead. */
  const letIn = async (q: Q, p: { email: string; name?: string; google?: string }, enter: () => Promise<string>): Promise<string[]> => ((await opening.isNew(q, p.email, config.founder, now())) ? [cookie(await opening.give(q, p, now()), 3600, 'laiby_open')] : [cookie(await enter(), account.LIFE / 1000)])
  async function verify(req: IncomingMessage, email: string, code: string) {
    const browser = /(?:^|; )laiby_code=([\w-]{40,60})/.exec(req.headers.cookie ?? '')?.[1] ?? ''
    const [c] = await db.system((q) => q('update login_codes set tries = tries + 1 where browser = $1 and email = $2 and tries < 5 and expires_at > $3 returning hash', [sha(browser), email, now()]))
    if (!c || !same(c.hash, sha(email + code))) throw new Problem('הקוד שגוי או שתוקפו פג', 401)
    return db.system(async (q) => { await q('update login_codes set expires_at = $2 where browser = $1', [sha(browser), new Date(0)]); return letIn(q, { email }, () => account.enter(q, site, email, visit(req, 'code'), now())) })
  }
  const visit = (req: IncomingMessage, how: 'code' | 'google'): account.Visit => ({ agent: String(req.headers['user-agent'] ?? ''), browser: crumb(req, 'laiby_known') ?? '', how })
  /** The question Google signs its answer to. It is bound to a cookie of this browser, so an answer made elsewhere is worth nothing. */
  const nonce = (req: IncomingMessage) => { const c = crumb(req, 'laiby_ask'); return c ? sha('google ' + c) : '' }
  const signed = (res: ServerResponse, t: string) => res.setHeader('set-cookie', cookie(t, account.LIFE / 1000))

  /** Everything about the person who signs in or is signed in. Nothing here touches the data of a business. */
  async function person(req: IncomingMessage, res: ServerResponse, route: string, input: any): Promise<object> {
    const t = now()
    if (route === '/auth/google') {
      if (!config.google) throw new Problem('כניסה עם Google עוד לא נפתחה כאן', 503)
      const p = await config.google.read(word(input.credential), nonce(req), t); if (!p) throw new Problem('הכניסה עם Google לא הושלמה. אפשר לנסות שוב', 401)
      if (input.link === true) { const w = await who(req); await db.system((q) => account.linkGoogle(q, site, w, p, t)); return { ok: true } }
      const marks = await db.system(async (q) => {
        const enter = () => account.enterWithGoogle(q, site, p, visit(req, 'google'), t), [linked] = await q('select email from users where google_sub = $1', [p.sub]), email = (linked?.email as string) ?? (p.sure ? p.email : '')
        return email ? letIn(q, { email, name: p.name, google: p.sub }, enter) : [cookie(await enter(), account.LIFE / 1000)]
      })
      res.setHeader('set-cookie', [...marks, cookie('', 0, 'laiby_ask')]); return { ok: true }
    }
    if (route === '/auth/open') {
      const pass = crumb(req, 'laiby_open'), s = typeof input.join === 'string' ? await opening.accept(db, site, pass, input.join, visit(req, 'code'), t) : await opening.open(db, site, pass, input, visit(req, 'code'), config.founder, visitor(req), t)
      res.setHeader('set-cookie', [cookie(s, account.LIFE / 1000), cookie('', 0, 'laiby_open')]); return { ok: true }
    }
    const w = await someone(req), agent = String(req.headers['user-agent'] ?? '')
    switch (route) {
      case '/auth/second': signed(res, await account.secondCode(site, w, input.code, t)); return { ok: true }
      case '/auth/passkey/ask': return account.passkeyAsk(site, w, t)
      case '/auth/passkey': signed(res, await account.passkeyAnswer(site, w, input.answer, t)); return { ok: true }
      case '/auth/app/start': return account.appStart(site, w, t)
      case '/auth/app': { const r = await account.appConfirm(site, w, input.code, t); signed(res, r.token); return { codes: r.codes } }
      case '/auth/passkey/new': return account.passkeyNew(site, w, t)
      case '/auth/passkey/add': { const r = await account.passkeyAdd(site, w, input.answer, agent, t); signed(res, r.token); return { codes: r.codes } }
      case '/auth/change': { const w = await who(req), r = await account.change(site, w, input, t); for (const id of streams.keys()) shut(id, [w.id]); return r }
    }
    throw new Problem('not found', 404)
  }

  /** Mailgun route: forward to <publicUrl>/hooks/mail/mime. The "mime" ending makes it send the raw message, which the signature check needs. */
  async function mailHook(req: IncomingMessage, res: ServerResponse) {
    const get = form(await body(req, 30 * MB), String(req.headers['content-type'] ?? '')), stamp = get('timestamp'), sign = createHmac('sha256', config.mailgunKey).update(stamp + get('token')).digest('hex')
    if (!config.mailgunKey || !same(sign, get('signature')) || !/^\d{9,11}$/.test(stamp) || Math.abs(now().getTime() / 1000 - Number(stamp)) > 900) return reply(req, res, 401, { error: 'bad signature' })
    if (used.has(sign)) return reply(req, res, 200, { outcomes: ['repeat'] })
    const mime = Buffer.from(get('body-mime'), 'latin1')
    if (!mime.length) return reply(req, res, 406, { error: 'raw message missing' })
    const outcomes = []
    for (const to of [...new Set(get('recipient').split(','))].slice(0, 20)) {
      if (!isDesk(to, domain)) { outcomes.push(await receive(inside, to, mime)); continue }
      if (!(await arrive(db, domain, mime, [to], sign.slice(0, 40), now(), deps.resolver))) return reply(req, res, 503, { error: 'busy' }) // Mailgun tries again later
      outcomes.push('ticket'); asked()
    }
    used.set(sign, Date.now())
    reply(req, res, 200, { outcomes })
  }
  const listener: Listener = { deps: inside, asked, heard: (tenant) => (tenant ? changed(tenant) : config.kick?.()) }
  async function brevoHook(req: IncomingMessage, res: ServerResponse) {
    if (!config.brevoHook || !same(String(req.headers.authorization ?? ''), 'Bearer ' + config.brevoHook)) return reply(req, res, 401, { error: 'not allowed' })
    const e = JSON.parse((await body(req, MB)).toString()) as Record<string, unknown>, kind = ({ delivered: 'delivered', soft_bounce: 'soft', blocked: 'soft', error: 'soft', hard_bounce: 'bounce', invalid_email: 'bounce', spam: 'spam', complaint: 'spam', unsubscribed: 'left' } as Record<string, Report['kind']>)[String(e.event)]
    if (kind) { const tenant = await report(db, { id: String(e['message-id'] ?? ''), key: Array.isArray(e.tags) ? String(e.tags[0] ?? '') : undefined, email: String(e.email ?? ''), kind }, now()); if (tenant) changed(tenant); else config.kick?.() }
    reply(req, res, 200, { ok: true })
  }

  async function api(req: IncomingMessage, res: ServerResponse, route: string) {
    if (req.method === 'POST') {
      // Another site cannot act for a signed-in owner: the browser states where a request came from.
      const type = String(req.headers['content-type']), image = (route === '/media' || route === '/faces') && /^image\/(png|jpeg)$/.test(type), upload = ['/files', '/ticket-files'].includes(route) && type === 'application/octet-stream'
      if (req.headers.origin && (!URL.canParse(req.headers.origin) || new URL(req.headers.origin).host !== req.headers.host) || !(image || upload || type.startsWith('application/json'))) throw new Problem('not allowed', 403)
      if (image && route === '/faces') {
        const { tenant } = await who(req, 'people'), person = new URL(req.url!, 'http://x').searchParams.get('person') ?? '', bytes = await body(req, FACE_MAX).catch((e) => { throw e instanceof Problem && e.status === 413 ? new Problem('התמונה גדולה מדי', 413) : e })
        return reply(req, res, 200, { face: await db.tenant(tenant, (q) => storeFace(q, tenant, person, bytes, now())) })
      }
      if (image) { const { tenant } = await who(req, 'write'), bytes = await body(req, 2 * MB); return reply(req, res, 200, { src: await db.tenant(tenant, (q) => keep(q, tenant, bytes, now())) }) }
      if (upload && route === '/ticket-files') {
        const { id: by } = await who(req), bytes = await body(req, ASK_FILE_MAX).catch((e) => { throw e instanceof Problem && e.status === 413 ? new Problem(ASK_FILE_BIG, 413) : e })
        return reply(req, res, 200, await takeFile(db, by, new URL(req.url!, 'http://x').searchParams.get('name') ?? '', bytes, now()))
      }
      if (upload) {
        const { tenant, id: by, ...w } = await who(req), files = may(w, 'files'), about = new URL(req.url!, 'http://x').searchParams; if (!files && !may(w, 'write')) throw new Problem(REFUSED, 403)
        const bytes = await body(req, FILE_MAX).catch((e) => { throw e instanceof Problem && e.status === 413 ? new Problem('הקובץ גדול מדי. אפשר לשלוח במייל קובץ עד 4MB', 413) : e })
        const r = await db.tenant(tenant, (q) => storeFile(q, tenant, { id: about.get('id') ?? '', name: about.get('name') ?? '', bytes }, now(), by, files)); changed(tenant); return reply(req, res, 200, r)
      }
      if (route === '/drafts') {
        const { tenant, id: by, email } = await who(req, 'write'), input = JSON.parse((await body(req, 3 * MB)).toString() || '{}') ?? {}, r = await db.tenant(tenant, (q) => saveDraft(q, { tenant, domain, now: now(), by: { id: by, email } }, input))
        // A draft is saved every few seconds while it is written. Only a new one makes the open pages read the whole list again.
        if (r.created) changed(tenant); else tell(tenant, 'draft', { id: input.id, rev: r.rev, by })
        return reply(req, res, 200, { rev: r.rev })
      }
      const input = JSON.parse((await body(req, 2 * MB)).toString() || '{}') ?? {}
      if (['/auth/start', '/auth/verify', '/auth/google', '/auth/second', '/auth/open'].includes(route)) {
        const ip = visitor(req), k = knocks.get(ip) ?? { n: 0, at: 0 }; knocks.set(ip, { ...k, n: k.n + 1 })
        if (k.n > 40) throw new Problem('יותר מדי ניסיונות. אפשר לנסות שוב בעוד דקה', 429)
        // A code would arrive after it expired. The answer is the same for every address.
        if (route === '/auth/start' && config.may && !(await config.may(now()))) throw new Problem('בשבת ובחג לא נשלחים מיילים, וגם לא קוד כניסה. אפשר להיכנס אחר כך', 503)
        if (route === '/auth/start') { res.setHeader('set-cookie', cookie(await start(word(input.email), ip), 900, 'laiby_code')); return reply(req, res, 200, { ok: true }) }
        if (route === '/auth/verify') { res.setHeader('set-cookie', await verify(req, clean(word(input.email)), word(input.code))); return reply(req, res, 200, { ok: true }) }
      }
      if (route === '/auth/leave') { const t = token(req); if (t) await db.system((q) => q('delete from sessions where hash = $1', [sha(t)])); if (t) hang((w) => w.hash === sha(t)); await opening.forget(db, crumb(req, 'laiby_open')); res.setHeader('set-cookie', [cookie('', 0), cookie('', 0, 'laiby_open')]); return reply(req, res, 200, { ok: true }) }
      if (route.startsWith('/auth/')) { const r = await person(req, res, route, input); return reply(req, res, 200, r) }
      if (route === '/team') { const w = await who(req), ids = await changeTeam(site, w, input, now()); if (ids.length) shut(w.tenant, ids); changed(w.tenant); return reply(req, res, 200, { ok: true }) }
      if (route === '/domain') {
        const { tenant, id: by } = await who(req, 'domain'), site = { by, db, home: domain, carriers: config.carriers!, resolver: deps.resolver }
        if (input.do === 'off') await disconnect(site, tenant, now())
        else if (!config.carriers) throw new Problem('חיבור דומיין עוד לא נפתח בשרת הזה', 503)
        else if (input.do === 'connect') await connect(site, tenant, input.domain, now())
        else if (input.do === 'check') await check(site, tenant, now())
        else throw new Problem('פעולה לא מוכרת', 400)
        changed(tenant); return reply(req, res, 200, { ok: true })
      }
      if (route === '/export') {
        const w = await who(req); alone(w.tenant); await askExport(site, w, now()); config.kick?.(); changed(w.tenant)
        const ticket = randomBytes(24).toString('base64url'); permits.forEach((p, k) => { if (p.until < Date.now()) permits.delete(k) }); permits.set(ticket, { hash: w.hash, until: Date.now() + 12e4 }); return reply(req, res, 200, { ticket })
      }
      if (route === '/notices') { const w = await who(req); await db.tenant(w.tenant, (q) => markNotices(q, w, input, now())); return reply(req, res, 200, { ok: true }) }
      if (route === '/corrections') { await changeCorrection(db, await who(req), config.founder, input, now()); return reply(req, res, 200, { ok: true }) }
      if (route === '/businesses') { const t = await opening.changeBusiness(db, await who(req), config.founder, domain, input, now()); if (t) changed(t); return reply(req, res, 200, { ok: true }) }
      if (route === '/tickets') { await changeTicket(db, await who(req), config.founder, domain, input, now()); config.kick?.(); asked(); return reply(req, res, 200, { ok: true }) }
      if (route === '/laiby') { const w = await who(req, 'write'); if (!config.writer) throw new Problem('לייבי עוד לא מחוברת בשרת הזה', 503); return reply(req, res, 200, await write(db, config.writer, { tenant: w.tenant, by: w.id, now }, input)) }
      if (route === '/support') { const { tenant, id, email } = await who(req); await db.tenant(tenant, (q) => askSupport(q, { tenant, domain, by: { id, email } }, input, now())); asked(); return reply(req, res, 200, { ok: true }) }
      if (route === '/act') { const need = needs(input); if (!need) throw new Problem('פעולה לא מוכרת', 400); const { tenant, id, email, ...rights } = await who(req, need); if (!mayDo(rights, input.do)) throw new Problem(REFUSED, 403); const did = await db.tenant(tenant, (q) => perform(q, { tenant, domain, now: now(), base, secret: site.secret, by: { id, email } }, input)); changed(tenant); return reply(req, res, 200, { ok: true, ...did }) }
    } else if (req.method === 'GET') {
      if (route === '/auth/me') {
        const w = await account.whoIs(db, token(req), now()), google = config.google?.client, marks: string[] = []
        if (!crumb(req, 'laiby_known')) marks.push(cookie(randomBytes(32).toString('base64url'), 400 * 86400, 'laiby_known'))
        let ask = google ? nonce(req) : ''; if (google && !ask) { const c = randomBytes(32).toString('base64url'); marks.push(cookie(c, 86400, 'laiby_ask')); ask = sha('google ' + c) }
        if (marks.length) res.setHeader('set-cookie', marks)
        const o = w ? undefined : await opening.openingOf(db, crumb(req, 'laiby_open'), now())
        return reply(req, res, 200, { stage: w?.stage ?? (o ? 'open' : 'out'), ...(w || o ? { email: (w ?? o)!.email } : { signup: await db.system(opening.signupOpen), domain, writes: !!config.writer }), ...(o ? { domain, invites: o.invites } : {}), ...(google ? { google, nonce: ask } : {}), ...(w?.stage === 'second' ? { ways: await account.ways(db, w.id) } : {}) })
      }
      if (route === '/auth/handle') {
        const ip = 'h ' + visitor(req), k = knocks.get(ip) ?? { n: 0, at: 0 }; knocks.set(ip, { ...k, n: k.n + 1 }); if (k.n > 60) throw new Problem('יותר מדי ניסיונות. אפשר לנסות שוב בעוד דקה', 429)
        const ask = new URL(req.url!, 'http://x').searchParams; return reply(req, res, 200, await opening.offer(db, crumb(req, 'laiby_open'), ask.get('is') ?? '', ask.has('near'), now()))
      }
      if (route === '/businesses') return reply(req, res, 200, await opening.businesses(db, await who(req), config.founder, now()))
      if (route === '/account') return reply(req, res, 200, await account.account(site, await who(req), now()))
      if (route === '/team') return reply(req, res, 200, await team(site, await who(req)))
      if (route === '/state') { const w = await who(req); const s = await db.tenant(w.tenant, (q) => state(q, w.tenant, domain, now(), !!config.writer)), names = await whose(w, [...s.subscribers, ...s.groups, ...s.files, ...s.campaigns, ...s.pieces, ...s.trash].flatMap((x: Made & { hand?: Hand }) => [x.by, x.edited?.by, x.hand?.by]))
        return reply(req, res, 200, { ...s, names, owner: w.email, business: w.tenant, me: { ...account.me(w), ...(config.founder && w.email === config.founder ? { founder: true, tickets: await waiting(db) } : {}) }, canConnect: !!config.carriers }) }
      if (route === '/activity') { const w = await who(req), ask = Object.fromEntries(new URL(req.url!, 'http://x').searchParams), log = await db.tenant(w.tenant, (q) => activity(q, w.role, ask)); return reply(req, res, 200, { ...log, names: await whose(w, log.items.map((x) => x.by)) }) }
      if (route === '/notices') { const w = await who(req), v = await db.tenant(w.tenant, (q) => notices(q, w, now())); return reply(req, res, 200, { ...v, names: await whose(w, v.items.map((x) => x.by)) }) }
      if (route === '/corrections') return reply(req, res, 200, await corrections(db, await who(req), config.founder))
      if (route === '/ticket-files') {
        const f = await ticketFile(db, await who(req), config.founder, new URL(req.url!, 'http://x').searchParams.get('id') ?? '')
        return void res.writeHead(200, { 'content-type': f.type ?? 'application/octet-stream', 'content-disposition': `${f.type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" }).end(f.bytes)
      }
      if (route === '/tickets') { const w = await who(req), id = new URL(req.url!, 'http://x').searchParams.get('id'); return reply(req, res, 200, id ? await ticketLines(db, w, config.founder, id) : await tickets(db, w, config.founder)) }
      if (route === '/export') return await download(req, res)
      const [, face] = /^\/faces\/([\w-]{22})$/.exec(route) ?? []
      if (face) {
        const { tenant } = await who(req), f = await db.tenant(tenant, (q) => readFace(q, face)); if (!f) throw new Problem('not found', 404)
        // The browser may keep it, and asks every time whether it still may show it.
        const tag = `"${face}"`; if (req.headers['if-none-match'] === tag) return void res.writeHead(304, { etag: tag, 'cache-control': 'private, no-cache' }).end()
        return void res.writeHead(200, { 'content-type': f.type, etag: tag, 'cache-control': 'private, no-cache', 'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-origin' }).end(f.bytes)
      }
      const [, kind, id] = /^\/(campaigns|people|drafts)\/([\w-]{1,80})$/.exec(route) ?? []
      if (kind) { const w = await who(req), { tenant } = w, found = await db.tenant<(Made & object) | undefined>(tenant, async (q) => { if (kind === 'people') return { mails: await mailsTo(q, id) }; if (kind === 'drafts') return readDraft(q, id); const content = await contentIn(q, id); return content && { content } }); if (!found) throw new Problem('הדיוור לא נמצא', 404); return reply(req, res, 200, kind === 'drafts' ? { ...found, names: await whose(w, [found.by, found.edited?.by]) } : found) }
      if (route === '/events') {
        const w = await who(req), { tenant } = w, set = streams.get(tenant) ?? new Map<ServerResponse, account.Who>(); streams.set(tenant, set)
        if ([...set.values()].filter((x) => x.id === w.id).length >= 20) throw new Problem('too many open pages', 429)
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 2000\nevent: hello\ndata: {}\n\n'); set.set(res, w)
        res.on('close', () => { set.delete(res); if (!set.size) streams.delete(tenant) }); return
      }
    }
    throw new Problem('not found', 404)
  }

  const whose = (w: account.Who, ids: (string | undefined)[]) => db.system((q) => namesOf(q, w.tenant, ids.filter((x): x is string => !!x), mayRead(w.role)))
  const alone = (tenant: string) => { if ([...downloads.values()].some((w) => w.tenant === tenant)) throw new Problem('הורדה אחת כבר בדרך. אפשר לנסות שוב כשהיא תסתיים', 409) }
  async function download(req: IncomingMessage, res: ServerResponse) {
    const w = await who(req), key = word(new URL(req.url!, 'http://x').searchParams.get('ticket')), p = permits.get(key); permits.delete(key)
    if (!p || p.until < Date.now() || p.hash !== w.hash || w.role !== 'admin') throw new Problem('ההורדה כבר לא זמינה. אפשר לבקש אותה שוב', 403)
    alone(w.tenant); downloads.set(res, w); res.on('close', () => downloads.delete(res))
    const by = (await db.tenant(w.tenant, (q) => q('select distinct actor from audit'))).map((r) => r.actor as string), names = await whose(w, by), t = now()
    const out = (b: Buffer) => (res.destroyed ? Promise.reject(new Error('gone')) : res.write(b) ? Promise.resolve() : new Promise<void>((ok, no) => { const f = () => { res.off('drain', f); res.off('close', f); if (res.destroyed) no(new Error('gone')); else ok() }; res.on('drain', f); res.on('close', f) }))
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="laiby-${t.toISOString().slice(0, 10)}.zip"`, 'cache-control': 'no-store' })
    // A broken download must look broken: the connection is cut, so the browser never keeps half a file as if it were whole.
    try { await writeExport(site, w, names, out, t); res.end() } catch (e) { if (!res.destroyed) alarm('export', e); res.destroy() }
  }

  const root = resolve(config.app), gsi = (path: string) => (config.google ? ' https://accounts.google.com/gsi/' + path : '')
  function file(req: IncomingMessage, res: ServerResponse, name: string) {
    let at: string
    try { at = resolve(path(root, decodeURIComponent(name === '/' ? '/index.html' : name))) } catch { throw new Problem('not found', 404) }
    if (!['GET', 'HEAD'].includes(req.method!) || !(at + sep).startsWith(root + sep) || !existsSync(at) || !statSync(at).isFile()) throw new Problem('not found', 404)
    let data: Buffer = readFileSync(at)
    if (at.endsWith('index.html')) data = Buffer.from(data.toString().replace('<head>', `<head><meta name="laiby-api" content="/api">${config.sentry ? `<meta name="laiby-monitor" content="${config.sentry.dsn}" data-release="${(config.release ?? '').replace(/[^\w.-]/g, '')}">` : ''}`))
    res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream', 'cache-control': name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'cross-origin-opener-policy': 'same-origin-allow-popups', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'content-security-policy': `default-src 'self'; script-src 'self'${gsi('client')}; frame-src 'self'${gsi('')}; connect-src 'self'${gsi('')}; style-src 'self' 'unsafe-inline'${gsi('style')}; img-src 'self' data: blob: https:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'` }).end(req.method === 'HEAD' ? undefined : data)
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'strict-origin-when-cross-origin'); if (secure) res.setHeader('strict-transport-security', 'max-age=63072000; includeSubDomains')
    try {
      const pathname = (req.url ?? '/').split('?')[0]
      if (pathname === '/health') {
        const checks: Record<string, boolean> = { database: await db.system((q) => q('select 1')).then(() => true, () => false), ...config.checks?.() }, ok = Object.values(checks).every(Boolean)
        return reply(req, res, ok ? 200 : 503, { ok, status: ok ? 'ok' : 'down', version: config.release ?? 'dev', checks })
      }
      if (pathname === '/monitor' && req.method === 'POST') {
        const ip = 'm ' + visitor(req), k = knocks.get(ip) ?? { n: 0, at: 0 }; knocks.set(ip, { ...k, n: k.n + 1 })
        if (!config.sentry || k.n > 30 || !(await config.sentry.pass(await body(req, MB / 4)))) throw new Problem('not allowed', 403)
        return reply(req, res, 200, {})
      }
      if (pathname === '/hooks/mail/mime' && req.method === 'POST') return await mailHook(req, res)
      if (pathname === '/hooks/amazon' && req.method === 'POST' && config.amazon) return (await config.amazon.hear(await body(req, MB), listener)) ? reply(req, res, 200, { ok: true }) : reply(req, res, 401, { error: 'not allowed' })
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
      if (status === 500) alarm('web', e)
      if (res.headersSent) res.destroy(); else reply(req, res, status, { error: known ? e.message : 'השרת לא הצליח לבצע את הפעולה', ...(known && e.code ? { code: e.code } : {}) })
    }
  })
  server.requestTimeout = 60_000
  server.on('close', () => clearInterval(beat))
  return { server, listener, asked, changed, counted, tell, close: () => { streams.forEach((s) => s.forEach((_, r) => r.end())); return new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections() }) } }
}
