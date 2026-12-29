/** A studio's own domain. Nobody can connect a domain that is not theirs, no mail leaves from one that is not verified,
    and when a domain stops working the studio goes back to ours without anyone touching anything. */
import { isYoung } from './opening.ts'
import { randomBytes } from 'node:crypto'
import { promises as dns } from 'node:dns'
import { besideOf, cleanDomain, domainError, type Line, type OwnDomain } from '../../app/src/data/domain.ts'
import type { Database, Q, Row } from './db.ts'
import type { Resolver } from './inbound.ts'
import { enqueue, toOwner } from './mail.ts'
import { Problem, studio } from './studio.ts'

/** The two services that carry the mail. `check` asks them to look at the DNS again. */
export type Carriers = { open(domain: string): Promise<Line[]>; check(domain: string): Promise<{ ok: boolean; lines: Line[] }>; route(domain: string): Promise<void>; /** Whether mail to this server already comes to us. */ mine?(host: string): boolean }
type Site = { /** Who asks, for the record. */ by?: string; db: Database; home: string; carriers: Carriers; resolver?: Resolver }

const REST = 6 * 36e5, TRIES = 10
const full = (name: string, domain: string) => { const n = name.trim().toLowerCase().replace(/\.$/, ''); return !n || n === '@' ? domain : n === domain || n.endsWith('.' + domain) ? n : `${n}.${domain}` }
/** Nothing there is an answer; a DNS that does not reply is not. */
export async function look(resolver: Resolver | undefined, name: string, type: string): Promise<any[]> {
  try { return await (resolver ?? dns.resolve as unknown as Resolver)(name, type) } catch (e) { if (['ENOTFOUND', 'ENODATA'].includes((e as { code?: string }).code ?? '')) return []; throw e }
}
const texts = async (r: Resolver | undefined, name: string) => ((await look(r, name, 'TXT')) as string[][]).map((t) => t.join(''))

/** Only one SPF record may exist, and one that is there protects other mail of the owner. So all of them become one line that extends it, never replaces it.
    A DMARC policy that is already there is the owner's own, and stays. */
async function besides(r: Resolver | undefined, domain: string, lines: Line[]): Promise<Line[]> {
  const isSpf = (l: Line) => l.type === 'TXT' && /^v=spf1\b/i.test(l.value), [here, dmarc] = await Promise.all([texts(r, domain), texts(r, '_dmarc.' + domain)])
  const spf = here.find((t) => /^v=spf1\b/i.test(t)), adds = [...new Set(lines.filter(isSpf).flatMap((l) => l.value.match(/include:\S+/gi) ?? []))], missing = adds.filter((a) => !spf?.split(/\s+/).includes(a)).join(' ')
  let done = false
  return lines.flatMap((l): Line[] => {
    if (l.name === '_dmarc.' + domain && !l.ok && dmarc.some((t) => /^v=DMARC1\b/i.test(t))) return [{ ...l, ok: true }]
    if (!isSpf(l) || !adds.length) return [l]
    if (done) return []
    done = true
    return [spf ? { type: 'TXT', name: domain, value: missing ? spf.replace(/^v=spf1/i, `v=spf1 ${missing}`) : spf, ok: !missing, ...(missing ? { edit: true } : {}) } : { type: 'TXT', name: domain, value: `v=spf1 ${missing} ~all`, ok: false }]
  })
}
const own = (domain: string, proof: string, ok = false): Line => ({ type: 'TXT', name: '_laiby.' + domain, value: 'laiby=' + proof, ok })

export async function ownDomain(q: Q): Promise<OwnDomain | undefined> {
  const [d] = await q("select domain, status, lines, checked_at from domains where status <> 'off'")
  return d && { domain: d.domain, status: d.status, lines: d.lines, ...(d.checked_at ? { checked: d.checked_at.toISOString() } : {}) }
}
const log = (q: Q, tenant: string, actor: string, action: string, detail: object, now: Date) => q('insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $3, $4, $5)', [tenant, now, actor, action, JSON.stringify(detail)])
const current = async (site: Site, tenant: string) => (await site.db.tenant(tenant, (q) => q("select * from domains where status <> 'off'")))[0] as Row | undefined
const taken = async (site: Site, tenant: string, domain: string) => (await site.db.system((q) => q("select 1 from domains where domain = $1 and tenant_id <> $2 and status = 'active'", [domain, tenant]))).length > 0
const TAKEN = 'הדומיין מחובר לחשבון אחר'

