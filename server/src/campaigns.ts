/** Mail to many people: planning, sending at the right time, and counting what happened. */
import { randomUUID } from 'node:crypto'
import { resumesAt, slotError } from '../../app/src/data/calendar.ts'
import { contentError, GRACE, subjectIn, withExit } from '../../app/src/data/campaign.ts'
import { localPart } from '../../app/src/data/join.ts'
import { clean } from '../../app/src/data/email.ts'
import type { Action, CampaignAction } from '../../app/src/data/actions.ts'
import type { Campaign, Results } from '../../app/src/data/types.ts'
import type { Block, BlockType } from '../../app/src/workspace/block.ts'
import { isPaused, room } from './opening.ts'
import { needRoom } from './plans.ts'
import type { Database, Q, Row } from './db.ts'
import { attach, Busy, doubt, enqueue, Refused, toOwner, Unready, Unsure, type Provider } from './mail.ts'
import { letterOf } from './render.ts'
import { attachedIn, bytesOf, filesIn, needFiles } from './files.ts'
import { discard, handDraft, purgeDraft, restoreDraft, returnDraft } from './drafts.ts'
import { made, Problem, studio, type Day } from './studio.ts'

const iso = (d: Date) => d.toISOString()

/* The owner's content. Only known fields with sane values are stored. */
const KINDS: BlockType[] = ['subject', 'cover', 'heading', 'text', 'cta', 'button', 'file', 'picture', 'rule', 'gap', 'footer', 'html']
const NUMBERS = { slot: [0, 1000], size: [8, 80], pad: [0, 200], radius: [0, 100], width: [10, 100], height: [0, 400] } as const
const PARTS: BlockType[] = [...KINDS, 'field', 'submit', 'trigger', 'send', 'pause', 'tag', 'notify', 'end'], bad = (why = 'תוכן הדיוור לא תקין'): never => { throw new Problem(why, 400) }
/** `loose` is for a draft: a colour or a size that makes no sense is left out, so one odd value never keeps a draft from being saved. Words and pictures are never left out. */
export function cleanBlocks(raw: unknown, loose = false): Block[] {
  if (!Array.isArray(raw) || raw.length > 200) return bad()
  const odd = () => (loose ? undefined : bad())
  const list = raw.map((r): Block => {
    if (!r || typeof r !== 'object' || !(loose ? PARTS : KINDS).includes(r.type)) return bad()
    const word = (k: string, max: number) => { const v = r[k]; if (v == null) return; if (typeof v !== 'string') return bad(); if (v.length > max) return bad('הדיוור ארוך מדי'); return v.replace(/\u0000/g, '') }
    const src = word('src', 5_000_000), b: Record<string, unknown> = { type: r.type, text: word('text', r.type === 'html' ? 100_000 : r.type === 'subject' ? 250 : 20_000) ?? '', caption: word('caption', 200), file: word('file', 60), rich: word('rich', 100_000), plain: word('plain', 20_000), url: word('url', 2000), fromType: KINDS.includes(r.fromType) ? r.fromType : undefined, ...(loose ? { placeholder: word('placeholder', 500), fieldType: ['text', 'email', 'tel', 'number', 'date'].includes(r.fieldType) ? r.fieldType : undefined, required: r.required === true ? true : undefined } : {}) }
    if (src) { if (!/^\/media\/[\w-]{10,60}$/.test(src)) return bad('התמונה לא הועלתה. אפשר לנסות שוב'); b.src = src }
    for (const k of ['photo', 'bold'] as const) if (typeof r[k] === 'boolean') b[k] = r[k]
    for (const k of ['fg', 'bg'] as const) if (r[k] != null) { if (typeof r[k] === 'string' && /^#[0-9a-f]{6}$/i.test(r[k])) b[k] = r[k]; else odd() }
    if (r.type === 'file' && r.ask === true) b.ask = true
    if (r.align != null) { if (['left', 'center', 'right'].includes(r.align)) b.align = r.align; else odd() }
    for (const [k, [min, max]] of Object.entries(NUMBERS)) if (r[k] != null) { if (typeof r[k] === 'number' && Number.isFinite(r[k])) b[k] = Math.max(min, Math.min(max, r[k])); else odd() }
    return Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) as Block
  })
  return JSON.stringify(list).length > 200_000 ? bad('הדיוור ארוך מדי') : list
}
export function blocksOf(raw: unknown, name: string): Block[] {
  const list = cleanBlocks(raw), why = contentError(list)
  if (why) throw new Problem(why)
  const all = withExit(list, name)
  // Gmail cuts a mail at 102 KB, and the way out is at the end.
  if (Buffer.byteLength(letterOf({ studio: name, address: 'a@a', content: all, base: 'https://' + 'a'.repeat(40) })({ to: '', name: 'א'.repeat(60) }).html) > 95_000) return bad('הדיוור ארוך מדי, ותוכנות מייל יחתכו את סופו')
  return all
}

export const line = (v: unknown, max: number) => { if (typeof v !== 'string' || v.length > max) throw new Problem('ערך לא תקין', 400); return v.replace(/[\u0000\r\n]+/g, ' ').trim() }
export const key = (v: unknown) => { const s = line(v, 80); if (!/^[\w-]+$/.test(s)) throw new Problem('מזהה לא תקין', 400); return s }
export const GONE = 'מצב הדיוור השתנה, והפעולה לא בוצעה'
/** The people of an audience who may get mail right now. A deleted group has none; it never widens to everyone. */
const PEOPLE = "from subscribers s where s.status = 'active' and ($1 = 'all' or exists (select 1 from memberships m join groups g on g.tenant_id = m.tenant_id and g.id = m.group_id where m.tenant_id = s.tenant_id and m.subscriber_id = s.id and m.group_id = $1 and g.deleted_at is null))"
async function audienceOf(q: Q, raw: unknown) {
  const a = line(raw, 80)
  if (!a) throw new Problem('יש לבחור קהל')
  if (!(await q(`select 1 ${PEOPLE} limit 1`, [a])).length) throw new Problem('אין נמענים בקהל הזה')
  return a
}

const STEPS = ['plan', 'move', 'send', 'content', 'unplan', 'discard', 'restoreDraft', 'purgeDraft', 'handDraft', 'returnDraft', 'archive', 'try']
export const isStep = (a: Action): a is CampaignAction => STEPS.includes(a.do)

const OPEN = 100
/** The draft was saved by someone else after the sender looked at it, so what they approved is not what is written now. */
const MOVED = 'הטיוטה השתנתה בינתיים. כדאי לעבור עליה שוב לפני השליחה'
async function seen(q: Q, id: string, rev: unknown) {
  const [c] = await q('select rev from campaigns where id = $1 for update', [id])
  if (c && typeof rev === 'number' && rev !== c.rev) throw new Problem(MOVED, 409)
}
/** Stores the approved mail. A mail that already started can never be written again. */
async function store(q: Q, d: Day, a: { id: string; title: string; content: Block[]; rev?: number }, audience: string, status: 'draft' | 'scheduled', at: Date | null) {
  const s = await studio(q, d.tenant, d.domain), content = blocksOf(a.content, s.name)
  await needFiles(q, d.tenant, content); await seen(q, key(a.id), a.rev)
  const ok = await q(`insert into campaigns (tenant_id, id, title, status, audience, subject, content, at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    on conflict (tenant_id, id) do update set title = excluded.title, status = excluded.status, audience = excluded.audience, subject = excluded.subject, content = excluded.content, at = excluded.at, updated_at = excluded.updated_at, missed = null, hand = null where campaigns.status in ('draft', 'scheduled') and campaigns.deleted_at is null and campaigns.kind is null returning 1`,
  [d.tenant, key(a.id), line(a.title, 300) || subjectIn(content), status, audience, subjectIn(content), JSON.stringify(content), at, d.now])
  if (!ok.length) throw new Problem(GONE, 409)
  const [n] = await q("select count(*)::int as n from campaigns where status in ('scheduled', 'sending')")
  if (n.n > OPEN) throw new Problem('יש יותר מדי דיוורים מתוזמנים. אפשר לבטל חלק מהם')
}
const STOPPED = 'שליחת הדיוורים נעצרה. אפשר לכתוב לתמיכה כדי לחדש אותה'
/** Starts a send: the content is closed and the recipients are written down, in one step. Returns false when the time or the audience does not allow it. */
async function begin(q: Q, d: Day, id: string): Promise<boolean> {
  const [c] = await q("select audience from campaigns where id = $1 and status in ('draft', 'scheduled') for update", [id])
  if (!c || slotError(d.now, d.now) || (await isPaused(q, d.tenant))) return false
  const added = await q(`insert into deliveries (tenant_id, campaign_id, subscriber_id, email, next_at) select s.tenant_id, $2, s.id, s.email, $3 ${PEOPLE} returning 1`, [c.audience, id, d.now])
  if (!added.length) return false
  const [g] = await q('select name from groups where id = $1', [c.audience]), results: Results = { sent: added.length, out: 0, delivered: 0, bounced: 0, replies: 0, removed: 0, complaints: 0 }
  await q("update campaigns set status = 'sending', at = $2, missed = null, audience_name = $3, results = $4 where id = $1", [id, d.now, g?.name ?? null, JSON.stringify(results)])
  return true
}
const countOf = async (q: Q, audience: string): Promise<number> => (await q(`select count(*)::int as n ${PEOPLE}`, [audience]))[0].n
const need = (rows: Row[]) => { if (!rows.length) throw new Problem(GONE, 409) }

/** The owner's own steps. Returns what the log should remember. */
export async function plan(q: Q, d: Day, a: CampaignAction): Promise<object> {
  if ((a.do === 'plan' || a.do === 'move' || a.do === 'send') && (await isPaused(q, d.tenant))) throw new Problem(STOPPED, 403)
  switch (a.do) {
    case 'plan': case 'move': {
      const at = new Date(line(a.at, 40)), closed = Number.isNaN(at.getTime()) || at.getTime() > d.now.getTime() + 400 * 864e5 ? 'המועד לא תקין' : slotError(at, d.now)
      if (closed) throw new Problem(closed)
      const audience = await audienceOf(q, a.audience)
      // By the package as it will be on that day: a trial may end before, and a new month counts anew.
      await needRoom(q, d.tenant, at, await countOf(q, audience))
      if (a.do === 'move') { const r = await q("update campaigns set at = $2, audience = $3, updated_at = $4 where id = $1 and status = 'scheduled' returning title", [key(a.id), at, audience, d.now]); need(r); return { id: a.id, title: r[0].title, audience, at: iso(at) } }
      await store(q, d, a, audience, 'scheduled', at)
      return { id: a.id, title: a.title, audience, at: iso(at) }
    }
    case 'send': {
      const closed = slotError(d.now, d.now)
      if (closed) throw new Problem(closed)
      const audience = await audienceOf(q, a.audience)
      await needRoom(q, d.tenant, d.now, await countOf(q, audience))
      await store(q, d, a, audience, 'draft', null)
      if (!(await begin(q, d, a.id))) throw new Problem(GONE, 409)
      return { id: a.id, title: a.title, audience }
    }
    case 'content': {
      const content = blocksOf(a.content, (await studio(q, d.tenant, d.domain)).name)
      await needFiles(q, d.tenant, content); await seen(q, key(a.id), a.rev)
      need(await q("update campaigns set content = $2, subject = $3, title = $4, updated_at = $5 where id = $1 and status = 'scheduled' returning 1", [key(a.id), JSON.stringify(content), subjectIn(content), line(a.title, 300) || subjectIn(content), d.now]))
      return { id: a.id }
    }
    case 'unplan': need(await q("update campaigns set status = 'draft', at = null, updated_at = $2 where id = $1 and status = 'scheduled' returning 1", [key(a.id), d.now])); return { id: a.id }
    case 'discard': return discard(q, d, a.id)
    case 'restoreDraft': return restoreDraft(q, d, a.id)
    case 'purgeDraft': return purgeDraft(q, a.id)
    case 'handDraft': return handDraft(q, d, a)
    case 'returnDraft': return returnDraft(q, d, a)
    case 'archive': await q("update campaigns set archived = $2 where id = $1 and status = 'sent'", [key(a.id), a.on === true]); return { id: a.id, on: a.on }
    case 'try': {
      const [n] = await q("select count(*)::int as n from audit where action in ('test', 'try') and at > $1", [new Date(d.now.getTime() - 36e5)]), closed = slotError(d.now, d.now)
      if (closed) throw new Problem(closed)
      if (n.n >= 20) throw new Problem('נשלחו הרבה ניסיונות. אפשר לנסות שוב בעוד שעה', 429)
      const s = await studio(q, d.tenant, d.domain), content = blocksOf(a.content, s.name)
      await needFiles(q, d.tenant, content)
      const mail = letterOf({ studio: s.name, address: `${s.handle}@${s.domain}`, exit: `${s.handle}@${s.home}`, content, files: await filesIn(q, d.tenant, content, s), base: d.base ?? '' })({ to: d.by?.email ?? s.owner, name: '' })
      await enqueue(q, d.tenant, 'try', { ...mail, subject: 'בדיקה: ' + mail.subject }, d.now)
      return {}
    }
  }
}
/** A deleted group has no recipients, so its scheduled mail waits for a new choice. */
export const loseGroup = (q: Q, group: string, now: Date) => q("update campaigns set status = 'draft', at = null, audience = '', updated_at = $2 where audience = $1 and status in ('draft', 'scheduled')", [group, now])

/** Campaigns for the screen. Content comes along only while it can still change; the rest is read when it is opened. */
export async function campaigns(q: Q, groups: Set<string>, pieces = false): Promise<(Campaign & { subject: string })[]> {
  const rows = await q("select kind, rev, hand, case when status = 'scheduled' then doc end as doc, id, title, status, archived, audience, audience_name, subject, at, missed, updated_at, created_by, edited_by, edited_at, results, case status when 'draft' then coalesce(doc, content) when 'scheduled' then content end as content from campaigns where deleted_at is null and (kind is not null) = $1 order by updated_at desc limit 2000", [pieces])
  return rows.map((c) => {
    const lost = c.audience !== 'all' && !groups.has(c.audience), past = c.status === 'sent' || c.status === 'sending'
    return { id: c.id, title: c.title, status: c.status, stored: true, rev: c.rev, ...(c.kind ? { kind: c.kind } : {}), ...(c.hand ? { hand: c.hand } : {}), ...(c.doc ? { doc: c.doc } : {}), subject: c.subject, audience: lost && !past ? '' : c.audience, updated: iso(c.updated_at), ...made(c), ...(lost && past && c.audience_name ? { audienceName: c.audience_name } : {}), ...(c.archived ? { archived: true } : {}), ...(c.at ? { at: iso(c.at) } : {}), ...(c.missed ? { missed: iso(c.missed) } : {}), ...(c.content ? { content: c.content } : {}), ...(c.results ? { results: c.results } : {}) }
  })
}
export const contentIn = async (q: Q, id: string) => (await q('select content from campaigns where id = $1', [id]))[0]?.content as Block[] | undefined
/** Which campaigns reached this person. */
export const mailsTo = async (q: Q, person: string) => (await q("select campaign_id from deliveries where subscriber_id = $1 and status in ('sent', 'delivered') order by sent_at desc limit 500", [person])).map((r) => r.campaign_id as string)

/* The worker */
/** Starts every scheduled mail whose time has come. One that cannot start in time returns to draft, and the owner is told by mail. Returns the studios that changed. */
export async function startDue(db: Database, domain: string, now: Date): Promise<string[]> {
  const due = await db.system((q) => q("select tenant_id, id from campaigns where status = 'scheduled' and at <= $1 order by at limit 200", [now])), touched = new Set<string>()
  for (const c of due) try {
    await db.tenant(c.tenant_id, async (q) => {
      const [x] = await q("select title, at, audience from campaigns where id = $1 and status = 'scheduled' and at <= $2 for update skip locked", [c.id, now])
      if (!x) return
      touched.add(c.tenant_id)
      const why = await needRoom(q, c.tenant_id, now, await countOf(q, x.audience)).then(() => '', (e) => { if (e instanceof Problem) return `${e.message}.`; throw e })
      if (!why && now.getTime() - x.at.getTime() <= GRACE && await begin(q, { tenant: c.tenant_id, domain, now }, c.id)) return void await log(q, c.tenant_id, 'started', { id: c.id }, now)
      await q("update campaigns set status = 'draft', missed = at, at = null where id = $1", [c.id])
      const s = await studio(q, c.tenant_id, domain)
      await enqueue(q, c.tenant_id, 'missed', toOwner({ name: 'Laiby', email: `${s.handle}@${domain}` }, s.owner, `הדיוור ״${x.title}״ לא נשלח`, `הדיוור ״${x.title}״ לא נשלח במועד שנקבע, וחזר לטיוטות. ${why ? why + ' ' : ''}אפשר לפתוח את Laiby ולבחור מועד חדש.`), resumesAt(now) ?? now)
      await log(q, c.tenant_id, 'missed', { id: c.id }, now)
    })
  } catch (e) { console.error(`campaign ${c.id} did not start:`, (e as Error).message) }
  return [...touched]
}
const log = (q: Q, tenant: string, action: string, detail: object, at: Date) => q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, 'system', $3, $4)", [tenant, at, action, JSON.stringify(detail)])

