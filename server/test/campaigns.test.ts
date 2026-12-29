import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import { contentIn, mailsTo, report, sendSome, startDue, tally } from '../src/campaigns.ts'
import { serve } from '../src/http.ts'
import { receive } from '../src/inbound.ts'
import { brevo, Busy, enqueue, flush, Refused, type Mail, type Provider } from '../src/mail.ts'
import { createStudio, perform, state } from '../src/people.ts'
import { letterOf } from '../src/render.ts'
import { DOMAIN, letter, setup, signedIn } from './kit.ts'

let k: Awaited<ReturnType<typeof setup>>
beforeEach(async () => { await k?.db.close(); k = await setup() })
after(() => k.db.close())
const il = (s: string) => new Date(s + '+02:00'), WED = il('2026-12-23T10:00:00'), later = (d: Date, min: number) => new Date(d.getTime() + min * 6e4)
const BASE = 'https://laiby.example', site = { domain: DOMAIN, base: BASE }
const MAIL: Block[] = [{ type: 'subject', text: 'חדשות {שם}' }, { type: 'text', text: 'שלום {שם}, יש סדנה.' }]
const act = (a: Action, now = WED, tenant = k.tenant) => k.db.tenant(tenant, (q) => perform(q, { tenant, domain: DOMAIN, now, base: BASE }, a))
const view = (tenant = k.tenant) => k.db.tenant(tenant, (q) => state(q, tenant, DOMAIN))
const camp = async (id = 'c1') => (await view()).campaigns.find((c) => c.id === id)!
const people = (n: number, group = '', now = WED) => act({ do: 'import', people: Array.from({ length: n }, (_, i) => ({ id: 's' + i, email: `p${i}@post.example`, name: i ? '' : 'רחל' })), group, source: 'מחברת', at: '' }, now)
const send = (o: object = {}) => ({ do: 'send', id: 'c1', title: 'חדשות', audience: 'all', content: MAIL, ...o }) as Action
const plan = (at: Date, o: object = {}) => ({ do: 'plan', id: 'c1', title: 'חדשות', audience: 'all', at: at.toISOString(), content: MAIL, ...o }) as Action
/** Runs the worker at one moment until there is nothing to do. */
const work = async (now = WED, provider: Provider = k.provider) => { await startDue(k.db, DOMAIN, now); let s; while ((s = await sendSome(k.db, site, provider, () => now)) === 'more'); await tally(k.db); return s }
const rows = (sql = "select * from deliveries order by subscriber_id") => k.db.system((q) => q(sql))

