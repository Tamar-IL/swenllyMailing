import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import { readDraft, saveDraft } from '../src/drafts.ts'
import { serve } from '../src/http.ts'
import { tidy } from '../src/inbound.ts'
import { createStudio, perform, state } from '../src/people.ts'
import { DOMAIN, join, setup, signedIn, userOf } from './kit.ts'

let k: Awaited<ReturnType<typeof setup>>, me: string
beforeEach(async () => { k = await setup(); me = await userOf(k) })
after(() => k.db.close())
const WED = new Date('2026-12-23T10:00:00+02:00'), later = (min: number) => new Date(WED.getTime() + min * 6e4), DAY = 1440
const MAIL: Block[] = [{ type: 'subject', text: 'חדשות', slot: 0 }, { type: 'text', text: 'יש סדנה.', slot: 2 }], text = (t: string): Block[] => [MAIL[0], { type: 'text', text: t }]
const day = (now = WED, by = me, tenant = k.tenant) => ({ tenant, domain: DOMAIN, now, base: 'https://x', by: { id: by, email: 'e@post.example' } })
const put = (o: object = {}, now = WED, by = me, tenant = k.tenant) => k.db.tenant(tenant, (q) => saveDraft(q, day(now, by, tenant), { id: 'd1', rev: 0, title: 'סדנה', blocks: MAIL, ...o }))
const act = (a: Action, now = WED, by = me, tenant = k.tenant) => k.db.tenant(tenant, (q) => perform(q, day(now, by, tenant), a))
const view = (now = WED, tenant = k.tenant) => k.db.tenant(tenant, (q) => state(q, tenant, DOMAIN, now)), read = (id = 'd1', tenant = k.tenant) => k.db.tenant(tenant, (q) => readDraft(q, id))
const log = async () => (await k.db.system((q) => q('select action, actor, detail from audit order by id')))
const code = (c: string) => (e: any) => e.code === c && e.status === 409