const BATCH = 25, LEASE = 2 * 6e4
/** The provider remembers a key for 30 minutes. Within that time a try whose outcome is unknown can safely be repeated; later it is not, because a second copy is worse. */
const SAFE = 25 * 6e4, LIFE = 5 * 864e5 // longer than a festival next to Shabbat
/** Sends the next mails of every running campaign. Returns 'more' while there is work, 'rest' when the provider asks to wait. */
export async function sendSome(db: Database, site: { domain: string; base: string }, send: Provider, clock: () => Date = () => new Date()): Promise<'more' | 'rest' | 'done'> {
  if (resumesAt(clock())) return 'done'
  const running = await db.system((q) => q(`select c.tenant_id, c.id, c.at, c.audience, c.content, t.name, t.handle, coalesce(j.slug, '') as slug, coalesce(o.domain, $2) as domain from campaigns c join tenants t on t.id = c.tenant_id left join domains o on o.tenant_id = c.tenant_id and o.status = 'active' left join joins j on j.tenant_id = c.tenant_id and j.audience = c.audience where c.status = 'sending' and t.paused_at is null and c.id = (
    -- One campaign of each studio per round, so a studio with many cannot hold up the others: the oldest that has something to do.
    select x.id from campaigns x where x.tenant_id = c.tenant_id and x.status = 'sending' and (exists (select 1 from deliveries d where d.tenant_id = x.tenant_id and d.campaign_id = x.id and d.status in ('queued', 'sending') and d.next_at <= $1)
      or not exists (select 1 from deliveries d where d.tenant_id = x.tenant_id and d.campaign_id = x.id and d.status in ('queued', 'sending'))) order by x.at, x.id limit 1) order by c.at`, [clock(), site.domain]))
  let rest = false
  for (const c of running) {
    const now = clock()
    if (rest || resumesAt(now)) break // a day can close in the middle of a send
    const mine = [c.tenant_id, c.id]
    // A new business sends a little more every day. What does not fit today waits, and may wait longer.
    const left = await db.system((q) => room(q, c.tenant_id, now))
    if (now.getTime() - c.at.getTime() > (left ? 3 * LIFE : LIFE)) await db.system((q) => q("update deliveries set status = 'failed', error = 'too late' where tenant_id = $1 and campaign_id = $2 and status = 'queued'", mine))
    // Every copy of a heavy mail is held in memory while it is sent, so fewer go out together.
    const files = await db.system((q) => filesIn(q, c.tenant_id, c.content, c as { handle: string; domain: string })), heavy = attachedIn(c.content, files).reduce((n, f) => n + f.size, 0), full = left?.left === 0, batch = Math.min(left?.left || BATCH, heavy ? Math.max(2, Math.min(BATCH, Math.floor(16e6 / heavy))) : BATCH)
    // Whoever was already tried may have it, and is asked about again whatever the limit is.
    if (full) await db.system((q) => q("update deliveries set next_at = greatest(next_at, $3) where tenant_id = $1 and campaign_id = $2 and status = 'queued' and first_at is null", [...mine, new Date(now.getTime() + 15 * 6e4)]))
    const rows = await db.system((q) => q(`with due as materialized (select subscriber_id as who, status as was from deliveries where tenant_id = $1 and campaign_id = $2 and status in ('queued', 'sending') and next_at <= $3${full ? ' and first_at is not null' : ''} order by next_at, subscriber_id limit ${batch} for update skip locked)
      update deliveries set status = 'sending', tries = tries + 1, next_at = $4, first_at = coalesce(first_at, $3), unsure = unsure or was = 'sending' from due where tenant_id = $1 and campaign_id = $2 and subscriber_id = who returning subscriber_id, key, tries, first_at, unsure`, [...mine, now, new Date(now.getTime() + LEASE)]))
    if (rows.length) {
      // Read at the last moment: someone who left a second ago gets nothing (AC-S4).
      const people = new Map((await db.system((q) => q("select id, email, name from subscribers where tenant_id = $1 and id = any($2) and status = 'active'", [c.tenant_id, rows.map((r) => r.subscriber_id)]))).map((p) => [p.id, p]))
      let stuck = false
      const read = new Map<string, Promise<string | undefined>>(), local = localPart(c.handle, c.slug)
      const write = letterOf({ studio: c.name, address: `${local}@${c.domain}`, exit: `${local}@${site.domain}`, content: c.content, files, base: site.base })
      await Promise.all(rows.map(async (r) => {
        const p = people.get(r.subscriber_id), at = clock()
        // A report can arrive before the answer to the send does, so only a row that is still "sending" changes its status here.
        const done = (status: string, o: { id?: string; error?: string; next?: Date; sure?: boolean; unsure?: boolean } = {}) => db.system((q) => q("update deliveries set status = case when status = 'sending' then $4 else status end, provider_id = coalesce($5, provider_id), error = $6, next_at = coalesce($7, next_at), email = coalesce($8, email), sent_at = case when $4 = 'sent' then coalesce(sent_at, $9) else sent_at end, key = case when $10 then $11 else key end, first_at = case when $10 then null else first_at end, unsure = unsure or $12 where tenant_id = $1 and campaign_id = $2 and subscriber_id = $3",
          [...mine, r.subscriber_id, status, o.id || null, o.error ?? null, o.next ?? null, p?.email ?? null, at, !!o.sure, randomUUID(), !!o.unsure]))
        if (now.getTime() - r.first_at.getTime() > SAFE) return done('failed', { error: 'outcome unknown' }) // a report of delivery still corrects it
        if (!p) return done('cancelled')
        try {
          const { files: along, ...mail } = write({ to: p.email, name: p.name }), attachments = along && await attach(along, (id) => read.get(id) ?? read.set(id, bytesOf(db, c.tenant_id, id)).get(id)!)
          if (along && !attachments) return done('failed', { error: 'file is gone' })
          await done('sent', { id: await send({ ...mail, ...(attachments ? { attachments } : {}), key: r.key }) })
        } catch (e) {
          const error = (e as Error).message.slice(0, 300)
          if (e instanceof Refused) return done('failed', { error })
          if (e instanceof Busy) { rest = true; return done('queued', { error, next: new Date(at.getTime() + 6e4), sure: !r.unsure }) }
          if (e instanceof Unready) { stuck = true; return done('queued', { error, next: new Date(at.getTime() + 10 * 6e4), sure: !r.unsure }) }
          await done('queued', { error, unsure: true, next: new Date(at.getTime() + (e instanceof Unsure ? 10 * 6e4 : 15e3 * 4 ** Math.min(r.tries - 1, 3))) })
        }
      }))
      // The studio's domain does not work: nobody else is asked for until it was looked at.
      if (stuck) { await doubt(db, c.tenant_id, '@' + c.domain); await db.system((q) => q("update deliveries set next_at = greatest(next_at, $3) where tenant_id = $1 and campaign_id = $2 and status = 'queued'", [...mine, new Date(clock().getTime() + 10 * 6e4)])) }
    }
    await db.system((q) => q("update campaigns set dirty = true, status = case when exists (select 1 from deliveries where tenant_id = $1 and campaign_id = $2 and status in ('queued', 'sending')) then status else 'sent' end where tenant_id = $1 and id = $2 and status = 'sending' and ($3 or not exists (select 1 from deliveries where tenant_id = $1 and campaign_id = $2 and status in ('queued', 'sending')))", [...mine, !!rows.length]))
  }
  return rest ? 'rest' : running.length ? 'more' : 'done' // every round makes progress, so this ends
}

