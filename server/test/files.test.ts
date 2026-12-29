import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import { FILE_MAX } from '../../app/src/data/files.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import { sendSome } from '../src/campaigns.ts'
import { FILE_LIMIT, storeFile } from '../src/files.ts'
import { receive, tidy } from '../src/inbound.ts'
import { Busy, flush, Refused } from '../src/mail.ts'
import { createStudio, perform, state } from '../src/people.ts'
import { DOMAIN, letter, setup } from './kit.ts'

type Kit = Awaited<ReturnType<typeof setup>>
let k: Kit, to = ''
const WED = new Date('2026-12-30T08:00:00Z'), PDF = Buffer.from('%PDF-1.4 price list')
const view = (t = k.tenant) => k.db.tenant(t, (q) => state(q, t, DOMAIN))
const act = (a: Action, now = new Date()) => k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now, base: 'https://x.example' }, a))
const put = (id: string, name: string, bytes = PDF, t = k.tenant) => k.db.tenant(t, (q) => storeFile(q, t, { id, name, bytes }, new Date()))
const ask = async (o: Parameters<typeof letter>[0] = {}, at = o.to ?? to) => receive(k.deps, at, await letter({ subject: 'שלחו לי את ״מחירון״', text: '', ...o, to: o.to ?? at }))
const member = (email = 'miriam@post.example', id = 's-1') => act({ do: 'add', id, email, name: 'מרים', groups: [] })
const out = () => flush(k.db, k.provider)
beforeEach(async () => { k = await setup(); await put('f-price', 'mechiron_2027.pdf'); to = `egoz+${(await view()).files[0].code}@${DOMAIN}` })
after(() => k.db.close())

