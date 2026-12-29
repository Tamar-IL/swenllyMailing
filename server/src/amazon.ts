/** Amazon carries the mail both ways: it sends, reports what happened, takes mail in, and knows the domains. */
import { createPublicKey, createVerify, X509Certificate, type KeyObject } from 'node:crypto'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import type { Line } from '../../app/src/data/domain.ts'
import { report, type Report } from './campaigns.ts'
import { ask, AwsError, bucketOf, form, INBOX, RULE, SET, ses, storeOf, topicOf, type Account } from './aws.ts'
import { look, type Carriers } from './domains.ts'
import { read, receive, type Deps, type Resolver } from './inbound.ts'
import { Busy, enqueue, OFFLINE, Refused, toOwner, Unready, Unsure, type Mail, type Provider } from './mail.ts'

/* Sending */
/** The mail as it travels. Every part a person wrote is encoded, so no line of theirs can become a header. */
export const raw = (m: Mail): Promise<Buffer> => new Promise((ok, no) => new MailComposer({
  from: { name: m.from.name, address: m.from.email }, to: { name: '', address: m.to }, ...(m.replyTo ? { replyTo: { name: m.replyTo.name ?? '', address: m.replyTo.email } } : {}), subject: m.subject, text: m.text, html: m.html, textEncoding: 'base64',
  headers: m.headers, attachments: m.attachments?.map((f) => ({ filename: f.name, content: f.content, encoding: 'base64' })), disableFileAccess: true, disableUrlAccess: true,
}).compile().build((e, b) => (e ? no(e) : ok(b))))
/** Amazon writes its own Message-ID, and answers from people name it. */
export const messageId = (id: string, region: string) => `<${id}@${region === 'us-east-1' ? 'email' : region}.amazonses.com>`

/** Leaves the same gap before every mail, so Amazon never has to refuse one for being too fast. */
export function pace(perSecond: () => Promise<number>) {
  let next = 0
  return async () => { const gap = 1000 / (await perSecond()), now = Date.now(), at = Math.max(now, next); next = at + gap; if (at > now) await new Promise((r) => setTimeout(r, at - now)) }
}
/** How fast this account may send. A part is left for the older system, which shares the account. */
export function speed(a: Account): () => Promise<number> {
  let known = { at: 0, rate: Promise.resolve(1) }
  return () => {
    if (Date.now() - known.at > 36e5) known = { at: Date.now(), rate: ses(a, 'GET', 'account').then((r) => Math.max(1, Math.floor(Number(r.SendQuota?.MaxSendRate ?? 1) * 0.8)), (e) => { console.error('Amazon did not say how fast it may send:', (e as Error).message); known.at = Date.now() - 55 * 6e4; return 5 }) }
    return known.rate
  }
}
/** `home`: our own domain. When that is refused nothing can leave, so everything waits; a studio's own domain stops only itself. */
export function sender(a: Account, home: string, turn = pace(speed(a))): Provider {
  return async (m) => {
    const data = (await raw(m)).toString('base64')
    await turn()
    try {
      const r = await ses(a, 'POST', 'outbound-emails', { FromEmailAddress: m.from.email, Destination: { ToAddresses: [m.to] }, Content: { Raw: { Data: data } }, ConfigurationSetName: SET, ...(m.key ? { EmailTags: [{ Name: 'key', Value: m.key }] } : {}) }, m.attachments ? 6e4 : 15e3)
      return messageId(String(r.MessageId), a.region)
    } catch (e) {
      if (!(e instanceof AwsError)) { const code = (e as any)?.cause?.code ?? (e as any)?.cause?.errors?.[0]?.code; throw OFFLINE.includes(code) ? new Busy(`Amazon cannot be reached: ${code}`) : new Unsure((e as Error).message) }
      const failed = (/failed the check[^:]*:\s*(.*)/is.exec(e.message)?.[1] ?? '').toLowerCase().split(/[\s,]+/), from = m.from.email.toLowerCase(), host = from.split('@')[1], ours = failed.includes(from) || failed.includes(host) || e.kind === 'MailFromDomainNotVerifiedException'
      if (ours && host !== home) throw new Unready(e.message) // the round over the domains moves this studio back to ours
      if (ours || [401, 403, 429].includes(e.status) || ['AccountSuspendedException', 'SendingPausedException', 'TooManyRequestsException', 'LimitExceededException'].includes(e.kind)) throw new Busy(e.message)
      throw e.status >= 400 && e.status < 500 && e.status !== 408 ? new Refused(e.message) : new Unsure(e.message)
    }
  }
}

