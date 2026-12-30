/** What the owner sees and does. Every rule the screen applies is applied again here, against the stored data. */
import { createHmac } from 'node:crypto'
import type { Action } from '../../app/src/data/actions.ts'
import { addressError, clean } from '../../app/src/data/email.ts'
import { cleanTitle } from '../../app/src/data/files.ts'
import { cleanSlug, defaultJoin, localPart, replyError, slugError } from '../../app/src/data/join.ts'
import type { Q, Row } from './db.ts'
import { campaigns, isStep, loseGroup, plan } from './campaigns.ts'
import { join, welcome } from './inbound.ts'
import { ownDomain } from './domains.ts'
import { changeField, fieldsOf, importExtras, isField, viewsOf } from './fields.ts'
import { setFace } from './faces.ts'
import { deleteFile, filesFor, renameFile, restoreFile } from './files.ts'
import { freeName, keepsFrom, type Trashed } from '../../app/src/data/trash.ts'
import { FORGOTTEN } from '../../app/src/data/forgotten.ts'
import { handleError } from '../../app/src/data/opening.ts'
import { isPaused, isYoung, room, YOUNG, YOUNG_FULL } from './opening.ts'
import { allowance, needPlaces } from './plans.ts'
import { writesLeft } from './laiby.ts'
import { act, made, Problem, studio, TOO_LATE, type Day } from './studio.ts'
export { Problem }

const iso = (d: Date) => d.toISOString()
async function trash(q: Q, now: Date): Promise<Trashed[]> {
  const from = [keepsFrom(now)], groups = await q('select id, name as title, deleted_at as at, deleted_by as by, (select count(*)::int from memberships m where m.tenant_id = g.tenant_id and m.group_id = g.id) as size from groups g where deleted_at > $1 and purged_at is null', from)
  const files = await q('select id, title, deleted_at as at, deleted_by as by, size from files where deleted_at > $1 and bytes is not null', from), held = await q("select id, coalesce(nullif(name, ''), sender) as title, closed_at as at, closed_by as by from inbound where outcome = 'dismissed' and closed_at > $1 and at > $1 order by closed_at desc limit 200", from)
  const all = (kind: Trashed['kind'], rows: Row[]) => rows.map((r) => ({ kind, id: r.id, title: r.title, at: iso(r.at), ...(r.by ? { by: r.by } : {}), ...(r.size != null ? { size: r.size } : {}) }))
  const fields = await q('select id, name as title, deleted_at as at, deleted_by as by from fields where deleted_at > $1', from)
  const drafts = await q('select id, title, deleted_at as at, deleted_by as by from campaigns where deleted_at > $1 order by deleted_at desc limit 500', from)
  return [...all('draft', drafts), ...all('field', fields), ...all('group', groups), ...all('file', files), ...all('held', held)].sort((a, b) => b.at.localeCompare(a.at))
}

