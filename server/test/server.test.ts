import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import { EXIT, wantsOut } from '../../app/src/data/join.ts'
import { serve } from '../src/http.ts'
import { report } from '../src/campaigns.ts'
import { REASONS, receive, tidy, words } from '../src/inbound.ts'
import { flush, Refused } from '../src/mail.ts'
import { createStudio, perform, state } from '../src/people.ts'
import { DOMAIN, giveApp, letter, setup } from './kit.ts'

type Kit = Awaited<ReturnType<typeof setup>>
let k: Kit
const ME = 'egoz@' + DOMAIN
beforeEach(async () => { await k?.db.close(); k = await setup() })
after(() => k.db.close())
const view = () => k.db.tenant(k.tenant, (q) => state(q, k.tenant, DOMAIN))
const act = (a: Action, now = new Date()) => k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now }, a))
const mail = async (o: Parameters<typeof letter>[0] = {}, to = o.to ?? ME) => receive(k.deps, to, await letter({ ...o, to: o.to ?? to }))
const person = async (email = 'miriam@post.example') => (await view()).subscribers.find((s) => s.email === email)

describe('joining', () => {
  it('one mail joins, keeps the words as proof, and sends the reply the owner wrote', async () => {
    await act({ do: 'join', group: 'all', set: { subject: 'ברוכים הבאים', text: 'שלום {שם},\nנוספת בהצלחה.' } })
    assert.equal(await mail({ name: 'מרים כהן', id: 'first' }), 'joined')
    const p = (await person())!
    assert.deepEqual([p.status, p.name, p.source, p.consent.request.text], ['active', 'מרים כהן', 'mail', 'שלום, אשמח להצטרף'])
    await flush(k.db, k.provider)
    const [m] = k.sent
    assert.equal(m.to, 'miriam@post.example'); assert.equal(m.from.email, ME); assert.equal(m.subject, 'ברוכים הבאים')
    assert.ok(m.text.startsWith('שלום מרים כהן,\nנוספת בהצלחה.')); assert.ok(m.text.endsWith(EXIT)); assert.ok(m.html.includes(EXIT))
    assert.equal(m.headers!['In-Reply-To'], '<first@post.example>'); assert.match(m.headers!['List-Unsubscribe'], /^<mailto:egoz@laiby\.example\?subject=/)
  })
  it('every group has its own address and its own reply', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await act({ do: 'join', group: 'g1', set: { subject: 'הסדנה', text: 'נתראה בסדנה' } })
    assert.equal(await mail({}, 'egoz.sadna@' + DOMAIN), 'joined'); assert.deepEqual((await person())!.groups, ['g1'])
    await flush(k.db, k.provider); assert.equal(k.sent[0].subject, 'הסדנה'); assert.equal(k.sent[0].from.email, 'egoz.sadna@' + DOMAIN)
    await act({ do: 'join', group: 'g1', set: { slug: 'photo' } })
    assert.equal(await mail({ from: 'a@post.example' }, 'egoz.sadna@' + DOMAIN), 'joined', 'the old address keeps working')
    assert.equal(await mail({ from: 'b@post.example' }, 'egoz.photo@' + DOMAIN), 'joined')
    await act({ do: 'createGroup', id: 'g2', name: 'אחרת', slug: '1' })
    await assert.rejects(act({ do: 'join', group: 'g2', set: { slug: 'sadna' } }), /בשימוש/)
    await act({ do: 'deleteGroup', id: 'g1' })
    assert.equal(await mail({ from: 'c@post.example' }, 'egoz.photo@' + DOMAIN), 'joined'); assert.deepEqual((await person('c@post.example'))!.groups, [])
  })
  it('the same mail twice does nothing, and a second mail reaches the owner', async () => {
    const m = await letter({ id: 'x' })
    assert.equal(await receive(k.deps, ME, m), 'joined'); assert.equal(await receive(k.deps, ME, m), 'repeat')
    assert.equal(await mail({ text: 'מתי הסדנה הבאה?' }), 'forwarded')
    await flush(k.db, k.provider)
    assert.equal(k.sent.length, 2); assert.equal(k.sent.find((m) => m.to === 'owner@studio.example')!.replyTo!.email, 'miriam@post.example')
  })
  it('a mail to nobody, from a machine, or from our own domain is ignored', async () => {
    assert.equal(await mail({}, 'other@' + DOMAIN), 'unknown'); assert.equal(await mail({}, 'egoz@else.example'), 'unknown')
    assert.equal(await mail({ head: ['Auto-Submitted: auto-replied'] }), 'ignored'); assert.equal(await mail({ head: ['Precedence: bulk'] }), 'ignored')
    assert.equal(await mail({ from: 'mailer-daemon@post.example' }), 'ignored'); assert.equal(await mail({ from: 'x@' + DOMAIN }), 'ignored')
    assert.equal((await view()).subscribers.length, 0)
  })
})

