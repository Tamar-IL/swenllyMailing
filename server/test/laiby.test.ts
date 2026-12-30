/** Laiby writes: what leaves, what comes back, and how much. The model here is a stand-in; the real one is measured in eval/. */
import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import type { Block } from '../../app/src/workspace/block.ts'
import { honest, mask, shape, write, writesLeft, type Writer } from '../src/laiby.ts'
import { state } from '../src/people.ts'
import { NoAnswer, read, type Ask } from '../src/writer.ts'
import { serve } from '../src/http.ts'
import { DOMAIN, join, setup, signedIn, userOf } from './kit.ts'

const WED = new Date('2026-12-30T10:00:00+02:00'), SPENT = { input: 2000, cached: 1000, output: 300, ms: 5 }
let k: Awaited<ReturnType<typeof setup>>, me = '', asked: Ask[] = [], clock = WED
beforeEach(async () => { k = await setup(); me = await userOf(k); asked = []; clock = WED }); after(() => k.db.close())
const answer = (o: object) => JSON.stringify({ reply: 'הכנתי.', mail: null, ...o })
const mail = (subject: string, ...blocks: object[]) => ({ title: 'סדנה', subject, blocks })
const writer = (raw: string | (() => string), daily = 5): Writer => ({ key: 'x', daily, model: { name: 'gpt-6.3-astra', effort: 'low' }, call: async (_k, _m, a) => { asked.push(a); return { raw: typeof raw === 'string' ? raw : raw(), spent: SPENT } } })
const ask = (w: Writer, o: object = {}, tenant = k.tenant) => write(k.db, w, { tenant, by: me, now: () => clock }, { request: 'כתבי הזמנה לסדנה', mail: [], ...o })
const rows = (sql: string) => k.db.system((q) => q(sql))
const NOW: Block[] = [{ type: 'subject', text: 'ישן' }, { type: 'cover', text: 'כותרת', caption: 'x', photo: true }, { type: 'text', text: 'גוף' }, { type: 'file', text: 'קטלוג', file: 'f1' }, { type: 'cta', text: 'השיבו' }, { type: 'footer', text: 'להסרה' }]

