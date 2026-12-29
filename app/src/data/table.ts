/** The people of a business as a table: its own fields, conditions, sort levels, shown columns and saved views. Pure, and shared with the server. */
import type { Subscriber, SubscriberStatus } from './types.ts'

export const FIELD_TYPES = { text: 'טקסט', number: 'מספר', date: 'תאריך', choice: 'בחירה מרשימה', check: 'כן או לא' } as const
export type FieldType = keyof typeof FIELD_TYPES
export type OwnField = { id: string; name: string; type: FieldType; /** Only for a choice. */ options?: string[] }
export const LIMITS = { fields: 20, options: 50, views: 20, rules: 10, sort: 3, value: 300 }
export const isType = (v: unknown): v is FieldType => typeof v === 'string' && Object.hasOwn(FIELD_TYPES, v)

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/, two = (n: number) => String(n).padStart(2, '0')
/** 2027-03-05, from that or from "5.3.2027". Undefined when no such day exists. */
export function readDay(raw: string) {
  const iso = DAY.exec(raw), local = iso ? null : /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(raw)
  if (!iso && !local) return
  const [y, mo, d] = (iso ? iso.slice(1) : local!.slice(1).reverse()).map(Number), t = new Date(Date.UTC(y, mo - 1, d))
  return y > 1800 && y < 2200 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? `${y}-${two(mo)}-${two(d)}` : undefined
}
export const dayText = (v: string) => { const m = DAY.exec(v); return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : v }
/** What is stored for a value as it was typed: always a string, '' for nothing. An `error` says why it cannot be. */
export function cleanValue(f: Pick<OwnField, 'type' | 'options'>, raw: string): { value: string } | { error: string } {
  const v = raw.replace(/\s+/g, ' ').trim()
  if (!v) return { value: '' }
  if (v.length > LIMITS.value) return { error: `עד ${LIMITS.value} תווים` }
  if (f.type === 'number') { const n = v.replace(/,/g, ''); return /^-?\d{1,15}(\.\d{1,6})?$/.test(n) ? { value: String(Number(n)) } : { error: 'צריך מספר' } }
  if (f.type === 'date') { const d = readDay(v); return d ? { value: d } : { error: 'צריך תאריך, למשל 5.3.2027' } }
  if (f.type === 'check') return /^(1|כן|v|x|✓|yes|true)$/i.test(v) ? { value: '1' } : /^(0|לא|no|false)$/i.test(v) ? { value: '' } : { error: 'צריך כן או לא' }
  if (f.type === 'choice') return f.options?.includes(v) ? { value: v } : { error: 'הערך לא נמצא באפשרויות' }
  return { value: v }
}
export const cleanOptions = (list: readonly string[]) => [...new Set(list.map((o) => o.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean))]
/** A file may hold choices the field does not know yet. They are added, up to the limit. */
export function withOptions(f: OwnField, values: Iterable<string>): OwnField {
  if (f.type !== 'choice') return f
  const options = [...new Set([...(f.options ?? []), ...cleanOptions([...values])])].slice(0, LIMITS.options)
  return options.length === f.options?.length ? f : { ...f, options }
}
export const valueText = (f: OwnField, v: string | undefined) => (!v ? '' : f.type === 'date' ? dayText(v) : f.type === 'number' ? Number(v).toLocaleString('he-IL', { maximumFractionDigits: 6 }) : f.type === 'check' ? 'כן' : v)

/* Columns: a few that every person has, and the fields of the business */
export type Column = { key: string; name: string; type: FieldType | 'groups' | 'source' | 'mail' | 'name' }
export const BASE: Column[] = [{ key: 'name', name: 'שם', type: 'name' }, { key: 'email', name: 'כתובת', type: 'mail' }, { key: 'groups', name: 'קבוצות', type: 'groups' }, { key: 'joined', name: 'הצטרפות', type: 'date' }, { key: 'source', name: 'מקור', type: 'source' }]
export const columnsOf = (fields: readonly OwnField[] = []): Column[] => [...BASE, ...fields.map((f) => ({ key: f.id, name: f.name, type: f.type }))]
export const COLS = ['email', 'groups', 'joined']

