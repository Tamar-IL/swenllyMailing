import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createSign, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import PostalMime from 'postal-mime'
import { amazonCarriers, mailbox, pace, raw, reader, reportsOf, sender, type Listener } from '../src/amazon.ts'
import { prepare } from '../src/amazon-setup.ts'
import { sign, topicOf, type Account } from '../src/aws.ts'
import { sendSome } from '../src/campaigns.ts'
import { check, connect, recheck } from '../src/domains.ts'
import { serve } from '../src/http.ts'
import { Busy, flush, Refused, Unready, Unsure, type Mail } from '../src/mail.ts'
import { perform, state } from '../src/people.ts'
import { DOMAIN, letter, resolver, setup } from './kit.ts'

const A: Account = { key: 'AKIDEXAMPLEAKIDEX', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'eu-north-1', account: '123456789012' }
const CERT = 'https://sns.eu-north-1.amazonaws.com/SimpleNotificationService-abc.pem', WED = new Date('2026-12-30T08:00:00Z'), now = async () => {}
const real = globalThis.fetch
type Call = { method: string; url: URL; body: string; headers: Record<string, string> }
let calls: Call[], answer: (c: Call) => Response | undefined, k: Awaited<ReturnType<typeof setup>>, key: string, pem: string
const json = (status: number, data: object, type = '') => new Response(JSON.stringify(data), { status, headers: type ? { 'x-amzn-errortype': type + ':http://x/' } : {} })
before(() => {
  const d = mkdtempSync(join(tmpdir(), 'cert-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(d, 'k'), '-out', join(d, 'c'), '-days', '30', '-subj', '/CN=sns.amazonaws.com'], { stdio: 'ignore' })
  key = readFileSync(join(d, 'k'), 'utf8'); pem = readFileSync(join(d, 'c'), 'utf8'); rmSync(d, { recursive: true })
})
beforeEach(async () => {
  k = await setup(); calls = []; answer = () => undefined
  globalThis.fetch = (async (u: any, i: any = {}) => {
    const url = new URL(String(u)); if (url.hostname === '127.0.0.1') return real(u, i)
    const c = { method: i.method ?? 'GET', url, body: String(i.body ?? ''), headers: i.headers ?? {} }; calls.push(c); return answer(c) ?? json(200, {})
  }) as any
})
afterEach(() => { globalThis.fetch = real })
after(() => k.db.close())

const mail: Mail = { from: { name: 'סטודיו "אגוז"', email: 'egoz@' + DOMAIN }, to: 'miriam@post.example', replyTo: { name: 'סטודיו', email: 'egoz@' + DOMAIN }, subject: 'חדשות\r\nBcc: evil@x.example', text: 'שלום\n.\nסוף', html: '<p>שלום</p>', headers: { 'List-Unsubscribe': '<mailto:egoz@laiby.example?subject=x>', 'Auto-Submitted': 'auto-replied' }, attachments: [{ name: 'mechiron.pdf', content: Buffer.from('%PDF-1').toString('base64') }] }
const notice = (message: object | string, o: Record<string, string> = {}, by = key) => {
  const n: Record<string, string> = { Type: 'Notification', MessageId: randomUUID(), TopicArn: topicOf(A), Message: typeof message === 'string' ? message : JSON.stringify(message), Timestamp: new Date().toISOString(), SignatureVersion: '2', SigningCertURL: CERT, ...o }
  const text = (n.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']).filter((f) => n[f] !== undefined).map((f) => `${f}\n${n[f]}\n`).join('')
  return Buffer.from(JSON.stringify({ ...n, Signature: createSign(n.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(text).sign(by, 'base64') }))
}
const event = (eventType: string, tag: string, more: object = {}, id = 'm1', to = 'miriam@post.example') => ({ eventType, mail: { messageId: id, destination: [to], tags: { key: [tag] } }, ...more })

describe('sending through Amazon', () => {
  it('signs a request as Amazon’s own published example does', () => {
    const h = sign({ key: 'AKIDEXAMPLE', secret: A.secret, region: 'us-east-1' }, 'service', { method: 'GET', url: 'https://example.amazonaws.com/' }, new Date('2015-08-30T12:36:00Z'))
    assert.match(h.authorization, /Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31$/)
  })
  it('the mail arrives as written: Hebrew, ways out, file, and no smuggled header', async () => {
    const m = await PostalMime.parse(await raw(mail)), head = (n: string) => m.headers.find((h) => h.key === n)?.value
    assert.deepEqual([m.from!.name, m.from!.address, m.to![0].address, m.replyTo![0].address], ['סטודיו "אגוז"', 'egoz@' + DOMAIN, 'miriam@post.example', 'egoz@' + DOMAIN]); assert.equal(m.bcc, undefined); assert.ok(m.subject!.startsWith('חדשות'))
    assert.equal(m.text!.trim(), 'שלום\n.\nסוף'); assert.equal(m.html!.trim(), '<p>שלום</p>'); assert.equal(head('list-unsubscribe'), '<mailto:egoz@laiby.example?subject=x>'); assert.equal(head('auto-submitted'), 'auto-replied')
    assert.equal(m.attachments[0].filename, 'mechiron.pdf'); assert.equal(Buffer.from(m.attachments[0].content as ArrayBuffer).toString(), '%PDF-1')
  })
  it('sends to one person, with our reports, and returns the ID that replies will name', async () => {
    answer = () => json(200, { MessageId: '0110-abc' }); assert.equal(await sender(A, DOMAIN, now)({ ...mail, key: 'K-1' }), '<0110-abc@eu-north-1.amazonses.com>')
    const b = JSON.parse(calls[0].body); assert.equal(calls[0].url.href, 'https://email.eu-north-1.amazonaws.com/v2/email/outbound-emails'); assert.deepEqual([b.Destination, b.ConfigurationSetName, b.EmailTags], [{ ToAddresses: ['miriam@post.example'] }, 'laiby', [{ Name: 'key', Value: 'K-1' }]]); assert.ok(!JSON.stringify(calls[0]).includes(A.secret))
  })
  it('what each refusal means', async () => {
    const go = (from = mail.from.email) => sender(A, DOMAIN, now)({ ...mail, from: { ...mail.from, email: from } }), unverified = (who: string) => () => json(400, { message: `Email address is not verified. The following identities failed the check in region EU-NORTH-1: ${who}` }, 'MessageRejected')
    for (const [s, t] of [[429, 'TooManyRequestsException'], [400, 'SendingPausedException'], [403, 'InvalidClientTokenId'], [400, 'LimitExceededException']] as const) { answer = () => json(s, { message: 'x' }, t); await assert.rejects(go(), Busy, t) }
    answer = () => json(400, { message: 'bad' }, 'BadRequestException'); await assert.rejects(go(), Refused)
    answer = unverified('miriam@post.example'); await assert.rejects(go(), Refused); answer = unverified('egoz@' + DOMAIN); await assert.rejects(go(), Busy)
    answer = unverified('a@studio.example'); await assert.rejects(go('a@studio.example'), Unready, 'one studio’s domain does not stop the others')
    answer = () => json(500, {}); await assert.rejects(go(), Unsure); answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }; await assert.rejects(go(), Busy)
  })
  it('keeps to the speed Amazon allows', async () => { const turn = pace(async () => 50), t = Date.now(); await Promise.all(Array.from({ length: 11 }, turn)); assert.ok(Date.now() - t >= 190) })
  it('a send whose answer was lost is not sent again once Amazon says it was accepted', async () => {
    await k.db.tenant(k.tenant, (q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ($1, 's1', 'miriam@post.example', '', 'active', 'mail', $2)", [k.tenant, WED]))
    await k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now: WED }, { do: 'send', id: 'c-1', title: 'x', audience: 'all', content: [{ type: 'subject', text: 'נושא' }, { type: 'text', text: 'שלום' }] }))
    let t = WED, sends = 0; answer = () => { sends++; throw new Error('timeout') }; const site = { domain: DOMAIN, base: '' }, send = sender(A, DOMAIN, now); await sendSome(k.db, site, send, () => t); assert.equal(sends, 1)
    const [d] = await k.db.system((q) => q('select key from deliveries')); const on = { deps: k.deps, desk: '', heard: () => {} }
    answer = (c) => (c.url.href === CERT ? new Response(pem) : undefined); assert.equal(await mailbox(A).hear(notice(event('Send', d.key)), on), true)
    answer = () => { sends++; return json(200, { MessageId: 'again' }) }; t = new Date(WED.getTime() + 6e5); while (await sendSome(k.db, site, send, () => t) === 'more'); assert.equal(sends, 1)
    assert.deepEqual(await k.db.system((q) => q('select status, provider_id from deliveries')), [{ status: 'sent', provider_id: '<m1@eu-north-1.amazonses.com>' }])
  })
})

describe('what Amazon reports', () => {
  it('only a notice Amazon signed, for our topic, is read', async () => {
    let got = 0; const read = reader(A, async () => { got++; return pem }), other = execFileSync('openssl', ['genrsa', '2048'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    assert.ok(await read(notice('hi'))); assert.ok(await read(notice('hi', { SignatureVersion: '1', Subject: 's' }))); assert.equal(got, 1, 'the certificate is kept')
    assert.equal(await read(notice('hi', {}, other)), undefined); const n = JSON.parse(notice('hi').toString()); assert.equal(await read(Buffer.from(JSON.stringify({ ...n, Message: 'changed' }))), undefined)
    for (const o of [{ TopicArn: topicOf({ ...A, account: '999999999999' }) }, { SignatureVersion: '3' }, ...['https://sns.eu-north-1.amazonaws.com.evil.example/a.pem', 'https://evil@sns.eu-north-1.amazonaws.com/a.pem', 'http://sns.eu-north-1.amazonaws.com/a.pem', 'https://sns.eu-north-1.amazonaws.com/a.pem?x', 'https://sns.us-east-1.amazonaws.com/a.pem', 'https://sns.eu-north-1.amazonaws.com:444/a.pem'].map((SigningCertURL) => ({ SigningCertURL }))]) assert.equal(await read(notice('hi', o as any)), undefined, JSON.stringify(o))
    for (const b of ['', 'null', '[]', '{"Type":1}']) assert.equal(await read(Buffer.from(b)), undefined); assert.equal(got, 1, 'no other address was asked')
  })
  it('events become reports, and Amazon’s own block list blames nobody', () => {
    const who = (list: string) => ({ [list]: [{ emailAddress: 'miriam@post.example' }] }), kind = (e: object) => reportsOf(e, A.region).map((r) => r.kind)[0]
    assert.deepEqual(reportsOf(event('Delivery', 'K', { delivery: { recipients: ['miriam@post.example'] } }), A.region), [{ id: '<m1@eu-north-1.amazonses.com>', email: 'miriam@post.example', kind: 'delivered', key: 'K' }])
    const bounce = (bounceType: string, bounceSubType = 'General') => kind(event('Bounce', 'K', { bounce: { bounceType, bounceSubType, ...who('bouncedRecipients') } }))
    assert.deepEqual([bounce('Permanent'), bounce('Transient'), bounce('Undetermined'), bounce('Permanent', 'OnAccountSuppressionList')], ['bounce', 'soft', 'soft', 'soft'])
    assert.equal(kind(event('Complaint', 'K', { complaint: who('complainedRecipients') })), 'spam'); assert.equal(kind(event('Open', 'K')), undefined); assert.deepEqual(reportsOf({}, A.region), [])
  })
})

describe('mail that arrives through Amazon', () => {
  let store: Map<string, Buffer>, web: ReturnType<typeof serve>, url: string, old: string
  const arrived = (id: string, to: string[], more: object = {}) => ({ notificationType: 'Received', mail: { messageId: id }, receipt: { recipients: to, virusVerdict: { status: 'PASS' }, action: { type: 'S3', bucketName: 'laiby-mail-123456789012', objectKey: 'in/' + id }, ...more } })
  const hook = (b: Buffer) => real(url + '/hooks/amazon', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: new Uint8Array(b) }), people = async () => (await k.db.tenant(k.tenant, (q) => state(q, k.tenant, DOMAIN))).subscribers.map((s) => s.email)
  beforeEach(async () => {
    store = new Map(); old = new Date(Date.now() - 36e5).toISOString()
    answer = (c) => {
      if (c.url.href === CERT) return new Response(pem)
      if (!c.url.hostname.startsWith('laiby-mail-')) return
      const name = c.url.pathname.slice(1); if (!name) return new Response(`<ListBucketResult>${[...store.keys()].map((x) => `<Contents><Key>${x}</Key><LastModified>${old}</LastModified></Contents>`).join('')}</ListBucketResult>`)
      if (c.method === 'DELETE') { store.delete(name); return new Response(null, { status: 204 }) }
      const b = store.get(name); return b ? new Response(new Uint8Array(b)) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
    }
    web = serve({ ...k.deps }, { amazon: mailbox(A), mailgunKey: '', brevoHook: '', publicUrl: 'http://localhost', app: '/tmp', support: 'me@home.example' }); await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`
  })
  afterEach(() => web.close())
  it('joins a person, deletes the stored mail, and a second notice does nothing', async () => {
    store.set('in/abcdefghij1', await letter()); const n = notice(arrived('abcdefghij1', ['egoz@' + DOMAIN])); assert.equal((await hook(n)).status, 200); assert.deepEqual(await people(), ['miriam@post.example']); assert.equal(store.size, 0); assert.equal((await hook(n)).status, 200)
    assert.equal((await hook(Buffer.from('{}'))).status, 401); assert.equal((await real(url + '/hooks/mail/mime', { method: 'POST', body: 'x' })).status, 401); assert.equal((await real(url + '/hooks/brevo', { method: 'POST', body: '{}' })).status, 401)
  })
  it('a virus, a strange name and another store are not read', async () => {
    store.set('in/abcdefghij1', await letter()); await hook(notice(arrived('abcdefghij1', ['egoz@' + DOMAIN], { virusVerdict: { status: 'FAIL' } }))); assert.deepEqual(await people(), []); assert.equal(store.size, 0); calls = []
    for (const a of [{ type: 'S3', bucketName: 'other', objectKey: 'in/abcdefghij1' }, { type: 'S3', bucketName: 'laiby-mail-123456789012', objectKey: 'in/../../secret-thing' }]) await hook(notice(arrived('x', ['egoz@' + DOMAIN], { action: a }))); assert.equal(calls.filter((c) => c.url.hostname.includes('s3')).length, 0)
  })
  it('mail whose notice never came is found later, by the address Amazon wrote on it', async () => {
    const mime = await letter(), on: Listener = { deps: k.deps, desk: '', heard: () => {} }; store.set('in/abcdefghij2', Buffer.concat([Buffer.from(`Return-Path: <miriam@post.example>\r\nReceived: from mx.post.example (mx.post.example [1.2.3.4])\r\n by inbound-smtp.eu-north-1.amazonaws.com with SMTP id abc\r\n for egoz@${DOMAIN};\r\n Wed, 30 Dec 2026 08:00:00 +0000 (UTC)\r\n`), mime]))
    old = new Date().toISOString(); await mailbox(A).sweep(on); assert.equal(store.size, 1, 'its notice may still be on the way'); old = new Date(Date.now() - 36e5).toISOString(); await mailbox(A).sweep(on); assert.deepEqual(await people(), ['miriam@post.example']); assert.equal(store.size, 0)
  })
  it('a virus is found without the notice too', async () => {
    store.set('in/abcdefghij4', Buffer.concat([Buffer.from('X-SES-Spam-Verdict: PASS\r\nX-SES-Virus-Verdict: FAIL\r\n'), await letter()])); await mailbox(A).sweep({ deps: k.deps, desk: '', heard: () => {} }); assert.deepEqual(await people(), []); assert.equal(store.size, 0)
  })
  it('a fault keeps the mail, and Amazon is told to try again', async () => {
    store.set('in/abcdefghij3', await letter()); const was = answer; answer = (c) => (c.url.hostname.includes('.s3.') ? new Response('', { status: 503 }) : was(c)); assert.equal((await hook(notice(arrived('abcdefghij3', ['egoz@' + DOMAIN])))).status, 500); assert.equal(store.size, 1)
  })
  it('mail to support@ goes to the people who run Laiby, up to a limit', async () => {
    for (let i = 0; i < 32; i++) { store.set('in/abcdefghi' + (10 + i), await letter({ to: 'support@' + DOMAIN, subject: 'עזרה', text: 'לא מצליח' })); await hook(notice(arrived('abcdefghi' + (10 + i), ['support@' + DOMAIN]))) }
    const out = await k.db.system((q) => q("select mail from outbox where kind = 'desk'")); assert.equal(out.length, 30); assert.equal(store.size, 2, 'the rest waits for room')
    store.set('in/abcdefghi10', await letter({ to: 'support@' + DOMAIN, subject: 'עזרה' })); await hook(notice(arrived('abcdefghi10', ['support@' + DOMAIN]))); assert.equal(store.size, 2, 'passed on once, and only once'); assert.equal(out[0].mail.to, 'me@home.example'); assert.equal(out[0].mail.replyTo.email, 'miriam@post.example'); assert.ok(out[0].mail.text.includes('לא מצליח')); assert.deepEqual(await people(), [])
  })
  it('the first connection is confirmed only at Amazon’s own address', async () => {
    const c = (SubscribeURL: string) => notice('confirm', { Type: 'SubscriptionConfirmation', Token: 't', SubscribeURL }), good = 'https://sns.eu-north-1.amazonaws.com/?Action=ConfirmSubscription&Token=t'
    assert.equal((await hook(c('https://evil.example/?Token=t'))).status, 401); assert.equal((await hook(c(good))).status, 200); assert.deepEqual(calls.map((x) => x.url.href), [CERT, good])
  })
})

describe('domains through Amazon', () => {
  const D = 'studio.example'
  it('gives the records, connects when all are there, and finds the final approval by itself', async () => {
    let status = 'PENDING', here = false; const zone: Record<string, any[]> = {}
    const names = async (n: string, t: string) => { const v = zone[`${t} ${n}`]; if (v) return v; return resolver(n, t) }
    answer = (c) => { const p = c.url.pathname.slice('/v2/email/'.length); if (c.method === 'POST' && p === 'identities') { if (here) return json(400, { message: 'x' }, 'AlreadyExistsException'); here = true; return }; if (c.method === 'GET') return p !== 'identities/' + D ? json(404, {}, 'NotFoundException') : here ? json(200, { VerifiedForSendingStatus: status === 'SUCCESS', DkimAttributes: { Status: status, Tokens: ['aa', 'bb', 'cc'], SigningHostedZone: 'dkim.amazonses.com' }, ConfigurationSetName: 'laiby' }) : json(404, {}, 'NotFoundException')
      const act = new URLSearchParams(c.body).get('Action'); if (act === 'DescribeActiveReceiptRuleSet') return new Response('<Metadata><Name>theirs</Name></Metadata>'); if (act === 'DescribeReceiptRule') return new Response('<Rule><Recipients><member>laiby.example</member></Recipients><Name>laiby-in</Name></Rule>'); return undefined }
    const site = { db: k.db, home: DOMAIN, carriers: amazonCarriers(A, names), resolver: names }, own = async () => (await k.db.tenant(k.tenant, (q) => state(q, k.tenant, DOMAIN))).studio.own!
    await connect(site, k.tenant, D, WED); let o = await own(); assert.deepEqual(o.lines.map((l) => l.type), ['TXT', 'MX', 'CNAME', 'CNAME', 'CNAME', 'TXT']); assert.equal(o.lines[1].value, 'inbound-smtp.eu-north-1.amazonaws.com'); assert.equal(o.lines[2].value, 'aa.dkim.amazonses.com')
    zone['TXT _laiby.' + D] = [[o.lines[0].value]]; zone['MX ' + D] = [{ exchange: 'inbound-smtp.eu-north-1.amazonaws.com.', priority: 10 }]; zone['TXT _dmarc.' + D] = [['v=DMARC1; p=none']]; for (const t of ['aa', 'bb', 'cc']) zone[`CNAME ${t}._domainkey.${D}`] = [`${t}.dkim.amazonses.com`]
    await check(site, k.tenant, WED); o = await own(); assert.ok(o.lines.every((l) => l.ok)); assert.equal(o.status, 'waiting')
    status = 'SUCCESS'; assert.deepEqual(await recheck(site, new Date(WED.getTime() + 6e4)), []); assert.deepEqual(await recheck(site, new Date(WED.getTime() + 11 * 6e4)), [k.tenant]); assert.equal((await own()).status, 'active')
    const rule = new URLSearchParams(calls.find((c) => c.body.includes('UpdateReceiptRule'))!.body); assert.deepEqual([rule.get('RuleSetName'), rule.get('Rule.Recipients.member.1'), rule.get('Rule.Recipients.member.2')], ['theirs', 'laiby.example', D], 'only named domains are taken in')
    zone['MX ' + D].push({ exchange: 'mx.other.example', priority: 5 }); assert.equal((await site.carriers.check(D)).ok, false, 'mail would go elsewhere'); status = 'FAILED'; await site.carriers.check(D); assert.ok(calls.some((c) => c.url.pathname.endsWith('/dkim/signing')), 'the search starts again')
  })
})

describe('one studio’s trouble, and the other system', () => {
  const D = 'studio.example', own = () => k.db.tenant(k.tenant, (q) => q("insert into domains (tenant_id, domain, status, proof, routed, checked_at, active_at, created_at) values ($1, $2, 'active', 'p', true, $3, $3, $3)", [k.tenant, D, WED]))
  it('a studio domain that Amazon refuses: the send waits, the domain is checked, and all of it leaves from our address', async () => {
    await own(); await k.db.tenant(k.tenant, (q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ($1, 's1', 'miriam@post.example', '', 'active', 'mail', $2)", [k.tenant, WED]))
    await k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now: WED }, { do: 'send', id: 'c-1', title: 'x', audience: 'all', content: [{ type: 'subject', text: 'נושא' }, { type: 'text', text: 'שלום' }] }))
    await k.db.system((q) => q("insert into outbox (tenant_id, kind, mail, next_at, created_at) values ($1, 'x', $2, $3, $3)", [k.tenant, JSON.stringify({ ...mail, attachments: undefined, from: { name: 'a', email: 'egoz@' + D }, replyTo: { email: 'egoz@' + D }, to: 'z@' + D }), WED]))
    let t = WED; const from: string[] = [], send = async (m: Mail) => { from.push(m.from.email); if (m.from.email.endsWith(D)) throw new Unready('x'); return '<1>' }, site = { domain: DOMAIN, base: '' }
    while (await sendSome(k.db, site, send, () => t) === 'more'); await flush(k.db, send, t); assert.deepEqual(from, ['egoz@' + D, 'egoz@' + D])
    const carriers = { open: async () => [], route: async () => {}, check: async () => ({ ok: false, lines: [] }) }; assert.deepEqual(await recheck({ db: k.db, home: DOMAIN, carriers, resolver }, t), [k.tenant])
    t = new Date(WED.getTime() + 40 * 6e4); while (await sendSome(k.db, site, send, () => t) === 'more'); await flush(k.db, send, t)
    assert.deepEqual(from.slice(2).filter((x) => x.endsWith(D)), []); assert.deepEqual(await k.db.system((q) => q('select status from deliveries')), [{ status: 'sent' }]); const [o] = await k.db.system((q) => q("select status, mail from outbox where kind = 'x'")); assert.deepEqual([o.status, o.mail.from.email, o.mail.replyTo.email, o.mail.to], ['sent', 'egoz@' + DOMAIN, 'egoz@' + DOMAIN, 'z@' + D])
  })
  it('an answer that got lost is not tried again before Amazon had time to report', async () => {
    await k.db.tenant(k.tenant, (q) => q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ($1, 's1', 'miriam@post.example', '', 'active', 'mail', $2)", [k.tenant, WED]))
    await k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now: WED }, { do: 'send', id: 'c-1', title: 'x', audience: 'all', content: [{ type: 'subject', text: 'נושא' }, { type: 'text', text: 'שלום' }] }))
    let t = WED, n = 0; const go = () => sendSome(k.db, { domain: DOMAIN, base: '' }, async () => { n++; throw new Unsure('x') }, () => t); await go(); t = new Date(WED.getTime() + 9 * 6e4); await go(); assert.equal(n, 1); t = new Date(WED.getTime() + 11 * 6e4); await go(); assert.equal(n, 2)
  })
  it('a domain of the other system, and a name below it, are never touched', async () => {
    answer = (c) => (c.url.pathname.endsWith('/identities/older.example') ? json(200, { VerifiedForSendingStatus: true, DkimAttributes: { Status: 'FAILED', Tokens: ['a'] }, ConfigurationSetName: 'theirs' }) : c.method === 'GET' ? json(404, {}, 'NotFoundException') : undefined)
    const c = amazonCarriers(A, resolver); for (const d of ['older.example', 'news.older.example']) await assert.rejects(c.open(d), /another system/); assert.deepEqual(await c.check('older.example'), { ok: false, lines: [] }); assert.ok(calls.every((x) => x.method === 'GET'))
    assert.equal(c.mine!('inbound-smtp.eu-north-1.amazonaws.com.'), true); assert.equal(c.mine!('inbound-smtp.eu-west-1.amazonaws.com'), false, 'mailboxes at Amazon WorkMail')
  })
})

describe('preparing the account', () => {
  const run = async (active: string, up = false, old = false) => {
    calls = []
    answer = (c) => {
      const f = new URLSearchParams(c.body), act = f.get('Action')
      if (c.url.hostname === 'site.example') return new Response('{}', { status: up ? 200 : 502 })
      if (act === 'GetCallerIdentity') return new Response('<Account>123456789012</Account>'); if (act === 'DescribeActiveReceiptRuleSet') return new Response(active)
      if (act === 'DescribeReceiptRule') return old ? new Response('<Recipients><member>studio.example</member></Recipients>') : new Response('<Code>RuleDoesNotExist</Code>', { status: 400 })
      if (c.method === 'GET' && c.url.pathname.includes('/identities/')) return json(200, { DkimAttributes: { Tokens: ['aa', 'bb', 'cc'], Status: 'PENDING' } })
      if (c.method === 'GET' && c.url.pathname.endsWith('/account')) return json(200, { ProductionAccessEnabled: true, SendQuota: { Max24HourSend: 50000 } })
    }
    const said: string[] = [], lines = await prepare(A, { domain: DOMAIN, base: 'https://site.example', wait: 1 }, (s) => said.push(s)); return { said: said.join('\n'), lines, did: calls.map((c) => new URLSearchParams(c.body).get('Action')).filter(Boolean) as string[] }
  }
  it('a new account: everything is made, nothing is public, no opens or clicks are followed', async () => {
    const r = await run('<x/>'); assert.ok(r.did.includes('SetActiveReceiptRuleSet')); assert.ok(!r.did.includes('Subscribe')); assert.match(r.said, /once more when the site is up/); assert.match(r.said, /50000/); assert.equal(r.lines.length, 7)
    const all = calls.map((c) => c.body).join('\n'); assert.ok(!/OPEN|CLICK/.test(all)); assert.ok(all.includes('<BlockPublicPolicy>true')); for (const p of calls.filter((c) => c.url.search === '?policy')) assert.equal(JSON.parse(p.body).Statement[0].Condition.StringEquals['AWS:SourceAccount'], A.account)
  })
  it('another system’s rules stay active, and ours is added to them', async () => { const r = await run('<Metadata><Name>theirs</Name></Metadata>', true); assert.ok(!r.did.includes('SetActiveReceiptRuleSet') && !r.did.includes('CreateReceiptRuleSet')); assert.ok(calls.some((c) => c.body.includes('RuleSetName=theirs'))); assert.ok(r.did.includes('Subscribe')) })
  it('run again, it keeps the studios’ domains in the rule', async () => { await run('<Metadata><Name>laiby</Name></Metadata>', true, true); const b = new URLSearchParams(calls.find((c) => c.body.includes('UpdateReceiptRule'))!.body); assert.deepEqual([b.get('Rule.Recipients.member.1'), b.get('Rule.Recipients.member.2')], ['studio.example', DOMAIN]) })
  it('refuses a key of another account', async () => { answer = () => new Response('<Account>999999999999</Account>'); await assert.rejects(prepare(A, { domain: DOMAIN, base: 'x' }, () => {}), /AMAZON_ACCOUNT/); assert.equal(calls.length, 1) })
})