describe('sending', () => {
  it('everyone in the audience gets one mail, with their name, the group address and the way out', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await people(60, 'g1')
    await act({ do: 'add', id: 'x', email: 'other@post.example', name: '', groups: [] })
    await act(send({ audience: 'g1' })); assert.equal((await camp()).status, 'sending')
    await work(); await work(later(WED, 60))
    assert.equal(k.sent.length, 60); assert.equal(new Set(k.sent.map((m) => m.to)).size, 60); assert.ok(!k.sent.some((m) => m.to === 'other@post.example'))
    const m = k.sent.find((x) => x.to === 'p0@post.example')!, plain = k.sent.find((x) => x.to === 'p1@post.example')!
    assert.equal(m.subject, 'חדשות רחל'); assert.match(m.text, /שלום רחל, יש סדנה/); assert.equal(plain.subject, 'חדשות'); assert.match(plain.text, /שלום, יש סדנה/)
    assert.equal(m.from.email, 'egoz.sadna@' + DOMAIN)
    for (const x of k.sent) { assert.match(x.text, /סטודיו אגוז.*השיבו ״הסרה״/); assert.match(x.html, /השיבו ״הסרה״/); assert.match(x.headers!['List-Unsubscribe'], /^<mailto:egoz\.sadna@/) }
    const c = await camp(); assert.equal(c.status, 'sent'); assert.deepEqual([c.results!.sent, c.results!.out, c.results!.delivered], [60, 60, 0]); assert.equal(c.content, undefined)
    assert.equal((await k.db.tenant(k.tenant, (q) => contentIn(q, 'c1')))!.at(-1)!.type, 'footer'); assert.deepEqual(await k.db.tenant(k.tenant, (q) => mailsTo(q, 's3')), ['c1'])
  })
  it('two workers and a repeated request never send a second copy', async () => {
    await people(120); await act(send())
    await assert.rejects(act(send()), /מצב הדיוור השתנה/)
    await Promise.all([work(), work(), work()]); await work(later(WED, 30))
    assert.equal(k.sent.length, 120); assert.equal(new Set(k.sent.map((m) => m.to)).size, 120)
  })
  it('someone who leaves during the send gets nothing, and is not counted', async () => {
    await people(3); await act(send()); await act({ do: 'remove', ids: ['s1'] }); await work()
    assert.deepEqual(k.sent.map((m) => m.to).sort(), ['p0@post.example', 'p2@post.example']); assert.equal((await camp()).results!.sent, 2)
  })
  it('another studio is never touched: not its people, its campaigns or its pictures', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'aher', owner: 'b@studio.example' }))
    await people(2); await act({ do: 'add', id: 'z', email: 'theirs@post.example', name: '', groups: [] }, WED, other)
    await act(plan(later(WED, 60))); assert.deepEqual((await view(other)).campaigns, [])
    await assert.rejects(act({ do: 'unplan', id: 'c1' }, WED, other)); await act({ do: 'discard', id: 'c1' }, WED, other); assert.equal(await k.db.tenant(other, (q) => contentIn(q, 'c1')), undefined)
    await act(send({ title: 'שלהם' }), WED, other); assert.equal((await camp()).status, 'scheduled') // the same id in two studios is two mails
    await work(); assert.deepEqual(k.sent.map((m) => m.to), ['theirs@post.example'])
    await assert.rejects(k.db.tenant(other, (q) => q("insert into deliveries (tenant_id, campaign_id, subscriber_id, next_at) values ($1, 'c1', 's0', now())", [k.tenant])), /row-level security/)
  })
})

describe('the calendar', () => {
  it('a mail starts at its time, not before', async () => {
    await people(2); await act(plan(il('2026-12-24T09:00:00')))
    await work(il('2026-12-24T08:59:00')); assert.equal(k.sent.length, 0); await work(il('2026-12-24T09:00:05')); assert.equal(k.sent.length, 2)
  })
  it('refuses Shabbat, festivals, the eve after 14:00 and the past, for planning and for sending', async () => {
    await people(1)
    for (const t of ['2026-12-26T11:00:00', '2026-12-25T14:00:00', '2026-12-22T10:00:00', 'x']) await assert.rejects(act(plan(WED, { at: t === 'x' ? 'x' : il(t).toISOString() })), t)
    await assert.rejects(act(plan(WED, { at: '2027-04-22T07:00:00.000Z' })), /פסח/)
    await assert.rejects(act(send(), il('2026-12-26T11:00:00')), /שבת/); await assert.rejects(act({ do: 'try', content: MAIL }, il('2026-12-26T11:00:00')), /שבת/)
  })
  it('a send that reaches 14:00 on Friday stops, and goes on Sunday at 8:00', async () => {
    await people(60); await act(send(), il('2026-12-25T13:59:00'))
    assert.equal(await sendSome(k.db, site, k.provider, () => il('2026-12-25T13:59:30')), 'more'); assert.equal(k.sent.length, 25)
    for (const t of ['2026-12-25T14:00:00', '2026-12-26T12:00:00', '2026-12-26T23:00:00', '2026-12-27T07:59:00']) { await work(il(t)); assert.equal(k.sent.length, 25, t) }
    assert.equal((await camp()).status, 'sending'); await work(il('2026-12-27T08:00:00')); assert.equal(k.sent.length, 60); assert.equal((await camp()).status, 'sent')
  })
  it('a mail that missed its time by an hour returns to draft, and the owner is told', async () => {
    await people(1); await act(plan(il('2026-12-24T09:00:00'))); await work(il('2026-12-24T10:01:00'))
    const c = await camp(); assert.equal(c.status, 'draft'); assert.equal(c.missed, il('2026-12-24T09:00:00').toISOString()); assert.ok(c.content); assert.equal(k.sent.length, 0)
    await flush(k.db, k.provider, il('2026-12-24T10:02:00')); assert.equal(k.sent[0].to, 'owner@studio.example'); assert.match(k.sent[0].subject, /לא נשלח/)
    await act(plan(il('2026-12-24T12:00:00')), il('2026-12-24T10:05:00')); assert.equal((await camp()).missed, undefined)
  })
})

