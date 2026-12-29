/** Pictures of people: who may set and see them, what the server accepts, and that they leave no trace when they should not. */
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import type { Entry } from '../../app/src/data/activity.ts'
import { FACE_MAX, sizeOf } from '../src/faces.ts'
import { serve } from '../src/http.ts'
import { tidy } from '../src/inbound.ts'
import { createStudio } from '../src/people.ts'
import { join, setup, signedIn } from './kit.ts'

const png = (w = 256, h = 256, more = 0) => { const b = Buffer.alloc(33 + more, w); Buffer.from('89504e470d0a1a0a', 'hex').copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b }
const jpeg = (w = 256, h = 200, mark = 0xc0) => { const b = Buffer.from('ffd8ffe000044a46ffff0011080000000003', 'hex'); b[9] = mark; b.writeUInt16BE(h, 13); b.writeUInt16BE(w, 15); return Buffer.concat([b, Buffer.alloc(40)]) }
let k: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof serve>, url = '', clock: Date, admin = ''
beforeEach(async () => {
  k = await setup(); clock = new Date(); web = serve({ ...k.deps, now: () => clock }, { mailgunKey: 'mg', brevoHook: '', publicUrl: 'http://localhost', app: '.' })
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as { port: number }).port}`; admin = await signedIn(k)
  for (const id of ['s1', 's2']) assert.equal(await act({ do: 'add', id, email: id + '@post.example', name: id, groups: [] }), undefined)
})
afterEach(() => web.close()); after(() => k.db.close())
const json = async (r: Response) => (await r.json()) as any
const act = async (a: Action, cookie = admin) => { const r = await fetch(url + '/api/act', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(a) }); return r.status === 200 ? undefined : (await json(r)).error as string }
const put = (person: string, bytes: Buffer, cookie = admin, type = 'image/jpeg', origin?: string) => fetch(`${url}/api/faces?person=${encodeURIComponent(person)}`, { method: 'POST', headers: { 'content-type': type, cookie, ...(origin ? { origin } : {}) }, body: new Uint8Array(bytes) })
const see = (face: string, cookie = admin) => fetch(`${url}/api/faces/${face}`, { headers: { cookie } })
const give = async (person = 's1', bytes = jpeg()) => { const { face } = await json(await put(person, bytes)); assert.equal(await act({ do: 'face', id: person, face }), undefined); return face as string }
const faceOf = async (id = 's1', cookie = admin) => (await json(await fetch(url + '/api/state', { headers: { cookie } }))).subscribers.find((s: any) => s.id === id)?.face
const count = async () => (await k.db.system((q) => q('select count(*)::int as n from faces')))[0].n
const log = async (): Promise<Entry[]> => (await json(await fetch(url + '/api/activity', { headers: { cookie: admin } }))).items

describe('a picture of a person', () => {
  it('is added, replaced, taken off, and every step can be undone', async () => {
    const one = await give(); assert.equal(await faceOf(), one); const r = await see(one); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.match(r.headers.get('cache-control')!, /private/); assert.deepEqual(Buffer.from(await r.arrayBuffer()), jpeg())
    const two = await give('s1', png()); assert.equal(await faceOf(), two); assert.equal((await see(two)).headers.get('content-type'), 'image/png')
    await act({ do: 'face', id: 's1', face: one }); assert.equal(await faceOf(), one)
    await act({ do: 'face', id: 's1', face: '' }); assert.equal(await faceOf(), undefined); await act({ do: 'face', id: 's1', face: one }); assert.equal(await faceOf(), one)
    const l = await log(); assert.deepEqual([l[0].do, l[0].on, l[1].facts.note], ['face', 's1', 'התמונה הוסרה']); assert.doesNotMatch(JSON.stringify(l), new RegExp(one))
  })
  it('one that nobody uses is deleted after a day, and the one in use stays', async () => {
    const old = await give(), kept = await give(); await put('s2', jpeg()); assert.equal(await count(), 3)
    await tidy(k.db, new Date(clock.getTime() + 23 * 36e5)); assert.equal(await count(), 3); await tidy(k.db, new Date(clock.getTime() + 25 * 36e5)); assert.equal(await count(), 1); admin = await signedIn(k) // the session ended with the day
    assert.equal((await see(old)).status, 404); assert.equal((await see(kept)).status, 200); assert.match((await act({ do: 'face', id: 's1', face: old }))!, /לא שמורה/); assert.equal(await faceOf(), kept)
  })
  it('the server looks at the bytes, not at what the sender says', async () => {
    for (const [bytes, status] of [[Buffer.from('<svg onload="alert(1)">'), 400], [Buffer.from('GIF89a......................'), 400], [Buffer.from('ffd8ff', 'hex'), 400], [png(0, 5), 400], [png(5000, 10), 413], [jpeg(10, 3000, 0xc2), 413], [png(10, 10, FACE_MAX), 413]] as const) assert.equal((await put('s1', bytes)).status, status)
    assert.equal((await put('s1', jpeg(), admin, 'image/svg+xml')).status, 403); assert.equal((await put('s1', jpeg(), admin, 'image/jpeg', 'https://evil.example')).status, 403); assert.equal((await put('nobody', jpeg())).status, 404); assert.equal((await put('\u0000', jpeg())).status, 404); assert.equal(await count(), 0)
    assert.deepEqual([sizeOf(jpeg(30, 40)), sizeOf(png(7, 8)), sizeOf(Buffer.from('ffd8ffe00000ffe00000ffe0', 'hex'))], [[30, 40], [7, 8], undefined])
  })
  it('belongs to one person: it cannot be put on another', async () => { const f = await give(); assert.match((await act({ do: 'face', id: 's2', face: f }))!, /לא שמורה/); assert.match((await act({ do: 'face', id: 's1', face: 'data:x' }))!, /מזהה/); assert.equal(await faceOf('s2'), undefined) })
  it('is seen only inside the business, and changed only by whoever may edit people', async () => {
    const f = await give(); assert.equal((await see(f, '')).status, 401); assert.equal((await fetch(`${url}/media/${f}`)).status, 404)
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' })), them = await signedIn(k, 'o@acher.example', other)
    assert.equal((await see(f, them)).status, 404); assert.equal((await put('s1', jpeg(), them)).status, 404); assert.ok(await act({ do: 'face', id: 's1', face: '' }, them)); assert.equal(await faceOf(), f)
    await join(k, 'v@studio.example', 'viewer'); const v = await signedIn(k, 'v@studio.example'); assert.equal((await see(f, v)).status, 200); assert.equal((await put('s1', jpeg(), v)).status, 403); assert.match((await act({ do: 'face', id: 's1', face: '' }, v))!, /הרשאה/)
    await join(k, 's@studio.example', 'staff'); assert.equal((await put('s1', jpeg(), await signedIn(k, 's@studio.example'))).status, 200)
  })
  it('the browser asks every time whether it still may show it', async () => {
    const f = await give(), tag = (await see(f)).headers.get('etag')!, ask = (cookie = admin) => fetch(`${url}/api/faces/${f}`, { headers: { cookie, 'if-none-match': tag } }); assert.equal((await ask()).status, 304); assert.equal((await ask('')).status, 401); await act({ do: 'erase', id: 's1' }); assert.equal((await ask()).status, 404)
  })
  it('a page that was opened for one business cannot change another', async () => {
    const id = (await k.db.system((q) => q("select id from users where email = 'owner@studio.example'")))[0].id, send = (space: string) => fetch(url + '/api/act', { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin, 'x-laiby-space': space }, body: JSON.stringify({ do: 'rename', id: 's1', name: 'חדש' }) })
    assert.equal((await send(`${id}.${k.tenant}`)).status, 200); const r = await send(`${id}.t-other`); assert.equal(r.status, 409); assert.equal((await json(r)).code, 'space')
  })
  it('erasing the person deletes every picture of them, also the replaced one, and leaves other people alone', async () => {
    const a = await give(), b = await give(), c = await give('s2'); await act({ do: 'erase', id: 's1' })
    assert.deepEqual([(await see(a)).status, (await see(b)).status, (await see(c)).status, await count()], [404, 404, 200, 1])
    const l = (await log()).filter((e) => e.do === 'face'); assert.deepEqual(l.map((e) => [e.on, !!e.facts.erased]), [['s2', false], [undefined, true], [undefined, true]])
    assert.equal((await k.db.system((q) => q("select 1 from audit where action = 'face' and detail->>'id' = 's1'"))).length, 0)
  })
})