describe('what comes back from the model', () => {
  const a = (m: Block[] = NOW): Ask => ({ business: 'ב', request: 'ר', mail: m, today: '' })
  it('a part that stays keeps its look and its file; a changed one keeps its look; a new one gets ours', () => {
    const w = read(answer({ mail: mail('חדש', { from: 1, type: 'cover', text: 'אחרת' }, { from: 2, type: 'text', text: null }, { from: null, type: 'text', text: 'עוד' }, { from: 3, type: 'file', text: null }, { from: 4, type: 'cta', text: null }) }), a())
    assert.deepEqual(w.mail!.map((b) => [b.type, b.text, b.from]), [['subject', 'חדש', 0], ['cover', 'אחרת', 1], ['text', 'גוף', 2], ['text', 'עוד', undefined], ['file', 'קטלוג', 3], ['cta', 'השיבו', 4], ['footer', 'להסרה', 5]]); assert.equal(w.mail![4].file, 'f1'); assert.equal(w.mail![1].caption, 'x')
  })
  it('it cannot make a button, a file or HTML, rewrite one, or use a part twice', () => {
    const w = read(answer({ mail: mail('נ', { from: null, type: 'button', text: 'לחצו' }, { from: null, type: 'html', text: '<img src=x>' }, { from: 3, type: 'file', text: 'אחר' }, { from: 3, type: 'file', text: null }, { from: 99, type: 'text', text: 'שלום' }) }), a())
    assert.deepEqual(w.mail!.map((b) => b.type + ' ' + b.text), ['subject נ', 'file קטלוג', 'text שלום', 'footer להסרה'])
  })
  it('emoji, nikud and hidden marks are removed; an empty mail and a broken answer are refused', () => {
    assert.equal(read(answer({ mail: mail('שָׁלוֹם 🎉', { from: null, type: 'text', text: 'א\u202eב' }) }), a([])).mail![0].text, 'שלום'); assert.throws(() => read(answer({ mail: mail('') }), a([]))); assert.throws(() => read('not json', a([])))
  })
})
describe('what leaves', () => {
  it('addresses and phone numbers stay here, and come back in their place; prices, hours and dates go', async () => {
    const m = mask(), s = 'למרים 052-123-4567 או miri@example.com, 180 ש״ח, 20:00, 12.1.2027, 1,250 משתתפים, +972 52 123 4567', out = m.out(s); assert.equal(out, 'למרים ⟦2⟧ או ⟦1⟧, 180 ש״ח, 20:00, 12.1.2027, 1,250 משתתפים, ⟦3⟧'); assert.equal(m.back(out), s)
    const r = await ask(writer(answer({ mail: mail('סדנה', { from: null, type: 'text', text: 'להרשמה ⟦1⟧' }) })), { request: 'סדנה, הרשמה ב-0521234567' }); assert.ok(!JSON.stringify(asked).includes('0521234567')); assert.equal(r.mail![1].text, 'להרשמה 0521234567')
  })
  it('every common way to write a phone number is masked, and dates, hours and prices are not', () => {
    for (const s of ['טל.0521234567', 'נייד,0521234567', '052/1234567', '052–123–4567', '02 - 5381234', '(02) 538 1234', '+972-52-1234567', '1-800-123-456', 'ת.ז. 012345678', '052-123-4567 20:00']) { const m = mask(), o = m.out(s); assert.match(o, /⟦1⟧/, s); assert.ok(!/\d{3}/.test(o), o); assert.equal(m.back(o), s) }
    for (const s of ['01.10.2027 20:00', '12/10/2027', '12.10.2027-14.10.2027', '1,250,000 ש״ח', 'ירמיהו 12, 180 ש״ח', '09:00-13:30']) assert.equal(mask().out(s), s)
  })
  it('a number, an address or a link that nobody gave becomes a gap, so the mail cannot be sent', () => {
    assert.equal(honest('חייגו 0529999999 או a@evil.example, evil.com/pay או studio.co.il.', 'האתר studio.co.il'), 'חייגו [טלפון] או [כתובת מייל], [קישור] או studio.co.il.'); assert.equal(mask().back('⟦7⟧'), '[להשלמה]')
  })
  it('a pasted list of people is turned away before anything is sent, and so is a strange mail', () => {
    assert.throws(() => shape({ request: 'a@x.co b@x.co c@x.co d@x.co', mail: [] }), /ייבוא רשימה/); assert.throws(() => shape({ request: ' ', mail: [] }), /ריקה/); assert.throws(() => shape({ request: 'x', mail: [{ type: 'script', text: '' }] })); assert.throws(() => shape({ request: 'x', mail: [{ type: 'text', text: 'א'.repeat(20_001) }] })); assert.throws(() => shape({ request: 'x', mail: [], only: 3 }))
    assert.equal(shape({ request: 'x', mail: [{ type: 'html', text: '<b>סוד</b>' }] }).mail[0].text, '')
  })
  it('when one part was chosen, nothing else can change', async () => {
    const r = await ask(writer(answer({ mail: mail('נושא אחר', { from: 1, type: 'cover', text: 'גם זו' }, { from: 2, type: 'text', text: 'גוף חדש' }) })), { mail: NOW.map(({ type, text }) => ({ type, text })), only: 2 })
    assert.deepEqual(r.mail!.map((b) => b.text), ['ישן', 'כותרת', 'גוף חדש', 'קטלוג', 'השיבו', 'להסרה']); assert.match(asked[0].request, /^\(רק בבלוק 2\)/)
  })
})
describe('how much', () => {
  it('each package has its month; an answer that failed is not counted; the month begins again', async () => {
    await rows(`update tenants set plan = 'free' where id = '${k.tenant}'`); assert.equal((await ask(writer(answer({})))).writes.left, 9); await assert.rejects(ask(writer('broken')), /לא הצליחה/); assert.equal((await ask(writer(answer({})))).writes.left, 8)
    await rows("update writings set state = 'done'"); await rows(`insert into writings (tenant_id, user_id, at, state, model) select '${k.tenant}', 'u', '2026-12-29', 'done', 'm' from generate_series(1, 7)`); await assert.rejects(ask(writer(answer({}))), /הסתיימו/); clock = new Date('2027-01-03T10:00:00+02:00'); assert.equal((await ask(writer(answer({})))).writes.left, 9)
  })
  it('the price of each answer is kept, never the words', async () => { await ask(writer(answer({ reply: 'מילה סודית' }))); const [r] = await rows('select * from writings'); assert.equal(Number(r.usd), (1000 * 8 + 1000 * .4 + 300 * 40) / 1e6); assert.ok(!JSON.stringify(r).includes('סודית')); assert.equal(r.state, 'done') })
  it('the ceiling holds for requests that arrive at once, one business gets half of it, and all together the rest', async () => {
    let free!: () => void; const gate = new Promise<void>((ok) => { free = ok }), slow: Writer = { ...writer(answer({}), 2.2), call: async () => { await gate; return { raw: answer({}), spent: SPENT } } }, all = [1, 2, 3].map(() => ask(slow).then(() => 'ok', (e) => (e as Error).message)); await new Promise((ok) => setTimeout(ok, 150)); free()
    assert.deepEqual((await Promise.all(all)).map((x) => x === 'ok'), [true, true, false])
    await rows("insert into tenants (id, name, handle, owner_email) values ('t3', 'ג', 'c3', 'c@post.example')"); await rows(`insert into writings (tenant_id, user_id, at, state, model, usd) values ('t3', 'u', '${WED.toISOString()}', 'done', 'm', 4.6)`); await assert.rejects(ask(writer(answer({}))), /עמוסה/)
  })
  it('an answer that was paid for and cannot be used is counted in dollars, and so is one that was cut off', async () => {
    const fail = (e: Error): Writer => ({ ...writer(''), call: async () => { throw e } }), last = async () => Number((await rows('select usd from writings order by id desc limit 1'))[0].usd)
    await assert.rejects(ask(fail(new NoAnswer('no answer: incomplete', { input: 0, cached: 0, output: 12_000, ms: 1 })))); assert.equal(await last(), .48); await assert.rejects(ask(fail(new DOMException('timed out', 'TimeoutError') as Error))); assert.equal(await last(), .25); await assert.rejects(ask(fail(new Error('400 bad')))); assert.equal(await last(), 0)
  })
  it('a busy provider is asked once more', async () => { let n = 0; const w: Writer = { ...writer(''), call: async () => { if (!n++) throw new Error('503 busy'); return { raw: answer({}), spent: SPENT } } }; assert.equal((await ask(w)).reply, 'הכנתי.'); assert.equal(n, 2) })
})
describe('who', () => {
  it('only someone who may write; without a key it says so, and the page knows', async () => {
    const run = async (w?: Writer) => { const web = serve({ ...k.deps, now: () => WED }, { ...(w ? { writer: w } : {}), mailgunKey: 'm', brevoHook: '', publicUrl: 'http://localhost', app: '.' }); await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); return { url: `http://127.0.0.1:${(web.server.address() as { port: number }).port}/api`, close: () => web.close() } }
    await join(k, 'v@post.example', 'viewer'); const admin = await signedIn(k, undefined, undefined, WED), viewer = await signedIn(k, 'v@post.example', k.tenant, WED), post = (url: string, cookie: string) => fetch(url + '/laiby', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ request: 'כתבי', mail: [] }) })
    const on = await run(writer(answer({}))); assert.equal((await post(on.url, '')).status, 401); assert.equal((await post(on.url, viewer)).status, 403); assert.equal((await post(on.url, admin)).status, 200); assert.equal((await (await fetch(on.url + '/state', { headers: { cookie: admin } })).json() as any).studio.writes.left, 1999); await on.close()
    const off = await run(); assert.equal((await post(off.url, admin)).status, 503); await off.close(); assert.equal((await k.db.tenant(k.tenant, (q) => state(q, k.tenant, DOMAIN, WED))).studio.writes, undefined)
  })
  it('a business counts only its own', async () => { await ask(writer(answer({}))); await rows("insert into tenants (id, name, handle, owner_email, plan) values ('t2', 'ב', 'b2', 'b@post.example', 'free')"); assert.equal((await k.db.tenant('t2', (q) => writesLeft(q, 't2', WED))).left, 10); assert.equal((await k.db.tenant('t2', (q) => q('select 1 from writings'))).length, 0) })
})