describe('who really sent it', () => {
  const held = async (o: Parameters<typeof letter>[0]) => { assert.equal(await mail(o), 'held'); assert.equal((await view()).subscribers.length, 0) }
  it('no signature, or another domain’s signature, is held', async () => { await held({ sign: false }); await held({ sign: 'evil.example' }) })
  it('a domain without DMARC is held', () => held({ from: 'a@nodmarc.example' }))
  it('changed words break the signature', async () => {
    const m = (await letter()).toString('latin1').replace('Subject: =?UTF-8?B?', 'Subject: =?UTF-8?B?16nX'); assert.equal(await receive(k.deps, ME, Buffer.from(m, 'latin1')), 'held')
  })
  it('two senders in one mail are refused', async () => {
    assert.equal(await mail({ fromLine: 'From: <a@post.example>, <b@post.example>' }), 'ignored')
  })
  it('a signature from a subdomain of the same owner is enough', async () => { assert.equal(await mail({ sign: 'mail.post.example' }), 'joined') })
  it('a second From header is refused', async () => assert.equal(await mail({ head: ['From: <victim@post.example>'] }), 'ignored'))
  it('a replayed mail that was sent to someone else is held', async () => {
    assert.equal(await receive(k.deps, ME, await letter({ to: 'friend@post.example' })), 'held'); assert.equal((await view()).held[0].reason, REASONS.hidden)
  })
  it('a held sender gets no mail until the owner agrees, then joins', async () => {
    await held({ sign: false }); await flush(k.db, k.provider); assert.equal(k.sent.length, 0)
    const [h] = (await view()).held; assert.equal(h.reason, REASONS.sender)
    await act({ do: 'admit', id: h.id }); assert.equal((await person())!.status, 'active'); assert.equal((await view()).held.length, 0)
    await flush(k.db, k.provider); assert.equal(k.sent.length, 1); await assert.rejects(act({ do: 'admit', id: h.id }))
  })
  const again = async (o: Parameters<typeof letter>[0], add: string, to = ME) => receive(k.deps, to, Buffer.concat([Buffer.from(add + '\r\n'), await letter(o)]))
  it('a line added to a signed mail that went to someone else does not join, bring back, or pass as new', async () => {
    const elsewhere = { to: 'friend@post.example', text: 'שלום' }
    assert.equal(await again(elsewhere, `Cc: ${ME}`), 'held'); assert.equal(await again(elsewhere, `To: ${ME}`), 'held'); assert.equal((await view()).subscribers.length, 0)
    await mail(); await mail({ text: 'הסרה' }); assert.equal(await again(elsewhere, `Cc: ${ME}`), 'held'); assert.equal((await person())!.status, 'removed')
  })
  it('a copy cannot be used twice, whatever is changed around it', async () => {
    const m = await letter(); assert.equal(await receive(k.deps, ME, m), 'joined'); await mail({ text: 'הסרה' })
    assert.equal(await receive(k.deps, ME, Buffer.concat([Buffer.from('X-New: 1\r\n'), m])), 'repeat'); assert.equal((await person())!.status, 'removed')
  })
  it('an old signed mail is held', async () => { await held({ at: new Date(Date.now() - 72 * 36e5) }) })
  it('Outlook does not sign the recipients: fresh mail joins, but never brings back someone who left', async () => {
    const covers = 'From:Date:Subject:Message-ID:Content-Type:MIME-Version'
    assert.equal(await mail({ covers, at: new Date(Date.now() - 2 * 36e5) }), 'held'); assert.equal(await mail({ covers }), 'joined')
    await mail({ text: 'הסרה' }); assert.equal(await mail({ covers }), 'held'); assert.equal((await person())!.status, 'removed')
  })
  it('forged mail cannot use up a real person’s share', async () => { for (let i = 0; i < 9; i++) await mail({ sign: false }); assert.equal(await mail(), 'joined') })
  it('hostile bodies are read in no time', async () => {
    const t = performance.now()
    words('<style'.repeat(2e5)); words('<'.repeat(1e6)); words('<br'.repeat(3e5))
    for (const b of ['ב' + 'כתב'.repeat(2e4), 'on' + ' wrote:'.repeat(1e4), 'הסרה '.repeat(1e4), 'שלום '.repeat(1e4), '\n'.repeat(5e4)]) wantsOut(b, b)
    assert.ok(performance.now() - t < 1000, `${performance.now() - t} ms`)
  })
  it('one sender cannot flood the studio', async () => { for (let i = 0; i < 5; i++) await mail({ sign: false }); assert.equal(await mail({ sign: false }), 'ignored'); assert.equal((await view()).held.length, 5) })
})