describe('trouble on the way', () => {
  it('no answer: the same key is tried again, and after 25 minutes it is given up instead of risking a copy', async () => {
    await people(1); await act(send()); const keys: string[] = [], lost: Provider = async (m) => { keys.push(m.key!); throw new Error('timeout') }
    for (const min of [0, 1, 3, 8, 24]) await work(later(WED, min), lost)
    assert.ok(keys.length >= 4); assert.equal(new Set(keys).size, 1)
    await work(later(WED, 50), lost); const n = keys.length; await work(later(WED, 90)); assert.equal(keys.length, n); assert.equal(k.sent.length, 0)
    const c = await camp(); assert.equal(c.status, 'sent'); assert.equal(c.results!.bounced, 1)
    await report(k.db, { id: '', key: keys[0], email: 'p0@post.example', kind: 'delivered' }, WED); await tally(k.db); assert.deepEqual([(await camp()).results!.delivered, (await camp()).results!.bounced], [1, 0])
  })
  it('a crash in the middle is taken up again with the same key', async () => {
    await people(1); await act(send()); const keys: string[] = []
    void sendSome(k.db, site, (m) => { keys.push(m.key!); return new Promise(() => {}) }, () => WED); while (!keys.length) await new Promise((r) => setTimeout(r, 5))
    await work(later(WED, 1)); assert.equal(k.sent.length, 0); await work(later(WED, 3)); assert.equal(k.sent.length, 1); assert.equal(k.sent[0].key, keys[0])
  })
  it('a provider that asks to wait costs nobody their mail, even for two days', async () => {
    await people(30); await act(send()); const busy: Provider = async () => { throw new Busy('no credit') }
    assert.equal(await work(WED, busy), 'rest'); await work(later(WED, 60 * 26), busy); assert.equal((await camp()).status, 'sending')
    await work(later(WED, 60 * 27)); assert.equal(k.sent.length, 30); assert.equal((await camp()).results!.bounced, 0)
  })
  it('a refused address is not tried again and does not hold the others', async () => {
    await people(3); await act(send()); let n = 0
    const p: Provider = async (m) => { if (m.to.startsWith('p1')) { n++; throw new Refused('bad address') } return k.provider(m) }
    await work(WED, p); await work(later(WED, 60), p); assert.equal(n, 1); assert.equal(k.sent.length, 2); assert.equal((await camp()).results!.bounced, 1)
  })
  it('sign-in codes do not wait behind a campaign', async () => {
    await people(200); await act(send()); await k.db.system((q) => enqueue(q, null, 'login', { from: { name: 'L', email: 'l@x.example' }, to: 'owner@studio.example', subject: 'קוד', text: '', html: '' }, WED))
    await flush(k.db, k.provider, WED); assert.equal(k.sent[0].subject, 'קוד')
  })
  it('Brevo: keys, tags and what each answer means', async () => {
    const real = globalThis.fetch, m: Mail = { from: { name: 'a', email: 'a@x.example' }, to: 'b@x.example', subject: 's', text: 't', html: 'h', key: 'K' }, seen: any[] = []
    const answer = (status: number, body: object) => { globalThis.fetch = (async (_: string, o: any) => { seen.push(JSON.parse(o.body)); return new Response(JSON.stringify(body), { status }) }) as any }
    try {
      answer(201, { messageId: '<1@x>' }); assert.equal(await brevo('k')(m), '<1@x>'); assert.equal(seen[0].headers.idempotencyKey, 'K'); assert.deepEqual(seen[0].tags, ['K']); assert.equal(seen[0].to[0].contactPixelTrackingConsent, false)
      answer(400, { code: 'duplicate_parameter' }); assert.equal(await brevo('k')(m), '')
      answer(429, {}); await assert.rejects(brevo('k')(m), Busy); answer(402, {}); await assert.rejects(brevo('k')(m), Busy); answer(400, { code: 'invalid_parameter' }); await assert.rejects(brevo('k')(m), Refused)
      answer(500, {}); await assert.rejects(brevo('k')(m), (e) => !(e instanceof Busy) && !(e instanceof Refused))
      globalThis.fetch = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }) as any; await assert.rejects(brevo('k')(m), Busy)
    } finally { globalThis.fetch = real }
  })
})

