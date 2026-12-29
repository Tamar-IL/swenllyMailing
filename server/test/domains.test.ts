import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'
import { besideOf, cleanDomain, domainError, shortName, zoneFile, type Line } from '../../app/src/data/domain.ts'
import { sendSome } from '../src/campaigns.ts'
import { carriers, check, connect, disconnect, recheck, type Carriers } from '../src/domains.ts'
import { serve } from '../src/http.ts'
import { receive } from '../src/inbound.ts'
import { flush } from '../src/mail.ts'
import { createStudio, perform, state } from '../src/people.ts'
import { DOMAIN, letter, resolver, setup } from './kit.ts'

type Kit = Awaited<ReturnType<typeof setup>>
let k: Kit, zone: Record<string, any[]>, good: boolean, down: boolean, routes: string[], opened: string[]
const D = 'studio.example', WED = new Date('2026-12-30T08:00:00Z'), later = (h: number) => new Date(WED.getTime() + h * 36e5)
const lines = (d: string, ok: boolean): Line[] => [{ type: 'TXT', name: d, value: 'brevo-code=1', ok }, { type: 'MX', name: d, value: 'mxa.eu.mailgun.org', priority: 10, ok }, { type: 'TXT', name: d, value: 'v=spf1 include:eu.mailgun.org ~all', ok }]
const post: Carriers = { open: async (d) => { opened.push(d); return lines(d, false) }, check: async (d) => { if (down) throw new Error('no answer'); return { ok: good, lines: lines(d, good) } }, route: async (d) => { routes.push(d) } }
const names = async (name: string, type: string) => { const v = zone[`${type} ${name}`]; if (v) return v; return resolver(name, type) }
const site = () => ({ db: k.db, home: DOMAIN, carriers: post, resolver: names })
const view = (t = k.tenant) => k.db.tenant(t, (q) => state(q, t, DOMAIN))
const prove = async (d = D, t = k.tenant) => { zone['TXT _laiby.' + d] = [[(await view(t)).studio.own!.lines[0].value]] }
const active = async (d = D) => { await connect(site(), k.tenant, d, WED); await prove(d); good = true; await check(site(), k.tenant, WED) }
beforeEach(async () => { k = await setup(); zone = {}; good = down = false; routes = []; opened = [] })
after(() => k.db.close())