describe('leaving', () => {
  it('works at once, even unverified, and quoted text does not count', async () => {
    await mail(); assert.equal(await mail({ text: `תודה\n\nOn Thu, Studio wrote:\n> ${EXIT}` }), 'forwarded')
    assert.equal(await mail({ sign: false, text: 'הסרה' }), 'removed'); assert.equal((await person())!.status, 'removed')
  })
  it('works after the sender passed the daily limit', async () => { await mail(); for (let i = 0; i < 7; i++) await mail({ text: 'שאלה ' + i }); assert.equal(await mail({ subject: 'הסרה', text: '' }), 'removed') })
  it('never adds a stranger', async () => { assert.equal(await mail({ text: 'הסרה' }), 'ignored'); assert.equal(await person(), undefined) })
  it('cancels mail that is still waiting', async () => { await mail(); await mail({ text: 'הסירו אותי' }); await flush(k.db, k.provider); assert.equal(k.sent.length, 0) })
  it('only the person can undo it, by writing again', async () => {
    await mail(); const p = (await person())!; await mail({ text: 'הסרה' })
    await act({ do: 'restore', ids: [p.id] }); assert.equal((await person())!.status, 'removed')
    await assert.rejects(act({ do: 'add', id: 'n', email: p.email, name: '', groups: [] })); await act({ do: 'import', people: [{ id: 'n2', email: p.email, name: '' }], group: '', source: 'לקוחות', at: '' } as Action)
    assert.equal((await person())!.status, 'removed')
    assert.equal(await mail(), 'returned'); const back = (await person())!; assert.equal(back.status, 'active'); assert.equal(back.consent.past!.length, 1)
  })
  it('a thank-you after leaving is not a request to come back', async () => { await mail(); await mail({ text: 'הסרה' }); assert.equal(await mail({ text: 'תודה', head: ['In-Reply-To: <a@laiby.example>'] }), 'forwarded'); assert.equal((await person())!.status, 'removed') })
  it('the owner can undo their own removal, for thirty days', async () => {
    await mail(); const { id } = (await person())!
    await act({ do: 'remove', ids: [id] }); await act({ do: 'restore', ids: [id] }); assert.equal((await person())!.status, 'active')
    await act({ do: 'remove', ids: [id] }); await act({ do: 'restore', ids: [id] }, new Date(Date.now() + 31 * 864e5)); assert.equal((await person())!.status, 'removed')
  })
})