export async function connect(site: Site, tenant: string, raw: unknown, now: Date) {
  const domain = cleanDomain(typeof raw === 'string' ? raw.slice(0, 300) : ''), bad = domainError(domain, site.home), was = await current(site, tenant)
  if (bad) throw new Problem(bad)
  if (was?.domain === domain) return
  if (was && was.status !== 'waiting') throw new Problem(`קודם צריך לנתק את ${was.domain}`)
  if (await taken(site, tenant, domain)) throw new Problem(TAKEN)
  // New businesses share a small count: each try takes a place in our account at the mail service.
  if ((await site.db.system(async (q) => ((await isYoung(q, tenant)) ? (await q("select count(*)::int as n from audit a join tenants t on t.id = a.tenant_id where a.action = 'domain.connect' and a.at > $1 and t.self and not t.trusted", [new Date(now.getTime() - 864e5)]))[0].n : 0))) >= 100) throw new Problem('חוברו היום הרבה דומיינים. אפשר לנסות שוב מחר', 429)
  // Every try opens the domain at two services, so tries are counted before anything is asked of them.
  await site.db.tenant(tenant, async (q) => {
    await q('select pg_advisory_xact_lock(hashtext($1))', ['domain ' + tenant])
    const [n] = await q("select count(*)::int as n from audit where action = 'domain.connect' and at > $1", [new Date(now.getTime() - 864e5)])
    if (n.n >= ((await isYoung(q, tenant)) ? 3 : TRIES)) throw new Problem('נעשו הרבה ניסיונות היום. אפשר לנסות שוב מחר', 429)
    await log(q, tenant, site.by ?? 'owner', 'domain.connect', { domain }, now)
  })
  let mx: { exchange: string }[]
  try { mx = await look(site.resolver, domain, 'MX') } catch { throw new Problem('לא הצלחנו לבדוק את הדומיין. אפשר לנסות שוב בעוד רגע', 503) }
  // Taking over the MX would stop the owner's existing mailboxes.
  if (mx.some((m) => m.exchange && !(site.carriers.mine ?? ((h) => /(^|\.)mailgun\.org\.?$/i.test(h)))(m.exchange))) throw new Problem(`ב־${domain} כבר יש תיבות מייל. כדי שימשיכו לעבוד, מחברים ללייבי את ${besideOf(domain)}`)
  let lines: Line[]
  try { lines = await besides(site.resolver, domain, await site.carriers.open(domain)) } catch (e) { console.error(`domain ${domain}:`, (e as Error).message); throw new Problem('שירות המייל לא קיבל את הדומיין. אפשר לנסות שוב בעוד כמה דקות', 502) }
  await site.db.tenant(tenant, async (q) => {
    await q("delete from domains where status = 'waiting' and active_at is null"); await q("update domains set status = 'off' where status = 'waiting'")
    const proof = randomBytes(16).toString('hex'), [d] = await q("insert into domains (tenant_id, domain, status, proof, created_at) values ($1, $2, 'waiting', $3, $4) on conflict (tenant_id, domain) do update set status = 'waiting', fails = 0, checked_at = null returning proof", [tenant, domain, proof, now])
    await q('update domains set lines = $2 where domain = $1', [domain, JSON.stringify([own(domain, d.proof), ...lines])])
  })
}