describe('the studio’s own domain', () => {
  it('starts to be used only when every record is there', async () => {
    await connect(site(), k.tenant, 'https://www.Studio.example/page', WED); let s = (await view()).studio
    assert.equal(s.own!.domain, D); assert.equal(s.own!.status, 'waiting'); assert.equal(s.domain, DOMAIN); assert.equal(s.own!.lines[0].name, '_laiby.' + D)
    good = true; await check(site(), k.tenant, WED); assert.equal((await view()).studio.own!.status, 'waiting', 'the owner is not proven yet'); assert.deepEqual(routes, [])
    await prove(); await check(site(), k.tenant, later(1)); s = (await view()).studio; assert.deepEqual([s.own!.status, s.domain, s.home], ['active', D, DOMAIN]); assert.deepEqual(routes, [D])
  })
  it('joins, answers and sends from the new address, and the old one keeps working', async () => {
    await active(); const deps = { ...k.deps, resolver: names }
    assert.equal(await receive(deps, 'egoz@' + D, await letter({ to: 'egoz@' + D })), 'joined'); assert.equal(await receive(deps, 'egoz@' + DOMAIN, await letter({ from: 'b@post.example' })), 'joined')
    await flush(k.db, k.provider); assert.deepEqual(k.sent.map((m) => m.from.email), ['egoz@' + D, 'egoz@' + D])
    // The mail program's own "unsubscribe" always writes to our domain, so it works even after a studio lost its own.
    assert.ok(k.sent[0].text.endsWith(`או כתבו אל egoz@${DOMAIN}`)); assert.match(k.sent[0].headers!['List-Unsubscribe'], new RegExp(`<mailto:egoz@${DOMAIN}\\?`))
    await k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now: WED }, { do: 'send', id: 'c-1', title: 'x', audience: 'all', content: [{ type: 'subject', text: 'נושא' }, { type: 'text', text: 'שלום' }] }))
    while (await sendSome(k.db, { domain: DOMAIN, base: '' }, k.provider, () => WED) === 'more'); assert.equal(k.sent[2].from.email, 'egoz@' + D); assert.ok(k.sent[2].html.includes(`או כתבו אל egoz@${DOMAIN}`)); assert.match(k.sent[2].headers!['List-Unsubscribe'], new RegExp(DOMAIN))
  })
  it('mail to a domain counts only for the studio that owns it', async () => {
    await active(); await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }))
    assert.equal(await receive(k.deps, 'acher@' + D, await letter({ to: 'acher@' + D })), 'unknown'); assert.equal(await receive(k.deps, 'egoz@else.example', await letter()), 'unknown')
  })
  it('two studios cannot hold one domain, and a claim blocks nobody', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }))
    await connect(site(), other, D, WED); await active(); await check(site(), other, WED).catch(() => {})
    assert.equal((await view(other)).studio.own!.status, 'waiting'); assert.equal((await view()).studio.own!.status, 'active')
    zone['TXT _laiby.' + D].push([(await view(other)).studio.own!.lines[0].value]); await assert.rejects(check(site(), other, later(1)), /לחשבון אחר/)
    await disconnect(site(), other, WED); await assert.rejects(connect(site(), other, D, WED), /לחשבון אחר/)
  })
  it('a domain that has mailboxes is left alone, and an SPF record is extended', async () => {
    zone['MX ' + D] = [{ exchange: 'mx.zoho.com', priority: 10 }]; await assert.rejects(connect(site(), k.tenant, D, WED), new RegExp(besideOf(D).replaceAll('.', '\\.'))); assert.deepEqual(opened, [])
    zone['TXT ' + D] = [['v=spf1 include:zoho.com ~all']]; delete zone['MX ' + D]; await connect(site(), k.tenant, D, WED)
    const spf = async () => (await view()).studio.own!.lines.find((l) => l.value.startsWith('v=spf1'))!
    assert.deepEqual([(await spf()).value, (await spf()).edit], ['v=spf1 include:eu.mailgun.org include:zoho.com ~all', true]); await check(site(), k.tenant, WED); assert.equal((await spf()).edit, true)
    const at = async () => (await view()).studio.own!.lines; assert.deepEqual((await at()).filter((l) => l.name === D && l.type === 'TXT').map((l) => l.value.slice(0, 6)), ['brevo-', 'v=spf1'], 'every record is still shown, once')
    zone['TXT ' + D] = [['v=spf1 include:eu.mailgun.org include:zoho.com ~all']]; zone['TXT _dmarc.' + D] = [['v=DMARC1; p=none']]; await check(site(), k.tenant, later(1)); assert.equal((await spf()).ok, true); assert.ok(!zoneFile(await at()).includes('spf1'), 'never a second one')
  })
  it('a lost domain goes back to ours after two misses, tells the owner, and returns by itself', async () => {
    await active(); good = false; await recheck(site(), later(7)); assert.equal((await view()).studio.domain, D, 'one miss is not enough')
    down = true; await recheck(site(), later(14)); assert.equal((await view()).studio.domain, D, 'no answer is not a miss'); down = false
    await recheck(site(), later(21)); const s = (await view()).studio; assert.deepEqual([s.domain, s.own!.status], [DOMAIN, 'lost'])
    await flush(k.db, k.provider, later(21)); assert.match(k.sent[0].subject, /הפסיק לעבוד/); assert.equal(k.sent[0].from.email, 'egoz@' + DOMAIN)
    good = true; await recheck(site(), later(28)); assert.equal((await view()).studio.domain, D)
  })
  it('a domain that changed hands goes to whoever proves it now', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' })); await active(); good = false; await recheck(site(), later(7)); await recheck(site(), later(14)); assert.equal((await view()).studio.own!.status, 'lost')
    await connect(site(), other, D, later(15)); await prove(D, other); good = true; await check(site(), other, later(15)); assert.equal((await view(other)).studio.domain, D); assert.equal((await view()).studio.own, undefined)
    assert.equal(await receive({ ...k.deps, resolver: names }, 'egoz@' + D, await letter({ to: 'egoz@' + D })), 'unknown', 'the old studio no longer gets its mail')
  })
  it('a dead domain is noticed, and one that cannot be checked does not hold up the rest', async () => {
    await active(); const mute = { ...site(), resolver: async (n: string, t: string) => { if (n.endsWith(D)) throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); return names(n, t) } }
    down = true; await recheck(mute, later(7)); assert.deepEqual(await k.db.system((q) => q('select checked_at from domains')).then((r) => r[0].checked_at), later(7)); down = false
    await recheck(mute, later(14)); await recheck(mute, later(21)); assert.equal((await view()).studio.own!.status, 'lost')
  })
  it('after it is taken off, mail to the old address still arrives', async () => {
    await active(); await disconnect(site(), k.tenant, WED); assert.equal((await view()).studio.domain, DOMAIN); assert.equal((await view()).studio.own, undefined)
    assert.equal(await receive({ ...k.deps, resolver: names }, 'egoz@' + D, await letter({ to: 'egoz@' + D })), 'joined')
    await connect(site(), k.tenant, 'second.example', later(1)); assert.equal((await view()).studio.own!.domain, 'second.example')
  })
  it('tries are limited', async () => { for (let i = 0; i < 10; i++) await connect(site(), k.tenant, `a${i}.example`, WED); await assert.rejects(connect(site(), k.tenant, 'b.example', WED), /מחר/) })
})

