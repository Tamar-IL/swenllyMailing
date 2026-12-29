/** The business's own fields and saved views, kept by the same rules the screens use. */
import type { Action } from '../../app/src/data/actions.ts'
import { fieldError, viewError } from '../../app/src/data/fields.ts'
import { cleanOptions, cleanValue, LIMITS, readSpec, valueText, withOptions, type OwnField, type SavedView } from '../../app/src/data/table.ts'
import { freeName, keepsFrom } from '../../app/src/data/trash.ts'
import type { Q, Row } from './db.ts'
import { Problem, TOO_LATE, type Day } from './studio.ts'

const own = (r: Row): OwnField => ({ id: r.id, name: r.name, type: r.type, ...(r.options ? { options: r.options } : {}) })
export const fieldsOf = async (q: Q) => (await q('select id, name, type, options from fields where deleted_at is null order by n')).map(own)
export const viewsOf = async (q: Q) => (await q('select id, name, spec from views order by n')).map((v): SavedView => ({ id: v.id, name: v.name, spec: readSpec(v.spec) }))
const words = (v: unknown) => { if (v !== undefined && !(Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && x.length <= 300))) throw new Problem('אפשרויות לא תקינות', 400); return cleanOptions((v as string[] | undefined) ?? []) }
const word = (v: unknown) => { if (typeof v !== 'string' || v.length > 2000) throw new Problem('ערך לא תקין', 400); return v.replace(/\u0000/g, '') }

type Mine = Extract<Action, { do: 'addField' | 'editField' | 'deleteField' | 'restoreField' | 'purgeField' | 'setField' | 'saveView' | 'deleteView' | 'exportList' }>
const MINE = ['addField', 'editField', 'deleteField', 'restoreField', 'purgeField', 'setField', 'saveView', 'deleteView', 'exportList']
export const isField = (a: Action): a is Mine => MINE.includes(a.do)
/** Does it, and returns what the log should say. `id` checks the shape of an id from outside. */
export async function changeField(q: Q, d: Day, a: Mine, id: (v: unknown) => string): Promise<object> {
  const { tenant, now } = d, refuse = (bad: string | undefined) => { if (bad) throw new Problem(bad) }
  if (a.do === 'exportList') return { count: Math.max(0, Math.min(1e7, Math.floor(Number(a.count) || 0))), name: word(a.name).slice(0, 60) }
  // One at a time, so that two people cannot pass the limit or take one name together.
  if (a.do !== 'setField') await q('select pg_advisory_xact_lock(hashtext($1))', ['fields ' + tenant])
  const key = id(a.id), all = await fieldsOf(q), f = all.find((x) => x.id === (a.do === 'setField' ? id(a.field) : key))
  switch (a.do) {
    case 'addField': {
      const next = { name: word(a.name).trim(), type: a.type, options: words(a.options) }; refuse(all.length >= LIMITS.fields ? `עד ${LIMITS.fields} שדות` : fieldError(all, next))
      // Starts with f, so it is never the name of a base column or of something every object has.
      if (!/^f\w{1,40}$/.test(key)) throw new Problem('מזהה לא תקין', 400)
      await q('insert into fields (tenant_id, id, name, type, options, created_at) values ($1, $2, $3, $4, $5, $6)', [tenant, key, next.name, next.type, next.type === 'choice' ? next.options : null, now]); return { id: key, name: next.name }
    }
    case 'editField': {
      if (!f) throw new Problem('השדה לא נמצא', 404)
      const next = { ...f, name: word(a.name).trim(), ...(f.type === 'choice' && a.options ? { options: words(a.options) } : {}) }; refuse(fieldError(all.filter((x) => x !== f), next))
      await q('update fields set name = $2, options = $3 where id = $1', [key, next.name, next.options ?? null]); return { id: key, ...(f.name === next.name ? { name: f.name } : { was: f.name, now: next.name }) }
    }
    case 'deleteField': if (!f) throw new Problem('השדה לא נמצא', 404); await q('update fields set deleted_at = $2, deleted_by = $3 where id = $1', [key, now, d.by?.id ?? null]); return { id: key, name: f.name }
    case 'restoreField': {
      const [was] = await q('select name from fields where id = $1 and deleted_at > $2', [key, keepsFrom(now)]); if (!was) throw new Problem(TOO_LATE, 404); refuse(all.length >= LIMITS.fields ? `עד ${LIMITS.fields} שדות` : undefined)
      const name = freeName(was.name, all.map((x) => x.name)); await q('update fields set name = $2, deleted_at = null, deleted_by = null where id = $1', [key, name]); return { id: key, name }
    }
    case 'purgeField': { const [was] = await q('delete from fields where id = $1 and deleted_at is not null returning name', [key]); if (was) await q('update subscribers set extra = extra - $1::text where extra ? $1', [key]); return { id: key, name: was?.name } }
    case 'setField': {
      if (!f) throw new Problem('השדה לא נמצא', 404)
      const v = cleanValue(a.back === true && f.type === 'choice' ? { type: 'text' } : f, word(a.value)); if ('error' in v) throw new Problem(v.error)
      const [p] = await q('select extra->>$2 as was from subscribers where id = $1 for update', [key, f.id]); if (!p) throw new Problem('הנמען לא נמצא', 404)
      await q("update subscribers set extra = case when $3 = '' then extra - $2::text else jsonb_set(extra, array[$2::text], to_jsonb($3::text)) end where id = $1", [key, f.id, v.value]); return { id: key, title: f.name, was: valueText(f, p.was ?? ''), now: valueText(f, v.value) }
    }
    case 'saveView': {
      const views = await viewsOf(q), was = views.find((v) => v.id === key), name = word(a.name).trim(); refuse(!was && views.length >= LIMITS.views ? `עד ${LIMITS.views} תצוגות` : viewError(views.filter((v) => v !== was), name))
      await q('insert into views (tenant_id, id, name, spec, created_at, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (tenant_id, id) do update set name = excluded.name, spec = excluded.spec', [tenant, key, name, JSON.stringify(readSpec(a.spec)), now, d.by?.id ?? null]); return { id: key, name }
    }
    case 'deleteView': { const [was] = await q('delete from views where id = $1 returning name', [key]); return { id: key, name: was?.name } }
  }
}
/** What an imported file says about each person, checked field by field. New choices are added to their field. */
export async function importExtras(q: Q, raw: readonly unknown[]): Promise<Record<string, string>[]> {
  if (!raw.some((x) => x && typeof x === 'object' && Object.keys(x).length)) return raw.map(() => ({}))
  const all = await fieldsOf(q), known = new Map<string, OwnField>()
  for (const f of all) { const next = withOptions(f, raw.flatMap((x) => { const v = (x as Record<string, unknown> | undefined)?.[f.id]; return typeof v === 'string' ? [v] : [] })); known.set(f.id, next); if (next !== f) await q('update fields set options = $2 where id = $1', [f.id, next.options]) }
  return raw.map((x) => Object.fromEntries(Object.entries((x ?? {}) as object).flatMap(([k, v]) => { const f = known.get(k), c = f && typeof v === 'string' ? cleanValue(f, v) : undefined; return c && 'value' in c && c.value ? [[k, c.value]] : [] })))
}