/* What Amazon tells us */
type Notice = { Type: string; MessageId: string; TopicArn: string; Message: string; Timestamp: string; Subject?: string; Token?: string; SubscribeURL?: string; Signature: string; SignatureVersion: string; SigningCertURL: string }
/** Only Amazon's own host, exactly. The address is written by whoever sends the notice. */
const theirs = (url: unknown, region: string, cert: boolean) => { if (typeof url !== 'string' || url.length > 2000 || !URL.canParse(url)) return false; const u = new URL(url); return u.origin === `https://sns.${region}.amazonaws.com` && !u.username && !u.password && !url.includes('#') && (!cert || (!url.includes('?') && /^\/[\w-]+\.pem$/.test(u.pathname))) }
const page = async (url: string) => { const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1e4) }); if (!r.ok) throw new Error(`Amazon SNS ${r.status}`); return (await r.text()).slice(0, 2e4) }

/** Reads a notice only when Amazon signed it, for our own topic. */
export function reader(a: Account, get: (url: string) => Promise<string> = page) {
  const keys = new Map<string, Promise<{ key: KeyObject; from: number; to: number }>>(), topic = topicOf(a)
  return async (body: Buffer): Promise<Notice | undefined> => {
    let n: Notice
    try { n = JSON.parse(body.toString()) } catch { return }
    if (!n || typeof n !== 'object' || !['Type', 'MessageId', 'TopicArn', 'Message', 'Timestamp', 'Signature', 'SigningCertURL'].every((k) => typeof n[k as keyof Notice] === 'string')) return
    if (n.TopicArn !== topic || !['1', '2'].includes(n.SignatureVersion) || !theirs(n.SigningCertURL, a.region, true)) return
    const url = n.SigningCertURL
    if (!keys.has(url)) { if (keys.size > 8) keys.clear(); const k = get(url).then((pem) => { const c = new X509Certificate(pem); return { key: createPublicKey(c.publicKey.export({ type: 'spki', format: 'pem' })), from: Date.parse(c.validFrom), to: Date.parse(c.validTo) } }); keys.set(url, k); k.catch(() => keys.delete(url)) }
    const c = await keys.get(url)!, signed = (n.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']).filter((k) => n[k as keyof Notice] !== undefined).map((k) => `${k}\n${n[k as keyof Notice]}\n`).join('')
    if (Date.now() < c.from || Date.now() > c.to) return
    return createVerify(n.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(signed).verify(c.key, n.Signature, 'base64') ? n : undefined
  }
}

const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x : x?.emailAddress)).filter((x): x is string => typeof x === 'string')
/** One event of Amazon as reports of ours. An address that Amazon itself keeps back proves nothing about this studio, so nobody is blocked for it. */
export function reportsOf(e: Record<string, any>, region: string): Report[] {
  const kept = e.bounce?.bounceSubType === 'OnAccountSuppressionList' || e.complaint?.complaintSubType === 'OnAccountSuppressionList'
  const [kind, who]: [Report['kind'] | undefined, string[]] = ({
    Send: ['accepted', list(e.mail?.destination)], Delivery: ['delivered', list(e.delivery?.recipients)], Reject: ['soft', list(e.mail?.destination)],
    Bounce: [e.bounce?.bounceType === 'Permanent' && !kept ? 'bounce' : 'soft', list(e.bounce?.bouncedRecipients)], Complaint: [kept ? 'soft' : 'spam', list(e.complaint?.complainedRecipients)],
  } as Record<string, [Report['kind'], string[]]>)[e.eventType] ?? [undefined, []]
  const id = messageId(String(e.mail?.messageId ?? ''), region), key = e.mail?.tags?.key?.[0]
  return kind ? who.map((email) => ({ id, email, kind, ...(typeof key === 'string' ? { key } : {}) })) : []
}