/** Looks at the DNS again and changes the state by what is there. Throws when a service did not answer, and then nothing changes. */
export async function check(site: Site, tenant: string, now: Date, actor: 'owner' | 'system' = 'owner'): Promise<void> {
  const d = await current(site, tenant)
  if (!d) throw new Problem('אין דומיין לבדיקה', 404)
  if (actor === 'owner' && d.checked_at && now.getTime() - d.checked_at.getTime() < 5000) return
  // The name servers of this domain refuse to answer: seen by our own rounds, that is a miss like any other.
  const dead = (e: unknown) => { if (actor === 'system' && (e as { code?: string }).code === 'ESERVFAIL') return undefined; throw e }
  let ok: boolean, lines: Line[]
  try {
    const [seen, proof] = await Promise.all([site.carriers.check(d.domain), texts(site.resolver, '_laiby.' + d.domain).catch(dead)]), proven = !!proof?.includes('laiby=' + d.proof)
    // A service that no longer knows the domain has no records to show. The ones we have are then all missing.
    const there = seen.lines.length ? seen.lines : (d.lines as Line[]).slice(1).map((l) => ({ ...l, ok: false }))
    ok = seen.ok && proven; lines = [own(d.domain, d.proof, proven), ...(seen.lines.length ? (await besides(site.resolver, d.domain, there).catch(dead)) ?? there : there)]
  } catch (e) { if (actor === 'system') throw e; console.error(`domain ${d.domain}:`, (e as Error).message); throw new Problem('הבדיקה לא הושלמה. אפשר לנסות שוב בעוד רגע', 502) }
  if (ok && await taken(site, tenant, d.domain)) throw new Problem(TAKEN)
  // The domain changed hands: whoever proves it now has it, and a studio that lost it no longer gets its mail.
  if (ok) await site.db.system(async (q) => { for (const o of await q("update domains set status = 'off', active_at = null, routed = false where domain = $1 and tenant_id <> $2 and status <> 'active' and active_at is not null returning tenant_id", [d.domain, tenant])) await log(q, o.tenant_id, 'system', 'domain.moved', { domain: d.domain }, now) })
  if (ok && !d.routed) { await site.carriers.route(d.domain); await site.db.tenant(tenant, (q) => q('update domains set routed = true where domain = $1', [d.domain])) }
  const lost = await site.db.tenant(tenant, async (q) => {
    // One miss can be a slow DNS. Two, hours apart, are not.
    const fails = ok ? 0 : actor === 'system' || d.status === 'lost' ? d.fails + 1 : d.fails, status = ok ? 'active' : d.status === 'active' && fails >= 2 ? 'lost' : d.status
    const [c] = await q("update domains set status = $2, lines = $3, fails = $4, checked_at = $5, active_at = case when $2 = 'active' then coalesce(active_at, $5) else active_at end where domain = $1 and status = $6 returning 1", [d.domain, status, JSON.stringify(lines), fails, now, d.status])
    if (!c || status === d.status) return
    await log(q, tenant, actor, 'domain.' + status, { domain: d.domain }, now)
    if (status !== 'lost') return
    const s = await studio(q, tenant, site.home)
    await enqueue(q, tenant, 'domain', toOwner({ name: 'Laiby', email: `${s.handle}@${site.home}` }, s.owner, `הדומיין ${d.domain} הפסיק לעבוד`, `הרשומות של ${d.domain} חסרות או שהשתנו, ולכן המיילים יוצאים בינתיים מהכתובת ${s.handle}@${site.home}. שום דיוור לא נעצר.\n\nבמסך ״דומיין״ ב־Laiby רואים איזו רשומה חסרה. כדאי לבדוק גם שהדומיין חודש.`), now)
    return true
  }).catch((e) => { throw (e as { code?: string }).code === '23505' ? new Problem(TAKEN) : e })
  // What still waits under the lost name leaves from ours.
  if (lost) for (const f of ['from', 'replyTo']) await site.db.system((q) => q(`update outbox set mail = jsonb_set(mail, '{${f},email}', to_jsonb(split_part(mail->'${f}'->>'email', '@', 1) || '@' || $3::text)) where tenant_id = $1 and status = 'queued' and split_part(mail->'${f}'->>'email', '@', 2) = $2`, [tenant, d.domain, site.home]))
}
/** Taking a domain off. Mail to its addresses still comes in while its DNS points here. */
export const disconnect = (site: Pick<Site, 'db' | 'by'>, tenant: string, now: Date) => site.db.tenant(tenant, async (q) => {
  await q("delete from domains where status = 'waiting' and active_at is null")
  const [d] = await q("update domains set status = 'off' where status <> 'off' returning domain")
  await log(q, tenant, site.by ?? 'owner', 'domain.off', { domain: d?.domain ?? '' }, now)
})
/** Looks at every connected domain a few times a day, and more often at one that only waits for the final approval. Returns the studios whose state may have changed. */
export async function recheck(site: Site, now: Date): Promise<string[]> {
  const due = await site.db.system((q) => q("select tenant_id, domain from domains where (status in ('active', 'lost') and checked_at < $1) or (status = 'waiting' and checked_at < $2 and created_at > $3 and not exists (select 1 from jsonb_array_elements(lines) l where not (l->>'ok')::boolean)) order by checked_at limit 50", [new Date(now.getTime() - REST), new Date(now.getTime() - 6e5), new Date(now.getTime() - 7 * 864e5)])), out: string[] = []
  for (const d of due) try { await check(site, d.tenant_id, now, 'system'); out.push(d.tenant_id) } catch (e) {
    console.error(`domain ${d.domain} was not checked:`, (e as Error).message)
    // Next round, not next minute: domains that keep failing must not keep the others from their turn.
    await site.db.system((q) => q('update domains set checked_at = $3 where tenant_id = $1 and domain = $2', [d.tenant_id, d.domain, now]))
  }
  return out
}