export async function state(q: Q, tenant: string, domain: string, now = new Date(), writer = false) {
  const s = await studio(q, tenant, domain), shared = await filesFor(q), joins = new Map((await q('select audience, slug, subject, body as text from joins')).map(({ audience, ...j }) => [audience as string, j]))
  const groups = await q('select id, name, created_by, edited_by, edited_at from groups where deleted_at is null order by created_at, id'), proof = new Map<string, Row[]>(), in_ = new Map<string, string[]>()
  for (const c of await q('select subscriber_id, email, at, body from consents order by id')) { const l = proof.get(c.subscriber_id); if (l) l.push(c); else proof.set(c.subscriber_id, [c]) }
  for (const m of await q('select m.subscriber_id, m.group_id from memberships m join groups g on g.tenant_id = m.tenant_id and g.id = m.group_id where g.deleted_at is null')) { const l = in_.get(m.subscriber_id); if (l) l.push(m.group_id); else in_.set(m.subscriber_id, [m.group_id]) }
  const subscribers = (await q('select * from subscribers order by joined_at desc, id')).map((p) => {
    const all = (proof.get(p.id) ?? []).map((c) => ({ email: c.email, request: { at: iso(c.at), text: c.body } })), last = all.pop()
    return { id: p.id, email: p.email, name: p.name, status: p.status, groups: in_.get(p.id) ?? [], source: p.source, joined: iso(p.joined_at), ...(Object.keys(p.extra).length ? { extra: p.extra } : {}), ...(p.face ? { face: p.face } : {}), consent: { request: last?.request ?? { at: iso(p.joined_at), text: '' }, ...(all.length ? { past: all } : {}) }, ...(p.ended_at ? { ended: { at: iso(p.ended_at), reason: p.ended_reason ?? '', ...(p.ended_by === 'owner' ? { mine: true } : {}) } } : {}), ...made(p) }
  })
  const held = (await q("select id, sender, name, audience, at, body, reason from inbound where outcome = 'held' order by at desc limit 200")).map((h) => ({ id: h.id, email: h.sender, name: h.name, group: h.audience, at: iso(h.at), text: h.body ?? '', reason: h.reason ?? '' }))
  const plan = await allowance(q, tenant, now), left = await room(q, tenant, now), [t] = await q('select paused_why from tenants where id = $1 and paused_at is not null', [tenant])
  return { owner: s.owner, ...shared, fields: await fieldsOf(q), views: await viewsOf(q), studio: { ...(writer ? { writes: await writesLeft(q, tenant, now) } : {}), ...(plan ? { plan } : {}), ...(left ? { room: left } : {}), ...(t ? { paused: t.paused_why } : {}), name: s.name, handle: s.handle, domain: s.domain, home: s.home, join: joins.get('all'), own: await ownDomain(q) }, groups: groups.map((g) => ({ id: g.id, name: g.name, join: joins.get(g.id), ...made(g) })), subscribers, held, trash: await trash(q, now), campaigns: await campaigns(q, new Set(groups.map((g) => g.id))), pieces: await campaigns(q, new Set(), true) }
}

/* Input from outside is checked for shape before anything else looks at it. */
const text = (v: unknown, max: number, what = 'ערך') => { if (typeof v !== 'string' || v.length > max) throw new Problem(`${what} לא תקין`, 400); return v.replace(/\u0000/g, '') }
const id = (v: unknown) => { const s = text(v, 80, 'מזהה'); if (!/^[\w.@+-]+$/.test(s)) throw new Problem('מזהה לא תקין', 400); return s }
const ids = (v: unknown, max = 100_000) => { if (!Array.isArray(v) || v.length > max) throw new Problem('רשימה לא תקינה', 400); return v.map(id) }
const name = (v: unknown) => text(v, 120, 'השם').replace(/\s+/g, ' ').trim()

async function groupName(q: Q, raw: unknown, except = '') {
  const n = text(raw, 40, 'שם הקבוצה').trim()
  if (!n) throw new Problem('חסר שם לקבוצה')
  if ((await q('select 1 from groups where name = $1 and id <> $2 and deleted_at is null', [n, except])).length) throw new Problem('כבר יש קבוצה בשם הזה')
  return n
}
const group = async (q: Q, raw: unknown) => { const g = id(raw); if (!(await q('select 1 from groups where id = $1 and deleted_at is null', [g])).length) throw new Problem('הקבוצה לא נמצאה', 404); return g }
/** Reserves an address for a group. An address that once belonged to another group is never handed over: old mail would reach the wrong list. */
async function reserve(q: Q, tenant: string, handle: string, g: string, raw: unknown) {
  const slug = cleanSlug(text(raw, 40, 'הכתובת')), bad = slugError(slug, [])
  if (bad) throw new Problem(bad)
  const local = localPart(handle, slug)
  await q('insert into addresses values ($1, $2, $3) on conflict do nothing', [local, tenant, g])
  if (!(await q('select 1 from addresses where local_part = $1 and audience = $2', [local, g])).length) throw new Problem('הכתובת הזאת כבר בשימוש בקבוצה אחרת')
  return slug
}