/* Mail that arrives */
const KEY = /^in\/[\w-]{10,200}$/, BIG = 30 * 2 ** 20
/** Addresses of ours that people write to about Laiby itself. They reach the people who run it. */
export const DESK = ['info', 'support', 'postmaster', 'abuse', 'security', 'hostmaster', 'webmaster']
export type Post = { /** Deals with one notice. False when Amazon did not sign it. */ hear(body: Buffer, on: Listener): Promise<boolean>; /** Takes in what was left in the store, in case its notice never came. */ sweep(on: Listener): Promise<void> }
export type Listener = { deps: Deps; /** The mailbox behind info@ and support@. */ desk: string; heard: (tenant?: string) => void }

export function mailbox(a: Account, know = reader(a), get: (url: string) => Promise<string> = page): Post {
  let busy = 0; const held = new Map<string, number>(), line: (() => void)[] = []
  /** A few at a time: each mail is held in memory while it is read. */
  const turn = async <T>(f: () => Promise<T>): Promise<T> => { if (busy >= 3) await new Promise<void>((r) => line.push(r)); else busy++; try { return await f() } finally { const next = line.shift(); if (next) next(); else busy-- } }
  /** False when there is no room now: the mail then stays in the store. */
  async function desk(mime: Buffer, at: string, key: string, on: Listener): Promise<boolean> {
    const m = await read(mime), now = on.deps.now?.() ?? new Date(), home = on.deps.domain
    if (!m || m.from.endsWith('@' + home)) return true
    const room = await on.deps.db.system(async (q) => {
      await q("select pg_advisory_xact_lock(hashtext('desk'))")
      if ((await q("select 1 from outbox where kind = 'desk' and mail->>'key' = $1", [key])).length) return true // passed on already
      const [n] = await q("select count(*)::int as n from outbox where kind = 'desk' and created_at > $1", [new Date(now.getTime() - 36e5)])
      if (n.n >= 30) return false
      await enqueue(q, null, 'desk', { ...toOwner({ name: 'Laiby', email: `laiby@${home}` }, on.desk, `${at}: ${m.subject}`, `${m.text}\n\n---\nנשלח אל ${at} מאת ${m.from}. לא נבדק מי באמת שלח. קבצים מצורפים, אם היו, לא הועברו.`, { name: m.name, email: m.from }), key }, now)
      return true
    })
    on.heard()
    return room
  }
  const take = (key: string, to: string[] | undefined, on: Listener, drop = false) => turn(async () => {
    const url = storeOf(a) + key
    let r: Response
    try { r = await ask(a, 's3', { url, wait: 6e4 }) } catch (e) { if (e instanceof AwsError && e.status === 404) return; throw e } // dealt with already
    if (drop || Number(r.headers.get('content-length') ?? 0) > BIG) { await r.body?.cancel(); console.error(`mail ${key} was not taken in: ${drop ? 'a virus was found' : 'too large'}`) }
    else {
      const mime = Buffer.from(await r.arrayBuffer()), first = mime.subarray(0, 8000).toString('latin1')
      // Without its notice, Amazon's verdict is known only from the lines it wrote on top.
      if (/^X-SES-Virus-Verdict:\s*FAIL/im.test(first)) { console.error(`mail ${key} was not taken in: a virus was found`); await ask(a, 's3', { method: 'DELETE', url }); return }
      // The first lines are Amazon's own, and name the address the mail was sent to.
      const top = /^Received:[^\n]*(?:\r?\n[ \t][^\n]*)*/im.exec(first)?.[0] ?? '', named = /\sfor\s+<?([^\s<>;]+@[^\s<>;]+)>?\s*;/i.exec(top)?.[1]
      const letter = to ?? named ? undefined : await read(mime), all = [...new Set((to ?? (named ? [named] : [...(letter?.to ?? []), ...(letter?.cc ?? [])])).map((x) => x.toLowerCase()))].slice(0, 20)
      const ours = all.filter((at) => { const [local, host] = at.split('@'); return host === on.deps.domain && DESK.includes(local) })
      if (ours.length && !(await desk(mime, ours.join(', '), key.slice(INBOX.length), on))) { if (held.size > 5000) held.clear(); held.set(key, Date.now() + 18e5); return }
      for (const at of all) if (!ours.includes(at)) await receive(on.deps, at, mime)
    }
    await ask(a, 's3', { method: 'DELETE', url }); held.delete(key)
  })
  return {
    async hear(body, on) {
      const n = await know(body)
      if (!n) return false
      if (n.Type === 'SubscriptionConfirmation') { if (!theirs(n.SubscribeURL, a.region, false)) return false; await get(n.SubscribeURL!); console.log('Amazon is now connected to this server'); return true }
      if (n.Type !== 'Notification') return true
      let e: Record<string, any>
      try { e = JSON.parse(n.Message) } catch { return true } // Amazon's "it works" notice is plain text
      if (e?.notificationType === 'Received') {
        const at = e.receipt?.action
        if (at?.type === 'S3' && at.bucketName === bucketOf(a) && KEY.test(at.objectKey)) await take(at.objectKey, list(e.receipt.recipients), on, e.receipt.virusVerdict?.status === 'FAIL')
        return true
      }
      for (const r of e && typeof e === 'object' ? reportsOf(e, a.region) : []) on.heard(await report(on.deps.db, r, on.deps.now?.() ?? new Date()))
      return true
    },
    async sweep(on) {
      const old = Date.now() - 6e5
      // By name, not by age. A page full of mail that waits for room must not hide the rest.
      for (let page = 0, from = ''; page < 20; page++) {
        const xml = await (await ask(a, 's3', { url: `${storeOf(a)}?list-type=2&max-keys=200&prefix=${encodeURIComponent(INBOX)}${from && '&start-after=' + encodeURIComponent(from)}` })).text()
        for (const [, item] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
          const key = /<Key>([^<]+)/.exec(item)?.[1] ?? '', at = Date.parse(/<LastModified>([^<]+)/.exec(item)?.[1] ?? '')
          from = key || from
          if (KEY.test(key) && at < old && !((held.get(key) ?? 0) > Date.now())) await take(key, undefined, on).catch((e) => console.error(`mail ${key}:`, (e as Error).message)) // one that cannot be read must not hold up the rest
        }
        if (!/<IsTruncated>true/.test(xml)) break
      }
    },
  }
}