describe('found in review', () => {
  it('no answer, then "too fast", then success: still the same key, so no second copy', async () => {
    await people(1); await act(send()); const keys: string[] = [], steps = [new Error('timeout'), new Busy('429')], p: Provider = async (m) => { keys.push(m.key!); const e = steps.shift(); if (e) throw e; return 'ok' }
    for (const min of [0, 1, 3]) await work(later(WED, min), p)
    assert.equal(keys.length, 3); assert.equal(new Set(keys).size, 1)
  })
  it('a report that arrives during the counting is counted', { skip: !process.env.TEST_DATABASE_URL && 'needs real PostgreSQL: two transactions at once' }, async () => {
    await people(1); await act(send()); await work(); const [d] = await rows(); await k.db.system((q) => q('update campaigns set dirty = true')); let late: Promise<unknown> | undefined
    // The counting transaction, stopped just before it commits.
    const slow = { ...k.db, system: <T>(f: (q: any) => Promise<T>) => k.db.system(async (q) => { const r = await f(q); late = report(k.db, { id: '', key: d.key, email: 'p0@post.example', kind: 'delivered' }, WED); await new Promise((ok) => setTimeout(ok, 150)); return r }) }
    await tally(slow as typeof k.db); await late; await tally(k.db); assert.equal((await camp()).results!.delivered, 1)
  })
  it('a studio with many campaigns does not hold up another', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'aher', owner: 'b@studio.example' }))
    await people(60); for (const id of ['a', 'b', 'c']) await act(send({ id })); await act({ do: 'add', id: 'z', email: 'theirs@post.example', name: '', groups: [] }, later(WED, 1), other); await act(send(), later(WED, 1), other)
    await sendSome(k.db, site, k.provider, () => later(WED, 2)); assert.equal(k.sent.length, 26); assert.ok(k.sent.some((m) => m.to === 'theirs@post.example')); await work(later(WED, 2)); assert.equal(k.sent.length, 181)
  })
  it('the number of open campaigns and the weight of a mail are limited', async () => {
    await people(1); await k.db.system((q) => q("insert into campaigns (tenant_id, id, title, status, audience, subject, content, updated_at, at) select $1, 'x' || i, '', 'scheduled', 'all', '', '[]', now(), now() + interval '30 days' from generate_series(1, 100) i", [k.tenant]))
    await assert.rejects(act(plan(later(WED, 60))), /יותר מדי/); await assert.rejects(act(send({ content: [...MAIL, { type: 'html', text: '<p>א</p>'.repeat(11_000) }] })), /ארוך מדי/)
  })
  it('content cannot push the way out far away', () => {
    const { html } = letterOf({ studio: 'א', address: 'a@b.example', base: BASE, content: [MAIL[0], { type: 'html', text: '<p style="margin-top:9999em;height:9999px;padding:99em">א</p>' + '<br>'.repeat(5000) }, { type: 'text', text: 'ב' + '\n'.repeat(19_000) + 'ג' }] })({ to: 'x@y.example', name: '' })
    assert.ok(!/9999/.test(html)); assert.ok((html.match(/<br/g) ?? []).length < 10)
  })
  it('someone the owner removed who then asks to leave cannot be brought back by undo', async () => {
    const now = new Date(); await people(1, '', now); await act({ do: 'remove', ids: ['s0'] }, now); await receive(k.deps, 'egoz@' + DOMAIN, await letter({ from: 'p0@post.example', text: 'הסרה' })); await act({ do: 'restore', ids: ['s0'] }, now); assert.equal((await view()).subscribers[0].status, 'removed')
  })
})