/* The services */
type Said = Record<string, any>
const call = async (url: string, init: RequestInit): Promise<{ status: number; data: Said }> => { const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20e3) }), data = (await r.json().catch(() => ({}))) as Said; if (r.status === 429 || r.status >= 500 || r.status === 401 || r.status === 403) throw new Error(`${new URL(url).host} ${r.status}: ${JSON.stringify(data).slice(0, 200)}`); return { status: r.status, data } }
/** Without Amazon: Brevo sends, Mailgun receives, so both must know the domain. */
export function carriers(o: { brevoKey: string; mailgunKey: string; region: 'eu' | 'us'; base: string }): Carriers {
  const B = 'https://api.brevo.com/v3/senders/domains', M = o.region === 'us' ? 'https://api.mailgun.net' : 'https://api.eu.mailgun.net'
  const bh = { 'api-key': o.brevoKey, 'content-type': 'application/json', accept: 'application/json' }, mh = { authorization: 'Basic ' + Buffer.from('api:' + o.mailgunKey).toString('base64') }
  const sending = (domain: string, r: Said): Line[] => Object.values((r.dns_records ?? {}) as Record<string, Said | null>).flatMap((x) => (x?.value && ['TXT', 'CNAME'].includes(String(x.type).toUpperCase()) ? [{ type: String(x.type).toUpperCase() as Line['type'], name: full(String(x.host_name ?? ''), domain), value: String(x.value), ok: x.status === true }] : []))
  const receiving = (domain: string, r: Said): Line[] => [
    ...((r.receiving_dns_records ?? []) as Said[]).filter((x) => x.record_type === 'MX').map((x): Line => ({ type: 'MX', name: domain, value: String(x.value), priority: Number(x.priority ?? 10), ok: x.valid === 'valid' })),
    // Mailgun's third kind, a CNAME for counting clicks, is not used.
    ...((r.sending_dns_records ?? []) as Said[]).filter((x) => x.record_type === 'TXT').map((x): Line => ({ type: 'TXT', name: full(String(x.name ?? ''), domain), value: String(x.value), ok: x.valid === 'valid' })),
  ]
  const need = (lines: Line[], who: string) => { if (!lines.length) throw new Error(`${who} gave no records`); return lines }
  const atBrevo = async (domain: string) => { const r = await call(`${B}/${domain}`, { headers: bh }); if (r.status === 404) return undefined; if (r.status !== 200) throw new Error(`Brevo ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`); return r.data }
  return {
    async open(domain) {
      // "Already there" is fine: the owner tries again, or comes back. The records are then read.
      await call(B, { method: 'POST', headers: bh, body: JSON.stringify({ name: domain }) })
      let m = await call(`${M}/v4/domains/${domain}`, { headers: mh })
      if (m.status === 404) m = await call(`${M}/v4/domains`, { method: 'POST', headers: mh, body: new URLSearchParams({ name: domain }) })
      if (m.status !== 200) throw new Error(`Mailgun ${m.status}: ${JSON.stringify(m.data).slice(0, 200)}`)
      return [...need(sending(domain, (await atBrevo(domain)) ?? {}), 'Brevo'), ...need(receiving(domain, m.data), 'Mailgun')]
    },
    async check(domain) {
      await call(`${B}/${domain}/authenticate`, { method: 'PUT', headers: bh }) // refused while records are missing; the state is read next
      const [b, m] = await Promise.all([atBrevo(domain), call(`${M}/v4/domains/${domain}/verify`, { method: 'PUT', headers: mh })])
      if (!b || m.status === 404) return { ok: false, lines: [] }
      if (m.status !== 200) throw new Error(`Mailgun ${m.status}: ${JSON.stringify(m.data).slice(0, 200)}`)
      const r = receiving(domain, m.data)
      return { ok: b.authenticated === true && m.data.domain?.state === 'active' && r.some((l) => l.type === 'MX') && r.every((l) => l.type !== 'MX' || l.ok), lines: [...need(sending(domain, b), 'Brevo'), ...need(r, 'Mailgun')] }
    },
    async route(domain) {
      const r = await call(`${M}/v3/routes`, { method: 'POST', headers: mh, body: new URLSearchParams([['priority', '20'], ['description', 'Laiby ' + domain], ['expression', `match_recipient(".*@${domain.replaceAll('.', '\\.')}$")`], ['action', `forward("${o.base}/hooks/mail/mime")`], ['action', 'stop()']]) })
      if (r.status !== 200) throw new Error(`Mailgun route ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`)
    },
  }
}