/* The studios' domains */
export const inboundOf = (region: string) => `inbound-smtp.${region}.amazonaws.com`
/** The records one domain needs. `mx`: the server its mail goes to now. */
export function linesOf(domain: string, r: Record<string, any>, region: string, seen: { mx: boolean; dkim: boolean[] }): Line[] {
  const d = r.DkimAttributes ?? {}, zone = d.SigningHostedZone || 'dkim.amazonses.com'
  return [{ type: 'MX', name: domain, value: inboundOf(region), priority: 10, ok: seen.mx }, ...((d.Tokens ?? []) as string[]).map((t, i): Line => ({ type: 'CNAME', name: `${t}._domainkey.${domain}`, value: `${t}.${zone}`, ok: d.Status === 'SUCCESS' || !!seen.dkim[i] })), { type: 'TXT', name: '_dmarc.' + domain, value: 'v=DMARC1; p=none', ok: false }]
}
const there = async (a: Account, domain: string) => { try { return await ses(a, 'GET', 'identities/' + domain) } catch (e) { if (e instanceof AwsError && e.status === 404) return undefined; throw e } }
/** The account is shared. A domain that another system opened there, or a name below it, is never touched for a studio. */
async function foreign(a: Account, domain: string): Promise<boolean> { for (let d = domain; d.includes('.'); d = d.slice(d.indexOf('.') + 1)) { const r = await there(a, d); if (r && r.ConfigurationSetName !== SET) return true } return false }
/** Amazon stops looking for the records after three days. This starts it again. */
export async function wake(a: Account, domain: string, r: Record<string, any>): Promise<Record<string, any>> {
  if (r.DkimAttributes?.Status !== 'FAILED') return r
  await ses(a, 'PUT', `identities/${domain}/dkim/signing`, { SigningAttributesOrigin: 'AWS_SES', SigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' } })
  return ses(a, 'GET', 'identities/' + domain)
}
let turn: Promise<unknown> = Promise.resolve()
/** The rule that takes mail in names Laiby's domains one by one, so mail of the other system in the account never reaches it. `make` is for the setup. */
export function takeIn(a: Account, domain: string, make = false): Promise<void> {
  const go = turn.then(async () => {
    const active = /<Metadata>.*?<Name>([^<]+)/s.exec(await form(a, 'ses', { Action: 'DescribeActiveReceiptRuleSet' }))?.[1], set = active ?? SET
    let now: string | undefined
    try { now = await form(a, 'ses', { Action: 'DescribeReceiptRule', RuleSetName: set, RuleName: RULE }) } catch (e) { if (!(e instanceof AwsError && ['RuleDoesNotExist', 'RuleSetDoesNotExist'].includes(e.kind))) throw e }
    const had = [.../<Recipients>(.*?)<\/Recipients>/s.exec(now ?? '')?.[1].matchAll(/<member>([^<]+)/g) ?? []].map((m) => m[1].trim())
    if (now && had.includes(domain) && !make) return
    if ((!now || !active) && !make) throw new Error('the rule for arriving mail is missing: run amazon-setup.ts')
    if (!active) { try { await form(a, 'ses', { Action: 'CreateReceiptRuleSet', RuleSetName: SET }) } catch (e) { if (!(e instanceof AwsError && e.kind === 'AlreadyExists')) throw e } }
    const rule = (names: string[]) => ({ RuleSetName: set, 'Rule.Name': RULE, 'Rule.Enabled': 'true', 'Rule.ScanEnabled': 'true', 'Rule.TlsPolicy': 'Optional', ...Object.fromEntries(names.map((d, i) => [`Rule.Recipients.member.${i + 1}`, d])), 'Rule.Actions.member.1.S3Action.BucketName': bucketOf(a), 'Rule.Actions.member.1.S3Action.ObjectKeyPrefix': INBOX, 'Rule.Actions.member.1.S3Action.TopicArn': topicOf(a) })
    await form(a, 'ses', { Action: now ? 'UpdateReceiptRule' : 'CreateReceiptRule', ...rule([...new Set([...had, domain])]) })
    if (!active) await form(a, 'ses', { Action: 'SetActiveReceiptRuleSet', RuleSetName: SET })
  })
  turn = go.catch(() => {})
  return go
}
/** Opens a domain, or returns the one that is there. */
export async function identity(a: Account, domain: string): Promise<Record<string, any>> {
  try { await ses(a, 'POST', 'identities', { EmailIdentity: domain, DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' }, ConfigurationSetName: SET }) } catch (e) { if (!(e instanceof AwsError && e.kind === 'AlreadyExistsException')) throw e; return ses(a, 'GET', 'identities/' + domain) }
  await ses(a, 'PUT', `identities/${domain}/feedback`, { EmailForwardingEnabled: false }) // the reports come to the server, not by mail
  return ses(a, 'GET', 'identities/' + domain)
}
export function amazonCarriers(a: Account, resolver?: Resolver): Carriers {
  const same = (x: unknown, y: string) => String(x).toLowerCase().replace(/\.$/, '') === y
  async function lines(domain: string, r: Record<string, any>) {
    const bare = linesOf(domain, r, a.region, { mx: false, dkim: [] })
    if (!bare.some((l) => l.type === 'CNAME')) throw new Error('Amazon gave no records')
    const [mx, ...dkim] = await Promise.all([look(resolver, domain, 'MX').then((all) => all.length > 0 && all.every((m) => same(m.exchange, inboundOf(a.region)))), ...bare.filter((l) => l.type === 'CNAME').map((l) => look(resolver, l.name, 'CNAME').then((all) => all.some((v) => same(v, l.value))))])
    return linesOf(domain, r, a.region, { mx, dkim })
  }
  return {
    open: async (domain) => { if (await foreign(a, domain)) throw new Error('this domain belongs to another system in the account'); return lines(domain, await identity(a, domain)) },
    mine: (host) => same(host, inboundOf(a.region)),
    async check(domain) {
      let r = await there(a, domain)
      if (r?.ConfigurationSetName !== SET) return { ok: false, lines: [] }
      r = await wake(a, domain, r)
      const all = await lines(domain, r)
      return { ok: r.VerifiedForSendingStatus === true && r.DkimAttributes?.Status === 'SUCCESS' && all[0].ok, lines: all }
    },
    route: (domain) => takeIn(a, domain),
  }
}
