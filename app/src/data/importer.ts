/** Column mapping and row review for an import. Pure functions. */
import { addressError, clean, extract, suggestion } from './email'
import { isForgotten } from './ops'
import { cleanOptions, cleanValue, LIMITS, withOptions, type OwnField } from './table'
import type { Db, Subscriber } from './types'

type Known = 'email' | 'name' | 'first' | 'last' | 'skip'
/** A column of the file goes to one of these, or to a field of the business: "f:<id>". */
export type Role = Known | `f:${string}`
export type Verdict = 'new' | 'known' | 'invalid' | 'repeat' | 'left'
export type Row = { line: number; email: string; name: string; verdict: Verdict; reason?: string; hint?: string; extra?: Record<string, string>; /** Valid, but probably a slip: waits for the owner. */ soft?: boolean; existing?: string }

export const ROLES: Record<Known, string> = { email: 'כתובת מייל', name: 'שם מלא', first: 'שם פרטי', last: 'שם משפחה', skip: 'לא לייבא' }
const HEADS: [Role, RegExp][] = [['email', /mail|מייל|דוא|כתובת אלקטרונית/i], ['first', /first|given|פרטי/i], ['last', /last|family|surname|משפחה/i], ['name', /name|שם/i]]

export const isHeader = (row: string[]) => !row.some((c) => c.includes('@')) && row.some((c) => HEADS.some(([, re]) => re.test(c)))