describe('drafts of the whole business', () => {
  it('a draft is saved, read whole, and names who began it and who wrote last', async () => {
    const esther = await join(k, 'esther@post.example', 'staff'), history = { versions: [['חדשות', '', 'א']], designHistory: { 2: MAIL }, notes: { 1: { title: 'טיוטה ראשונה', at: 5 } }, pending: MAIL }
    assert.deepEqual(await put({ history }), { rev: 1, created: true }); assert.deepEqual(await put({ rev: 1, blocks: text('חדש'), title: 'שם חדש' }, later(1), esther), { rev: 2 })
    const d = (await read())!; assert.equal(d.title, 'שם חדש'); assert.equal(d.blocks[1].text, 'חדש'); assert.deepEqual(d.history, history); assert.equal(d.by, me); assert.equal(d.edited!.by, esther)
    const [c] = (await view()).campaigns; assert.deepEqual([c.status, c.subject, c.rev, c.content![1].text, c.by, c.edited!.by], ['draft', 'חדשות', 2, 'חדש', me, esther])
  })
  it('nobody writes over words they never saw, not even at the same moment', async () => {
    await put(); await put({ rev: 1, blocks: text('של אסתר') })
    await assert.rejects(put({ rev: 1, blocks: text('שלי') }), code('changed')); await assert.rejects(put({ blocks: text('כאילו חדשה') }), code('changed')); assert.equal((await read())!.blocks[1].text, 'של אסתר')
    const all = await Promise.allSettled(['א', 'ב', 'ג', 'ד'].map((t) => put({ rev: 2, blocks: text(t) }))); assert.equal(all.filter((r) => r.status === 'fulfilled').length, 1); assert.equal((await read())!.rev, 3)
    const born = await Promise.allSettled(['א', 'ב'].map((t) => put({ id: 'd2', blocks: text(t) }))); assert.equal(born.filter((r) => r.status === 'fulfilled').length, 1)
  })
  it('an unfinished draft is kept as it is, odd values are left out, and a picture is never dropped in silence', async () => {
    await put({ blocks: [{ type: 'subject', text: '' }, { type: 'button', text: 'לחצו', url: '' }, { type: 'text', text: 'א\u0000ב', fg: 'red;x', size: 'big', align: 'up', onclick: 'x' }] })
    assert.deepEqual((await read())!.blocks, [{ type: 'subject', text: '' }, { type: 'button', text: 'לחצו', url: '' }, { type: 'text', text: 'אב' }])
    for (const src of ['data:image/png;base64,AAAA', 'https://evil.example/a.png']) await assert.rejects(put({ rev: 1, blocks: [{ type: 'picture', text: '', src }] }), /התמונה לא הועלתה/)
    await assert.rejects(put({ rev: 1, blocks: [{ type: 'script', text: '' }] })); await assert.rejects(put({ rev: 1, blocks: 'x' })); await assert.rejects(put({ rev: 1, blocks: [{ type: 'text', text: 'א'.repeat(20_001) }] }), /ארוך מדי/); await assert.rejects(put({ id: '../x' }))
    await assert.rejects(put({ rev: 1, history: { versions: [[{ a: 1 }]] } }), /לא תקינה/); await assert.rejects(put({ rev: 1, history: { versions: [], designHistory: { 2: [{ type: 'picture', text: '', src: 'data:x' }] } } }), /התמונה לא הועלתה/)
    assert.equal((await read())!.rev, 1)
  })
  it('the bin is shared: it comes back whole within thirty days, and then it is gone', async () => {
    await put({ audience: 'all' }); await act({ do: 'discard', id: 'd1' }, later(1))
    let v = await view(later(2)); assert.deepEqual(v.campaigns, []); assert.deepEqual(v.trash.map((t) => [t.kind, t.id, t.title, t.by]), [['draft', 'd1', 'סדנה', me]])
    await assert.rejects(put({ rev: 1 }), code('gone')); await assert.rejects(act({ do: 'send', id: 'd1', title: 'x', audience: 'all', content: MAIL }))
    await act({ do: 'restoreDraft', id: 'd1' }, later(3)); assert.equal((await view()).campaigns.length, 1); assert.equal((await read())!.blocks[1].text, 'יש סדנה.')
    await act({ do: 'discard', id: 'd1' }, later(4)); await tidy(k.db, later(29 * DAY)); assert.ok(await read()); await assert.rejects(act({ do: 'restoreDraft', id: 'd1' }, later(31 * DAY)), /כבר אי אפשר/); await tidy(k.db, later(31 * DAY)); assert.equal(await read(), undefined)
    await assert.rejects(put({ rev: 1 }), code('gone'))
    await put({ id: 'd2' }); await act({ do: 'purgeDraft', id: 'd2' }); assert.ok(await read('d2')); await act({ do: 'discard', id: 'd2' }); await act({ do: 'purgeDraft', id: 'd2' }); assert.equal(await read('d2'), undefined)
  })
  it('what was in the bin of a browser keeps its day, and never lives longer for it', async () => {
    await put({ id: 'b1', gone: later(-10 * DAY).toISOString() }); await put({ id: 'b2', gone: later(-31 * DAY).toISOString() }); await put({ id: 'b3', gone: later(90 * DAY).toISOString() })
    assert.deepEqual((await view()).trash.map((t) => [t.id, t.at]), [['b3', WED.toISOString()], ['b1', later(-10 * DAY).toISOString()]]); assert.deepEqual((await view()).campaigns, [])
  })
  it('the log has one line for a stretch of writing', async () => {
    const esther = await join(k, 'esther@post.example', 'staff'); let rev = 0
    for (const [min, by] of [[0, me], [1, me], [2, me], [3, esther], [4, esther], [120, esther]] as const) { await put({ rev, blocks: text('v' + min) }, later(min), by); rev++ }
    assert.deepEqual((await log()).map((r) => [r.action, r.actor]), [['newDraft', me], ['editDraft', esther], ['editDraft', esther]])
  })
  it('a writer passes a draft on, whoever sends may return it, and sending ends the waiting', async () => {
    await act({ do: 'add', id: 's1', email: 'p@post.example', name: '', groups: [] }); await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await act({ do: 'group', ids: ['s1'], group: 'g1', on: true })
    await put({ blocks: [MAIL[0]] }); await assert.rejects(act({ do: 'handDraft', id: 'd1', audience: 'g1', note: '' }), /ריק/)
    await put({ rev: 1 }); await assert.rejects(act({ do: 'handDraft', id: 'd1', audience: 'nope', note: '' }), /קהל/); await act({ do: 'handDraft', id: 'd1', audience: 'g1', note: ' לפני חמישי ' })
    let [c] = (await view()).campaigns; assert.deepEqual([c.audience, c.hand], ['g1', { at: WED.toISOString(), by: me, note: 'לפני חמישי' }])
    await act({ do: 'returnDraft', id: 'd1', note: 'חסר תאריך' }); [c] = (await view()).campaigns; assert.equal(c.hand!.back, true); await assert.rejects(act({ do: 'returnDraft', id: 'd1', note: '' }))
    await act({ do: 'handDraft', id: 'd1', audience: 'g1', note: '' }); await act({ do: 'plan', id: 'd1', title: 'סדנה', audience: 'g1', at: later(DAY).toISOString(), content: MAIL, rev: 2 }); [c] = (await view()).campaigns; assert.deepEqual([c.status, c.hand], ['scheduled', undefined])
    await assert.rejects(act({ do: 'handDraft', id: 'd1', audience: 'g1', note: '' }), /מצב הדיוור/)
  })
  it('another time for a planned mail never brings in words that nobody approved', async () => {
    await act({ do: 'add', id: 's1', email: 'p@post.example', name: '', groups: [] }); await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await act({ do: 'group', ids: ['s1'], group: 'g1', on: true }); await put(); await assert.rejects(act({ do: 'move', id: 'd1', audience: 'all', at: later(DAY).toISOString() }), /מצב הדיוור/)
    await act({ do: 'plan', id: 'd1', title: 'סדנה', audience: 'all', at: later(DAY).toISOString(), content: MAIL, rev: 1 }); await put({ rev: 1, blocks: text('לא אושר') }); await act({ do: 'move', id: 'd1', audience: 'g1', at: later(DAY + 60).toISOString() })
    const [c] = (await view()).campaigns; assert.deepEqual([c.status, c.audience, c.at, c.content![1].text, c.doc![1].text], ['scheduled', 'g1', later(DAY + 60).toISOString(), 'יש סדנה.', 'לא אושר'])
    await assert.rejects(act({ do: 'move', id: 'd1', audience: 'nope', at: later(DAY).toISOString() })); await assert.rejects(act({ do: 'move', id: 'd1', audience: 'all', at: '2026-12-26T10:00:00+02:00' }), /שבת/); assert.equal((await log()).at(-1)!.action, 'move')
  })
  it('all the open drafts together have a size, and one that gets smaller is always taken', async () => {
    const big = (n: number): Block[] => [MAIL[0], ...Array.from({ length: n }, () => ({ type: 'text' as const, text: 'א'.repeat(19_000) }))]; let n = 0
    await assert.rejects(async () => { for (; n < 60; n++) await put({ id: 'big' + n, blocks: big(9) }) }, /יותר מדי מקום/); assert.ok(n > 20 && n < 30, String(n))
    await put({ id: 'big0', rev: 1, blocks: big(2) }); await put({ id: 'small' }); await act({ do: 'discard', id: 'big1' }); await assert.rejects(async () => { for (n = 0; n < 9; n++) await put({ id: 'more' + n, blocks: big(5) }) }, /יותר מדי מקום/); await assert.rejects(act({ do: 'restoreDraft', id: 'big1' }), /יותר מדי מקום/)
  })
  it('erasing a person takes their address out of what the log and the notes say about drafts', async () => {
    await act({ do: 'add', id: 's1', email: 'p@post.example', name: '', groups: [] }); await put({ title: 'מכתב אל P@post.example' }); await put({ id: 'd2', title: 'רגיל' }); await act({ do: 'handDraft', id: 'd2', audience: 'all', note: 'לשאול את p@post.example' }); await act({ do: 'erase', id: 's1' })
    assert.doesNotMatch(JSON.stringify(await log()), /p@post/i); assert.ok((await log()).some((r) => r.action === 'newDraft' && r.detail.title === 'רגיל')); assert.equal((await view()).campaigns.find((c) => c.id === 'd2')!.hand!.note, undefined)
  })
  it('what goes out is what was approved: a later save stops the send, and never changes a planned mail', async () => {
    await act({ do: 'add', id: 's1', email: 'p@post.example', name: '', groups: [] }); await put(); await put({ rev: 1, blocks: text('אחרי שהסתכלו') })
    const plan = (rev?: number) => act({ do: 'plan', id: 'd1', title: 'סדנה', audience: 'all', at: later(DAY).toISOString(), content: MAIL, rev } as Action)
    await assert.rejects(plan(1), /השתנתה בינתיים/); await plan(2); await put({ rev: 2, blocks: text('עוד שינוי') }); let [c] = (await view()).campaigns
    assert.equal(c.status, 'scheduled'); assert.equal(c.content![1].text, 'יש סדנה.'); assert.equal(c.doc![1].text, 'עוד שינוי'); await assert.rejects(act({ do: 'discard', id: 'd1' }), /מצב הדיוור/)
    await assert.rejects(act({ do: 'content', id: 'd1', title: 'x', content: MAIL, rev: 2 }), /השתנתה/)
    await act({ do: 'unplan', id: 'd1' }); [c] = (await view()).campaigns; assert.equal(c.content![1].text, 'עוד שינוי')
    await act({ do: 'send', id: 'd1', title: 'סדנה', audience: 'all', content: MAIL, rev: 3 }); await put({ rev: 3, title: 'אחרי השליחה', blocks: text('שיחה שנמשכת') }); [c] = (await view()).campaigns; assert.equal(c.title, 'סדנה'); assert.equal(c.content, undefined); assert.equal((await read())!.blocks[1].text, 'שיחה שנמשכת')
    assert.equal((await k.db.system((q) => q('select content from campaigns')))[0].content[1].text, 'יש סדנה.')
  })
  it('a form is kept, but is not a mail', async () => {
    await put({ id: 'f1', kind: 'form', blocks: [{ type: 'cover', text: 'טיפ' }, { type: 'field', text: 'מייל', fieldType: 'email', required: true, placeholder: 'you@' }, { type: 'submit', text: 'להצטרף' }] })
    const v = await view(); assert.deepEqual(v.campaigns, []); assert.equal(v.pieces[0].kind, 'form'); assert.deepEqual(v.pieces[0].content![1], { type: 'field', text: 'מייל', fieldType: 'email', required: true, placeholder: 'you@' })
    await act({ do: 'add', id: 's1', email: 'p@post.example', name: '', groups: [] }); await assert.rejects(act({ do: 'send', id: 'f1', title: 'x', audience: 'all', content: MAIL }), /מצב הדיוור/); await assert.rejects(act({ do: 'handDraft', id: 'f1', audience: 'all', note: '' })); await assert.rejects(put({ id: 'f1', rev: 1 }), /סוג/)
  })
  it('another business sees nothing, changes nothing, and may use the same id', async () => {
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'aher', owner: 'b@studio.example' })); await put()
    assert.equal(await read('d1', other), undefined); assert.deepEqual((await view(WED, other)).campaigns, []); assert.deepEqual(await put({ blocks: text('שלהם') }, WED, me, other), { rev: 1, created: true }); assert.equal((await read())!.blocks[1].text, 'יש סדנה.')
    await act({ do: 'discard', id: 'd1' }, WED, me, other); assert.equal((await view()).campaigns.length, 1); await assert.rejects(act({ do: 'handDraft', id: 'd1', audience: 'all', note: '' }, WED, me, other))
  })
})

