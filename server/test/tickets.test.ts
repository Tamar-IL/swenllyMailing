/** The tickets: questions to whoever runs Laiby, from inside the app and by mail, and the answers to them. */
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { serve } from '../src/http.ts'
import { tidy } from '../src/inbound.ts'
import { report } from '../src/campaigns.ts'
import { flush, Refused } from '../src/mail.ts'
import { arrive, isDesk } from '../src/tickets.ts'
import { DOMAIN, join, letter, resolver, setup, signedIn } from './kit.ts'

const OWNER = 'owner@studio.example', DESK = 'support@' + DOMAIN
let k: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof serve>, url = '', clock: Date, admin = '', n = 0
beforeEach(async () => {
  k = await setup(); clock = new Date()
  web = serve({ ...k.deps, now: () => clock }, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: '.', founder: OWNER })
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}/api`; admin = await signedIn(k)
})
afterEach(() => web.close()); after(() => k.db.close())
const post = (p: string, data: unknown, cookie = admin) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(data) }), get = (p: string, cookie = admin) => fetch(url + p, { headers: { cookie } })
const json = async (r: Response) => (await r.json()) as any, list = async () => json(await get('/tickets')), talk = async (id: string) => json(await get('/tickets?id=' + id))
const mail = async (o: Parameters<typeof letter>[0] = {}, to = DESK, key = 'key' + ++n) => arrive(k.db, DOMAIN, await letter({ to, subject: 'שאלה', text: 'לא מצליח', ...o }), [to], key, clock, resolver)
const later = () => { clock = new Date(clock.getTime() + 1000) }
const send = () => flush(k.db, k.provider, clock)

describe('tickets', () => {
  it('a message from inside the app is a ticket, and no mail leaves', async () => {
    assert.equal((await post('/support', { id: 's1', text: 'הייבוא נעצר\nבשורה 7', page: 'import' })).status, 200); await post('/support', { id: 's1', text: 'הייבוא נעצר\nבשורה 7', page: 'import' })
    const [t, ...rest] = await list(); assert.equal(rest.length, 0); assert.deepEqual([t.subject, t.email, t.business, t.page, t.status, t.unproven], ['הייבוא נעצר', OWNER, 'סטודיו אגוז', 'import', 'open', undefined])
    assert.deepEqual((await talk(t.id)).map((l: any) => [l.ours, l.text]), [[false, 'הייבוא נעצר\nבשורה 7']]); await send(); assert.equal(k.sent.length, 0); assert.equal((await json(await get('/state'))).me.tickets, 1)
  })
  it('belong to the founder alone', async () => {
    await mail(); const [t] = await list(); await join(k, 'two@studio.example', 'admin'); const two = await signedIn(k, 'two@studio.example')
    for (const p of ['/tickets', '/tickets?id=' + t.id]) { assert.equal((await get(p, two)).status, 404); assert.equal((await get(p, '')).status, 401) }
    for (const c of [{ do: 'close', id: t.id }, { do: 'answer', id: t.id, key: 'k', text: 'x' }]) assert.equal((await post('/tickets', c, two)).status, 404)
    assert.equal((await json(await get('/state', two))).me.tickets, undefined); assert.equal((await list())[0].status, 'open')
    for (const table of ['tickets', 'ticket_lines']) await assert.rejects(k.db.tenant(k.tenant, (q) => q('select * from ' + table)), /permission denied/)
  })
  it('an answer leaves once by mail, and what the person answers joins the same ticket', async () => {
    await mail({ from: 'miriam@post.example', id: 'first' }); const [t] = await list(), a = { do: 'answer', id: t.id, key: 'k1', text: ' אפשר לנסות שוב ' }
    assert.equal((await post('/tickets', a)).status, 200); await post('/tickets', a); assert.deepEqual((await talk(t.id)).map((l: any) => l.mail), [undefined, 'waiting']); await send(); assert.equal(k.sent.length, 1); later()
    const m = k.sent[0], back = m.replyTo!.email; assert.deepEqual([m.to, m.from.email, m.subject, m.headers?.['In-Reply-To']], ['miriam@post.example', DESK, 'Re: שאלה', '<first@post.example>']); assert.match(m.text, /^אפשר לנסות שוב\n/)
    assert.deepEqual([(await list())[0].status, (await talk(t.id))[1].mail], ['answered', 'sent']); assert.ok(isDesk(back, DOMAIN))
    assert.ok(await mail({ from: 'miriam@post.example', subject: 'Re: שאלה', text: 'עבד, תודה' }, back)); let all = await list(); assert.equal(all.length, 1); assert.equal(all[0].status, 'open'); assert.deepEqual((await talk(t.id)).map((l: any) => l.text), ['לא מצליח', 'אפשר לנסות שוב', 'עבד, תודה'])
    await mail({ from: 'other@post.example', text: 'אני לא מרים' }, back); all = await list(); assert.equal(all.length, 2, 'someone else opens a ticket of their own'); assert.equal((await talk(t.id)).length, 3)
  })
  it('the same mail counts once, and an automatic reply is not a question, but a report of abuse is', async () => {
    await mail({}, DESK, 'same'); await mail({}, DESK, 'same'); await mail({ head: ['Auto-Submitted: auto-replied'] }); assert.equal((await list()).length, 1)
    await mail({ head: ['Auto-Submitted: auto-generated'] }, 'abuse@' + DOMAIN); assert.equal((await list()).length, 2); await mail({ from: 'x@' + DOMAIN }); assert.equal((await list()).length, 2, 'our own mail makes no circle')
  })
  it('a sender that is not proven is marked, and is not tied to a business', async () => {
    await mail({ from: OWNER, sign: false }); assert.deepEqual([(await list())[0].unproven, (await list())[0].business], [true, undefined])
    await mail({ from: OWNER, subject: 'שנייה' }); const t = (await list()).find((x: any) => x.subject === 'שנייה'); assert.deepEqual([t.unproven, t.business], [undefined, 'סטודיו אגוז'])
  })
  it('spam waits apart, does not count, and is deleted after thirty days', async () => {
    const mime = Buffer.concat([Buffer.from('X-SES-Spam-Verdict: FAIL\r\n'), await letter({ to: DESK })]); await arrive(k.db, DOMAIN, mime, [DESK], 'spam1', clock, resolver); later(); await mail()
    assert.deepEqual((await list()).map((t: any) => t.status), ['open', 'spam']); assert.equal((await json(await get('/state'))).me.tickets, 1)
    await tidy(k.db, new Date(clock.getTime() + 31 * 864e5)); admin = await signedIn(k); assert.deepEqual((await list()).map((t: any) => t.status), ['open'])
  })
  it('one sender cannot fill the screen; the rest waits outside and enters later', async () => {
    for (let i = 0; i < 20; i++) assert.ok(await mail({}, DESK, 'a' + i)); assert.equal(await mail({}, DESK, 'a20'), false); assert.ok(await mail({ from: 'other@post.example' })); clock = new Date(clock.getTime() + 37e5); assert.ok(await mail({}, DESK, 'a20'))
  })
  it('closes and opens again, and refuses what is not an answer', async () => {
    await mail(); const [{ id }] = await list(); await post('/tickets', { do: 'close', id }); assert.equal((await list())[0].status, 'closed'); await post('/tickets', { do: 'open', id }); assert.equal((await list())[0].status, 'open')
    for (const bad of [{ do: 'answer', id, key: 'k', text: ' ' }, { do: 'answer', id, key: 'k', text: 'x'.repeat(8001) }, { do: 'answer', id, key: 'a b', text: 'x' }, { do: 'x', id }]) assert.equal((await post('/tickets', bad)).status, 400)
    assert.equal((await post('/tickets', { do: 'close', id: 'none' })).status, 404); await send(); assert.equal(k.sent.length, 0)
  })
  it('an old signed mail, or one written to someone else, proves nothing', async () => {
    await mail({ from: OWNER, at: new Date(Date.now() - 5 * 864e5) }); await arrive(k.db, DOMAIN, await letter({ from: OWNER, to: 'friend@other.example' }), [DESK], 'replay', clock, resolver)
    assert.deepEqual((await list()).map((t: any) => [t.unproven, t.business]), [[true, undefined], [true, undefined]])
  })
  it('strangers who flood never close the way to a customer', async () => {
    for (let i = 0; i < 100; i++) assert.ok(await mail({ from: `x${i}@post.example`, sign: false })); assert.equal(await mail({ from: 'y@post.example', sign: false }), false)
    assert.ok(await mail({ from: 'real@post.example' })); assert.ok(await mail({ from: OWNER }))
  })
  it('a follow-up marked as spam still opens its ticket', async () => {
    await mail(); const [{ id }] = await list(); await post('/tickets', { do: 'answer', id, key: 'k', text: 'א' }); const to = `support+${id}@${DOMAIN}`
    await arrive(k.db, DOMAIN, Buffer.concat([Buffer.from('X-SES-Spam-Verdict: FAIL\r\n'), await letter({ to })]), [to], 'sp', clock, resolver); assert.deepEqual((await list()).map((t: any) => t.status), ['open'])
  })
  it('a character the database cannot hold does not stop a mail, and a program that was attached is named, not kept', async () => {
    await mail({ subject: 'א\u0000ב', text: 'ג\u0000ד' }); const [t] = await list(); assert.equal(t.subject, 'אב'); assert.equal((await talk(t.id))[0].text, 'גד')
    const m = 'From: dan@post.example\r\nTo: ' + DESK + '\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b\r\nContent-Type: image/png; name=shot.exe\r\nContent-Disposition: attachment; filename=shot.exe\r\n\r\nxx\r\n--b--\r\n'
    await arrive(k.db, DOMAIN, Buffer.from(m), [DESK], 'files', clock, resolver); const f = (await list()).find((x: any) => x.subject === 'x'); assert.match((await talk(f.id))[0].text, /^hello[\s\S]*לא נשמרו: shot\.exe$/)
  })
  it('an answer that was refused or came back opens the ticket again', async () => {
    await mail(); const [{ id }] = await list(), end = async () => [(await list())[0].status, (await talk(id)).at(-1).mail]
    await post('/tickets', { do: 'answer', id, key: 'k1', text: 'א' }); await flush(k.db, async () => { throw new Refused('no') }, clock); assert.deepEqual(await end(), ['open', 'failed'])
    clock = new Date(clock.getTime() + 1000); await post('/tickets', { do: 'answer', id, key: 'k2', text: 'ב' }); await send(); assert.deepEqual(await end(), ['answered', 'sent'])
    await report(k.db, { id: 'p1', email: 'miriam@post.example', kind: 'bounce' }, clock); assert.deepEqual(await end(), ['open', 'failed'])
  })
  it('a founder without a second step is not let in', async () => {
    await k.db.system((q) => q("update members set role = 'viewer'")); await k.db.system((q) => q('update users set totp_on = null')); assert.equal((await get('/tickets')).status, 403)
  })
})
describe('files in tickets', () => {
  const PNG = Buffer.from('89504e470d0a1a0a00ff80', 'hex')
  const up = (name: string, bytes: Buffer, cookie = admin) => fetch(`${url}/ticket-files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie }, body: new Uint8Array(bytes) }), id = async (name = 'צילום.png', cookie = admin) => (await json(await up(name, PNG, cookie))).id as string
  const withFile = (o: { from?: string; name?: string; head?: string } = {}) => Buffer.from(`${o.head ?? ''}From: ${o.from ?? 'dan@post.example'}\r\nTo: ${DESK}\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${o.name ?? 'shot.png'}"\r\n\r\n${PNG.toString('base64')}\r\n--b--\r\n`)
  it('a file from inside the app arrives whole, once, and only the founder opens it', async () => {
    await join(k, 'two@studio.example', 'admin'); const two = await signedIn(k, 'two@studio.example'), f = await id('צילום.png', two), m = { id: 's1', text: 'ראו', files: [f] }
    assert.equal((await get('/ticket-files?id=' + f)).status, 404, 'not sent yet'); assert.equal((await post('/support', m, two)).status, 200); assert.equal((await post('/support', m, two)).status, 200, 'a second try')
    const [t] = await list(), [l] = await talk(t.id); assert.deepEqual(l.files, [{ id: f, name: 'צילום.png', size: PNG.length }])
    const r = await get('/ticket-files?id=' + f); assert.deepEqual([r.headers.get('content-type'), r.headers.get('x-content-type-options')], ['image/png', 'nosniff']); assert.ok(Buffer.from(await r.arrayBuffer()).equals(PNG)); assert.equal((await get('/ticket-files?id=' + f, two)).status, 404)
    await assert.rejects(k.db.tenant(k.tenant, (q) => q('select * from ticket_files')), /permission denied/)
  })
  it('nobody can send a file of someone else, one that was sent before, or one that is not there', async () => {
    await join(k, 'two@studio.example', 'admin'); const two = await signedIn(k, 'two@studio.example'), f = await id()
    assert.equal((await post('/support', { id: 's1', text: 'א', files: [f] }, two)).status, 400); assert.equal((await list()).length, 0, 'and no half message stays'); assert.equal((await post('/support', { id: 's2', text: 'א', files: [f] })).status, 200)
    for (const files of [[f], ['f' + '0'.repeat(32)], ['../x'], Array(6).fill(0).map((_, i) => 'f' + String(i).repeat(32))]) assert.equal((await post('/support', { id: 's3', text: 'א', files })).status, 400)
  })
  it('refuses a program, an empty file, a huge one, a stranger and too many', async () => {
    assert.ok((await up('a.exe', PNG)).status >= 400); assert.ok((await up('a.html', PNG)).status >= 400); assert.ok((await up('a.png', Buffer.alloc(0))).status >= 400); assert.equal((await up('a.png', Buffer.alloc(10_000_001))).status, 413); assert.equal((await up('a.png', PNG, '')).status, 401)
    for (let i = 0; i < 30; i++) assert.equal((await up('a.png', PNG)).status, 200); assert.equal((await up('a.png', PNG)).status, 429)
  })
  it('a page never opens as a page', async () => { const f = await id('a.pdf'); await post('/support', { id: 's1', text: 'א', files: [f] }); const r = await get('/ticket-files?id=' + f); assert.equal(r.headers.get('content-type'), 'application/octet-stream'); assert.match(r.headers.get('content-disposition')!, /^attachment/); assert.match(r.headers.get('content-security-policy')!, /sandbox/) })
  it('a file that came by mail is kept; with suspected spam it is only named', async () => {
    await arrive(k.db, DOMAIN, withFile(), [DESK], 'f1', clock, resolver); await arrive(k.db, DOMAIN, withFile({ head: 'X-SES-Spam-Verdict: FAIL\r\n' }), [DESK], 'f2', clock, resolver)
    const all = await list(), of = async (s: string) => (await talk(all.find((t: any) => t.status === s).id))[0], good = await of('open'), bad = await of('spam'); assert.equal(good.text, 'hello'); assert.equal(good.files[0].name, 'shot.png'); assert.ok(Buffer.from(await (await get('/ticket-files?id=' + good.files[0].id)).arrayBuffer()).equals(PNG)); assert.equal(bad.files, undefined); assert.match(bad.text, /shot\.png/)
  })
  it('strangers have room of their own', async () => {
    await k.db.system((q) => q("insert into ticket_files (id, name, size, bytes, stranger, at) values ('big', 'x', $1, 'x', true, now())", [2 ** 28])); await arrive(k.db, DOMAIN, withFile(), [DESK], 'f1', clock, resolver); const [t] = await list(); assert.match((await talk(t.id))[0].text, /לא נשמרו: shot\.png/); assert.equal((await up('a.png', PNG)).status, 200)
  })
  it('one bad day does not take the room of the next', async () => {
    await k.db.system((q) => q("insert into ticket_files (id, name, size, bytes, stranger, at) values ('big', 'x', $1, 'x', true, $2)", [50 * 2 ** 20, clock])); const last = async (key: string) => { await arrive(k.db, DOMAIN, withFile(), [DESK], key, clock, resolver); return (await k.db.system((q) => q('select count(*)::int as n from ticket_files where stranger')))[0].n }
    assert.equal(await last('f1'), 1); clock = new Date(clock.getTime() + 25 * 36e5); assert.equal(await last('f2'), 2)
  })
  it('an answer carries its files, and one that cannot travel by mail is refused', async () => {
    await mail(); const [t] = await list(), f = await id('מדריך.pdf'), a = { do: 'answer', id: t.id, key: 'k1', text: 'מצורף', files: [f] }; assert.equal((await post('/tickets', a)).status, 200); assert.equal((await post('/tickets', a)).status, 200); await send()
    assert.equal(k.sent.length, 1); assert.deepEqual(k.sent[0].attachments, [{ name: 'מדריך.pdf', content: PNG.toString('base64') }]); assert.equal((await talk(t.id))[1].files[0].name, 'מדריך.pdf')
    assert.equal((await post('/tickets', { ...a, key: 'k2', files: [await id('a.mp4')] })).status, 400); assert.equal((await post('/tickets', { ...a, key: 'k3' })).status, 400, 'the same file twice')
  })
  it('an unsent file goes after a day, and files of a closed ticket later: a stranger’s after a week, a customer’s after ninety days', async () => {
    await arrive(k.db, DOMAIN, withFile(), [DESK], 'f1', clock, resolver); await id(); const [t] = await list(), left = async () => (await k.db.system((q) => q('select bytes is null as gone from ticket_files'))).map((r) => r.gone); await post('/tickets', { do: 'close', id: t.id })
    await tidy(k.db, new Date(clock.getTime() + 2 * 864e5)); assert.deepEqual(await left(), [false]); await k.db.system((q) => q('update ticket_files set stranger = false')); await tidy(k.db, new Date(clock.getTime() + 8 * 864e5)); assert.deepEqual(await left(), [false]); await k.db.system((q) => q('update ticket_files set stranger = true')); await tidy(k.db, new Date(clock.getTime() + 8 * 864e5)); assert.deepEqual(await left(), [true]); await k.db.system((q) => q("update ticket_files set stranger = false, bytes = 'x'")); await tidy(k.db, new Date(clock.getTime() + 91 * 864e5)); assert.deepEqual(await left(), [true]); admin = await signedIn(k); assert.equal((await talk(t.id))[0].files[0].gone, true)
  })
})