export const OPS = {
  has: 'מכיל', hasnt: 'לא מכיל', is: 'הוא', isnt: 'אינו', in: 'שייכים ל', out: 'לא שייכים ל', eq: 'שווה ל', gt: 'גדול מ', lt: 'קטן מ', before: 'לפני', after: 'אחרי', recent: 'בימים האחרונים', yes: 'כן', no: 'לא', empty: 'ריק', full: 'לא ריק',
} as const
export type Op = keyof typeof OPS
export const opsFor = (t: Column['type']): Op[] => ({ text: ['has', 'hasnt', 'is', 'empty', 'full'], name: ['has', 'hasnt', 'is', 'empty', 'full'], mail: ['has', 'hasnt', 'is'], number: ['eq', 'gt', 'lt', 'empty', 'full'], date: ['before', 'after', 'recent', 'empty', 'full'], choice: ['is', 'isnt', 'empty', 'full'], check: ['yes', 'no'], groups: ['in', 'out', 'empty', 'full'], source: ['is', 'isnt'] } as Record<Column['type'], Op[]>)[t]
/** These say everything by themselves. */
export const bare = (op: Op) => ['yes', 'no', 'empty', 'full'].includes(op)
export type Rule = { key: string; op: Op; value: string }
export type Sort = { key: string; up: boolean }
export type Spec = { view: SubscriberStatus | 'all'; group: string; source: string; /** Every condition, or any one of them. */ all: boolean; rules: Rule[]; sort: Sort[]; cols: string[] }
export type SavedView = { id: string; name: string; spec: Spec }
export const PLAIN: Spec = { view: 'active', group: '', source: '', all: true, rules: [], sort: [{ key: 'joined', up: false }], cols: COLS }
export const sameSpec = (a: Spec, b: Spec) => { const k = (s: Spec) => JSON.stringify([s.view, s.group, s.source, s.rules.length > 1 && !s.all, s.rules.map((r) => [r.key, r.op, r.value]), s.sort.map((x) => [x.key, x.up]), [...s.cols].sort()]); return k(a) === k(b) }

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : ''), list = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : [])
/** Reads a view from outside. Anything that is not understood is left out, so an old or broken one still opens. */
export function readSpec(raw: unknown): Spec {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, sort = list(s.sort, LIMITS.sort).filter((x) => x && typeof x.key === 'string').map((x) => ({ key: str(x.key, 80), up: x.up === true }))
  return {
    view: ['active', 'removed', 'blocked', 'all'].includes(s.view as string) ? (s.view as Spec['view']) : 'active', group: str(s.group, 80), source: str(s.source, 20), all: s.all !== false,
    rules: list(s.rules, LIMITS.rules).filter((r) => r && typeof r.key === 'string' && Object.hasOwn(OPS, r.op)).map((r) => ({ key: str(r.key, 80), op: r.op as Op, value: str(r.value, LIMITS.value) })), sort: sort.length ? sort : PLAIN.sort, cols: list(s.cols, LIMITS.fields + BASE.length).filter((c) => typeof c === 'string').map((c) => str(c, 80)),
  }
}