describe('drafts over the web', () => {
  it('a viewer reads and cannot write; staff write and cannot send; a new draft tells everyone, a save tells only what changed', async () => {
    const web = serve({ ...k.deps }, { mailgunKey: '', brevoHook: '', publicUrl: 'http://localhost', app: '/nowhere' }); await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${(web.server.address() as any).port}/api`
    try {
      await join(k, 'staff@post.example', 'staff'); await join(k, 'viewer@post.example', 'viewer'); const staff = await signedIn(k, 'staff@post.example'), viewer = await signedIn(k, 'viewer@post.example')
      const post = (cookie: string, path: string, body: object) => fetch(url + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }), draft = { id: 'd1', rev: 0, title: 'סדנה', blocks: MAIL }
      const line = await fetch(url + '/events', { headers: { cookie: viewer } }), reader = line.body!.getReader(); let heard = ''; void (async () => { for (;;) { const r = await reader.read().catch(() => ({ done: true, value: undefined })); if (r.done) return; heard += new TextDecoder().decode(r.value) } })()
      assert.equal((await post(viewer, '/drafts', draft)).status, 403); assert.deepEqual(await (await post(staff, '/drafts', draft)).json(), { rev: 1 }); assert.deepEqual(await (await post(staff, '/drafts', { ...draft, rev: 1 })).json(), { rev: 2 })
      const clash = await post(staff, '/drafts', { ...draft, rev: 1 }); assert.equal(clash.status, 409); assert.equal((await clash.json() as any).code, 'changed'); assert.equal((await fetch(url + '/drafts/d1')).status, 401); assert.equal((await fetch(url + '/drafts/none', { headers: { cookie: viewer } })).status, 404)
      assert.equal((await (await fetch(url + '/drafts/d1', { headers: { cookie: viewer } })).json() as any).rev, 2); assert.equal((await post(staff, '/act', { do: 'send', id: 'd1', title: '', audience: 'all', content: MAIL })).status, 403); assert.equal((await post(viewer, '/act', { do: 'discard', id: 'd1' })).status, 403); assert.equal((await post(staff, '/act', { do: 'handDraft', id: 'd1', audience: 'all', note: '' })).status, 200)
      await new Promise((ok) => setTimeout(ok, 50)); assert.equal(heard.split('event: draft').length - 1, 1); assert.match(heard, /"id":"d1","rev":2/); assert.equal(heard.split('event: change').length - 1, 2)
      const s = await (await fetch(url + '/state', { headers: { cookie: viewer } })).json() as any; assert.equal(s.campaigns[0].hand.by, await userOf(k, 'staff@post.example'))
    } finally { await web.close() }
  })
})