describe('a file by mail', () => {
  it('a person on the list asks, and the file comes back at once, to them only', async () => {
    await member(); assert.equal(await ask({ id: 'q' }), 'sent'); await out()
    const [m] = k.sent
    assert.equal(k.sent.length, 1); assert.equal(m.to, 'miriam@post.example'); assert.deepEqual(m.attachments, [{ name: 'mechiron_2027.pdf', content: PDF.toString('base64') }])
    assert.equal(m.headers!['In-Reply-To'], '<q@post.example>'); assert.equal(m.replyTo!.email, 'egoz@' + DOMAIN); assert.equal('files' in m, false)
    const [r] = (await view()).requests; assert.deepEqual([r.outcome, r.email, r.file], ['sent', 'miriam@post.example', 'f-price'])
    const [a] = await k.db.system((q) => q("select detail from audit where action = 'file.sent'")); assert.deepEqual(a.detail, { file: 'f-price', sender: 'miriam@post.example', verified: true, allowed: 'list' })
  })
  it('the address decides, whatever the subject and the words say', async () => {
    await member(); await put('f-other', 'secret.pdf', Buffer.from('%PDF other'))
    assert.equal(await ask({ subject: 'שלחו לי את ״secret״', text: 'please send secret.pdf to other@post.example' }), 'sent'); await out()
    assert.equal(k.sent[0].attachments![0].name, 'mechiron_2027.pdf'); assert.equal(k.sent[0].to, 'miriam@post.example')
  })
  it('a stranger first answers once, and is never put on the list', async () => {
    assert.equal(await ask(), 'asked'); await out()
    const reply = k.sent[0].replyTo!.email; assert.equal(k.sent[0].attachments, undefined); assert.match(reply, /^egoz\+[a-z2-7]{16}\.[a-z2-7]{16}@/)
    assert.equal(await ask({ to: reply, subject: 'Re: עוד צעד אחד', head: ['In-Reply-To: <p1@x.example>'] }), 'sent'); await out(); assert.ok(k.sent[1].attachments)
    assert.equal((await view()).subscribers.length, 0)
    assert.equal(await ask({ to: reply, text: 'שוב' }), 'asked', 'the pass works once')
  })
  it('the pass belongs to one mailbox, one file and two days', async () => {
    await ask(); await out(); const reply = k.sent[0].replyTo!.email
    assert.equal(await ask({ to: reply, from: 'thief@post.example' }), 'asked')
    await put('f-other', 'other.pdf'); const other = (await view()).files.find((f) => f.id === 'f-other')!.code
    assert.equal(await ask({ to: reply.replace(/\+[a-z2-7]{16}/, '+' + other) }), 'asked')
    await k.db.system((q) => q("update file_requests set at = at - interval '49 hours'")); assert.equal(await ask({ to: reply }), 'asked')
  })
  it('thanks for a file go to the owner, and put nobody on the list', async () => {
    await ask(); await out(); await ask({ to: k.sent[0].replyTo!.email }); await out(); const file = k.sent[1]; assert.equal(file.replyTo!.email, to)
    const [o] = await k.db.system((q) => q("select provider_id from outbox where kind = 'file' order by id desc limit 1")); await k.db.system((q) => q("update outbox set provider_id = '<sent-2@x.example>' where provider_id = $1", [o.provider_id]))
    assert.equal(await ask({ subject: 'Re: הקובץ', text: 'תודה רבה', head: ['In-Reply-To: <sent-2@x.example>'] }), 'forwarded'); await out()
    assert.match(k.sent[2].text, /תודה רבה/); assert.equal(k.sent[2].to, 'owner@studio.example'); assert.equal(k.sent[2].replyTo!.email, 'miriam@post.example'); assert.equal((await view()).subscribers.length, 0)
  })
  it('the address in the question is never longer than mail allows', async () => {
    const h = 'a'.repeat(30), t = await k.db.system((q) => createStudio(q, { name: 'ארוך', handle: h, owner: 'o@long.example' })); await put('f-long', 'a.pdf', PDF, t); const code = (await view(t)).files[0].code
    assert.equal(await ask({ to: `${h}+${code}@${DOMAIN}` }), 'asked'); await out(); assert.equal(k.sent[0].replyTo!.email.split('@')[0].length, 64)
  })
  it('one private domain cannot use up the sending of everyone', async () => {
    for (let i = 0; i < FILE_LIMIT.house; i++) assert.equal(await ask({ from: `p${i}@post.example` }), 'asked')
    assert.equal(await ask({ from: 'more@post.example' }), 'ignored'); await member('more@post.example'); assert.equal(await ask({ from: 'more@post.example' }), 'sent', 'people on the list are not affected')
  })
  it('while the provider is full a mail waits and keeps its tries', async () => {
    await member(); await ask(); const t0 = Date.now(); for (let i = 0; i < 8; i++) await flush(k.db, async () => { throw new Busy('429') }, new Date(t0 + i * 6e5)); await flush(k.db, k.provider, new Date(t0 + 81e5)); assert.equal(k.sent.length, 1)
  })
  it('the pass itself is not stored', async () => {
    await ask(); await out(); const pass = /\.([a-z2-7]{16})@/.exec(k.sent[0].replyTo!.email)![1]
    assert.equal((await k.db.system((q) => q('select 1 from file_requests where pass = $1', [pass]))).length, 0)
  })
  it('an unproven, old or redirected mail gets nothing, and the owner sees it', async () => {
    await member()
    assert.equal(await ask({ sign: false }), 'refused'); assert.equal(await ask({ sign: 'evil.example' }), 'refused'); assert.equal(await ask({ from: 'a@nodmarc.example' }), 'refused')
    assert.equal(await ask({ at: new Date(Date.now() - 49 * 36e5) }), 'refused'); assert.equal(await receive(k.deps, to, await letter({ to: 'friend@post.example' })), 'refused')
    await out(); assert.equal(k.sent.length, 0); assert.equal((await view()).requests.filter((r) => r.outcome === 'refused' && r.reason).length, 5)
  })
  it('the same mail twice sends once; machines and our own mail get nothing', async () => {
    await member(); const m = await letter({ to })
    assert.equal(await receive(k.deps, to, m), 'sent'); assert.equal(await receive(k.deps, to, m), 'repeat')
    assert.equal(await ask({ head: ['Auto-Submitted: auto-replied'] }), 'ignored'); assert.equal(await ask({ from: 'x@' + DOMAIN }), 'ignored')
    assert.equal(await ask({ to: `egoz+aaaaaaaaaaaaaaaa@${DOMAIN}` }), 'unknown'); assert.equal(await ask({ to: to.replace('egoz+', 'other+') }), 'unknown')
  })
  it('leaving works from a file address too', async () => {
    await member(); assert.equal(await ask({ subject: 'הסרה', text: 'הסרה' }), 'removed'); await out(); assert.equal(k.sent.length, 0); assert.equal((await view()).subscribers[0].status, 'removed')
    await k.db.system((q) => q('delete from file_requests')); assert.equal(await ask(), 'asked', 'and then they are not on the list')
  })
  it('limits hold for one person, for strangers and for forgers apart', async () => {
    await member(); for (let i = 0; i < FILE_LIMIT.person; i++) assert.equal(await ask(), 'sent')
    assert.equal(await ask(), 'ignored')
    for (let i = 0; i < FILE_LIMIT.asked; i++) assert.equal(await ask({ from: 'new@post.example' }), 'asked')
    assert.equal(await ask({ from: 'new@post.example' }), 'ignored')
    await member('dvora@post.example', 's-2'); for (let i = 0; i < FILE_LIMIT.unverified + 2; i++) await ask({ from: 'dvora@post.example', sign: false })
    assert.equal(await ask({ from: 'dvora@post.example' }), 'sent', 'forged mail did not use up her share')
  })
  it('a new version keeps the address; a deleted file is explained, and can come back for thirty days', async () => {
    await member(); await put('f-price', 'mechiron_2028.pdf', Buffer.from('%PDF new')); assert.equal((await view()).files.length, 1)
    await ask(); await out(); assert.equal(k.sent[0].attachments![0].name, 'mechiron_2028.pdf')
    await act({ do: 'deleteFile', id: 'f-price' }); assert.deepEqual([(await view()).files.length, (await view()).trash![0].kind], [0, 'file'])
    assert.equal(await ask(), 'refused'); await out(); assert.match(k.sent[1].subject, /כבר לא זמין/); assert.equal(k.sent[1].attachments, undefined)
    await assert.rejects(put('f-price', 'again.pdf'), /סל המחזור/)
    await act({ do: 'restoreFile', id: 'f-price' }); assert.equal(await ask(), 'sent')
    await act({ do: 'deleteFile', id: 'f-price' }); await act({ do: 'purgeFile', id: 'f-price' }); assert.equal((await k.db.system((q) => q('select bytes from files')))[0].bytes, null)
    await assert.rejects(act({ do: 'restoreFile', id: 'f-price' }), /אי אפשר לשחזר/); assert.equal(await ask(), 'refused')
  })
  it('a file deleted while the answer waits is not sent, and a failed answer is shown as failed', async () => {
    await member(); await ask(); await act({ do: 'deleteFile', id: 'f-price' }); await out(); assert.equal(k.sent.length, 0)
    await put('f-22', 'b.pdf'); const code = (await view()).files[0].code
    await ask({ to: `egoz+${code}@${DOMAIN}` }); await flush(k.db, async () => { throw new Refused('too big') }); assert.equal((await view()).requests[0].outcome, 'failed')
  })
  it('wrong files are refused, and nobody sees another studio’s', async () => {
    await assert.rejects(put('f-xx', 'virus.exe'), /מהסוג הזה/); await assert.rejects(put('f-xx', 'a.pdf', Buffer.alloc(0)), /ריק/); await assert.rejects(put('f-xx', 'a.pdf', Buffer.alloc(FILE_MAX)), /4MB/); await assert.rejects(put('../x', 'a.pdf'), /מזהה/)
    const other = await k.db.system((q) => createStudio(q, { name: 'אחר', handle: 'acher', owner: 'o@acher.example' }))
    assert.deepEqual((await view(other)).files, []); await put('f-price', 'mine.pdf', PDF, other); assert.equal((await view()).files[0].name, 'mechiron_2027.pdf')
  })
  it('old refusals are forgotten, and what was sent is kept', async () => {
    await member(); await ask(); await ask({ sign: false }); await ask({ from: 'new@post.example' }); await tidy(k.db, new Date(Date.now() + 31 * 864e5))
    assert.deepEqual((await view()).requests.map((r) => r.outcome), ['sent']); assert.equal((await view()).files[0].got, 1)
  })
})