describe('sending', () => {
  it('tries again later after a failure, and gives up on a refusal', async () => {
    await mail(); const t = Date.now(); let n = 0
    const down = async () => { n++; throw new Error('down') }
    await flush(k.db, down, new Date(t + 1000)); await flush(k.db, down, new Date(t + 2000)); assert.equal(n, 1)
    await flush(k.db, down, new Date(t + 60e3)); assert.equal(n, 2)
    await flush(k.db, async () => { throw new Refused('no') }, new Date(t + 1e7)); await flush(k.db, k.provider, new Date(t + 9e9)); assert.equal(k.sent.length, 0)
  })
  it('two workers never send the same mail', async () => { for (let i = 0; i < 4; i++) await mail({ from: `p${i}@post.example` }); await Promise.all([flush(k.db, k.provider), flush(k.db, k.provider)]); assert.equal(k.sent.length, 4) })
  it('a bounce blocks the address, and a stranger’s report does not', async () => {
    await mail(); await flush(k.db, k.provider)
    assert.equal(await report(k.db, { id: 'p1', email: 'other@post.example', kind: 'bounce' }, new Date()), undefined)
    assert.equal(await report(k.db, { id: 'p1', email: 'miriam@post.example', kind: 'bounce' }, new Date()), k.tenant); assert.equal((await person())!.status, 'blocked')
  })
})

describe('the owner', () => {
  it('actions apply the same rules as the screen', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'א', slug: '1' }); await act({ do: 'add', id: 's1', email: 'A@post.example', name: 'א', groups: ['g1'] })
    assert.deepEqual((await person('a@post.example'))!.groups, ['g1'])
    for (const bad of [{ do: 'add', id: 's2', email: 'nope', name: '', groups: [] }, { do: 'add', id: 's2', email: 'a@post.example', name: '', groups: [] }, { do: 'createGroup', id: 'g2', name: 'א', slug: '2' }, { do: 'createGroup', id: 'g2', name: 'ב', slug: 'x.y' }, { do: 'join', group: 'all', set: { subject: ' ' } }, { do: 'group', ids: ['s1'], group: 'zz', on: true }, { do: 'drop' }, { do: 'remove', ids: 'all' }]) await assert.rejects(act(bad as Action), JSON.stringify(bad))
    await act({ do: 'address', id: 's1', email: 'b@post.example' }); assert.equal((await person('b@post.example'))!.consent.past![0].email, 'a@post.example')
  })
  it('import records the stated source for every person and never mails them', async () => {
    const people = Array.from({ length: 1500 }, (_, i) => ({ id: 'i' + i, email: `i${i}@post.example`, name: '' }))
    await act({ do: 'import', people, group: '', source: 'לקוחות הסטודיו', at: '' } as Action); await act({ do: 'import', people, group: '', source: 'שוב', at: '' } as Action)
    const v = await view(); assert.equal(v.subscribers.length, 1500); assert.ok(v.subscribers.every((s) => s.consent.request.text === 'לקוחות הסטודיו' && !('past' in s.consent)))
    await flush(k.db, k.provider); assert.equal(k.sent.length, 0)
  })
  it('sees nothing of another studio, even with a careless query', async () => {
    await mail(); const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'other', owner: 'o@other.example' })), id = (await person())!.id
    const seen = await k.db.tenant(other, async (q) => { const n = []; for (const t of ['subscribers', 'consents', 'joins', 'addresses', 'inbound', 'outbox', 'audit', 'tenants']) n.push(...(await q(`select * from ${t}`)).filter((r) => (r.tenant_id ?? r.id) !== other)); return n })
    assert.deepEqual(seen, [])
    await k.db.tenant(other, (q) => perform(q, { tenant: other, domain: DOMAIN, now: new Date() }, { do: 'remove', ids: [id] })); assert.equal((await person())!.status, 'active')
    await assert.rejects(k.db.tenant(other, (q) => q("insert into groups values ($1, 'x', 'x')", [k.tenant]))); await assert.rejects(k.db.tenant(other, (q) => q('select * from sessions')))
    await assert.rejects(k.db.tenant(k.tenant, (q) => q("update consents set body = 'x'")), 'proof cannot be rewritten')
  })
  it('forgets the words of old mail and keeps the proof', async () => { await mail(); await tidy(k.db, new Date(Date.now() + 31 * 864e5)); const [r] = await k.db.system((q) => q('select body from inbound')); assert.equal(r.body, null); assert.ok((await person())!.consent.request.text) })
})