/** The day in Israel, for comparing a moment with a day. */
const CLOCK = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }), days = new Map<string, string>()
/** Asked for every person at every key, so each moment is worked out once. */
const dayOf = (iso: string) => { let d = days.get(iso); if (!d) { if (days.size > 2e5) days.clear(); days.set(iso, d = CLOCK.format(new Date(iso))) } return d }
/** A number as people type it: "1,200". */
const numberOf = (v: string) => Number(v.replace(/,/g, '').trim() || NaN)
/** The plain value behind a cell, as conditions and sorting see it. */
export const valueOf = (s: Subscriber, key: string): string => (key === 'name' ? s.name : key === 'email' ? s.email : key === 'joined' ? s.joined : key === 'source' ? s.source : key === 'groups' ? s.groups.join(' ') : s.extra?.[key] ?? '')
/** A condition still being written, or about a field that is gone, holds nobody back. */
const complete = (r: Rule, columns: Column[]) => { const c = columns.find((x) => x.key === r.key); return !!c && opsFor(c.type).includes(r.op) && (bare(r.op) || (!!r.value.trim() && !(c.type === 'date' && r.op !== 'recent' && !readDay(r.value)) && !((c.type === 'number' || r.op === 'recent') && !Number.isFinite(numberOf(r.value))))) }
export const working = (spec: Spec, fields?: readonly OwnField[]) => { const c = columnsOf(fields); return spec.rules.filter((r) => complete(r, c)) }
export function meets(s: Subscriber, r: Rule, now = new Date()): boolean {
  if (r.key === 'groups') return r.op === 'in' ? s.groups.includes(r.value) : r.op === 'out' ? !s.groups.includes(r.value) : r.op === 'empty' ? !s.groups.length : !!s.groups.length
  const v = valueOf(s, r.key), a = v.toLowerCase(), b = r.value.trim().toLowerCase(), day = () => (r.key === 'joined' ? dayOf(v) : v)
  switch (r.op) {
    case 'has': return a.includes(b)
    case 'hasnt': return !a.includes(b)
    case 'is': return a === b
    case 'isnt': return a !== b
    case 'eq': return !!v && Number(v) === numberOf(b)
    case 'gt': return !!v && Number(v) > numberOf(b)
    case 'lt': return !!v && Number(v) < numberOf(b)
    case 'before': return !!v && day() < readDay(b)!
    case 'after': return !!v && day() > readDay(b)!
    case 'recent': { const from = dayOf(new Date(now.getTime() - Math.min(1e5, Math.abs(numberOf(b))) * 864e5).toISOString()), d = v && day(); return !!d && d >= from && d <= dayOf(now.toISOString()) }
    case 'empty': case 'no': return !v
    case 'full': case 'yes': return !!v
    default: return true
  }
}
export function pick(people: readonly Subscriber[], spec: Spec, fields?: readonly OwnField[], q = '', now = new Date()): Subscriber[] {
  const rules = working(spec, fields), word = q.trim().toLowerCase(), own = (fields ?? []).filter((f) => f.type === 'text' || f.type === 'choice')
  return people.filter((s) => (spec.view === 'all' || s.status === spec.view) && (!spec.group || (spec.group === 'none' ? !s.groups.length : s.groups.includes(spec.group))) && (!spec.source || s.source === spec.source)
    && (!word || s.email.includes(word) || s.name.toLowerCase().includes(word) || own.some((f) => s.extra?.[f.id]?.toLowerCase().includes(word))) && (!rules.length || (spec.all ? rules.every((r) => meets(s, r, now)) : rules.some((r) => meets(s, r, now)))))
}
/** `say` gives the words of a cell where the stored value is an id. Whoever has nothing there comes last, in both directions. */
export function arrange(people: readonly Subscriber[], spec: Spec, fields: readonly OwnField[] | undefined, say: (s: Subscriber, key: string) => string): Subscriber[] {
  const columns = columnsOf(fields), levels = spec.sort.flatMap((l) => { const c = columns.find((x) => x.key === l.key); return c ? [{ ...l, type: c.type }] : [] }), words = new Intl.Collator('he', { numeric: true })
  const read = (s: Subscriber, l: (typeof levels)[number]) => (l.key === 'name' ? s.name || s.email : l.type === 'groups' || l.type === 'source' ? say(s, l.key) : valueOf(s, l.key))
  const rows = people.map((s) => ({ s, v: levels.map((l) => read(s, l)) }))
  return rows.sort((a, b) => {
    for (let i = 0; i < levels.length; i++) {
      const x = a.v[i], y = b.v[i], l = levels[i]; if (x === y) continue
      if (!x || !y) return x ? -1 : 1
      const d = l.type === 'number' ? Number(x) - Number(y) : l.type === 'date' ? (x < y ? -1 : 1) : words.compare(x, y); if (d) return l.up ? d : -d
    }
    return 0
  }).map((r) => r.s)
}
/** Cells that a spreadsheet could run as a formula are neutralised. */
const cell = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) && !/^-?[\d.,]+$/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`
export const toCsv = (head: string[], rows: string[][]) => '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