describe('results', () => {
  it('delivery, bounces, spam marks, answers and removals are counted for the right mail', async () => {
    await people(5); await act(send()); await work(); const key = Object.fromEntries((await rows()).map((r) => [r.subscriber_id, r.key])), now = new Date()
    await act(send({ id: 'c2', title: 'שני' }), later(WED, 5)); await work(later(WED, 5))
    await k.db.system((q) => q("update deliveries set sent_at = $1", [now])); const first = (await rows()).find((r) => r.campaign_id === 'c1' && r.subscriber_id === 's0')
    for (const [s, kind] of [['s0', 'delivered'], ['s1', 'soft'], ['s1', 'delivered'], ['s2', 'bounce'], ['s3', 'delivered'], ['s3', 'spam']] as const) await report(k.db, { id: '', key: key[s], email: `p${s[1]}@post.example`, kind }, now)
    assert.equal(await report(k.db, { id: '', key: key.s0, email: 'stranger@post.example', kind: 'spam' }, now), undefined)
    await k.db.system((q) => q("update deliveries set provider_id = '<first@brevo>' where key = $1", [first!.key]))
    const back = async (from: string, text: string, head: string[]) => receive(k.deps, 'egoz@' + DOMAIN, await letter({ from, text, head }))
    assert.equal(await back('p0@post.example', 'אשמח לפרטים', ['In-Reply-To: <first@brevo>']), 'forwarded'); assert.equal(await back('p0@post.example', 'ועוד דבר', ['In-Reply-To: <first@brevo>']), 'forwarded')
    assert.equal(await back('p4@post.example', 'הסרה', ['In-Reply-To: <gone@brevo>']), 'removed')
    await tally(k.db); const [a, b] = [await camp('c1'), await camp('c2')]
    assert.deepEqual(a.results, { sent: 5, out: 5, delivered: 3, bounced: 1, replies: 1, removed: b.results!.removed ? 0 : 1, complaints: 1 }); assert.equal(a.results!.removed + b.results!.removed, 1)
    const status = Object.fromEntries((await view()).subscribers.map((s) => [s.id, s.status])); assert.deepEqual(status, { s0: 'active', s1: 'active', s2: 'blocked', s3: 'blocked', s4: 'removed' })
  })
  it('whoever leaves or complains after the studio removed them cannot be restored', async () => {
    await people(4); await act(send()); await work(); const key = Object.fromEntries((await rows()).map((r) => [r.subscriber_id, r.key])), now = later(WED, 5), all = ['s0', 's1', 's2', 's3']
    await act({ do: 'remove', ids: all }, now); for (const [i, kind] of (['left', 'spam', 'bounce'] as const).entries()) await report(k.db, { id: '', key: key['s' + i], email: `p${i}@post.example`, kind }, later(WED, 6))
    await act({ do: 'restore', ids: all }, later(WED, 7)); assert.deepEqual(Object.fromEntries((await view()).subscribers.map((s) => [s.id, s.status])), { s0: 'removed', s1: 'blocked', s2: 'blocked', s3: 'active' })
  })
  it('a wish to leave that was stored before this rule counts too', async () => {
    await people(1); await act(send()); await work(); await act({ do: 'remove', ids: ['s0'] }, later(WED, 5)); await k.db.system((q) => q('update deliveries set left_at = $1', [later(WED, 6)])); await act({ do: 'restore', ids: ['s0'] }, later(WED, 7)); assert.equal((await view()).subscribers[0].status, 'removed')
  })
  it('a report about an old address does not block the new one', async () => {
    await people(1); await act(send()); await work(); const [d] = await rows(); await act({ do: 'address', id: 's0', email: 'new@post.example' })
    await report(k.db, { id: '', key: d.key, email: 'p0@post.example', kind: 'bounce' }, WED); assert.equal((await view()).subscribers[0].status, 'active')
  })
})