export type Tally = { tenant: string; id: string; status: Campaign['status']; results: Results }
/** Counts again the campaigns something happened to. */
export const tally = async (db: Database): Promise<Tally[]> => (await db.system(async (q) => {
  // Locked first, so a report that is being written now is either counted here or marks the campaign again.
  if (!(await q("select id from campaigns where dirty and status in ('sending', 'sent') order by tenant_id, id for update")).length) return []
  return q(`update campaigns c set dirty = false, results = (select jsonb_build_object(
    'sent', count(*) filter (where status <> 'cancelled'), 'out', count(*) filter (where status in ('sent', 'delivered', 'bounced', 'failed')), 'delivered', count(*) filter (where status = 'delivered'), 'bounced', count(*) filter (where status in ('bounced', 'failed')),
    'replies', count(replied_at), 'removed', count(left_at), 'complaints', count(spam_at)) from deliveries d where d.tenant_id = c.tenant_id and d.campaign_id = c.id)
  where dirty and status in ('sending', 'sent') returning tenant_id, id, status, results`)
})).map((c) => ({ tenant: c.tenant_id, id: c.id, status: c.status, results: c.results }))

/* What comes back */
export type Report = { id: string; key?: string; email: string; kind: /** The provider has it. Settles a send whose answer was lost, so no second copy goes out. */ 'accepted' | 'delivered' | 'soft' | 'bounce' | 'spam' | 'left' }
/** A report from the provider. An address that does not exist, or a spam mark, also ends the subscription. Returns the studio when its people changed. */
export async function report(db: Database, e: Report, now: Date): Promise<string | undefined> {
  const email = clean(e.email)
  const m = await db.system(async (q) => {
    const uuid = /^[0-9a-f-]{36}$/i.test(e.key ?? '') ? e.key : null
    const [d] = uuid ? await q(`update deliveries set status = case when $3 = 'delivered' and status in ('queued', 'sending', 'sent', 'bounced', 'failed') then 'delivered' when $3 = 'accepted' and status in ('queued', 'sending', 'failed') then 'sent' when $3 in ('soft', 'bounce') and status in ('queued', 'sending', 'sent') then 'bounced' else status end, provider_id = coalesce(provider_id, nullif($5, '')),
      sent_at = coalesce(sent_at, $4), spam_at = case when $3 = 'spam' then coalesce(spam_at, $4) else spam_at end, left_at = case when $3 = 'left' then coalesce(left_at, $4) else left_at end where key = $1 and email = $2 returning tenant_id, subscriber_id, campaign_id`, [uuid, email, e.kind, now, e.id]) : []
    if (d) { await q('update campaigns set dirty = true where tenant_id = $1 and id = $2', [d.tenant_id, d.campaign_id]); return d }
    // An answer to a ticket that came back did not arrive.
    if (e.kind === 'bounce' && e.id) await q("update outbox set status = 'failed', error = 'bounced' where provider_id = $1 and mail->>'to' = $2 and kind in ('ticket', 'login') and status = 'sent'", [e.id, email])
    return (await q("select tenant_id, subscriber_id from outbox where provider_id = $1 and mail->>'to' = $2 and subscriber_id is not null", [e.id, email]))[0]
  })
  if (!m || ['accepted', 'delivered', 'soft'].includes(e.kind)) return
  await db.tenant(m.tenant_id, async (q) => {
    // Also when the studio took them off first: from now on it is the person's own wish, and the trash cannot bring them back.
    await q("update subscribers set status = $5, ended_at = $2, ended_by = $6, ended_reason = $3 where id = $1 and email = $4 and (status = 'active' or (status = 'removed' and ended_by = 'owner'))", [m.subscriber_id, now, e.kind === 'left' ? 'ביקשו הסרה בתוכנת המייל' : e.kind === 'spam' ? 'הדיוור סומן כדואר זבל' : 'הכתובת אינה קיימת', email, e.kind === 'left' ? 'removed' : 'blocked', e.kind === 'left' ? 'person' : 'provider'])
    await log(q, m.tenant_id, e.kind, { subscriber: m.subscriber_id }, now)
  })
  return m.tenant_id
}
/** Counts an answer or a removal for the mail it belongs to: the one it names, or else the last one this person got in two weeks. */
export async function credit(q: Q, person: string, what: 'replied_at' | 'left_at', answers: string | undefined, now: Date) {
  const [d] = await q("select campaign_id from deliveries where subscriber_id = $1 and sent_at > $2 and status in ('sent', 'delivered') order by (provider_id is not null and provider_id = $3) desc, sent_at desc limit 1", [person, new Date(now.getTime() - 14 * 864e5), answers ?? ''])
  if (!d) return
  await q(`update deliveries set ${what} = coalesce(${what}, $3) where subscriber_id = $1 and campaign_id = $2`, [person, d.campaign_id, now])
  await q('update campaigns set dirty = true where id = $1', [d.campaign_id])
}
