/** What is kept: the activity log, who changed what, the trash, the export and the corrections. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as path } from 'node:path'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import type { Entry } from '../../app/src/data/activity.ts'
import { cell } from '../src/export.ts'
import { serve } from '../src/http.ts'
import { receive, tidy } from '../src/inbound.ts'
import { Busy, flush } from '../src/mail.ts'
import { createStudio } from '../src/people.ts'
import { safeName, zip } from '../src/zip.ts'
import { DOMAIN, join, letter, setup, signedIn, userOf } from './kit.ts'

const OWNER = 'owner@studio.example', DAY = 864e5
let k: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof serve>, url = '', clock: Date, admin = ''
beforeEach(async () => {
  k = await setup(); clock = new Date()
  web = serve({ ...k.deps, now: () => clock }, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: '.', founder: OWNER })
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}/api`; admin = await signedIn(k)
})
afterEach(() => web.close()); after(() => k.db.close())
const post = (p: string, data: unknown, cookie = admin) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(data) }), get = (p: string, cookie = admin) => fetch(url + p, { headers: { cookie } })
const json = async (r: Response) => (await r.json()) as any
const act = async (a: Action, cookie = admin) => { const r = await post('/act', a, cookie); return r.status === 200 ? undefined : (await json(r)).error as string }
const state = async () => json(await get('/state')), log = async (ask = '', cookie = admin): Promise<Entry[]> => (await json(await get('/activity' + ask, cookie))).items
const add = (id: string, more: object = {}) => act({ do: 'add', id, email: id + '@post.example', name: id, groups: [], ...more } as Action)
/** Time passes for the session too, so it stays signed in. */
const later = async (days: number) => { clock = new Date(clock.getTime() + days * DAY); admin = await signedIn(k, OWNER, k.tenant, clock) }
const put = (id: string, name: string, bytes = '%PDF') => fetch(`${url}/files?id=${id}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: admin }, body: bytes })

describe('the bell', () => {
  const bell = async (cookie = admin) => json(await get('/notices', cookie)), mark = async (c: object, cookie = admin) => (await post('/notices', c, cookie)).status
  it('tells what others did, not what I did, and remembers what was looked at', async () => {
    await join(k, 'v@studio.example', 'viewer'); const v = await signedIn(k, 'v@studio.example'); await add('s1'); await receive(k.deps, 'egoz@' + DOMAIN, await letter({ name: 'מרים' }))
    let b = await bell(); assert.deepEqual(b.items.map((e: Entry) => e.do), ['joined']); assert.ok(b.items[0].at > b.seen); assert.equal(b.items[0].facts.sender, 'miriam@post.example')
    assert.equal(await mark({ do: 'seen', at: b.items[0].at }), 200); b = await bell(); assert.ok(b.items[0].at <= b.seen); assert.ok((await bell(v)).items[0].at > (await bell(v)).seen, 'each person has their own mark')
    await mark({ do: 'seen', at: '2020-01-01T00:00:00Z' }); assert.equal((await bell()).seen, b.seen); clock = new Date(clock.getTime() + 6e4); await mark({ do: 'seen', at: '2999-01-01T00:00:00Z' }); assert.ok(Date.parse((await bell()).seen) <= clock.getTime() + 6e4)
  })
  it('a busy day is one line, and hides nothing', async () => {
    await k.db.system((q) => q("insert into audit (tenant_id, actor, action) select $1, 'mail', case when i = 1 then 'domain.lost' else 'joined' end from generate_series(1, 501) i", [k.tenant])); assert.deepEqual((await bell()).items.map((e: any) => [e.do, e.n]).sort(), [['domain.lost', undefined], ['joined', 500]])
  })
  it('each role hears only what it may know, and only what it wants', async () => {
    for (const r of ['manager', 'viewer'] as const) await join(k, r + '@studio.example', r); const m = await signedIn(k, 'manager@studio.example'), v = await signedIn(k, 'viewer@studio.example')
    await add('s1'); await act({ do: 'remove', ids: ['s1'] }); await k.db.system((q) => q("insert into audit (tenant_id, actor, action) values ($1, 'x', 'member.role')", [k.tenant])); await receive(k.deps, 'egoz@' + DOMAIN, await letter({}))
    const kinds = async (c: string) => (await bell(c)).items.map((e: Entry) => e.do); assert.deepEqual([await kinds(admin), await kinds(m), await kinds(v)], [['joined', 'member.role'], ['joined', 'remove'], ['joined']])
    assert.equal(await mark({ do: 'off', off: ['joined'] }, m), 200); assert.deepEqual([await kinds(m), await kinds(v)], [['remove'], ['joined']]); assert.equal(await mark({ do: 'off', off: ['constructor'] }), 400); assert.equal(await mark({ do: 'x' }), 400); assert.equal((await fetch(url + '/notices')).status, 401)
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'other', owner: 'o@other.example' })); assert.deepEqual((await bell(await signedIn(k, 'o@other.example', other))).items, [])
  })
})
describe('the activity log', () => {
  it('tells who did what, with today’s names and what it was before', async () => {
    await add('s1'); await act({ do: 'rename', id: 's1', name: 'דבורה' }); await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await act({ do: 'group', ids: ['s1'], group: 'g1', on: false }); await act({ do: 'renameGroup', id: 'g1', name: 'קורסים' })
    const [e, off, , ren, first] = await log(), me = await userOf(k)
    assert.deepEqual([e.do, e.on, e.to, e.facts.was, e.facts.now, e.by], ['renameGroup', 'קורסים', 'groups/g1', 'סדנאות', 'קורסים', me])
    assert.deepEqual([off.do, off.on, off.to, off.facts.group], ['group.off', 'דבורה', 'subscribers/s1', 'קורסים']); assert.deepEqual([ren.facts.was, ren.facts.now], ['s1', 'דבורה']); assert.equal(first.do, 'add')
    assert.equal((await json(await get('/activity'))).names[me], OWNER)
  })
  it('a manager never sees sign-ins and changes to the team; staff see nothing', async () => {
    const m = await userOf(k); await join(k, 'm@studio.example', 'manager'); await join(k, 's@studio.example', 'staff'); const boss = await signedIn(k, 'm@studio.example'), staff = await signedIn(k, 's@studio.example')
    await add('s1'); await k.db.system((q) => q("insert into audit (tenant_id, actor, action, detail) values ($1, $2, 'second.wrong', '{}'), ($1, $2, 'something.new', '{\"secret\": \"x\"}')", [k.tenant, m]))
    assert.deepEqual((await log('', boss)).map((e) => e.do), ['add']); assert.deepEqual((await log()).map((e) => e.do), ['something.new', 'second.wrong', 'add'])
    assert.doesNotMatch(JSON.stringify(await log()), /secret/); assert.deepEqual((await log('?kind=other')).map((e) => e.do), ['something.new'])
    assert.equal((await get('/activity?kind=team', boss)).status, 403); assert.equal((await get('/activity', staff)).status, 403); assert.deepEqual((await log('?kind=team')).map((e) => e.do), ['second.wrong'])
  })
  it('comes in pages, can be read for one person, and only for one business', async () => {
    await k.db.system(async (q) => { await q("insert into audit (tenant_id, actor, action, detail) select $1, case when n % 2 = 0 then 'mail' else 'system' end, 'joined', '{\"sender\": \"a@post.example\"}' from generate_series(1, 130) n", [k.tenant]); const other = await createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }); await q("insert into audit (tenant_id, actor, action) values ($1, 'mail', 'joined')", [other]) })
    const seen: string[] = []; let more = true, before = ''
    while (more) { const r = await json(await get('/activity?before=' + before)); seen.push(...r.items.map((e: Entry) => e.id)); more = r.more; before = seen.at(-1)! }
    assert.equal(seen.length, 130); assert.equal(new Set(seen).size, 130); assert.equal((await log('?by=mail')).length, 60); assert.ok((await log('?by=mail')).every((e) => e.by === 'mail')); assert.equal((await log("?by=x' or 1=1")).length, 0)
  })
})

describe('who added and who changed', () => {
  it('is written for every kind of record, and a mail from outside changes nothing', async () => {
    const me = await userOf(k); await join(k, 'm@studio.example', 'manager'); const boss = await signedIn(k, 'm@studio.example'), id = await userOf(k, 'm@studio.example')
    await add('s1'); await act({ do: 'rename', id: 's1', name: 'דבורה' }, boss); await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await act({ do: 'join', group: 'g1', set: { subject: 'ברוכים הבאים' } }, boss); await put('file-1', 'a.pdf')
    await receive(k.deps, 'egoz@' + DOMAIN, await letter())
    const s = await state(), one = s.subscribers.find((x: any) => x.id === 's1'), mailed = s.subscribers.find((x: any) => x.source === 'mail')
    assert.deepEqual([one.by, one.edited.by, s.groups[0].by, s.groups[0].edited.by, s.files[0].by, s.files[0].edited], [me, id, me, id, me, undefined]); assert.deepEqual([mailed.by, mailed.edited], [undefined, undefined]); assert.equal(s.names[id], 'm@studio.example')
  })
  it('staff learn only the names that stand on what they see, and no address', async () => {
    await join(k, 'v@studio.example', 'viewer'); await add('s1'); const v = await signedIn(k, 'v@studio.example'), names = async () => (await json(await get('/state', v))).names; assert.deepEqual(await names(), {}); await k.db.system((q) => q("update users set name = 'תמר' where email = $1", [OWNER])); assert.deepEqual(Object.values(await names()), ['תמר'])
  })
  it('names somebody who left, but never somebody from another business', async () => {
    await join(k, 'm@studio.example', 'manager'); const id = await userOf(k, 'm@studio.example'); await add('s1'); await act({ do: 'rename', id: 's1', name: 'א' }, await signedIn(k, 'm@studio.example')); await k.db.system(async (q) => { await q('delete from members where user_id = $1', [id]); await createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }) })
    const { names } = await state(); assert.equal(names[id], 'm@studio.example'); assert.ok(!Object.values(names).includes('o@acher.example'))
  })
})

describe('the trash', () => {
  it('a group comes back with its people and its address, under a free name', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await add('s1', { groups: ['g1'] }); await act({ do: 'deleteGroup', id: 'g1' }); await later(29)
    const [t] = (await state()).trash; assert.deepEqual([t.kind, t.title, t.size, t.by], ['group', 'סדנאות', 1, await userOf(k)])
    await act({ do: 'createGroup', id: 'g2', name: 'סדנאות', slug: 'sadna2' }); assert.equal(await act({ do: 'restoreGroup', id: 'g1' }), undefined)
    const s = await state(); assert.deepEqual(s.groups.map((g: any) => g.name).sort(), ['סדנאות', 'סדנאות 2']); assert.deepEqual(s.subscribers[0].groups, ['g1']); assert.equal(s.trash.length, 0)
  })
  it('after thirty days, or after deleting for good, nothing comes back', async () => {
    for (const g of ['g1', 'g2']) { await act({ do: 'createGroup', id: g, name: g, slug: g }); await act({ do: 'deleteGroup', id: g }) }
    await put('file-1', 'a.pdf'); await act({ do: 'deleteFile', id: 'file-1' }); await act({ do: 'purgeGroup', id: 'g2' }); assert.match((await act({ do: 'restoreGroup', id: 'g2' }))!, /אי אפשר/)
    await later(31); assert.equal((await state()).trash.length, 0); assert.match((await act({ do: 'restoreGroup', id: 'g1' }))!, /אי אפשר/); assert.match((await act({ do: 'restoreFile', id: 'file-1' }))!, /אי אפשר/)
    await tidy(k.db, clock); assert.equal((await k.db.system((q) => q('select 1 from files where bytes is not null'))).length, 0); assert.equal((await k.db.system((q) => q('select 1 from groups where purged_at is null'))).length, 0)
  })
  it('deleting for good never touches what is not in the trash', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'א', slug: 'g1' }); await add('s1', { groups: ['g1'] }); await put('file-1', 'a.pdf'); await act({ do: 'purgeGroup', id: 'g1' }); await act({ do: 'purgeFile', id: 'file-1' })
    const s = await state(); assert.equal(s.groups.length, 1); assert.deepEqual(s.subscribers[0].groups, ['g1']); assert.ok((await k.db.system((q) => q('select bytes from files')))[0].bytes)
  })
  it('a mail that was turned down can be brought back, and then approved', async () => {
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ sign: false })); const h = (await state()).held[0]; await act({ do: 'dismiss', id: h.id })
    const s = await state(); assert.equal(s.held.length, 0); assert.deepEqual([s.trash[0].kind, s.trash[0].id], ['held', h.id]); assert.equal(await act({ do: 'recall', id: h.id }), undefined); assert.equal((await state()).held.length, 1)
    await act({ do: 'admit', id: h.id }); assert.match((await act({ do: 'recall', id: h.id }))!, /אי אפשר/); assert.equal((await log()).at(0)!.facts.sender, 'miriam@post.example')
  })
  it('whoever asked to leave is never brought back, even after the studio removed them first', async () => {
    await receive(k.deps, 'egoz@' + DOMAIN, await letter()); const { id } = (await state()).subscribers[0]; await act({ do: 'remove', ids: [id] }); assert.equal((await state()).subscribers[0].ended.mine, true)
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ text: 'הסרה' })); await act({ do: 'restore', ids: [id] }); const s = (await state()).subscribers[0]; assert.deepEqual([s.status, s.ended.mine], ['removed', undefined])
  })
  it('a request that came back from the trash does not outweigh a later wish to leave', async () => {
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ sign: false })); const h = (await state()).held[0]; await act({ do: 'dismiss', id: h.id }); clock = new Date(Date.now() + 1000)
    await k.db.system((q) => q("insert into subscribers (tenant_id, id, email, status, source, joined_at, ended_at, ended_by) values ($1, 'x', 'miriam@post.example', 'removed', 'mail', now(), now() + interval '1 second', 'person')", [k.tenant])); await act({ do: 'recall', id: h.id })
    assert.match((await act({ do: 'admit', id: h.id }))!, /מייל חדש/); await k.db.system((q) => q("update subscribers set status = 'blocked', ended_by = 'provider', ended_at = now() - interval '9 days'")); assert.match((await act({ do: 'admit', id: h.id }))!, /מייל חדש/); assert.equal((await state()).subscribers[0].status, 'blocked')
  })
  it('each role restores only what it may delete', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'א', slug: 'g1' }); await act({ do: 'deleteGroup', id: 'g1' }); await join(k, 'v@studio.example', 'viewer'); const v = await signedIn(k, 'v@studio.example')
    for (const a of ['restoreGroup', 'purgeGroup', 'restoreFile', 'purgeFile', 'recall', 'purgeHeld'] as const) assert.equal((await post('/act', { do: a, id: 'g1' }, v)).status, 403, a)
  })
})

describe('fields and views', () => {
  it('are kept, checked, logged and shared by the whole team', async () => {
    await join(k, 'v@studio.example', 'viewer'); const v = await signedIn(k, 'v@studio.example'); await add('s1')
    assert.equal(await act({ do: 'addField', id: 'fcity', name: 'עיר', type: 'choice', options: ['אלעד', 'אלעד', ' '] }), undefined); assert.equal(await act({ do: 'addField', id: 'fage', name: 'גיל', type: 'number' }), undefined)
    for (const a of [{ do: 'addField', id: 'x', name: 'עיר', type: 'text' }, { do: 'addField', id: 'constructor', name: 'א', type: 'text' }, { do: 'addField', id: 'email', name: 'א', type: 'text' }, { do: 'addField', id: 'x', name: 'א', type: 'constructor' }, { do: 'setField', id: 's1', field: 'fcity', value: 'צפת' }, { do: 'setField', id: 's1', field: 'fage', value: 'abc' }, { do: 'setField', id: 'nobody', field: 'fage', value: '1' }] as Action[]) assert.ok(await act(a), JSON.stringify(a))
    assert.equal(await act({ do: 'setField', id: 's1', field: 'fage', value: '1,200' }), undefined); await act({ do: 'setField', id: 's1', field: 'fcity', value: 'אלעד' }); assert.match((await act({ do: 'setField', id: 's1', field: 'fage', value: '1' }, v))!, /הרשאה/)
    const spec = { view: 'active', rules: [{ key: 'fcity', op: 'is', value: 'אלעד' }, { key: 'x', op: 'evil', value: '' }] } as never; assert.equal(await act({ do: 'saveView', id: 'v1', name: 'שלי', spec }), undefined); assert.match((await act({ do: 'saveView', id: 'v2', name: 'שלי', spec }))!, /כבר יש/)
    const s = await json(await get('/state', v)); assert.deepEqual([s.fields.map((f: any) => [f.id, f.options]), s.views[0].spec.rules.length, s.subscribers[0].extra], [[['fcity', ['אלעד']], ['fage', undefined]], 1, { fage: '1200', fcity: 'אלעד' }])
    const e = (await log()).find((x) => x.do === 'setField')!; assert.deepEqual([e.on, e.facts.title, e.facts.was, e.facts.now], ['s1', 'עיר', '', 'אלעד'])
    await act({ do: 'setField', id: 's1', field: 'fage', value: '' }); assert.deepEqual((await state()).subscribers[0].extra, { fcity: 'אלעד' })
  })
  it('a deleted field waits thirty days with its values, and then nothing of it stays', async () => {
    await add('s1'); await act({ do: 'addField', id: 'f1', name: 'הערה', type: 'text' }); await act({ do: 'setField', id: 's1', field: 'f1', value: 'חשוב' }); await act({ do: 'deleteField', id: 'f1' }); assert.deepEqual((await state()).fields, []); assert.equal((await state()).trash[0].kind, 'field')
    await act({ do: 'addField', id: 'f2', name: 'הערה', type: 'text' }); assert.equal(await act({ do: 'restoreField', id: 'f1' }), undefined); assert.deepEqual((await state()).fields.map((f: any) => f.name).sort(), ['הערה', 'הערה 2'])
    await act({ do: 'deleteField', id: 'f1' }); await tidy(k.db, new Date(clock.getTime() + 31 * 864e5)); assert.deepEqual((await k.db.system((q) => q('select extra from subscribers')))[0].extra, {}); assert.equal((await k.db.system((q) => q('select 1 from fields'))).length, 1)
  })
  it('an import fills them, and only managers may take the list away', async () => {
    await act({ do: 'addField', id: 'fcity', name: 'עיר', type: 'choice', options: ['אלעד'] }); await act({ do: 'addField', id: 'fage', name: 'גיל', type: 'number' })
    assert.equal(await act({ do: 'import', people: [{ id: 'i1', email: 'i1@post.example', name: '', extra: { fcity: 'צפת', fage: 'לא ידוע', evil: 'x' } }, { id: 'i2', email: 'i2@post.example', name: '' }], group: '', source: 'קובץ', at: '' }), undefined)
    const s = await state(); assert.deepEqual([s.subscribers.find((x: any) => x.id === 'i1').extra, s.subscribers.find((x: any) => x.id === 'i2').extra, s.fields[0].options], [{ fcity: 'צפת' }, undefined, ['אלעד', 'צפת']])
    await join(k, 'st@studio.example', 'staff'); assert.match((await act({ do: 'exportList', count: 2, name: 'הכול' }, await signedIn(k, 'st@studio.example')))!, /הרשאה/); await act({ do: 'exportList', count: 2, name: 'הכול' }); assert.equal((await log())[0].facts.count, 2)
  })
})
describe('erasing a person', () => {
  const rows = (sql: string, args: unknown[] = []) => k.db.system((q) => q(sql, args))
  it('leaves nothing of them anywhere in the business, and keeps the count of the mail', async () => {
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ name: 'מרים לוי', text: 'סודי מאוד' })); await add('s1')
    const s = (await state()).subscribers.find((x: any) => x.email === 'miriam@post.example'); await act({ do: 'rename', id: s.id, name: 'מרים כהן' }); await act({ do: 'addField', id: 'fnote', name: 'הערה', type: 'text' }); await act({ do: 'setField', id: s.id, field: 'fnote', value: 'סודי מאוד' }); await act({ do: 'address', id: s.id, email: 'new@post.example' }); await act({ do: 'group', ids: [s.id, 's1'], group: 'g1', on: true })
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ from: 'new@post.example', text: 'שאלה פרטית', sign: false })); await k.db.system((q) => q("insert into campaigns (tenant_id, id, title, status, audience, subject, content, at, updated_at) values ($1, 'c1', 'x', 'sent', 'all', 'x', '[]', now(), now())", [k.tenant])); await k.db.system((q) => q("insert into deliveries (tenant_id, campaign_id, subscriber_id, email, status, next_at) values ($1, 'c1', $2, 'new@post.example', 'delivered', now()), ($1, 'c1', 's1', 's1@post.example', 'delivered', now())", [k.tenant, s.id]))
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'other', owner: 'o@other.example' })); await k.db.system((q) => q("insert into subscribers (tenant_id, id, email, status, source, joined_at) values ($1, 'z', 'miriam@post.example', 'active', 'manual', now())", [other]))
    assert.equal(await act({ do: 'erase', id: s.id }), undefined)
    for (const { t } of await rows("select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id' and table_name <> 'tickets'")) for (const r of await rows(`select * from ${t} where tenant_id = $1`, [k.tenant])) for (const word of ['miriam@', 'new@post', 'מרים', 'סודי', 'שאלה פרטית', ...(t === 'inbound' ? [] : [s.id])]) assert.ok(!JSON.stringify(r).includes(word), `${t} still has ${word}: ${JSON.stringify(r).slice(0, 300)}`)
    assert.equal((await rows("select 1 from deliveries where campaign_id = 'c1' and status = 'delivered'")).length, 2); assert.equal((await rows('select 1 from subscribers where tenant_id = $1', [other])).length, 1, 'another business is not touched'); assert.ok((await state()).subscribers.some((x: any) => x.id === 's1'))
    assert.ok((await log()).some((e) => e.do === 'erase')); assert.ok((await log()).some((e) => e.do === 'joined' && e.facts.erased))
  })
  it('an old file or a slip does not bring them back; their own mail does', async () => {
    await add('s1'); await act({ do: 'erase', id: 's1' }); assert.match((await add('s2', { email: 'S1@post.example' }))!, /נמחקו לבקשת/); await add('s3'); assert.match((await act({ do: 'address', id: 's3', email: 's1@post.example' }))!, /נמחקו לבקשת/)
    const did = await json(await post('/act', { do: 'import', people: [{ id: 'i1', email: 's1@post.example', name: '' }, { id: 'i2', email: 'i2@post.example', name: '' }], group: '', source: 'קובץ ישן', at: '' }, admin)); assert.equal(did.barred, 1); assert.deepEqual((await state()).subscribers.map((x: any) => x.email).sort(), ['i2@post.example', 's3@post.example'])
    const e = (await log()).find((x) => x.do === 'import')!; assert.deepEqual([e.facts.count, e.facts.barred], [1, 1])
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ from: 's1@post.example' })); assert.ok((await state()).subscribers.some((x: any) => x.email === 's1@post.example' && x.status === 'active'))
  })
  it('an unproven mail cannot undo it, and an address that passed to someone else is left alone', async () => {
    await add('a', { email: 'shared@post.example' }); await act({ do: 'address', id: 'a', email: 'a@post.example' }); await add('b', { email: 'shared@post.example' }); await act({ do: 'saveView', id: 'v', name: 'x', spec: { rules: [{ key: 'email', op: 'is', value: 'a@post.example' }, { key: 'name', op: 'full', value: '' }] } as never })
    await act({ do: 'erase', id: 'a' }); const s = await state(); assert.deepEqual([s.subscribers.map((x: any) => x.id), s.views[0].spec.rules.length], [['b'], 1]); assert.equal((await k.db.system((q) => q('select 1 from forgotten'))).length, 1); assert.ok((await log()).some((e) => e.do === 'add' && e.on))
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ from: 'a@post.example', sign: false })); const [h] = (await state()).held; assert.equal(h.email, 'a@post.example'); assert.match((await act({ do: 'admit', id: h.id }))!, /נמחקו לבקשת/)
    const r = await k.db.system((q) => q('select count(*)::int as n from forgotten')); assert.equal(r[0].n, 1)
  })
  it('a mail that is on its way when they are erased does not return to the queue empty', async () => {
    await receive(k.deps, 'egoz@' + DOMAIN, await letter({ from: 'w@post.example' })); const [s] = (await state()).subscribers
    await flush(k.db, async () => { await act({ do: 'erase', id: s.id }); throw new Busy('later') }, new Date()); assert.deepEqual((await k.db.system((q) => q("select status from outbox where mail = '{}'"))).map((r) => r.status), ['cancelled'])
  })
  it('is for full managers only, and the mark says nothing by itself', async () => {
    await join(k, 'm@studio.example', 'manager'); await add('s1'); assert.match((await act({ do: 'erase', id: 's1' }, await signedIn(k, 'm@studio.example')))!, /הרשאה/); await act({ do: 'erase', id: 's1' }); assert.match((await act({ do: 'erase', id: 's1' }))!, /לא נמצא/)
    const [f] = await rows('select print from forgotten'); assert.match(f.print, /^[\w-]{43}$/)
  })
})
describe('the export', () => {
  const ask = async (cookie = admin) => { const r = await post('/export', {}, cookie); return { status: r.status, ...(await json(r)) } as { status: number; ticket: string; code?: string; error?: string } }
  const unpack = (b: Buffer) => { const dir = mkdtempSync(path(tmpdir(), 'laiby-')); try { writeFileSync(path(dir, 'x.zip'), b); return JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({n:z.read(n).decode("utf-8","replace") for n in z.namelist()}))', path(dir, 'x.zip')], { maxBuffer: 1e8 }).toString()) as Record<string, string> } finally { rmSync(dir, { recursive: true }) } }
  it('holds everything of this business and nothing of another', async () => {
    await act({ do: 'createGroup', id: 'g1', name: 'סדנאות', slug: 'sadna' }); await add('s1', { name: '=HYPERLINK("http://x")', groups: ['g1'] }); await put('file-1', 'מחירון.pdf', '%PDF original'); await act({ do: 'import', people: Array.from({ length: 1500 }, (_, i) => ({ id: 'n' + i, email: `n${i}@post.example`, name: '' })), group: '', source: 'לקוחות', at: '' })
    await k.db.system(async (q) => { const other = await createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }); await q("insert into subscribers (tenant_id, id, email, status, source, joined_at) values ($1, 'z', 'foreign@post.example', 'active', 'mail', now())", [other]) })
    const pic = Buffer.from('ffd8ffc00011080010001003' + '00'.repeat(20), 'hex'), up = async () => (await json(await fetch(url + '/faces?person=n7', { method: 'POST', headers: { 'content-type': 'image/jpeg', cookie: admin }, body: pic }))).face; await up(); assert.equal(await act({ do: 'face', id: 'n7', face: await up() }), undefined)
    const { ticket } = await ask(), r = await get('/export?ticket=' + ticket); assert.equal(r.headers.get('content-type'), 'application/zip')
    const all = unpack(Buffer.from(await r.arrayBuffer())), people = all['טבלאות/מנויים.csv']
    assert.ok(people.startsWith('\ufeff')); assert.equal(people.trim().split('\r\n').length, 1502); assert.match(people, /"'=HYPERLINK\(""http:\/\/x""\)",s1@post\.example,פעיל,ידני,סדנאות/)
    assert.equal(all['קבצים/מחירון.pdf'], '%PDF original'); assert.match(all['קראו אותי.txt'], /מנויים: 1,501/); assert.match(all['טבלאות/יומן פעילות.csv'], /ייבוא רשימה/); assert.match(all['טבלאות/צוות.csv'], /owner@studio\.example,ניהול מלא/)
    assert.deepEqual(Object.keys(all).filter((n) => n.startsWith('תמונות מנויים/')), ['תמונות מנויים/n7@post.example.jpg']); assert.match(people, /n7@post\.example,.*,n7@post\.example\.jpg,/)
    assert.doesNotMatch(JSON.stringify(all), /foreign@|acher/)
  })
  it('is for full managers, after a recent second step, a few times an hour, and the other managers hear of it', async () => {
    await join(k, 'm@studio.example', 'manager'); assert.equal((await ask(await signedIn(k, 'm@studio.example'))).status, 403)
    await join(k, 'two@studio.example', 'admin'); clock = new Date(clock.getTime() + 31 * 6e4); assert.equal((await ask()).code, 'again'); clock = new Date()
    for (let i = 0; i < 5; i++) assert.equal((await ask()).status, 200)
    assert.equal((await ask()).status, 429); await flush(k.db, k.provider); assert.ok(k.sent.length && k.sent.every((m) => m.to === 'two@studio.example' && /יוצאו/.test(m.subject))); assert.equal((await log())[0].do, 'export')
  })
  it('the permit works once, soon, and only where it was asked for', async () => {
    const elsewhere = await signedIn(k), a = await ask(); assert.equal((await get('/export?ticket=' + a.ticket, elsewhere)).status, 403); assert.equal((await get('/export?ticket=' + a.ticket)).status, 403, 'a wrong try spends it')
    const b = await ask(), r = await get('/export?ticket=' + b.ticket); assert.equal(r.status, 200); await r.arrayBuffer(); assert.equal((await get('/export?ticket=' + b.ticket)).status, 403); assert.equal((await get('/export')).status, 403)
  })
  it('one at a time, and it stops when the person is taken off the team', async () => {
    await join(k, 'two@studio.example', 'admin'); const two = await signedIn(k, 'two@studio.example'), id = await userOf(k, 'two@studio.example')
    for (let i = 0; i < 8; i++) assert.equal((await fetch(`${url}/files?id=big-${i}&name=b${i}.zip`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: admin }, body: randomBytes(3_900_000) })).status, 200)
    const a = await ask(two), r = await get('/export?ticket=' + a.ticket, two); assert.equal(r.status, 200); assert.equal((await ask()).status, 409) // nobody reads yet, so it waits half way
    assert.equal((await post('/team', { do: 'remove', user: id })).status, 200); await assert.rejects(r.arrayBuffer()); assert.equal((await ask()).status, 200)
  })
  it('cells and file names cannot do harm', async () => {
    assert.deepEqual(['=1+1', '+972', '-x', '@a', '\t=1', 'א,ב', 'שלום', 5, null].map(cell), ["'=1+1", "'+972", "'-x", "'@a", "'\t=1", '"א,ב"', 'שלום', '5', '']); assert.equal(safeName('../../etc/passwd'), 'etc passwd'); assert.equal(safeName('...'), 'ללא שם')
    const out: Buffer[] = [], z = zip(async (b) => { out.push(b) }, new Date()); await z.add('a/א.txt', ['one']); await z.add('a/א.txt', ['two', Buffer.alloc(3e5, 'x')]); await z.end(); const all = unpack(Buffer.concat(out)); assert.deepEqual(Object.keys(all), ['a/א.txt', 'a/א 2.txt']); assert.equal(all['a/א 2.txt'].length, 300_003)
    const cut = zip(async () => { throw new Error('gone') }, new Date()); await assert.rejects(cut.add('a', [Buffer.alloc(1e6)]), /gone/)
  })
})

describe('corrections', () => {
  const note = { do: 'add', id: 'c1', page: 'groups/g1', place: { path: 'main > .bar', label: 'שמירה', evil: 'x' }, note: ' הכפתור קרוב מדי ' }
  it('belong to the founder alone', async () => {
    assert.equal((await post('/corrections', note)).status, 200); await post('/corrections', note); const [c, ...rest] = await json(await get('/corrections')); assert.equal(rest.length, 0); assert.deepEqual([c.note, c.place], ['הכפתור קרוב מדי', { path: 'main > .bar', label: 'שמירה' }]); assert.equal((await state()).me.founder, true)
    await join(k, 'two@studio.example', 'admin'); const two = await signedIn(k, 'two@studio.example'); assert.equal((await get('/corrections', two)).status, 404); assert.equal((await post('/corrections', { do: 'delete', id: 'c1' }, two)).status, 404); assert.equal((await json(await get('/state', two))).me.founder, undefined)
    await assert.rejects(k.db.tenant(k.tenant, (q) => q('select * from corrections')), /permission denied/)
  })
  it('are closed, opened and deleted; an empty one is refused', async () => {
    await post('/corrections', note); await post('/corrections', { do: 'done', id: 'c1', on: true }); assert.ok((await json(await get('/corrections')))[0].done); await post('/corrections', { do: 'done', id: 'c1', on: false }); assert.equal((await json(await get('/corrections')))[0].done, undefined)
    await post('/corrections', { do: 'delete', id: 'c1' }); assert.deepEqual(await json(await get('/corrections')), []); for (const bad of [{ ...note, note: ' ' }, { ...note, id: '../x' }, { do: 'x', id: 'c1' }]) assert.equal((await post('/corrections', bad)).status, 400)
  })
})