describe('the words of a domain', () => {
  it('reads what people paste and refuses what cannot work', () => {
    assert.equal(cleanDomain(' https://www.Egoz.co.il/contact?a=1 '), 'egoz.co.il'); assert.equal(cleanDomain('me@egoz.co.il'), 'egoz.co.il')
    for (const d of ['', 'egoz', 'gmail.com', 'laiby.app', 'x.laiby.app', 'אגוז.com', 'xn--abc.com', 'a b.com']) assert.ok(domainError(d, 'laiby.app'), d)
    assert.equal(domainError('egoz.co.il', 'laiby.app'), undefined)
    assert.deepEqual(['egoz.co.il', '_laiby.egoz.co.il', 'mail.egoz.co.il'].map((n) => shortName(n, 'mail.egoz.co.il')), ['@', '_laiby', 'mail']); assert.equal(shortName('_dmarc.egoz.com', 'egoz.com'), '_dmarc')
  })
  it('writes a file Cloudflare can read, without records that are there or must be edited', () => {
    const z = zoneFile([{ type: 'MX', name: 'e.com', value: 'mxa.mailgun.org', priority: 10, ok: false }, { type: 'TXT', name: 'k._domainkey.e.com', value: 'p=' + 'A'.repeat(300), ok: false }, { type: 'TXT', name: 'e.com', value: 'v=spf1 x', ok: false, edit: true }, { type: 'TXT', name: '_dmarc.e.com', value: 'v=DMARC1', ok: true }])
    assert.match(z, /^e\.com\.\t3600\tIN\tMX\t10 mxa\.mailgun\.org\.$/m); assert.match(z, /TXT\t"p=A{248}" "A{52}"/); assert.ok(!z.includes('spf1') && !z.includes('DMARC1'))
  })
})

