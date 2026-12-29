/** Fields and views of the business, as pure functions. */
import { bin } from './trash.ts'
import { cleanOptions, isType, LIMITS, readSpec, type FieldType, type OwnField, type Spec } from './table.ts'
import type { Db } from './types'

/** The one check of a field, before it is stored. The server asks the same. */
export function fieldError(others: readonly { name: string }[], f: { name: string; type: string; options?: readonly string[] }) {
  const name = f.name.trim()
  if (!name) return 'חסר שם לשדה'
  if (name.length > 40) return 'עד 40 תווים בשם'
  if (['שם', 'כתובת', 'מייל', 'קבוצות', 'הצטרפות', 'מקור', 'מצב'].includes(name) || others.some((x) => x.name === name)) return 'כבר יש עמודה בשם הזה'
  if (!isType(f.type)) return 'סוג השדה לא מוכר'
  if (f.type === 'choice') { const n = cleanOptions(f.options ?? []).length; if (!n) return 'צריך לפחות אפשרות אחת'; if (n > LIMITS.options) return `עד ${LIMITS.options} אפשרויות` }
}
export function viewError(others: readonly { name: string }[], raw: string) {
  const name = raw.trim()
  return !name ? 'חסר שם לתצוגה' : name.length > 30 ? 'עד 30 תווים בשם' : ['פעילים', 'הוסרו', 'חסומים', 'הכול'].includes(name) || others.some((v) => v.name === name) ? 'כבר יש תצוגה בשם הזה' : undefined
}
export function addField(db: Db, a: { id: string; name: string; type: FieldType; options?: string[] }): Db | { error: string } {
  const all = db.fields ?? [], bad = all.length >= LIMITS.fields ? `עד ${LIMITS.fields} שדות` : fieldError(all, a)
  return bad ? { error: bad } : { ...db, fields: [...all, { id: a.id, name: a.name.trim(), type: a.type, ...(a.type === 'choice' ? { options: cleanOptions(a.options ?? []) } : {}) }] }
}
export function editField(db: Db, a: { id: string; name: string; options?: string[] }): Db | { error: string } {
  const all = db.fields ?? [], was = all.find((f) => f.id === a.id); if (!was) return { error: 'השדה לא נמצא' }
  const next: OwnField = { ...was, name: a.name.trim(), ...(was.type === 'choice' && a.options ? { options: cleanOptions(a.options) } : {}) }, bad = fieldError(all.filter((f) => f !== was), next)
  return bad ? { error: bad } : { ...db, fields: all.map((f) => (f === was ? next : f)) }
}
export function deleteField(db: Db, id: string): Db { const f = db.fields?.find((x) => x.id === id); return f ? { ...bin(db, { kind: 'field', id, title: f.name, was: { field: f } }), fields: db.fields!.filter((x) => x !== f) } : db }
export function saveView(db: Db, a: { id: string; name: string; spec: Spec }): Db | { error: string } {
  const all = db.views ?? [], was = all.find((v) => v.id === a.id), bad = !was && all.length >= LIMITS.views ? `עד ${LIMITS.views} תצוגות` : viewError(all.filter((v) => v !== was), a.name); if (bad) return { error: bad }
  const next = { ...was, id: a.id, name: a.name.trim(), spec: readSpec(a.spec) }
  return { ...db, views: was ? all.map((v) => (v === was ? next : v)) : [...all, next] }
}