describe('the owner', () => {
  it('plans, moves, edits, cancels, archives; nothing changes once the send started', async () => {
    await people(1); await act(plan(later(WED, 60))); await act({ do: 'content', id: 'c1', title: 'חדש', content: [{ type: 'subject', text: 'עדכון' }, MAIL[1]] })
    assert.deepEqual([(await camp()).title, (await camp()).subject], ['חדש', 'עדכון']); await act({ do: 'unplan', id: 'c1' }); assert.equal((await camp()).status, 'draft'); await assert.rejects(act({ do: 'unplan', id: 'c1' }))
    await act(send()); for (const a of [plan(later(WED, 60)), { do: 'unplan', id: 'c1' }, { do: 'content', id: 'c1', title: '', content: MAIL }] as Action[]) await assert.rejects(act(a), /מצב הדיוור השתנה/)
    await assert.rejects(act({ do: 'discard', id: 'c1' }), /מצב הדיוור השתנה/); assert.equal((await camp()).status, 'sending'); await work(); await act({ do: 'archive', id: 'c1', on: true }); assert.equal((await camp()).archived, true)
    const log = await rows("select action, detail from audit where action in ('plan', 'send', 'content')"); assert.ok(log.length === 3 && !JSON.stringify(log).includes('יש סדנה'))
  })
  it('a deleted group never widens to everyone', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await people(3, 'g1'); await act(plan(later(WED, 60), { audience: 'g1' })); await act(send({ id: 'c2', audience: 'g1' })); await work()
    await act({ do: 'deleteGroup', id: 'g1' }); const c = await camp(); assert.deepEqual([c.status, c.audience], ['draft', '']); assert.equal((await camp('c2')).audienceName, 'סדנאות'); k.sent.length = 0
    await work(later(WED, 61)); assert.equal(k.sent.length, 0); await assert.rejects(act(send({ id: 'c3', audience: 'g1' })), /אין נמענים/); await assert.rejects(act(send({ id: 'c3', audience: '' })), /לבחור קהל/)
  })
  it('a test goes to the owner only, and the number is limited', async () => {
    await people(3); await act({ do: 'try', content: MAIL }); await flush(k.db, k.provider, WED); assert.deepEqual(k.sent.map((m) => [m.to, m.subject]), [['owner@studio.example', 'בדיקה: חדשות']]); assert.match(k.sent[0].text, /הסרה/)
    for (let i = 1; i < 20; i++) await act({ do: 'try', content: MAIL }); await assert.rejects(act({ do: 'try', content: MAIL }), /בעוד שעה/)
  })
  it('refuses content that is empty, too big or not what the editor makes', async () => {
    await people(1)
    for (const content of [null, [], [MAIL[0]], [MAIL[1]], [...MAIL, null], [...MAIL, { type: 'script', text: 'x' }], [...MAIL, { type: 'text', text: 'x', fg: 'red;background:url(//x)' }], [...MAIL, { type: 'picture', text: '', src: 'https://evil.example/a.png' }], [...MAIL, { type: 'button', text: 'x', url: 'javascript:1' }], [...MAIL, { type: 'text', text: 'x'.repeat(20_001) }], [...MAIL, { type: 'text', text: 'x', size: '1px' }]]) await assert.rejects(act(send({ content })), JSON.stringify(content)?.slice(0, 80))
    assert.deepEqual((await view()).campaigns, [])
  })
})

