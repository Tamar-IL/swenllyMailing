import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign as signBytes, type KeyObject } from 'node:crypto'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose'
import { abilities, needs, ROLES, type Role } from '../../app/src/data/roles.ts'
import { google } from '../src/google.ts'
import { serve } from '../src/http.ts'
import { flush } from '../src/mail.ts'
import { clean, pulse, scrub, tunnel } from '../src/monitor.ts'
import { createStudio } from '../src/people.ts'
import { sha } from '../src/safe.ts'
import { base32, lock, stepAt, stepOf, totp, unlock } from '../src/second.ts'
import { settings } from '../src/config.ts'
import { openDatabase } from '../src/db.ts'
import { giveApp, join, setup, signedIn, userOf } from './kit.ts'

type Kit = Awaited<ReturnType<typeof setup>>
const OWNER = 'owner@studio.example', CLIENT = 'laiby-1.apps.googleusercontent.com'
const pair = await generateKeyPair('RS256', { extractable: true }), jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'g1', alg: 'RS256' }] })
let k: Kit, web: ReturnType<typeof serve>, url = '', clock: Date
beforeEach(async () => {
  k = await setup(); clock = new Date()
  web = serve({ ...k.deps, now: () => clock }, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: '.', google: { client: CLIENT, read: google(CLIENT, jwks) }, checks: () => ({ letters: alive }) })
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}`
})
afterEach(() => web.close()); after(() => k.db.close())
let alive = true
const later = (min: number) => { clock = new Date(clock.getTime() + min * 6e4) }
const post = (p: string, data: unknown, cookie = '') => fetch(url + '/api' + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(data) }), get = (p: string, cookie = '') => fetch(url + '/api' + p, { headers: { cookie } })
const jar = (r: Response, name = 'laiby') => r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='))!
const json = async (r: Response) => (await r.json()) as any
const mails = async () => { await flush(k.db, k.provider, clock); return k.sent.splice(0) }
/** From nothing to a session, with a mailed code. */
async function enter(email: string, more = '') {
  const s = await post('/auth/start', { email }, more), m = (await mails()).find((x) => x.to === email && /\d{4} \d{4}/.test(x.text)); if (!m) return
  const r = await post('/auth/verify', { email, code: /\d{4} \d{4}/.exec(m.text)![0].replace(' ', '') }, [jar(s, 'laiby_code'), more].filter(Boolean).join('; ')); assert.equal(r.status, 200); return jar(r)
}

describe('what each role may do', () => {
  const ACTIONS: Record<string, object> = { people: { do: 'add', id: 'p1', email: 'p@post.example', name: '', groups: [] }, import: { do: 'import', people: [], group: '', source: 'א', at: '' }, groups: { do: 'createGroup', id: 'g1', name: 'א', slug: '1' }, files: { do: 'renameFile', id: 'x', title: 'א' }, write: { do: 'discard', id: 'x' }, send: { do: 'unplan', id: 'x' } }
  it('every role against every ability, on every route', async () => {
    for (const role of Object.keys(ROLES) as Role[]) {
      const email = role + '@studio.example'; await join(k, email, role); const cookie = await signedIn(k, email), has = abilities({ role }) as readonly string[]
      for (const [a, body] of Object.entries(ACTIONS)) { assert.equal(needs(body as never), a); assert.equal((await post('/act', body, cookie)).status === 403, !has.includes(a), `${role} ${a}`) }
      assert.equal((await post('/domain', { do: 'check' }, cookie)).status, has.includes('domain') ? 503 : 403, role + ' domain')
      const raw = (p: string, type: string) => fetch(url + '/api' + p, { method: 'POST', headers: { 'content-type': type, cookie }, body: 'x' })
      assert.equal((await raw('/media', 'image/png')).status, has.includes('write') ? 400 : 403, role + ' picture'); assert.equal((await raw(`/files?id=f-${role}&name=a.pdf`, 'application/octet-stream')).status, has.includes('files') ? 200 : 403, role + ' file')
      assert.equal((await get('/state', cookie)).status, 200); assert.equal((await get('/team', cookie)).status, role === 'admin' ? 200 : 403, role + ' reads the team'); assert.equal((await post('/team', { do: 'invite', emails: ['x@post.example'], role: 'viewer' }, cookie)).status, role === 'admin' ? 200 : 403, role + ' invites')
    }
  })
  it('a personal choice counts at once, and what is unknown is refused', async () => {
    const id = await join(k, 'v@studio.example', 'viewer', ['files']), cookie = await signedIn(k, 'v@studio.example'), admin = await signedIn(k)
    assert.equal((await post('/act', ACTIONS.files, cookie)).status, 200); assert.equal((await post('/act', ACTIONS.people, cookie)).status, 403)
    assert.equal((await post('/team', { do: 'role', user: id, role: 'viewer', can: ['people', 'team', 'root'] }, admin)).status, 200)
    assert.equal((await post('/act', ACTIONS.people, cookie)).status, 200); assert.equal((await post('/act', ACTIONS.files, cookie)).status, 403)
    for (const bad of ['constructor', 'toString', '', undefined]) assert.equal((await post('/act', { do: bad }, admin)).status, 400)
    assert.equal((await post('/team', { do: 'role', user: id, role: 'owner' }, admin)).status, 400)
  })
  it('the record names who did it', async () => { const c = await signedIn(k); await post('/act', ACTIONS.people, c); const [a] = await k.db.system((q) => q("select actor from audit where action = 'add'")); assert.equal(a.actor, await userOf(k)) })
})

describe('the team', () => {
  const invite = (email: string, role = 'staff', c = '', can?: string[]) => post('/team', { do: 'invite', emails: [email], role, can }, c)
  it('an invited person signs in with that address and is in, and nobody else gets a code', async () => {
    const admin = await signedIn(k); assert.equal((await invite(' New@Post.example ', 'staff', admin)).status, 200)
    const [m] = await mails(); assert.equal(m.to, 'new@post.example'); assert.match(m.subject, /סטודיו אגוז/); assert.equal((await json(await get('/team', admin))).invitations.length, 1)
    assert.equal(await enter('stranger@post.example'), undefined)
    const c = (await enter('new@post.example'))!, s = await json(await get('/state', c)); assert.equal(s.me.role, 'staff'); assert.equal((await get('/team', c)).status, 403)
    const t = await json(await get('/team', admin)); assert.equal(t.invitations.length, 0); assert.equal(t.members.length, 2)
  })
  it('an invitation runs out, and one that was cancelled is worth nothing', async () => {
    const admin = await signedIn(k); await invite('a@post.example', 'viewer', admin); await invite('b@post.example', 'viewer', admin); await mails()
    const { invitations } = await json(await get('/team', admin)); await post('/team', { do: 'cancel', id: invitations.find((i: any) => i.email === 'b@post.example').id }, admin); assert.equal(await enter('b@post.example'), undefined)
    later(14 * 1440 + 1); assert.equal(await enter('a@post.example'), undefined)
  })
  it('removing someone closes every door at once', async () => {
    const id = await join(k, 's@studio.example', 'staff'), c = await signedIn(k, 's@studio.example'), admin = await signedIn(k), live = (await fetch(url + '/api/events', { headers: { cookie: c } })).body!.getReader(); await live.read()
    assert.equal((await post('/team', { do: 'remove', user: id }, admin)).status, 200); assert.equal((await get('/state', c)).status, 401)
    const ended = (async () => { for (;;) if ((await live.read()).done) return true })(); assert.ok(await ended); assert.equal(await enter('s@studio.example'), undefined)
  })
  it('there is always a full manager, and nobody changes themselves', async () => {
    const admin = await signedIn(k), me = await userOf(k); for (const c of [{ do: 'remove', user: me }, { do: 'role', user: me, role: 'viewer' }, { do: 'reset', user: me }]) assert.equal((await post('/team', c, admin)).status, 422)
    const two = await join(k, 'two@studio.example', 'admin'), c2 = await signedIn(k, 'two@studio.example'); const both = await Promise.all([post('/team', { do: 'remove', user: two }, admin), post('/team', { do: 'remove', user: me }, c2)])
    assert.deepEqual(both.map((r) => r.status === 200).sort(), [false, true]); assert.equal((await k.db.system((q) => q("select 1 from members where role = 'admin'"))).length, 1)
  })
  it('one business cannot reach the people of another', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'other', owner: 'o@other.example' })), theirs = await userOf(k, 'o@other.example'), admin = await signedIn(k)
    for (const c of [{ do: 'remove', user: theirs }, { do: 'role', user: theirs, role: 'viewer' }, { do: 'reset', user: theirs }, { do: 'notices', user: theirs }]) assert.equal((await post('/team', c, admin)).status, 404)
    assert.equal((await post('/auth/change', { do: 'switch', tenant: other }, admin)).status, 403)
    for (const t of ['users', 'sessions', 'members', 'passkeys', 'recovery_codes', 'invitations', 'browsers']) await assert.rejects(k.db.tenant(k.tenant, (x) => x(`select * from ${t}`)), t)
  })
  it('someone in two businesses moves between them, with the role of each', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'other', owner: 'o@other.example' })); await join(k, OWNER, 'viewer', null, other); const c = await signedIn(k)
    assert.equal((await post('/auth/change', { do: 'switch', tenant: other }, c)).status, 200); const s = await json(await get('/state', c)); assert.equal(s.studio.name, 'אחר'); assert.equal(s.me.role, 'viewer'); assert.equal((await get('/team', c)).status, 403)
    await join(k, 'x@other.example', 'admin', null, other); assert.equal((await post('/team', { do: 'reset', user: await userOf(k) }, await signedIn(k, 'x@other.example', other))).status, 422, 'their second step also guards another business')
  })
  it('the notices go to someone who is still here', async () => {
    const admin = await signedIn(k), id = await join(k, 'n@studio.example', 'manager'); await post('/team', { do: 'notices', user: id }, admin); const to = async () => (await k.db.system((q) => q('select owner_email as e from tenants')))[0].e
    assert.equal(await to(), 'n@studio.example'); await post('/team', { do: 'remove', user: id }, admin); assert.equal(await to(), OWNER)
  })
  it('the other full managers hear of a change, and it is on record', async () => {
    await join(k, 'two@studio.example', 'admin'); const id = await join(k, 's@studio.example', 'staff'), admin = await signedIn(k); await mails(); await post('/team', { do: 'role', user: id, role: 'manager' }, admin)
    const m = await mails(); assert.deepEqual(m.map((x) => x.to), ['two@studio.example']); const [a] = await k.db.system((q) => q("select actor, detail from audit where action = 'member.role'")); assert.equal(a.actor, await userOf(k)); assert.equal(a.detail.from.role, 'staff'); assert.equal(a.detail.to.role, 'manager')
  })
  it('no more than fifty invitations an hour', async () => { const admin = await signedIn(k), many = (n: number) => Array.from({ length: 20 }, (_, i) => `p${n}-${i}@post.example`); for (const n of [1, 2]) assert.equal((await post('/team', { do: 'invite', emails: many(n), role: 'viewer' }, admin)).status, 200); assert.equal((await post('/team', { do: 'invite', emails: many(3), role: 'viewer' }, admin)).status, 429) })
})

describe('the second step', () => {
  it('matches the published examples of RFC 6238', () => { const s = Buffer.from('12345678901234567890'); for (const [t, c] of [[59, '287082'], [1111111109, '081804'], [20000000000, '353130']] as const) assert.equal(totp(s, Math.floor(t / 30)), c); assert.equal(base32(Buffer.from('foobar')), 'MZXW6YTBOI'); assert.equal(stepOf(s, '287082', new Date(59e3), 1), undefined) })
  it('the secret is locked to its person', () => { const b = lock(Buffer.from('s'), 'key', 'u1'); assert.equal(unlock(b, 'key', 'u1').toString(), 's'); assert.throws(() => unlock(b, 'key', 'u2')); assert.throws(() => unlock(b, 'other', 'u1')) })
  it('a manager must set one before anything opens, and gets recovery codes once', async () => {
    const c = (await enter(OWNER))!; for (const p of ['/state', '/team', '/account', '/events']) assert.equal((await get(p, c)).status, 403, p); assert.equal((await json(await get('/auth/me', c))).stage, 'setup'); assert.equal((await post('/auth/change', { do: 'name', name: 'א' }, c)).status, 403)
    const { key } = await json(await post('/auth/app/start', {}, c)), secret = read32(key); assert.equal((await post('/auth/app', { code: '000000' }, c)).status, 422)
    const r = await post('/auth/app', { code: totp(secret, stepAt(clock)) }, c), { codes } = await json(r), in1 = jar(r); assert.equal(codes.length, 10); assert.equal((await get('/state', in1)).status, 200); assert.equal((await get('/state', c)).status, 401, 'the token from before is worth nothing')
    const [u] = await k.db.system((q) => q('select totp from users where email = $1', [OWNER])); assert.ok(!u.totp.includes(key))
    const again = (await enter(OWNER))!; assert.equal((await json(await get('/auth/me', again))).stage, 'second')
    for (const p of ['/auth/app/start', '/auth/passkey/new']) assert.equal((await post(p, {}, again)).status, 403, 'a stolen mailbox cannot add a way of its own')
    assert.equal((await post('/auth/second', { code: totp(secret, stepAt(clock)) }, again)).status, 422, 'a code that was used once')
    const back = await post('/auth/second', { code: codes[0].toLowerCase().replace('-', ' ') }, again); assert.equal(back.status, 200); assert.equal((await get('/state', jar(back))).status, 200)
    const third = (await enter(OWNER))!; assert.equal((await post('/auth/second', { code: codes[0] }, third)).status, 422, 'a recovery code works once')
  })
  it('five wrong codes close it for a quarter of an hour, in every browser', async () => {
    const app = await giveApp(k), c = (await enter(OWNER))!; for (let i = 0; i < 5; i++) assert.equal((await post('/auth/second', { code: '123456' }, c)).status, i < 4 ? 422 : 429)
    assert.equal((await post('/auth/second', { code: app.code(clock) }, c)).status, 429); assert.equal((await post('/auth/second', { code: app.code(clock) }, (await enter(OWNER))!)).status, 429); later(16); assert.equal((await post('/auth/second', { code: app.code(clock) }, c)).status, 200)
  })
  it('each round of wrong codes closes it for longer, and the person is told', async () => {
    const app = await giveApp(k), c = (await enter(OWNER))!; await mails(); const round = async () => { for (let i = 0; i < 5; i++) await post('/auth/second', { code: '123456' }, c) }, right = async () => (await post('/auth/second', { code: app.code(clock) }, c)).status
    await round(); assert.match((await mails())[0].subject, /ניסיונות/); later(16); await round(); later(16); assert.equal(await right(), 429, 'an hour now'); later(45); await round(); later(120); assert.equal(await right(), 429, 'and then a day')
  })
  it('what is sensitive asks again after half an hour, and nothing else does', async () => {
    const c = await signedIn(k); await join(k, 's@studio.example', 'staff'); later(31); const app = await giveApp(k); const body = { do: 'invite', emails: ['x@post.example'], role: 'viewer' }
    const no = await post('/team', body, c); assert.equal(no.status, 403); assert.equal((await json(no)).code, 'again'); for (const d of ['recovery', 'dropApp', 'unlinkGoogle']) assert.equal((await post('/auth/change', { do: d }, c)).status, 403); assert.equal((await get('/state', c)).status, 200)
    const r = await post('/auth/second', { code: app.code(clock) }, c); assert.equal((await post('/team', body, jar(r))).status, 200)
  })
  it('the last way stays for whoever needs one, and staff may take theirs off', async () => {
    const c = await signedIn(k); assert.equal((await post('/auth/change', { do: 'dropApp' }, c)).status, 422); assert.equal((await json(await get('/account', c))).app, true)
    await join(k, 's@studio.example', 'staff'); assert.equal((await post('/auth/change', { do: 'dropApp' }, await signedIn(k, 's@studio.example'))).status, 200)
  })
  it('a rise in the role asks for the second step at the very next request', async () => { const id = await join(k, 's@studio.example', 'staff'), c = (await enter('s@studio.example'))!; assert.equal((await get('/state', c)).status, 200); await post('/team', { do: 'role', user: id, role: 'manager' }, await signedIn(k)); assert.equal((await json(await get('/state', c))).code, 'setup') })
  it('a full manager resets a teammate who lost theirs, and they choose again', async () => { const id = await join(k, 'm@studio.example', 'manager'), c = await signedIn(k, 'm@studio.example'); await mails(); assert.equal((await post('/team', { do: 'reset', user: id }, await signedIn(k))).status, 200); assert.ok((await mails()).some((m) => m.to === 'm@studio.example')); assert.equal((await get('/state', c)).status, 401); assert.equal((await json(await get('/auth/me', (await enter('m@studio.example'))!))).stage, 'setup') })
  it('passkeys: only the right key, for this site, for this question, once', async () => {
    const c = (await enter(OWNER))!, key = authenticator('http://localhost'), ask = await json(await post('/auth/passkey/new', {}, c)); assert.equal(ask.rp.id, 'localhost'); assert.equal(ask.authenticatorSelection.userVerification, 'required')
    assert.equal((await post('/auth/passkey/add', { answer: authenticator('http://evil.example').create(ask) }, c)).status, 422, 'another site')
    assert.equal((await post('/auth/passkey/add', { answer: key.create(ask) }, c)).status, 422, 'a question is good for one answer')
    const r = await post('/auth/passkey/add', { answer: key.create(await json(await post('/auth/passkey/new', {}, c))) }, c); assert.equal(r.status, 200); assert.equal((await json(r)).codes.length, 10)
    const two = (await enter(OWNER))!, q1 = await json(await post('/auth/passkey/ask', {}, two)); assert.equal(q1.allowCredentials[0].id, key.id); const answer = key.get(q1)
    const other = (await enter(OWNER))!; await post('/auth/passkey/ask', {}, other); assert.equal((await post('/auth/passkey', { answer }, other)).status, 422, 'the answer to another browser’s question')
    const ok = await post('/auth/passkey', { answer }, two); assert.equal(ok.status, 200); assert.equal((await get('/state', jar(ok))).status, 200); assert.equal((await post('/auth/passkey', { answer }, jar(ok))).status, 422, 'the same answer again')
    const q2 = await json(await post('/auth/passkey/ask', {}, other)); assert.equal((await post('/auth/passkey', { answer: key.get(q2, false) }, other)).status, 422, 'without the finger or the code of the device')
    await join(k, 'thief@studio.example', 'admin'); await giveApp(k, 'thief@studio.example'); const t = (await enter('thief@studio.example'))!; assert.equal((await post('/auth/passkey', { answer: key.get(q2) }, t)).status, 422, 'someone else’s key')
  })
})

describe('what the security review found', () => {
  it('an invitation does not outlive the place of whoever sent it', async () => {
    const id = await join(k, 'm@studio.example', 'admin'), m = await signedIn(k, 'm@studio.example'), a = await signedIn(k)
    for (const c of [{ do: 'role', user: id, role: 'viewer' }, { do: 'remove', user: id }]) { await post('/team', { do: 'invite', emails: ['alt@post.example'], role: 'admin' }, m); assert.equal((await post('/team', c, a)).status, 200); assert.equal((await json(await get('/team', a))).invitations.length, 0); assert.equal(await enter('alt@post.example'), undefined); await post('/team', { do: 'role', user: id, role: 'admin' }, a) }
  })
  it('someone who already belongs somewhere is asked before joining another business', async () => {
    const t = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher' + randomBytes(3).toString('hex'), owner: 'o2@studio.example' })); await join(k, 's@studio.example', 'staff'); const invite = async () => { assert.equal((await post('/team', { do: 'invite', emails: ['s@studio.example'], role: 'manager' }, await signedIn(k, 'o2@studio.example', t))).status, 200) }
    await invite(); const c = (await enter('s@studio.example'))!, mine = async () => json(await get('/account', c)); let a = await mine(); assert.deepEqual([a.businesses.length, a.invited.length, a.required], [1, 1, false]); assert.equal((await post('/auth/change', { do: 'switch', tenant: t }, c)).status, 403)
    await post('/auth/change', { do: 'decline', tenant: t }, c); a = await mine(); assert.deepEqual([a.businesses.length, a.invited.length], [1, 0]); assert.equal((await post('/auth/change', { do: 'join', tenant: t }, c)).status, 404)
    await invite(); assert.equal((await post('/auth/change', { do: 'join', tenant: t }, c)).status, 200); a = await mine(); assert.deepEqual([a.businesses.length, a.invited.length], [2, 0]); assert.equal((await post('/auth/change', { do: 'switch', tenant: t }, c)).status, 200); assert.equal((await json(await get('/state', c))).code, 'setup')
  })
  it('whoever may only write adds a file, and cannot replace one', async () => {
    const up = (c: string, id: string) => fetch(`${url}/api/files?id=${id}&name=a.pdf`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: c }, body: '%PDF-1.7' }); await join(k, 'w@studio.example', 'viewer'); await k.db.system((q) => q("update members set can = '{write}' where user_id = (select id from users where email = 'w@studio.example')")); const w = await signedIn(k, 'w@studio.example')
    assert.equal((await up(await signedIn(k), 'file-1')).status, 200); assert.equal((await up(w, 'file-1')).status, 403); assert.equal((await up(w, 'file-2')).status, 200)
  })
  it('an open page is closed when the person signs out', async () => { const c = await signedIn(k), r = await get('/events', c), read = r.body!.getReader(); await read.read(); await post('/auth/leave', {}, c); for (;;) if ((await read.read()).done) break })
  it('nonsense is refused, not reported as our fault', async () => {
    assert.equal((await fetch(url + '/api/auth/start', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: '{}' })).status, 403)
    for (const email of [{ toString: 1 }, null, 5, ['a@post.example']]) assert.equal((await post('/auth/start', { email })).status, 200); assert.equal((await post('/auth/verify', { email: { toString: 1 }, code: {} })).status, 401)
  })
})

describe('sessions', () => {
  it('end after twelve quiet hours, after a week, and when asked', async () => {
    const quiet = await signedIn(k, OWNER, k.tenant, clock); later(11 * 60); assert.equal((await get('/state', quiet)).status, 200); later(11 * 60); assert.equal((await get('/state', quiet)).status, 200, 'use keeps it open'); later(12 * 60 + 1); assert.equal((await get('/state', quiet)).status, 401)
    const app = await giveApp(k); let c = (await enter(OWNER))!; c = jar(await post('/auth/second', { code: app.code(clock) }, c)); for (let i = 0; i < 17; i++) { later(600); if (i < 16) assert.equal((await get('/state', c)).status, 200, 'use ' + i) } assert.equal((await get('/state', c)).status, 401, 'a week')
  })
  it('one person sees and ends only their own', async () => {
    const a = await signedIn(k), b = await signedIn(k), id = await join(k, 's@studio.example', 'staff'), s = await signedIn(k, 's@studio.example'), mine = await json(await get('/account', s)); assert.equal(mine.sessions.length, 1); assert.ok(!JSON.stringify(mine).includes(sha(a.slice(6))))
    await post('/auth/change', { do: 'end', id: mine.sessions[0].id }, a); assert.equal((await get('/state', s)).status, 200); await post('/auth/change', { do: 'others' }, a); assert.equal((await get('/state', b)).status, 401); assert.equal((await get('/state', a)).status, 200); assert.equal((await get('/state', s)).status, 200); void id
  })
  it('a sign-in from a new browser is told to the person, and from a known one is not', async () => {
    const first = 'laiby_known=' + 'a'.repeat(43), second = 'laiby_known=' + 'b'.repeat(43); await enter(OWNER, first); assert.equal((await mails()).length, 0); await enter(OWNER, first); assert.equal((await mails()).length, 0); await enter(OWNER, second); const [m] = await mails(); assert.match(m.subject, /דפדפן חדש/)
  })
})

describe('sign in with Google', () => {
  const mark = 'laiby_ask=' + 'n'.repeat(43), nonce = sha('google ' + 'n'.repeat(43))
  const token = (o: Record<string, unknown> = {}, h: { iss?: string; aud?: string; exp?: number; key?: any; alg?: string } = {}) => new SignJWT({ email: 'owner@gmail.com', email_verified: true, name: 'תמר', nonce, ...o }).setProtectedHeader({ alg: h.alg ?? 'RS256', kid: 'g1' }).setSubject(String(o.sub ?? '100')).setIssuer(h.iss ?? 'https://accounts.google.com').setAudience(h.aud ?? CLIENT).setIssuedAt(Math.floor(clock.getTime() / 1000) - 5).setExpirationTime(h.exp ?? Math.floor(clock.getTime() / 1000) + 600).sign(h.key ?? pair.privateKey)
  const go = async (t: string, cookie = mark, link?: boolean) => post('/auth/google', { credential: t, link }, cookie)
  it('takes only what Google signed, for us, for this browser, now', async () => {
    await join(k, 'owner@gmail.com', 'viewer'); const other = await generateKeyPair('RS256'), past = Math.floor(clock.getTime() / 1000) - 60
    for (const [why, t] of Object.entries({ 'another key': await token({}, { key: other.privateKey }), 'another site': await token({}, { aud: 'x.apps.googleusercontent.com' }), 'another issuer': await token({}, { iss: 'https://evil.example' }), expired: await token({}, { exp: past }), 'another browser': await token({ nonce: 'x' }), 'unverified address': await token({ email_verified: false }), 'not signed': new UnsecuredJWT({ email: 'owner@gmail.com', email_verified: true, nonce, sub: '100' }).setIssuer('https://accounts.google.com').setAudience(CLIENT).setIssuedAt().setExpirationTime('1h').encode(), 'a shared secret': await token({}, { alg: 'HS256', key: Buffer.alloc(32, 1) }), nothing: '' })) assert.equal((await go(t)).status, 401, why)
    assert.equal((await go(await token(), '')).status, 401, 'no question was asked here'); const r = await go(await token()); assert.equal(r.status, 200); assert.equal((await get('/state', jar(r))).status, 200)
  })
  it('knows a person by Google’s number afterwards, whatever address they show', async () => { await join(k, 'owner@gmail.com', 'viewer'); await go(await token()); const r = await go(await token({ email: 'new@gmail.com' })); assert.equal((await json(await get('/state', jar(r)))).me.email, 'owner@gmail.com') })
  it('an address Google does not run needs the mailbox first, and a link made from inside works', async () => {
    assert.equal((await go(await token({ email: OWNER }))).status, 401); assert.equal((await go(await token(), mark, true)).status, 401, 'linking needs to be in'); const c = await signedIn(k); assert.equal((await go(await token({ email: OWNER }), `${mark}; ${c}`, true)).status, 200)
    const r = await go(await token({ email: OWNER })); assert.equal(r.status, 200); assert.equal((await json(await get('/auth/me', jar(r)))).stage, 'second', 'Google is the first step, never both')
    const id = await join(k, 's@studio.example', 'staff'); assert.equal((await go(await token({ email: 's@studio.example' }), `${mark}; ${await signedIn(k, 's@studio.example')}`, true)).status, 422, 'one Google account, one person'); void id
    assert.ok((await mails()).some((m) => m.to === OWNER && /Google/.test(m.subject)), 'and the person is told')
    const old = await signedIn(k, 's@studio.example'); later(31); assert.equal((await go(await token({ sub: '200' }), `${mark}; ${old}`, true)).status, 403, 'an old session cannot add a lasting way in')
  })
  it('nobody gets in uninvited', async () => { assert.equal((await go(await token({ email: 'stranger@gmail.com' }))).status, 401); assert.equal((await k.db.system((q) => q("select 1 from users where email = 'stranger@gmail.com'"))).length, 0) })
  it('says who it is for, and the page may load it', async () => { const m = await json(await get('/auth/me', mark)); assert.deepEqual([m.stage, m.google, m.nonce], ['out', CLIENT, nonce]) })
})

describe('watching over it', () => {
  it('health says what is wrong and answers 503', async () => { const h = await fetch(url + '/health'); assert.equal(h.status, 200); assert.deepEqual((await json(h)).checks, { database: true, letters: true }); alive = false; const b = await fetch(url + '/health'); alive = true; assert.equal(b.status, 503); assert.equal((await json(b)).status, 'down') })
  it('a job that falls silent is an alarm, and a healthy one is reported about as often as it runs', () => {
    const said: string[] = [], p = pulse({ letters: 1, tidy: 60 }, (s) => said.push(s)), t = Date.now(); assert.deepEqual(p.checks(t), { letters: true, tidy: true }); p.ok('letters'); p.beat(t); p.beat(t + 6e4); assert.deepEqual(said, ['ok'])
    p.beat(t + 5 * 6e4); assert.deepEqual(said, ['ok', 'error']); assert.deepEqual(p.checks(t + 5 * 6e4), { letters: false, tidy: true })
    const q = pulse({ letters: 1, tidy: 60 }, (s) => said.push(s)); q.fail('tidy'); q.beat(t); assert.equal(said.at(-1), 'error'); q.ok('tidy'); q.beat(t + 5 * 6e4 - 1e3); assert.equal(said.length, 4)
  })
  it('no address, no words and no token leave with a report', () => {
    const e = clean({ message: 'to a@post.example', server_name: 'host', extra: { body: 'סוד' }, request: { data: 'סוד' }, breadcrumbs: [{ message: 'סוד' }], user: { id: 'u1', email: 'a@post.example' }, exception: { values: [{ value: `duplicate (email)=(a@post.example) ${'x'.repeat(43)}`, stacktrace: { frames: [{ vars: { m: 'סוד' } }] } }] } } as never)
    const s = JSON.stringify(e); assert.ok(!/@|סוד|x{40}|host/.test(s), s); assert.match(s, /u1/); assert.equal(scrub('miriam%40post.example'), '[address]')
  })
  it('the tunnel serves our own project only', async () => { const dsn = 'https://k@o1.ingest.sentry.io/2', real = globalThis.fetch, to: string[] = []; globalThis.fetch = (async (u: string) => { to.push(String(u)); return new Response('') }) as typeof fetch; try { const t = tunnel(dsn)!; assert.equal(await t(Buffer.from(JSON.stringify({ dsn }) + '\n{}')), true); assert.equal(await t(Buffer.from('{"dsn":"https://k@evil.example/2"}\n')), false); assert.equal(await t(Buffer.from('nonsense')), false); assert.deepEqual(to, ['https://o1.ingest.sentry.io/api/2/envelope/']); assert.equal(tunnel(''), undefined) } finally { globalThis.fetch = real } })
  it('settings refuse a weak key and wrong identifiers', () => { assert.throws(() => settings({ SECRET_KEY: 'short' }), /SECRET_KEY/); assert.throws(() => settings({ GOOGLE_CLIENT_ID: 'x' }), /GOOGLE_CLIENT_ID/); assert.throws(() => settings({ SENTRY_DSN: 'http://x' }), /SENTRY_DSN/); assert.throws(() => settings({ NODE_ENV: 'production' }), /SECRET_KEY is missing/) })
})
it('a business from before there were teams keeps its owner as a full manager, once', { skip: !!process.env.TEST_DATABASE_URL && 'one fresh database is enough' }, async () => {
  const dir = (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/laiby-'), a = await openDatabase(dir); const t = await a.system((q) => createStudio(q, { name: 'ישן', handle: 'yashan', owner: 'old@studio.example' })); await a.system(async (q) => { await q('delete from users') }); await a.close()
  for (let i = 0; i < 2; i++) { const b = await openDatabase(dir); const m = await b.system((q) => q('select m.role, u.email from members m join users u on u.id = m.user_id where m.tenant_id = $1', [t])); assert.deepEqual(m, [{ role: 'admin', email: 'old@studio.example' }]); await b.close() }
  ;(await import('node:fs')).rmSync(dir, { recursive: true })
})

/* Tools: base32 back to bytes, and a passkey device made of a key pair. */
function read32(s: string) { let bits = ''; for (const c of s) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))) }
function authenticator(origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), id = randomBytes(16), { x, y } = (publicKey as KeyObject).export({ format: 'jwk' }), rp = createHash('sha256').update(new URL(origin).hostname).digest(); let count = 0
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(y!, 'base64url')]), data = (flags: number, more = Buffer.alloc(0)) => { const n = Buffer.alloc(4); n.writeUInt32BE(++count); return Buffer.concat([rp, Buffer.from([flags]), n, more]) }
  const client = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false })), b = (x: Buffer) => x.toString('base64url'), base = { id: b(id), rawId: b(id), type: 'public-key', clientExtensionResults: {} }
  return {
    id: b(id),
    create(o: any) { const auth = data(0x45, Buffer.concat([Buffer.alloc(16), Buffer.from([0, 16]), id, cose])), att = Buffer.concat([Buffer.from('a363666d74646e6f6e656761747453746d74a0686175746844617461', 'hex'), Buffer.from([0x58, auth.length]), auth]); return { ...base, response: { clientDataJSON: b(client('webauthn.create', o.challenge)), attestationObject: b(att), transports: ['internal'] } } },
    get(o: any, verified = true) { const auth = data(verified ? 5 : 1), c = client('webauthn.get', o.challenge); return { ...base, response: { clientDataJSON: b(c), authenticatorData: b(auth), signature: b(signBytes('sha256', Buffer.concat([auth, createHash('sha256').update(c).digest()]), privateKey)) } } },
  }
}