/** One value as it stands before a change, for the log. */
const field = async (q: Q, table: 'subscribers' | 'groups' | 'files' | 'inbound', column: string, of: unknown): Promise<string | undefined> => (await q(`select ${column} as v from ${table} where id = $1`, [id(of)]))[0]?.v
/** A mark that only this server can make from an address. It says that the address was erased here, and nothing else. */
const print = (d: Day, email: string) => createHmac('sha256', d.secret ?? 'development only').update(`forgotten\0${d.tenant}\0${email}`).digest('base64url')
const barred = async (q: Q, d: Day, emails: string[]) => { const by = new Map(emails.map((e) => [print(d, e), e])); return new Set((await q('select print from forgotten where print = any($1)', [[...by.keys()]])).map((r) => by.get(r.print)!)) }

export async function perform(q: Q, d: Day, a: Action): Promise<{ /** Rows of an import that stayed out, because those people were erased. */ barred?: number }> {
  const { tenant, now } = d; let was: string | undefined, after: string | undefined, left = 0
  await act(q, d.by?.id)
  if (isField(a)) { await q('insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $5, $3, $4)', [tenant, now, a.do, JSON.stringify(await changeField(q, d, a, id)), d.by?.id ?? 'owner']); return {} }
  if (isStep(a)) { await q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $5, $3, $4)", [tenant, now, a.do, JSON.stringify(await plan(q, d, a)), d.by?.id ?? 'owner']); return {} }
  switch (a.do) {
    case 'add': {
      const email = clean(text(a.email, 300)), bad = addressError(email), groups = ids(a.groups, 100)
      if (bad) throw new Problem(bad)
      const [old] = await q('select status from subscribers where email = $1', [email])
      if (old) throw new Problem(old.status === 'active' ? 'הכתובת כבר ברשימה' : 'הכתובת הוסרה או נחסמה. רק מייל חדש מהנמען יחזיר אותה')
      if ((await barred(q, d, [email])).size) throw new Problem(FORGOTTEN)
      await needPlaces(q, tenant, now, 1)
      const s = id(a.id)
      await q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at) values ($1, $2, $3, $4, 'active', 'manual', $5)", [tenant, s, email, name(a.name), now])
      for (const g of groups) await q('insert into memberships values ($1, $2, $3) on conflict do nothing', [tenant, s, await group(q, g)])
      await q("insert into consents (tenant_id, subscriber_id, email, at, source, body) values ($1, $2, $3, $4, 'manual', 'הוספה ידנית, לבקשת הנמען')", [tenant, s, email, now])
      break
    }
    case 'rename': was = await field(q, 'subscribers', 'name', a.id); after = name(a.name); await q('update subscribers set name = $2 where id = $1', [id(a.id), after]); break
    case 'face': await setFace(q, id(a.id), a.face ? id(a.face) : '', now); break
    case 'address': {
      const email = clean(text(a.email, 300)), bad = addressError(email), s = id(a.id)
      if (bad) throw new Problem(bad)
      was = await field(q, 'subscribers', 'email', s); after = email
      if ((await q('select 1 from subscribers where email = $1 and id <> $2', [email, s])).length) throw new Problem('הכתובת כבר קיימת ברשימה')
      if ((await barred(q, d, [email])).size) throw new Problem(FORGOTTEN)
      if ((await q("update subscribers set email = $2 where id = $1 and status = 'active' and email <> $2 returning 1", [s, email])).length) await q("insert into consents (tenant_id, subscriber_id, email, at, source, body) values ($1, $2, $3, $4, 'manual', 'הכתובת עודכנה על ידי הסטודיו')", [tenant, s, email, now])
      break
    }
    case 'group': {
      const list = ids(a.ids)
      if (a.on) await q('insert into memberships select $1, id, $2 from subscribers where id = any($3) on conflict do nothing', [tenant, await group(q, a.group), list])
      else await q('delete from memberships where group_id = $1 and subscriber_id = any($2)', [id(a.group), list])
      await q('update subscribers set name = name where id = any($1)', [list]) // so the change is written on the person
      break
    }
    case 'remove': await q("update subscribers set status = 'removed', ended_at = $2, ended_by = 'owner', ended_reason = 'הוסרו על ידי הסטודיו' where id = any($1) and status = 'active'", [ids(a.ids), now]); break
    case 'erase': {
      const person = id(a.id), mails = (await q('select person_mails as email from person_mails($1)', [person])).map((r) => r.email as string)
      if (!mails.length) throw new Problem('הנמען לא נמצא', 404)
      await q('insert into forgotten select $1, unnest($2::text[]), $3 on conflict do nothing', [tenant, mails.map((m) => print(d, m)), now])
      await q('select erase_person($1)', [person])
      break
    }
    // The owner's own removal, within thirty days. A person who asked to leave is never restored.
    case 'restore': await q("update subscribers s set status = 'active', ended_at = null, ended_by = null, ended_reason = null where id = any($1) and status = 'removed' and ended_by = 'owner' and ended_at > $2 and not exists (select 1 from deliveries d where d.tenant_id = s.tenant_id and d.subscriber_id = s.id and greatest(d.left_at, d.spam_at) > s.ended_at)", [ids(a.ids), keepsFrom(now)]); break
    case 'createGroup': {
      const g = id(a.id), n = await groupName(q, a.name), s = await studio(q, tenant, d.domain)
      if (g === 'all') throw new Problem('מזהה לא תקין', 400)
      await q('insert into groups (tenant_id, id, name, created_at) values ($1, $2, $3, $4)', [tenant, g, n, now])
      const slug = await reserve(q, tenant, s.handle, g, a.slug), j = defaultJoin(s.name, n, slug)
      await q('insert into joins values ($1, $2, $3, $4, $5)', [tenant, g, slug, j.subject, j.text])
      break
    }
    case 'renameGroup': { const g = await group(q, a.id); was = await field(q, 'groups', 'name', g); after = a.name.trim(); await q('update groups set name = $2 where id = $1', [g, await groupName(q, a.name, g)]); break }
    case 'deleteGroup': await q('update groups set deleted_at = $2, deleted_by = $3 where id = $1 and deleted_at is null', [id(a.id), now, d.by?.id ?? null]); await loseGroup(q, a.id, now); break
    case 'restoreGroup': { const g = id(a.id), [was] = await q('select name from groups where id = $1 and purged_at is null and deleted_at > $2 for update', [g, keepsFrom(now)]); if (!was) throw new Problem(TOO_LATE, 404); await q('update groups set deleted_at = null, deleted_by = null, name = $2 where id = $1', [g, freeName(was.name, (await q('select name from groups where deleted_at is null')).map((x) => x.name))]); break }
    case 'purgeGroup': if ((await q('update groups set purged_at = $2 where id = $1 and deleted_at is not null and purged_at is null returning 1', [id(a.id), now])).length) await q('delete from memberships where group_id = $1', [a.id]); break
    case 'join': {
      const g = a.group === 'all' ? 'all' : await group(q, a.group), [was] = await q('select slug, subject, body from joins where audience = $1', [g]), set = a.set ?? {}
      const next = { subject: set.subject === undefined ? was.subject : text(set.subject, 500), text: set.text === undefined ? was.body : text(set.text, 10_000) }, bad = replyError(next)
      if (bad) throw new Problem(bad)
      const slug = set.slug === undefined || g === 'all' ? was.slug : await reserve(q, tenant, (await studio(q, tenant, d.domain)).handle, g, set.slug)
      await q('update joins set slug = $2, subject = $3, body = $4 where audience = $1', [g, slug, next.subject, next.text])
      if (g !== 'all') await q('update groups set name = name where id = $1', [g])
      break
    }
    case 'admit': {
      const [h] = await q("select id, at, sender, name, body, case when audience in (select id from groups where deleted_at is null) then audience else 'all' end as audience from inbound where id = $1 and outcome = 'held' for update", [id(a.id)])
      if (!h) throw new Problem('הפנייה כבר טופלה', 404)
      // The one who wrote is not proven, and gets our answer. A business that was stopped, or a new one, must not reach many people this way.
      if (await isPaused(q, tenant)) throw new Problem('השליחה מהעסק נעצרה. אפשר לכתוב לתמיכה כדי לחדש אותה', 403)
      if (await isYoung(q, tenant)) { await q('select pg_advisory_xact_lock(hashtext($1))', ['admit ' + tenant]); if ((await q("select count(*)::int as n from audit where action = 'admit' and at > $1", [new Date(now.getTime() - 864e5)]))[0].n >= YOUNG.admits) throw new Problem(`אפשר לאשר עד ${YOUNG.admits} ביום. ${YOUNG_FULL}`, 429) }
      // Whoever left or was blocked after writing this has said something newer. Only a new mail from them brings them back.
      const [p] = await q('select status, ended_by, ended_at from subscribers where email = $1 for update', [h.sender])
      if (p && (p.status === 'blocked' || (p.status === 'removed' && p.ended_by !== 'owner' && p.ended_at > h.at))) throw new Problem('הנמען הוסר או נחסם אחרי הפנייה הזאת. רק מייל חדש ממנו יחזיר אותו')
      // What waits here was never proven to come from them, so it cannot undo what they asked. A mail that is proven joins by itself.
      if (!p && (await barred(q, d, [h.sender])).size) throw new Problem(FORGOTTEN)
      await join(q, d, { id: h.id, email: h.sender, name: h.name, audience: h.audience, text: h.body ?? '' })
      await q("update inbound set outcome = 'joined' where id = $1", [h.id])
      break
    }
    case 'dismiss': await q("update inbound set outcome = 'dismissed', closed_at = $2, closed_by = $3 where id = $1 and outcome = 'held'", [id(a.id), now, d.by?.id ?? null]); break
    case 'recall': if (!(await q("update inbound set outcome = 'held', closed_at = null, closed_by = null where id = $1 and outcome = 'dismissed' and closed_at > $2 and at > $2 returning 1", [id(a.id), keepsFrom(now)])).length) throw new Problem(TOO_LATE, 404); break
    case 'purgeHeld': await q("update inbound set outcome = 'erased', body = null, name = '' where id = $1 and outcome = 'dismissed'", [id(a.id)]); break
    case 'import': {
      if (!Array.isArray(a.people) || a.people.length > 2000) throw new Problem('יותר מדי שורות בבת אחת', 400)
      const source = text(a.source, 300).trim(), g = a.group ? await group(q, a.group) : ''
      if (!source) throw new Problem('חסר מקור הרשימה')
      const people = new Map<string, { id: string; name: string; extra: string }>(), extra = await importExtras(q, a.people.map((p) => p?.extra))
      for (const [i, p] of a.people.entries()) { const email = clean(text(p?.email, 300)); if (addressError(email)) throw new Problem(`הכתובת ${email} אינה תקינה`); people.set(email, { id: id(p.id), name: name(p.name), extra: JSON.stringify(extra[i]) }) }
      // Whoever was erased does not come back from an old file. Someone who wrote again since is on the list, and is treated like everyone else.
      const gone = await barred(q, d, [...people.keys()]); for (const r of await q('select email from subscribers where email = any($1)', [[...gone]])) gone.delete(r.email); for (const e of gone) people.delete(e); left = gone.size
      if (await isYoung(q, tenant)) { await q('select pg_advisory_xact_lock(hashtext($1))', ['import ' + tenant]); if ((await q('select count(*)::int as n from subscribers'))[0].n + people.size > YOUNG.people) throw new Problem(`אפשר לייבא עד ${YOUNG.people.toLocaleString('en')} כתובות. ${YOUNG_FULL}`) }
      const emails = [...people.keys()], rows = [...people.values()]
      await needPlaces(q, tenant, now, emails.length - (await q('select count(*)::int as n from subscribers where email = any($1)', [emails]))[0].n)
      // People who left or were blocked already have a row, so they are skipped here and keep their status.
      const added = await q("insert into subscribers (tenant_id, id, email, name, status, source, joined_at, extra) select $1, i, e, n, 'active', 'import', $5, x::jsonb from unnest($2::text[], $3::text[], $4::text[], $6::text[]) as y(i, e, n, x) on conflict do nothing returning id, email", [tenant, rows.map((p) => p.id), emails, rows.map((p) => p.name), now, rows.map((p) => p.extra)])
      if (added.length) await q("insert into consents (tenant_id, subscriber_id, email, at, source, body) select $1, i, e, $4, 'import', $5 from unnest($2::text[], $3::text[]) as x(i, e)", [tenant, added.map((r) => r.id), added.map((r) => r.email), now, source])
      if (g) await q("insert into memberships select $1, id, $2 from subscribers where email = any($3) and status = 'active' on conflict do nothing", [tenant, g, emails])
      break
    }
    case 'test': {
      const [n] = await q("select count(*)::int as n from audit where action = 'test' and at > $1", [new Date(now.getTime() - 36e5)])
      if (n.n >= 20) throw new Problem('נשלחו הרבה ניסיונות. אפשר לנסות שוב בעוד שעה', 429)
      const s = await studio(q, tenant, d.domain)
      await welcome(q, d, a.group === 'all' ? 'all' : await group(q, a.group), { email: d.by?.email ?? s.owner, name: '' }, undefined, 'test')
      break
    }
    case 'renameFile': was = await field(q, 'files', 'title', a.id); after = cleanTitle(String(a.title).slice(0, 200)); await renameFile(q, id(a.id), text(a.title, 200, 'שם הקובץ')); break
    case 'deleteFile': await deleteFile(q, id(a.id), now, d.by?.id); break
    case 'restoreFile': await restoreFile(q, tenant, id(a.id), now); break
    case 'purgeFile': await q('update files set bytes = null, size = 0 where id = $1 and deleted_at is not null', [id(a.id)]); break
    default: throw new Problem('פעולה לא מוכרת', 400)
  }
  const known = a.do === 'admit' || a.do === 'dismiss' || a.do === 'recall' || a.do === 'purgeHeld' ? { sender: await field(q, 'inbound', 'sender', a.id) } : was !== undefined ? { was, now: after } : {}
  const detail = a.do === 'erase' ? {} : a.do === 'face' ? { id: a.id, ...(a.face ? {} : { note: 'התמונה הוסרה' }) } : a.do === 'import' ? { count: a.people.length - left, group: a.group, source: a.source, ...(left ? { barred: left } : {}) } : 'ids' in a ? { count: a.ids.length, ids: a.ids.slice(0, 50), ...('group' in a ? { group: a.group, on: a.on } : {}) } : { ...a, ...known }
  await q("insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $5, $3, $4)", [tenant, now, a.do, JSON.stringify(detail), d.by?.id ?? 'owner'])
  return left ? { barred: left } : {}
}

/** Opens a studio: from the sign-in screen (opening.ts), or by the operator (tenant.ts). */
export async function createStudio(q: Q, s: { name: string; handle: string; owner: string }) {
  const owner = clean(s.owner), handle = cleanSlug(s.handle), bad = addressError(owner)
  if (bad) throw new Problem(bad)
  if (!s.name.trim()) throw new Problem('a studio needs a name')
  if (handleError(handle)) throw new Problem(`${handle}: ${handleError(handle)}`)
  const tenant = 't-' + handle, j = defaultJoin(s.name.trim(), '', '')
  await q('insert into tenants (id, name, handle, owner_email) values ($1, $2, $3, $4)', [tenant, s.name.trim(), handle, owner])
  await q('insert into users (email) values ($1) on conflict do nothing', [owner])
  await q("insert into members (tenant_id, user_id, role) select $1, id, 'admin' from users where email = $2", [tenant, owner])
  await q("insert into joins values ($1, 'all', '', $2, $3)", [tenant, j.subject, j.text]); await q("insert into addresses values ($1, $2, 'all')", [handle, tenant])
  return tenant
}