describe('what is said to the services', () => {
  const real = globalThis.fetch; afterEach(() => { globalThis.fetch = real })
  it('opens at both, reads their records, and makes one route', async () => {
    const said: { method: string; url: string; body: string }[] = [], brevo = { authenticated: true, dns_records: { brevo_code: { host_name: '@', type: 'TXT', value: 'brevo-code=1', status: true }, dkim1: { host_name: 'brevo1._domainkey', type: 'CNAME', value: 'b1.x.dkim.brevo.com', status: false }, none: null } }, gun = { domain: { state: 'active' }, receiving_dns_records: [{ record_type: 'MX', value: 'mxa.eu.mailgun.org', priority: '10', valid: 'valid' }], sending_dns_records: [{ record_type: 'TXT', name: D, value: 'v=spf1 include:eu.mailgun.org ~all', valid: 'valid' }, { record_type: 'CNAME', name: 'email.' + D, value: 'eu.mailgun.org', valid: 'unknown' }] }
    globalThis.fetch = (async (u: string, i: RequestInit = {}) => { said.push({ method: i.method ?? 'GET', url: String(u), body: String(i.body ?? '') }); const mailgun = String(u).includes('mailgun'); return new Response(JSON.stringify(mailgun ? gun : i.method === 'POST' ? { code: 'duplicate_parameter' } : brevo), { status: mailgun ? (!i.method ? 404 : 200) : i.method === 'POST' ? 400 : 200 }) }) as typeof fetch
    const c = carriers({ brevoKey: 'b', mailgunKey: 'm', region: 'eu', base: 'https://laiby.example' }), l = await c.open(D)
    assert.deepEqual(l.map((x) => [x.type, x.name, x.ok]), [['TXT', D, true], ['CNAME', 'brevo1._domainkey.' + D, false], ['MX', D, true], ['TXT', D, true]])
    assert.equal((await c.check(D)).ok, true); await c.route(D); const r = new URLSearchParams(said.at(-1)!.body)
    assert.equal(r.get('expression'), 'match_recipient(".*@studio\\.example$")'); assert.deepEqual(r.getAll('action'), ['forward("https://laiby.example/hooks/mail/mime")', 'stop()'])
    globalThis.fetch = (async () => new Response('{}', { status: 401 })) as typeof fetch; await assert.rejects(c.check(D), /401/)
  })
  it('the web routes: only the signed-in owner, and closed when the server has no key', async () => {
    const start = async (c?: Carriers) => { const w = serve({ ...k.deps, resolver: names }, { mailgunKey: 'x', brevoHook: 'y', publicUrl: '', app: '/tmp', carriers: c }); await new Promise<void>((ok) => w.server.listen(0, '127.0.0.1', ok)); return { w, at: `http://127.0.0.1:${(w.server.address() as AddressInfo).port}/api` } }
    const { createHash } = await import('node:crypto'), t = 'a'.repeat(43); await k.db.system((q) => q("insert into sessions values ($1, $2, now() + interval '1 day')", [createHash('sha256').update(t).digest('hex'), k.tenant]))
    const a = await start(post), send = (at: string, path: string, body: any, type = 'application/json', cookie = `laiby=${t}`) => real(at + path, { method: 'POST', headers: { 'content-type': type, cookie }, body })
    assert.equal((await send(a.at, '/domain', '{"do":"connect","domain":"studio.example"}', undefined, '')).status, 401); assert.equal((await send(a.at, '/files?id=f-abc&name=a.pdf', 'x', 'application/octet-stream', '')).status, 401)
    assert.equal((await send(a.at, '/domain', '{"do":"connect","domain":"studio.example"}')).status, 200); assert.equal((await send(a.at, '/files?id=f-abc&name=' + encodeURIComponent('מחירון.pdf'), '%PDF', 'application/octet-stream')).status, 200)
    const big = await send(a.at, '/files?id=f-big&name=a.pdf', Buffer.alloc(4_100_000), 'application/octet-stream').catch(() => undefined); if (big) assert.equal(big.status, 413)
    const s = await (await real(a.at + '/state', { headers: { cookie: `laiby=${t}` } })).json() as any; assert.equal(s.studio.own.domain, D); assert.equal(s.files[0].title, 'מחירון'); assert.equal(s.files.length, 1); assert.equal(s.canConnect, true); assert.ok(!JSON.stringify(s.studio).includes('proof')); await a.w.close()
    const b = await start(); assert.equal((await send(b.at, '/domain', '{"do":"check"}')).status, 503); await b.w.close()
  })
})