describe('the mail itself', () => {
  const make = (blocks: Block[], name = '') => letterOf({ studio: 'סטודיו <א>', address: 'egoz@' + DOMAIN, base: BASE, content: [MAIL[0], ...blocks] })({ to: 'a@b.example', name })
  it('carries only safe markup', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:1">א</a><iframe src="//x"></iframe><p style="position:fixed;color:#123456;background:url(//x)" onclick="1">ב</p><style>p{}</style><form action="//x"><input></form><img src="/media/abcdefghijklmnopqrstuv"><img src="https://track.example/p.gif">'
    const { html } = make([{ type: 'html', text: evil }, { type: 'text', text: 'ג', rich: evil + 'ג', plain: 'ג' }, { type: 'text', text: '<b>לא מודגש</b>' }], '<img src=x>')
    for (const bad of ['<script', 'onerror', 'javascript:', '<iframe', 'position', 'url(//', 'onclick', '<form', '<input', 'track.example', '<style', '<img src=x', '<b>לא']) assert.ok(!html.includes(bad), bad)
    assert.ok(html.includes('color:#123456')); assert.ok(html.includes(`src="${BASE}/media/abcdefghijklmnopqrstuv"`)); assert.ok(html.includes('סטודיו &lt;א&gt;'))
  })
  it('the way out is last, visible and in both parts, even when the stored mail hides it', () => {
    const m = make([{ type: 'footer', text: 'להסרה השיבו ״הסרה״', fg: '#ffffff', size: 8, bg: '#ffffff' }, { type: 'text', text: 'סוף' }, { type: 'html', text: '<div style="display:none"><table><tr><td>' }])
    assert.ok(m.html.lastIndexOf('השיבו ״הסרה״') > m.html.indexOf('סוף')); assert.match(m.html, /font-size:13px;font-weight:400;color:#003e35[^>]*>סטודיו &lt;א&gt;　·　להסרה השיבו/); assert.ok(!m.html.includes('display:none')); assert.ok(m.text.trim().endsWith('השיבו ״הסרה״'))
  })
  it('nothing in the subject or name can add a header', () => { const m = letterOf({ studio: 'a\r\nBcc: x', address: 'a@b.example', base: BASE, content: [{ type: 'subject', text: 'א\r\nBcc: x@y.example' }, MAIL[1]] })({ to: 'a@b.example', name: 'ב\nג' }); assert.ok(!/[\r\n]/.test(m.subject + m.from.name)) })
})

describe('over the web', () => {
  it('pictures: only the owner stores them, only real pictures, and anyone with the address sees them', async () => {
    const web = serve(k.deps, { mailgunKey: 'mg', brevoHook: 'tok', publicUrl: BASE, app: '/tmp' }); await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok))
    try {
      const url = `http://127.0.0.1:${(web.server.address() as any).port}`, cookie = await signedIn(k)
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), put = (body: Buffer, headers = {}) => fetch(url + '/api/media', { method: 'POST', headers: { 'content-type': 'image/png', cookie, ...headers }, body: new Uint8Array(body) })
      assert.equal((await put(png, { cookie: '' })).status, 401); assert.equal((await put(png, { origin: 'https://evil.example' })).status, 403); assert.equal((await put(Buffer.from('<svg onload=1>'))).status, 400)
      const { src } = await (await put(png)).json() as { src: string }; assert.equal((await (await put(png)).json() as any).src, src)
      const got = await fetch(url + src); assert.equal(got.headers.get('content-type'), 'image/png'); assert.ok(Buffer.from(await got.arrayBuffer()).equals(png)); assert.equal((await fetch(url + '/media/' + 'x'.repeat(22))).status, 404)
      await people(1); await act(send()); await work(); const [d] = await rows()
      const hook = (body: object, token = 'tok') => fetch(url + '/hooks/brevo', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) })
      assert.equal((await hook({ event: 'delivered', email: 'p0@post.example', tags: [d.key] }, 'no')).status, 401); assert.equal((await hook({ event: 'delivered', email: 'p0@post.example', tags: [d.key], 'message-id': '<x>' })).status, 200); await hook({ event: 'opened', email: 'p0@post.example', tags: [d.key] }); await hook({ event: 'delivered', email: 'p0@post.example', tags: ['nonsense'] })
      assert.deepEqual((await tally(k.db))[0].results.delivered, 1)
      const read = async (p: string, c = cookie) => fetch(url + '/api' + p, { headers: { cookie: c } }); assert.equal((await read('/campaigns/c1', '')).status, 401); assert.equal(((await (await read('/campaigns/c1')).json()) as any).content[0].text, 'חדשות {שם}'); assert.equal((await read('/campaigns/none')).status, 404); assert.deepEqual(await (await read('/people/s0')).json(), { mails: ['c1'] })
    } finally { await web.close() }
  })
})
