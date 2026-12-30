/** Opening a business from the sign-in screen, what a new one may send, and stopping one that harms the others. */
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { sendSome } from '../src/campaigns.ts'
import { serve } from '../src/http.ts'
import { flush } from '../src/mail.ts'
import { place, room, watch } from '../src/opening.ts'
import { DOMAIN, setup, signedIn } from './kit.ts'

const OWNER = 'owner@studio.example', WED = new Date('2026-12-30T10:00:00+02:00'), DAY = 864e5
let k: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof serve>, url = '', clock: Date, admin = ''
const google = { client: 'c', read: async (t: string) => (t ? { sub: 'g-' + t, email: t, name: 'חנה', sure: !t.includes('unsure') } : undefined) }
beforeEach(async () => {
  k = await setup(); clock = new Date(WED)
  web = serve({ ...k.deps, now: () => clock }, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: '.', founder: OWNER, google })
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}/api`; admin = await signedIn(k, OWNER, k.tenant, clock)
})
afterEach(() => web.close()); after(() => k.db.close())
const json = async (r: Response) => (await r.json()) as any
const jar = (r: Response, was = '') => { const m = new Map(was.split('; ').filter(Boolean).map((c) => [c.split('=')[0], c])); for (const c of r.headers.getSetCookie()) { const v = c.split(';')[0], n = v.split('=')[0]; if (/Max-Age=0/.test(c)) m.delete(n); else m.set(n, v) } return [...m.values()].join('; ') }
const post = (p: string, data: unknown, cookie = '') => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(data) }), get = (p: string, cookie = '') => fetch(url + p, { headers: { cookie } })
const signup = async (on = true) => assert.equal((await post('/businesses', { do: 'signup', on }, admin)).status, 200)
const code = async (email: string) => { const n = k.sent.length, r = await post('/auth/start', { email }); await flush(k.db, k.provider, clock); const m = k.sent.slice(n).find((x) => x.to === email); return { cookie: jar(r), code: m && /\d{4} \d{4}/.exec(m.text)![0].replace(' ', '') } }
/** Up to the opening screen. */
const arrive = async (email: string) => { const c = await code(email); assert.ok(c.code, 'a code was sent'); const r = await post('/auth/verify', { email, code: c.code }, c.cookie); assert.equal(r.status, 200); return jar(r, c.cookie) }
const GOOD = { name: 'חוגי דינה', handle: 'dina', agreed: true }
const opened = async (email = 'dina@post.example', b: object = GOOD) => { const c = await arrive(email), r = await post('/auth/open', b, c); assert.equal(r.status, 200); return jar(r, c) }

describe('opening a business', () => {
  it('is closed until the founder opens it, and the answer tells a stranger nothing', async () => {
    assert.equal((await code('dina@post.example')).code, undefined); assert.equal((await json(await get('/auth/me'))).signup, false); await signup(); assert.equal((await json(await get('/auth/me'))).signup, true); assert.ok((await code('dina@post.example')).code); await signup(false); assert.equal((await code('ruth@post.example')).code, undefined)
  })
  it('a new person proves an address, chooses a name and an address, and is inside as the owner', async () => {
    await signup(); const c = await arrive('dina@post.example'), me = await json(await get('/auth/me', c)); assert.deepEqual([me.stage, me.email, me.domain], ['open', 'dina@post.example', DOMAIN])
    assert.equal((await k.db.system((q) => q('select 1 from users where email = $1', ['dina@post.example']))).length, 0, 'nothing is kept before the business opens'); for (const p of ['/state', '/account', '/team']) assert.equal((await get(p, c)).status, 401)
    assert.deepEqual(await json(await get('/auth/handle?is=Dina&near=1', c)), { handle: 'dina', free: true }); const r = await post('/auth/open', GOOD, c), inside = jar(r, c); assert.equal(r.status, 200); assert.ok(!inside.includes('laiby_open')); assert.equal((await json(await get('/auth/me', inside))).stage, 'setup', 'a manager sets a second step first')
    const [t] = await k.db.system((q) => q("select t.*, m.role from tenants t join members m on m.tenant_id = t.id where handle = 'dina'")); assert.deepEqual([t.name, t.owner_email, t.self, t.role, t.plan, t.trial_until.getTime() - clock.getTime()], ['חוגי דינה', 'dina@post.example', true, 'admin', 'free', 14 * DAY])
    assert.equal((await post('/auth/open', { ...GOOD, handle: 'dina2' }, c)).status, 401, 'the pass works once')
  })
  it('refuses a taken, a reserved and a strange address, a name that pretends, and no promise', async () => {
    await signup(); const c = await arrive('dina@post.example'); assert.deepEqual(await json(await get('/auth/handle?is=egoz', c)), { handle: 'egoz', free: false, error: 'הכתובת הזאת כבר תפוסה' }); assert.equal((await json(await get('/auth/handle?is=egoz&near=1', c))).handle, 'egoz-2'); assert.equal((await get('/auth/handle?is=egoz')).status, 401, 'only for whoever proved an address')
    for (const bad of [{ handle: 'egoz' }, { handle: 'support' }, { handle: 'my-laiby' }, { handle: 'a b' }, { handle: 'דינה' }, { handle: 'a.b' }, { name: ' ' }, { name: 'Laiby תמיכה' }, { name: 'x@bank.example' }, { agreed: false }, { agreed: 'yes' }]) assert.equal((await post('/auth/open', { ...GOOD, ...bad }, c)).status, 422, JSON.stringify(bad))
    assert.equal((await k.db.system((q) => q('select 1 from tenants'))).length, 1); assert.equal((await post('/auth/open', GOOD, c)).status, 200, 'and a good one still works')
  })
  it('one person opens one business, also when two pages ask together; two people never share an address', async () => {
    await signup(); const a = await arrive('dina@post.example'), b = await arrive('dina@post.example'), c = await arrive('ruth@post.example'); await Promise.all([post('/auth/open', GOOD, a), post('/auth/open', { ...GOOD, handle: 'dina-b' }, b), post('/auth/open', GOOD, c)])
    const all = await k.db.system((q) => q("select owner_email as o, handle as h from tenants where self")); assert.equal(new Set(all.map((x) => x.o)).size, all.length); assert.equal(new Set(all.map((x) => x.h)).size, all.length)
  })
  it('closing the door also stops whoever stands in it; the pass ends after an hour', async () => {
    await signup(); const c = await arrive('dina@post.example'); await signup(false); assert.equal((await post('/auth/open', GOOD, c)).status, 403); await signup(); clock = new Date(clock.getTime() + 61 * 6e4); assert.equal((await post('/auth/open', GOOD, c)).status, 401); assert.equal((await json(await get('/auth/me', c))).stage, 'out')
  })
  it('the founder opens one while the door is closed, without a daily limit', async () => {
    await k.db.system((q) => q('delete from tenants')); await k.db.system((q) => q('delete from users')); await opened(OWNER, { ...GOOD, handle: 'mine' }); assert.equal((await k.db.system((q) => q('select self from tenants')))[0].self, false)
  })
  it('someone who was invited joins that business, and is not asked to open one', async () => {
    await signup(); await k.db.system((q) => q("insert into invitations (tenant_id, id, email, role, created_at, created_by, expires_at) values ($1, 'i1', 'esther@post.example', 'viewer', $2, '', $3)", [k.tenant, clock, new Date(clock.getTime() + DAY)])); const c = await arrive('esther@post.example'); assert.equal((await json(await get('/auth/me', c))).stage, 'ready')
  })
  it('with Google: a sure address opens; one Google does not run needs a code', async () => {
    await signup(); const first = await get('/auth/me'), c0 = jar(first), go = (credential: string) => post('/auth/google', { credential }, c0), r = await go('hana@gmail.com'), c = jar(r, c0); assert.equal(r.status, 200); assert.equal((await json(await get('/auth/me', c))).stage, 'open'); const o = await post('/auth/open', { ...GOOD, handle: 'hana' }, c); assert.equal(o.status, 200)
    const [u] = await k.db.system((q) => q("select name, google_sub from users where email = 'hana@gmail.com'")); assert.deepEqual([u.name, u.google_sub], ['חנה', 'g-hana@gmail.com']); assert.equal((await go('unsure@post.example')).status, 401)
  })
  it('strangers have a small count of codes, which never closes the way to people we know', async () => {
    await signup(); for (let i = 0; i < 20; i++) assert.ok((await code(`x${i}@post.example`)).code); assert.equal((await code('x20@post.example')).code, undefined); assert.ok((await code(OWNER)).code)
    clock = new Date(clock.getTime() + 61 * 6e4); for (let i = 0; i < 5; i++) assert.ok((await code('one@post.example')).code); assert.equal((await code('one@post.example')).code, undefined)
  })
})

describe('what anyone could do with a new business', () => {
  const admin2 = async () => signedIn(k, 'dina@post.example', 't-dina', clock), held = (t: string, n: number) => k.db.system((q) => q("insert into inbound (tenant_id, id, at, sender, name, body, audience, outcome) select $1, 'h' || i, $3, 'v' || i || '@post.example', '', 'x', 'all', 'held' from generate_series(1, $2::int) i", [t, n, clock]))
  it('letting unproven people in by hand cannot become a mailer: few a day, and none when stopped', async () => {
    await signup(); await opened(); const c = await admin2(); await held('t-dina', 13); for (let i = 1; i <= 10; i++) assert.equal((await post('/act', { do: 'admit', id: 'h' + i }, c)).status, 200); assert.equal((await post('/act', { do: 'admit', id: 'h11' }, c)).status, 429)
    clock = new Date(clock.getTime() + DAY + 1000); await post('/businesses', { do: 'pause', id: 't-dina' }, await signedIn(k, OWNER, k.tenant, clock)); assert.equal((await post('/act', { do: 'admit', id: 'h12' }, await admin2())).status, 403)
  })
  it('invitations: ten a day, none when stopped, and no address inside the name of who invites', async () => {
    await signup(); await opened(); const c = await admin2(), invite = (a: number, n: number) => post('/team', { do: 'invite', emails: Array.from({ length: n }, (_, i) => `i${a + i}@post.example`), role: 'viewer' }, c); await k.db.system((q) => q("update users set name = 'www.bank.example' where email = 'dina@post.example'")); const m = k.sent.length; assert.equal((await invite(0, 10)).status, 200); assert.equal((await invite(20, 1)).status, 429); await flush(k.db, k.provider, clock); assert.doesNotMatch(k.sent.slice(m).map((x) => x.text).join(), /bank/)
    await k.db.system((q) => q("delete from audit where action = 'member.invited'")); await post('/businesses', { do: 'pause', id: 't-dina' }, admin); assert.equal((await invite(30, 1)).status, 403)
  })
  it('an invitation from a stranger does not catch someone who came to open a business', async () => {
    await signup(); await opened(); await k.db.system((q) => q("insert into invitations (tenant_id, id, email, role, created_at, created_by, expires_at) values ('t-dina', 'i1', 'ruth@post.example', 'viewer', $1, '', $2), ('t-dina', 'i2', 'lea@post.example', 'viewer', $1, '', $2)", [clock, new Date(clock.getTime() + DAY)]))
    const c = await arrive('ruth@post.example'), me = await json(await get('/auth/me', c)); assert.deepEqual([me.stage, me.invites], ['open', [{ id: 't-dina', name: 'חוגי דינה' }]]); const r = await post('/auth/open', { ...GOOD, handle: 'ruth' }, c); assert.equal(r.status, 200); const of = (e: string) => k.db.system((q) => q('select m.tenant_id as t from members m join users u on u.id = m.user_id where u.email = $1', [e])); assert.deepEqual(await of('ruth@post.example'), [{ t: 't-ruth' }])
    const l = await arrive('lea@post.example'); assert.equal((await post('/auth/open', { join: k.tenant }, l)).status, 404); const j = await post('/auth/open', { join: 't-dina' }, l); assert.equal(j.status, 200); assert.equal((await json(await get('/auth/me', jar(j, l)))).stage, 'ready'); assert.deepEqual(await of('lea@post.example'), [{ t: 't-dina' }])
  })
  it('one private domain opens three a day; an address whose domain takes no mail gets no code', async () => {
    await signup(); for (const n of ['a1', 'a2', 'a3']) await opened(`${n}@post.example`, { ...GOOD, handle: n }); const c = await arrive('a4@post.example'); assert.equal((await post('/auth/open', { ...GOOD, handle: 'a4' }, c)).status, 429); assert.equal((await code('x@nowhere.example')).code, undefined)
  })
  it('codes that come back stop more codes to strangers, and not to people we know', async () => {
    await signup(); await k.db.system((q) => q("insert into outbox (kind, mail, next_at, created_at, status, error) select 'login', '{}', $1, $1, 'failed', 'bounced' from generate_series(1, 25)", [clock])); assert.equal((await code('new@post.example')).code, undefined); assert.ok((await code(OWNER)).code)
  })
  it('a list has a ceiling until the founder trusts the business', async () => {
    await signup(); await opened(); const c = await admin2(); await k.db.system((q) => q("update tenants set plan = 'pro', tier = 10000 where id = 't-dina'")); await k.db.system((q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) select 't-dina', 'p' || i, 'p' || i || '@post.example', '', 'active', 'import', $1 from generate_series(1, 5000) i", [clock])); const add = () => post('/act', { do: 'import', source: 'x', people: [{ id: 'new1', email: 'n@post.example', name: '' }] }, c); assert.equal((await add()).status, 422); await post('/businesses', { do: 'trust', id: 't-dina', on: true }, admin); assert.equal((await add()).status, 200)
  })
  it('the founder may free the address of an empty business, never of one with people in it', async () => {
    await signup(); await opened(); await opened('ruth@post.example', { ...GOOD, handle: 'ruth' }); await k.db.system((q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ('t-ruth', 'p', 'p@post.example', '', 'removed', 'import', $1)", [clock])); const rm = (id: string) => post('/businesses', { do: 'remove', id }, admin); assert.equal((await rm('t-ruth')).status, 422); assert.equal((await rm(k.tenant)).status, 422); assert.equal((await rm('t-dina')).status, 200); assert.deepEqual((await k.db.system((q) => q('select handle from tenants order by 1'))).map((t) => t.handle), ['egoz', 'ruth'])
  })
  it('a home on the new internet counts as one place', () => { assert.equal(place('2001:db8:1:2:aaaa::1'), place('2001:db8:1:2:bbbb:1:2:3')); assert.notEqual(place('2001:db8:1:2::1'), place('2001:db8:1:3::1')); assert.equal(place('::ffff:10.0.0.1'), '10.0.0.1'); assert.equal(place('10.0.0.1'), '10.0.0.1'); assert.equal(place('::1'), '0:0:0:0::') })
})

describe('a new business sends a little more every day', () => {
  const people = (t: string, n: number) => k.db.system((q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) select $1, 'p' || i, 'p' || i || '@post.example', '', 'active', 'import', $3 from generate_series(1, $2::int) i", [t, n, clock]))
  const start = (t: string, id = 'c1') => k.db.system(async (q) => { await q("insert into campaigns (tenant_id, id, title, status, audience, subject, content, at, updated_at, results) values ($1, $2, 'x', 'sending', 'all', 'x', $3, $4, $4, '{}')", [t, id, JSON.stringify([{ id: 1, type: 'text', text: 'שלום' }]), clock]); await q("insert into deliveries (tenant_id, campaign_id, subscriber_id, email, next_at) select tenant_id, $2, id, email, $3 from subscribers where tenant_id = $1 and status = 'active'", [t, id, clock]) })
  const work = async () => { const n = k.sent.length; let i = 0; while ((await sendSome(k.db, { domain: DOMAIN, base: '' }, k.provider, () => clock)) === 'more' && i++ < 200); return k.sent.length - n }
  const fill = async (t: string, n: number, at: Date) => { await people(t, n); await start(t); await k.db.system((q) => q("update deliveries set status = 'sent', sent_at = $2 where tenant_id = $1", [t, at])) }
  it('stops at the limit, goes on the next day with twice as many, and loses nobody', async () => {
    await signup(); await opened(); const t = 't-dina'; await people(t, 700); await start(t)
    assert.equal(await work(), 200); assert.equal(await work(), 0); clock = new Date(clock.getTime() + DAY + 6e4); assert.equal(await work(), 400); clock = new Date('2027-01-03T10:00:00+02:00'); assert.equal(await work(), 100)
    assert.equal((await k.db.system((q) => q("select status from campaigns where id = 'c1' and tenant_id = $1", [t])))[0].status, 'sent')
  })
  it('a mail whose first try has no answer is tried again also when nothing is left for today', async () => {
    await signup(); await opened(); const t = 't-dina'; await people(t, 230); await start(t); await k.db.system((q) => q("update deliveries set status = 'sending', tries = 1, first_at = $2, next_at = $2 where tenant_id = $1 and subscriber_id in ('p1', 'p2')", [t, new Date(clock.getTime() - 6e4)])); await k.db.system((q) => q("update deliveries set status = 'sent', sent_at = $2, next_at = $2 where tenant_id = $1 and subscriber_id not in ('p1', 'p2') and substr(subscriber_id, 2)::int <= 202", [t, clock]))
    assert.equal(await work(), 2); assert.equal(await sendSome(k.db, { domain: DOMAIN, base: '' }, k.provider, () => clock), 'done', 'and then it rests')
  })
  it('one that waits does not hold up another; the older ones and the trusted have no limit', async () => {
    await signup(); await opened(); await people('t-dina', 250); await people(k.tenant, 300); await start('t-dina'); await start(k.tenant); assert.equal(await work(), 500); await post('/businesses', { do: 'trust', id: 't-dina', on: true }, admin); clock = new Date(clock.getTime() + 16 * 6e4); assert.equal(await work(), 50); assert.equal(await k.db.system((q) => room(q, 't-dina', clock)), undefined)
  })
  it('too many addresses that do not exist stop it, a ticket tells the founder, and only the founder lets it go on', async () => {
    await signup(); const dina = await opened(); await fill('t-dina', 100, clock); await k.db.system((q) => q("update deliveries set status = 'bounced' where tenant_id = 't-dina' and subscriber_id in ('p1','p2','p3','p4','p5','p6','p7','p8','p9','p10')")); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), false, 'exactly a tenth')
    await k.db.system((q) => q("update deliveries set status = 'bounced' where tenant_id = 't-dina' and subscriber_id = 'p11'")); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), true); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), false, 'told once')
    await start('t-dina', 'c2'); assert.equal(await work(), 0); const [t] = await json(await get('/tickets', admin)); assert.match(t.subject, /חוגי דינה/); assert.equal(t.email, 'dina@post.example'); await flush(k.db, k.provider, clock); assert.equal(k.sent.at(-1)!.to, 'dina@post.example')
    for (const c of [dina, '']) for (const a of [{ do: 'resume', id: 't-dina' }, { do: 'signup', on: true }, { do: 'trust', id: 't-dina', on: true }]) assert.ok([401, 403, 404].includes((await post('/businesses', a, c)).status)); assert.ok([401, 403, 404].includes((await get('/businesses', dina)).status))
    const { list } = await json(await get('/businesses', admin)), b = list.find((x: any) => x.id === 't-dina'); assert.deepEqual([b.paused, b.sent, b.bounced, b.self], ['bounce', 100, 11, true]); assert.equal((await post('/businesses', { do: 'resume', id: 't-dina' }, admin)).status, 200); clock = new Date(clock.getTime() + 1000); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), false, 'what was, does not count again')
  })
  it('three marks as spam stop a small one; a few among many do not', async () => {
    await signup(); await opened(); await fill('t-dina', 40, clock); await k.db.system((q) => q("update deliveries set spam_at = $1 where tenant_id = 't-dina' and subscriber_id in ('p1','p2')", [clock])); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), false); await k.db.system((q) => q("update deliveries set spam_at = $1 where tenant_id = 't-dina' and subscriber_id = 'p3'", [clock])); assert.equal(await watch(k.db, DOMAIN, 't-dina', clock), true)
  })
  it('a stopped business can neither plan nor send, and still reads its data', async () => {
    assert.equal((await post('/businesses', { do: 'pause', id: k.tenant }, admin)).status, 200); await people(k.tenant, 1); const r = await post('/act', { do: 'plan', id: 'c9', title: 'x', audience: 'all', at: new Date(clock.getTime() + DAY / 4).toISOString(), content: [{ id: 1, type: 'text', text: 'שלום' }] }, admin); assert.equal(r.status, 403); assert.match((await json(r)).error, /נעצרה/); assert.equal((await json(await get('/state', admin))).studio.paused, 'founder')
  })
})
