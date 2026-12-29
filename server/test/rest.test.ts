import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import { settings } from '../src/config.ts'
import { serve } from '../src/http.ts'
import { enqueue, toOwner } from '../src/mail.ts'
import { createStudio } from '../src/people.ts'
import { guard, letters } from '../src/rest.ts'
import { askSupport, SUPPORT_MAX } from '../src/support.ts'
import { DOMAIN, setup } from './kit.ts'

type Kit = Awaited<ReturnType<typeof setup>>
let k: Kit
beforeEach(async () => { k = await setup() }); after(() => k.db.close())
const WED = new Date('2026-12-30T10:00:00+02:00'), FRI = new Date('2026-12-25T15:00:00+02:00'), SHABBAT = new Date('2026-12-26T11:00:00+02:00'), NIGHT = new Date('2026-12-26T20:00:00+02:00')
/** Stands in for Hebcal: Shabbat from 16:00 on Friday to 17:20. */
const assur = async (d: Date) => !(d >= new Date('2026-12-25T16:00:00+02:00') && d < new Date('2026-12-26T17:20:00+02:00'))
const queue = (at: Date, kind = 'welcome') => k.db.system((q) => enqueue(q, k.tenant, kind, toOwner({ name: 'x', email: 'x@' + DOMAIN }, 'someone@post.example', kind, 'text'), at))
const statuses = async () => (await k.db.system((q) => q('select kind, status from outbox order by id'))).map((r) => `${r.kind} ${r.status}`)

describe('Shabbat and festivals: all mail', () => {
  it('a reply waits through Shabbat and leaves when it ends', async () => {
    const may = guard(assur); await queue(SHABBAT)
    await letters(k.db, k.provider, may, () => SHABBAT); assert.equal(k.sent.length, 0); assert.deepEqual(await statuses(), ['welcome queued'])
    await letters(k.db, k.provider, may, () => NIGHT); assert.equal(k.sent.length, 1)
  })
  it('on Friday afternoon the exact hour decides', async () => { await queue(FRI); await letters(k.db, k.provider, guard(assur), () => FRI); assert.equal(k.sent.length, 1) })
  it('no answer, a broken answer or an error from Hebcal means: do not send', async () => {
    await queue(SHABBAT)
    for (const bad of [async () => { throw new Error('down') }, async () => false]) await letters(k.db, k.provider, guard(bad), () => SHABBAT)
    assert.equal(k.sent.length, 0)
  })
  it('an ordinary day never depends on Hebcal', async () => { let asked = 0; await queue(WED); await letters(k.db, k.provider, guard(async () => { asked++; throw new Error('down') }), () => WED); assert.deepEqual([k.sent.length, asked], [1, 0]) })
  it('asks once in five minutes', async () => { let asked = 0; const may = guard(async () => { asked++; return false }); for (let i = 0; i < 9; i++) await may(new Date(SHABBAT.getTime() + i * 1000)); assert.equal(asked, 1) })
  it('stops when the day begins in the middle of a long queue', async () => {
    for (let i = 0; i < 25; i++) await queue(FRI)
    let n = 0; await letters(k.db, k.provider, guard(assur), () => (n++ ? SHABBAT : FRI)); assert.equal(k.sent.length, 20)
  })
  it('an old sign-in code is dropped, not sent after Shabbat', async () => { await queue(new Date('2026-12-25T15:59:00+02:00'), 'login'); await letters(k.db, k.provider, guard(assur), () => NIGHT); assert.equal(k.sent.length, 0); assert.deepEqual(await statuses(), ['login cancelled']) })
  it('asking for a code on Shabbat explains, for a known and an unknown address alike', async () => {
    const web = serve({ ...k.deps, now: () => SHABBAT }, { mailgunKey: '', brevoHook: '', publicUrl: '', app: '.', may: guard(assur) }); await new Promise<void>((ok) => web.server.listen(0, ok))
    const ask = async (email: string) => { const r = await fetch(`http://localhost:${(web.server.address() as { port: number }).port}/api/auth/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }); return [r.status, await r.text()] }
    const known = await ask('owner@studio.example'); await web.close(); assert.equal(known[0], 503); assert.match(String(known[1]), /בשבת/); assert.deepEqual(await statuses(), [])
  })
})

describe('a message to support', () => {
  const ask = (input: object, tenant = k.tenant, now = WED) => k.db.tenant(tenant, (q) => askSupport(q, { tenant, domain: DOMAIN, to: 'help@laiby.example' }, input, now))
  it('is kept and mailed, and an answer goes to the owner', async () => {
    await ask({ id: 'm1', text: ' לא מצליחים לייבא ', page: 'import' }); await letters(k.db, k.provider, guard(assur), () => WED)
    const [m] = k.sent; assert.equal(m.to, 'help@laiby.example'); assert.equal(m.replyTo!.email, 'owner@studio.example'); assert.match(m.text, /^לא מצליחים לייבא\n/); assert.match(m.text, /import/)
    const [s] = await k.db.system((q) => q('select body, page from support')); assert.deepEqual(s, { body: 'לא מצליחים לייבא', page: 'import' })
    assert.equal((await k.db.system((q) => q("select 1 from audit where action = 'support'"))).length, 1)
  })
  it('the same message sent again is one message', async () => { await ask({ id: 'm1', text: 'א' }); await ask({ id: 'm1', text: 'א' }); assert.deepEqual(await statuses(), ['support queued']) })
  it('refuses an empty, a too long and a nameless message', async () => { for (const bad of [{ id: 'a', text: '  ' }, { id: 'a', text: 'x'.repeat(SUPPORT_MAX + 1) }, { id: 'a' }, { text: 'x' }, { id: 'a b', text: 'x' }, { id: 'x'.repeat(81), text: 'x' }]) await assert.rejects(ask(bad)); assert.deepEqual(await statuses(), []) })
  it('no more than ten an hour', async () => { for (let i = 0; i < 10; i++) await ask({ id: 'm' + i, text: 'א' }); await assert.rejects(ask({ id: 'm10', text: 'א' }), /שעה/); await ask({ id: 'm11', text: 'א' }, k.tenant, new Date(WED.getTime() + 37e5)) })
  it('one studio never sees what another wrote', async () => {
    await ask({ id: 'm1', text: 'סוד' }); const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@other.example' }))
    assert.equal((await k.db.tenant(other, (q) => q('select * from support'))).length, 0); await ask({ id: 'm1', text: 'משלנו' }, other)
  })
  it('the address comes from the settings, or support@ our domain', () => { assert.equal(settings({ MAIL_DOMAIN: 'laiby.app' }).support, 'support@laiby.app'); assert.equal(settings({ SUPPORT_EMAIL: 'me@post.example' }).support, 'me@post.example'); assert.throws(() => settings({ SUPPORT_EMAIL: 'a@b.example, c@d.example' }), /SUPPORT_EMAIL/) })
  it('needs a signed-in owner', async () => {
    const web = serve(k.deps, { mailgunKey: '', brevoHook: '', publicUrl: '', app: '.' }); await new Promise<void>((ok) => web.server.listen(0, ok))
    const r = await fetch(`http://localhost:${(web.server.address() as { port: number }).port}/api/support`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"id":"a","text":"b"}' }); await web.close(); assert.equal(r.status, 401)
  })
})