/** A title that is the name of one of the business's fields goes to that field. */
export function guess(rows: string[][], fields: OwnField[] = []): { header: boolean; roles: Role[] } {
  const header = isHeader(rows[0]), body = rows.slice(header ? 1 : 0, 60), cols = rows[0].length
  const share = (i: number, f: (s: string) => boolean) => { const v = body.map((r) => r[i]).filter(Boolean); return v.length ? v.filter(f).length / v.length : 0 }
  const roles: Role[] = Array(cols).fill('skip')
  // The column with the most addresses wins, whatever its title says.
  const mail = Array.from({ length: cols }, (_, i) => ({ i, s: share(i, (v) => v.includes('@')) })).sort((a, b) => b.s - a.s)[0]
  if (mail.s > 0) roles[mail.i] = 'email'
  if (header) rows[0].forEach((h, i) => { const r = HEADS.find(([, re]) => re.test(h))?.[0]; if (r && r !== 'email' && roles[i] === 'skip' && !roles.includes(r)) roles[i] = r })
  else { const i = roles.findIndex((r, k) => r === 'skip' && share(k, (v) => /^[\p{L}\s,'"׳״־.-]{2,60}$/u.test(v)) > .7); if (i >= 0) roles[i] = 'name' }
  if (header) rows[0].forEach((h, i) => { const f = fields.find((x) => x.name === h.trim()); if (f && roles[i] !== 'email' && !roles.includes(`f:${f.id}`)) roles[i] = `f:${f.id}` })
  if (roles.includes('name') && roles.includes('first')) roles[roles.indexOf('name')] = 'skip'
  return { header, roles }
}

/** Gives a role to a column. Every role except "skip" is held by one column at a time, and a full name replaces its parts. */
export function assign(roles: Role[], at: number, role: Role): Role[] {
  return roles.map((r, i) => (i === at ? role : role !== 'skip' && (r === role || (role === 'name' && (r === 'first' || r === 'last')) || ((role === 'first' || role === 'last') && r === 'name')) ? 'skip' : r))
}

/** The value of one cell for a field. A new choice is welcome; what does not fit the type is left out. */
export function fits(f: OwnField, raw: string) { const v = cleanValue(f, raw); return 'value' in v ? v.value : f.type === 'choice' ? cleanOptions([raw])[0] ?? '' : undefined }
function extras(cells: string[], roles: Role[], fields: OwnField[] = []) {
  const out: Record<string, string> = {}
  roles.forEach((r, i) => { const f = r.startsWith('f:') && fields.find((x) => 'f:' + x.id === r), v = f && fits(f, cells[i] ?? ''); if (v) out[(f as OwnField).id] = v })
  return Object.keys(out).length ? out : undefined
}
const REASON: Record<Subscriber['status'], string> = { active: 'כבר ברשימה', removed: 'הוסרו בעבר', blocked: 'הכתובת חסומה' }
/** `fixes` maps a line number to a corrected address, or to null when the row is dropped.
    People who left or were blocked are skipped with no override (consent invariant). */
export function review(sheet: string[][], header: boolean, roles: Role[], fixes: Record<number, string | null>, db: Db, kept: number[] = [], top = 0): Row[] {
  const at = (r: Role) => roles.indexOf(r), known = new Map(db.subscribers.map((s) => [s.email, s])), seen = new Map<string, number>(), out: Row[] = []
  sheet.slice(header ? 1 : 0).forEach((cells, i) => {
    const line = i + top + (header ? 2 : 1)
    if (fixes[line] === null) return
    const name = (at('name') >= 0 ? cells[at('name')] : [cells[at('first')], cells[at('last')]].filter(Boolean).join(' ')).trim()
    const cell = extract(cells[at('email')] ?? ''), email = clean(fixes[line] ?? cell.email), bad = addressError(email), found = known.get(email)
    const row: Row = { line, email, name: name || cell.name, verdict: 'new' }
    const extra = extras(cells, roles, db.fields); if (extra) row.extra = extra
    if (bad) Object.assign(row, { verdict: 'invalid', reason: bad })
    else if (seen.has(email)) Object.assign(row, { verdict: 'repeat', reason: `זהה לשורה ${seen.get(email)}` })
    else if (!found && isForgotten(db, email)) Object.assign(row, { verdict: 'left', reason: 'נמחקו לבקשתם' })
    else if (found) Object.assign(row, { verdict: found.status === 'active' ? 'known' : 'left', reason: REASON[found.status], existing: found.id })
    const hint = suggestion(email)
    if (hint && !addressError(hint) && (row.verdict === 'invalid' || row.verdict === 'new')) {
      row.hint = hint
      if (row.verdict === 'new' && !kept.includes(line)) Object.assign(row, { verdict: 'invalid', soft: true, reason: 'ייתכן שיש שגיאת הקלדה' })
    }
    if (!bad && !row.soft && !seen.has(email)) seen.set(email, line)
    out.push(row)
  })
  return out
}
export const tally = (rows: Row[]) => rows.reduce((n, r) => { n[r.verdict]++; return n }, { new: 0, known: 0, invalid: 0, repeat: 0, left: 0 } as Record<Verdict, number>)

/** Everyone enters as active, on the owner's recorded statement of consent. Known subscribers only gain the chosen group; their status never changes. */
export function importBatch(db: Db, rows: Row[], group: string, source: string, at = new Date().toISOString()): Db {
  const fresh = rows.filter((r) => r.verdict === 'new' && !isForgotten(db, r.email) && !db.subscribers.some((s) => s.email === r.email)), known = new Set(rows.filter((r) => r.verdict === 'known').map((r) => r.existing))
  const added = fresh.map((r, i): Subscriber => ({ id: `i${at.replace(/\D/g, '')}-${r.line}-${i}`, email: r.email, name: r.name, status: 'active', groups: group ? [group] : [], ...(r.extra ? { extra: r.extra } : {}), source: 'import', joined: at, consent: { request: { at, text: source } } }))
  const existing = group && known.size ? db.subscribers.map((s) => (known.has(s.id) && !s.groups.includes(group) ? { ...s, groups: [...s.groups, group] } : s)) : db.subscribers
  const fields = db.fields?.map((f) => withOptions(f, fresh.flatMap((r) => r.extra?.[f.id] ?? [])))
  // A choice that the field had no room for is left out, as the server does.
  const full = new Map(fields?.flatMap((f) => (f.type === 'choice' && f.options!.length >= LIMITS.options ? [[f.id, new Set(f.options)] as const] : [])))
  if (full.size) for (const s of added) if (s.extra) s.extra = Object.fromEntries(Object.entries(s.extra).filter(([k, v]) => full.get(k)?.has(v) ?? true))
  return { ...db, ...(fields ? { fields } : {}), subscribers: [...added, ...existing] }
}
/** A downloadable list of the rows that were not imported. Cells that could run as formulas are neutralised. */
export function leftoverCsv(rows: Row[]) {
  const cell = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`
  return '\ufeff' + [['שורה', 'כתובת', 'שם', 'סיבה'], ...rows.filter((r) => r.verdict !== 'new').map((r) => [String(r.line), r.email, r.name, r.reason ?? ''])].map((r) => r.map(cell).join(',')).join('\r\n')
}