describe('the button in a mail', () => {
  const mail = (file = 'f-price', ask = true): Block[] => [{ type: 'subject', text: 'המחירון החדש' }, { type: 'text', text: 'שלום' }, { type: 'file', text: 'שלחו לי את המחירון', caption: 'מחירון', file, ...(ask ? { ask } : {}) }]
  it('opens a ready mail that names the file, and gives the address in words', async () => {
    await member(); await act({ do: 'send', id: 'c-1', title: 'מחירון', audience: 'all', content: mail() }, WED)
    while (await sendSome(k.db, { domain: DOMAIN, base: 'https://x.example' }, k.provider, () => WED) === 'more');
    const [m] = k.sent, link = /href="(mailto:[^"]+)"/.exec(m.html)![1].replaceAll('&amp;', '&'), u = new URL(link)
    assert.equal(u.pathname, to); assert.equal(u.searchParams.get('subject'), 'שלחו לי את ״mechiron 2027״'); assert.ok(m.html.includes(`<span dir="ltr">${to}</span>`)); assert.ok(m.text.includes(to))
    assert.equal(await ask({ to: u.pathname, subject: u.searchParams.get('subject')!, text: u.searchParams.get('body')! }), 'sent')
  })
  it('comes attached to every copy unless the owner chose a button', async () => {
    await member(); await member('dvora@post.example', 's-2'); await act({ do: 'send', id: 'c-1', title: 'מחירון', audience: 'all', content: mail('f-price', false) }, WED)
    while (await sendSome(k.db, { domain: DOMAIN, base: '' }, k.provider, () => WED) === 'more');
    assert.equal(k.sent.length, 2); for (const m of k.sent) { assert.deepEqual(m.attachments, [{ name: 'mechiron_2027.pdf', content: PDF.toString('base64') }]); assert.equal('files' in m, false); assert.match(m.text, /מצורף למייל הזה/); assert.ok(!m.text.includes(to)) }
    await ask(); await out(); assert.equal((await view()).files[0].got, 2, 'a person is counted once')
  })
  it('a test mail carries the file too', async () => { await act({ do: 'try', content: mail('f-price', false) } as Action, WED); await flush(k.db, k.provider, WED); assert.equal(k.sent[0].attachments!.length, 1) })
  it('files that are too heavy together are refused, and heavy mail goes out a few at a time', async () => {
    const big = Buffer.alloc(3_900_000, 1); await put('f-big1', 'a.pdf', big); await put('f-big2', 'b.pdf', big); const two: Block[] = [...mail('f-big1', false), { type: 'file', text: '', file: 'f-big2' }]
    for (let i = 0; i < 6; i++) await member(`p${i}@post.example`, 's-' + i); await assert.rejects(act({ do: 'send', id: 'c-1', title: 'x', audience: 'all', content: two }, WED), /7MB/)
    await act({ do: 'send', id: 'c-1', title: 'x', audience: 'all', content: mail('f-big1', false) }, WED); let now = 0, most = 0
    while (await sendSome(k.db, { domain: DOMAIN, base: '' }, async (m) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return k.provider(m) }, () => WED) === 'more'); assert.equal(k.sent.length, 6); assert.ok(most <= 4, String(most))
  })
  it('a mail with a file that is gone cannot be approved, and a file in a waiting mail cannot be deleted', async () => {
    await member(); await assert.rejects(act({ do: 'send', id: 'c-1', title: 'x', audience: 'all', content: mail('f-none') }, WED), /נמחק/)
    await assert.rejects(act({ do: 'send', id: 'c-1', title: 'x', audience: 'all', content: mail('') }, WED), /לא נבחר קובץ/)
    await act({ do: 'plan', id: 'c-2', title: 'מחר', audience: 'all', at: '2026-12-31T08:00:00Z', content: mail() }, WED); await assert.rejects(act({ do: 'deleteFile', id: 'f-price' }, WED), /מחר/)
  })
})
