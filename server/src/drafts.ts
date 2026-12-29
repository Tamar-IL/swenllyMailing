/** Drafts of the whole business: saved while they are written, never over words that someone else saved in between, and kept thirty days after they are deleted. */
import { subjectIn } from '../../app/src/data/campaign.ts'
import { NOTE_MAX } from '../../app/src/data/draft.ts'
import { keepsFrom } from '../../app/src/data/trash.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import { blocksOf, cleanBlocks, GONE, key, line } from './campaigns.ts'
import type { Q } from './db.ts'
import { needFiles } from './files.ts'
import { isYoung, YOUNG, YOUNG_FULL } from './opening.ts'
import { act, made, Problem, studio, TOO_LATE, type Day } from './studio.ts'

const MAX = 300, HISTORY = 1_500_000, OPEN_ROOM = 8 * 2 ** 20, ROOM = 150 * 2 ** 20, FULL = 'הטיוטות תופסות יותר מדי מקום. כדאי למחוק ישנות'
/** The versions before the present one. Only known parts are stored. */
type History = { versions: string[][]; designHistory: Record<string, Block[]>; notes: Record<string, { title: string; at: number }>; pending?: Block[] }
const bad = (): never => { throw new Problem('היסטוריית הטיוטה לא תקינה', 400) }
function historyOf(raw: any): History {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.versions) || raw.versions.length > 300) return bad()
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).replace(/\u0000/g, '') : bad()), entries = (o: unknown) => (o && typeof o === 'object' ? Object.entries(o).filter(([n]) => /^\d{1,4}$/.test(n)) : [])
  const h: History = {
    versions: raw.versions.map((v: unknown) => (Array.isArray(v) && v.length <= 60 ? v.map((x) => text(x ?? '', 20_000)) : bad())),
    designHistory: Object.fromEntries(entries(raw.designHistory).map(([n, b]) => [n, cleanBlocks(b, true)])),
    notes: Object.fromEntries(entries(raw.notes).map(([n, x]) => [n, { title: text(x?.title ?? '', 300), at: Number.isFinite(x?.at) ? Number(x.at) : 0 }])),
    ...(raw.pending ? { pending: cleanBlocks(raw.pending, true) } : {}),
  }
  if (Buffer.byteLength(JSON.stringify(h)) > HISTORY) throw new Problem('לטיוטה יש יותר מדי גרסאות', 413)
  return h
}

/** `rev` is the save the writer started from, 0 for a new draft. `gone` brings in something that was already in the trash of a browser. */
type Input = { id?: unknown; rev?: unknown; title?: unknown; kind?: unknown; blocks?: unknown; history?: unknown; audience?: unknown; gone?: unknown }
export async function saveDraft(q: Q, d: Day, a: Input): Promise<{ rev: number; created?: true }> {
  const id = key(a.id), rev = Number.isInteger(a.rev) ? (a.rev as number) : 0, title = line(a.title, 300) || 'ללא שם', kind = a.kind === 'flow' || a.kind === 'form' ? a.kind : null
  const doc = cleanBlocks(a.blocks, true), history = a.history === undefined ? null : JSON.stringify(historyOf(a.history)), by = d.by?.id ?? null
  const log = (action: string) => q('insert into audit (tenant_id, at, actor, action, detail) values ($1, $2, $3, $4, $5)', [d.tenant, d.now, by ?? 'owner', action, JSON.stringify({ id, title })])
  // Every open screen reads all the drafts, so together they have a size. A draft that got smaller is always taken.
  const size = Buffer.byteLength(JSON.stringify(doc)), [n] = await q("select coalesce(sum(size) filter (where id <> $1 and deleted_at is null and status in ('draft', 'scheduled')), 0)::float8 as open, coalesce(max(size) filter (where id = $1), 0)::float8 as mine, coalesce(sum(coalesce(pg_column_size(doc), 0) + coalesce(pg_column_size(history), 0)) filter (where id <> $1), 0)::float8 as stored from campaigns", [id])
  if (size > n.mine && n.open + size > OPEN_ROOM) throw new Problem(FULL, 413)
  if ((size > n.mine || history) && n.stored > ROOM) throw new Problem('אין מקום לטיוטות נוספות. כדאי למחוק ישנות, גם מסל המחזור', 413)
  if ((await isYoung(q, d.tenant)) && n.stored > YOUNG.room) throw new Problem(`אין מקום לטיוטות נוספות. ${YOUNG_FULL}`, 413)
  const [c] = await q('select status, kind, rev, deleted_at, created_by, edited_by, edited_at, updated_at from campaigns where id = $1 for update', [id])
  if (!c) {
    if (rev > 0) throw new Problem('הטיוטה נמחקה בינתיים', 409, 'gone')
    // One at a time, so the limit holds.
    await q("select pg_advisory_xact_lock(hashtext($1))", ['drafts ' + d.tenant])
    const [many] = await q("select count(*)::int as n from campaigns where status = 'draft'")
    if (many.n >= MAX) throw new Problem(`אפשר לשמור עד ${MAX} טיוטות. כדאי למחוק ישנות, גם מסל המחזור`)
    const when = typeof a.gone === 'string' ? Date.parse(a.gone) : NaN, gone = Number.isNaN(when) ? null : new Date(Math.min(when, d.now.getTime()))
    if (gone && gone <= keepsFrom(d.now)) return { rev: 1 } // its thirty days are over
    const audience = typeof a.audience === 'string' ? line(a.audience, 80) : 'all'
    await act(q, by ?? undefined)
    const ok = await q(`insert into campaigns (tenant_id, id, title, status, kind, audience, subject, content, doc, history, rev, updated_at, created_at, deleted_at, deleted_by, size) values ($1, $2, $3, 'draft', $4, $5, $6, '[]', $7, $8, 1, $9, $9, $10, $11, $12) on conflict do nothing returning 1`,
      [d.tenant, id, title, kind, audience, subjectIn(doc).slice(0, 250), JSON.stringify(doc), history, d.now, gone, gone ? by : null, size])
    if (!ok.length) throw new Problem('הטיוטה נשמרה בינתיים במקום אחר', 409, 'changed')
    if (!gone) await log('newDraft')
    return { rev: 1, created: true }
  }
  if (c.deleted_at) throw new Problem('הטיוטה נמחקה בינתיים', 409, 'gone')
  if (c.rev !== rev) throw new Problem('הטיוטה נשמרה בינתיים במקום אחר', 409, 'changed')
  if ((c.kind ?? null) !== kind) throw new Problem('סוג הטיוטה לא תקין', 400)
  // After a send only the conversation goes on: what was sent, and its name, stay as they were.
  const past = c.status === 'sending' || c.status === 'sent'
  await act(q, past ? undefined : by ?? undefined)
  await q(`update campaigns set doc = $2, history = coalesce($3, history), size = ${size}, rev = rev + 1${past ? '' : ', title = $4, updated_at = $5'}${c.status === 'draft' ? ', subject = $6' : ''} where id = $1`, [id, JSON.stringify(doc), history, ...(past ? [] : [title, d.now]), ...(c.status === 'draft' ? [subjectIn(doc).slice(0, 250)] : [])])
  // One line in the log for a stretch of writing, not one for every save.
  const last = c.updated_at as Date, who = c.edited_at ? c.edited_by : c.created_by
  if (!past && (who !== by || d.now.getTime() - last.getTime() > 36e5)) await log('editDraft')
  return { rev: rev + 1 }
}
/** The whole draft, with its versions, for whoever opens it. */
export async function readDraft(q: Q, id: string) {
  const [c] = await q('select id, title, kind, rev, coalesce(doc, content) as blocks, history, updated_at, deleted_at, created_by, edited_by, edited_at from campaigns where id = $1', [id])
  return c && { id: c.id, title: c.title, rev: c.rev, blocks: c.blocks, updated: c.updated_at.toISOString(), ...(c.kind ? { kind: c.kind } : {}), ...(c.history ? { history: c.history } : {}), ...(c.deleted_at ? { deleted: true } : {}), ...made(c) }
}