describe('over the web', () => {
  let web: ReturnType<typeof serve>, url = ''
  before(() => { web = undefined as never })
  beforeEach(async () => { await web?.close(); web = serve(k.deps, { mailgunKey: 'mg', brevoHook: 'bh', publicUrl: 'http://localhost', app: import.meta.dirname }); await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}` })
  after(() => web.close())
  const post = (p: string, data: unknown, head: Record<string, string> = {}) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', ...head }, body: JSON.stringify(data) })
  const hook = async (o: { key?: string; at?: number; multipart?: boolean; mime?: Buffer } = {}) => {
    const stamp = String(o.at ?? Math.floor(Date.now() / 1000)), token = 't' + Math.random(), f = { recipient: ME, timestamp: stamp, token, signature: createHmac('sha256', o.key ?? 'mg').update(stamp + token).digest('hex'), 'body-mime': (o.mime ?? (await letter())).toString() }
    const body = o.multipart ? new FormData() : new URLSearchParams(); for (const [a, b] of Object.entries(f)) body.append(a, b)
    return fetch(url + '/hooks/mail/mime', { method: 'POST', body })
  }
  const jar = (r: Response) => r.headers.get('set-cookie')!.split(';')[0], ask = async (email = 'owner@studio.example') => jar(await post('/api/auth/start', { email })), code = () => /\d{4} \d{4}/.exec(k.sent.at(-1)!.text)![0].replace(' ', '')
  const signIn = async () => {
    const mine = await ask(' Owner@studio.example '); await flush(k.db, k.provider)
    const r = await post('/api/auth/verify', { email: 'owner@studio.example', code: code() }, { cookie: mine }); assert.equal(r.status, 200)
    const c = r.headers.get('set-cookie')!; assert.match(c, /HttpOnly; SameSite=Lax/); assert.equal((await fetch(url + '/api/state', { headers: { cookie: jar(r) } })).status, 403, 'a full manager is not in before the second step')
    const app = await giveApp(k), two = await post('/api/auth/second', { code: app.code() }, { cookie: jar(r) }); assert.equal(two.status, 200); assert.notEqual(jar(two), jar(r)); return { cookie: jar(two) }
  }
  it('needs a real signature and a fresh one', async () => {
    assert.equal((await hook({ key: 'wrong' })).status, 401); assert.equal((await hook({ at: 1000 })).status, 401); assert.equal((await view()).subscribers.length, 0)
    assert.deepEqual(await (await hook()).json(), { outcomes: ['joined'] }); assert.deepEqual(await (await hook({ multipart: true, mime: await letter({ from: 'z@post.example', name: 'שרה' }) })).json(), { outcomes: ['joined'] })
  })
  it('signs in with a code, acts, and hears about a new subscriber live', async () => {
    assert.equal((await fetch(url + '/api/state')).status, 401)
    const head = await signIn(), stop = new AbortController(), live = (await fetch(url + '/api/events', { headers: head, signal: stop.signal })).body!.pipeThrough(new TextDecoderStream()).getReader()
    let heard = ''; const until = async (s: string) => { while (!heard.includes(s)) { const r = await live.read(); if (r.done) throw new Error('closed'); heard += r.value } }
    await until('event: hello'); await hook(); await until('event: change'); stop.abort()
    assert.equal(((await (await fetch(url + '/api/state', { headers: head })).json()) as { subscribers: unknown[] }).subscribers.length, 1)
    assert.equal((await post('/api/act', { do: 'createGroup', id: 'g1', name: 'א', slug: '1' }, head)).status, 200); assert.equal((await post('/api/act', { do: 'createGroup', id: 'g2', name: 'א', slug: '2' }, head)).status, 422)
    assert.equal((await post('/api/act', { do: 'remove', ids: [] }, { ...head, origin: 'https://evil.example' })).status, 403)
    await post('/api/auth/leave', {}, head); assert.equal((await fetch(url + '/api/state', { headers: head })).status, 401)
  })
  it('a code cannot be guessed, reused, or used to find accounts', async () => {
    assert.equal((await post('/api/auth/start', { email: 'nobody@post.example' })).status, 200); await flush(k.db, k.provider); assert.equal(k.sent.length, 0)
    const email = 'owner@studio.example', mine = await ask(); await flush(k.db, k.provider); const right = code(), wrong = right === '00000000' ? '11111111' : '00000000', attempt = async (c: string, cookie: string) => (await post('/api/auth/verify', { email, code: c }, { cookie })).status
    const theirs = await ask(); for (let i = 0; i < 6; i++) assert.equal(await attempt(right, theirs), 401)
    assert.equal(await attempt(right, mine), 200, 'a stranger cannot burn the owner’s code'); assert.equal(await attempt(right, mine), 401, 'used once')
    const next = await ask(); await flush(k.db, k.provider); const c = code(); for (let i = 0; i < 5; i++) await attempt(wrong, next); assert.equal(await attempt(c, next), 401)
    for (let i = 0; i < 9; i++) await ask(); await flush(k.db, k.provider); assert.equal(k.sent.length, 5, 'five codes an hour for one visitor')
  })
  it('a signature works once, and only with a plain number for the time', async () => {
    const stamp = String(Math.floor(Date.now() / 1000)), send = async (timestamp: string, token: string, m: Buffer) => fetch(url + '/hooks/mail/mime', { method: 'POST', body: new URLSearchParams({ recipient: ME, timestamp, token, signature: createHmac('sha256', 'mg').update(stamp + 'ab').digest('hex'), 'body-mime': m.toString() }) })
    assert.equal((await send(stamp + 'a', 'b', await letter())).status, 401); assert.deepEqual(await (await send(stamp, 'ab', await letter())).json(), { outcomes: ['joined'] })
    assert.deepEqual(await (await send(stamp, 'ab', await letter({ from: 'q@post.example' }))).json(), { outcomes: ['repeat'] }); assert.equal((await view()).subscribers.length, 1)
  })
  it('a huge unsigned request is refused quickly', async () => {
    const t = performance.now(), r = await fetch(url + '/hooks/mail/mime', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a&'.repeat(10 * 2 ** 20) })
    assert.equal(r.status, 401); assert.ok(performance.now() - t < 2000, `${performance.now() - t} ms`)
  })
  it('the bounce hook needs its token, and files outside the app are not served', async () => {
    assert.equal((await post('/hooks/brevo', { event: 'spam' })).status, 401); assert.equal((await post('/hooks/brevo', { event: 'spam' }, { authorization: 'Bearer bh' })).status, 200)
    for (const p of ['/..%2fpackage.json', '/%2e%2e/package.json', '/../package.json', '/%00', '/nothing']) assert.equal((await fetch(url + p)).status, 404, p)
    assert.equal((await fetch(url + '/kit.ts')).status, 200)
  })
})