const titled = async (q: Q, raw: unknown) => { const [c] = await q('select id, title, status, deleted_at, deleted_by, hand from campaigns where id = $1 for update', [key(raw)]); return c }
export async function discard(q: Q, d: Day, raw: string) {
  const c = await titled(q, raw)
  if (c && c.status !== 'draft') throw new Problem(GONE, 409)
  if (c && !c.deleted_at) await q('update campaigns set deleted_at = $2, deleted_by = $3, hand = null where id = $1', [c.id, d.now, d.by?.id ?? null])
  return { id: key(raw), ...(c ? { title: c.title } : {}) }
}
export async function restoreDraft(q: Q, d: Day, raw: string) {
  const c = await titled(q, raw)
  if (!c?.deleted_at || c.deleted_at <= keepsFrom(d.now)) throw new Problem(TOO_LATE, 404)
  if ((await q("select coalesce(sum(size), 0)::float8 as n from campaigns where id = $1 or (deleted_at is null and status in ('draft', 'scheduled'))", [c.id]))[0].n > OPEN_ROOM) throw new Problem(FULL, 413)
  await q('update campaigns set deleted_at = null, deleted_by = null where id = $1', [c.id])
  return { id: c.id, title: c.title }
}
export async function purgeDraft(q: Q, raw: string) {
  const [c] = await q("delete from campaigns where id = $1 and status = 'draft' and deleted_at is not null returning id, title", [key(raw)])
  return { id: key(raw), ...(c ? { title: c.title } : {}) }
}
const open = async (q: Q, raw: unknown) => { const c = await titled(q, raw); if (!c || c.status !== 'draft' || c.deleted_at) throw new Problem(GONE, 409); return c }
const pass = (q: Q, d: Day, id: string, note: string, back: boolean) => q('update campaigns set hand = $2 where id = $1', [id, JSON.stringify({ at: d.now.toISOString(), ...(d.by ? { by: d.by.id } : {}), ...(note ? { note } : {}), ...(back ? { back: true } : {}) })])
/** Only a mail that could really go out is passed on, so whoever sends finds nothing missing. */
export async function handDraft(q: Q, d: Day, a: { id: string; audience: string; note: string }) {
  const c = await open(q, a.id), [x] = await q('select kind, coalesce(doc, content) as blocks from campaigns where id = $1', [c.id]), audience = line(a.audience, 80), note = line(a.note, NOTE_MAX)
  if (x.kind) throw new Problem('רק דיוור אפשר להעביר לשליחה', 400)
  if (audience !== 'all' && !(await q('select 1 from groups where id = $1 and deleted_at is null', [audience])).length) throw new Problem('יש לבחור קהל')
  await needFiles(q, d.tenant, blocksOf(x.blocks, (await studio(q, d.tenant, d.domain)).name))
  await q('update campaigns set audience = $2 where id = $1', [c.id, audience]); await pass(q, d, c.id, note, false)
  return { id: c.id, title: c.title, audience, ...(note ? { note } : {}) }
}
export async function returnDraft(q: Q, d: Day, a: { id: string; note: string }) {
  const c = await open(q, a.id), note = line(a.note, NOTE_MAX)
  if (!c.hand || c.hand.back) throw new Problem(GONE, 409)
  await pass(q, d, c.id, note, true)
  return { id: c.id, title: c.title, ...(note ? { note } : {}) }
}
