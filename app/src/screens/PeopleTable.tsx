/** What makes the list of people a table of the business's own: conditions and sort levels, columns, fields, saved views and a file to take away. */
import { useState } from 'react'
import { act, can, db as current, newId, send, useData } from '../data/db'
import { connected } from '../data/api'
import * as ops from '../data/ops'
import { bare, cleanOptions, cleanValue, COLS, columnsOf, dayText, FIELD_TYPES, LIMITS, opsFor, OPS, toCsv, valueText, type Column, type FieldType, type Op, type OwnField, type Rule, type SavedView, type Spec } from '../data/table'
import type { Db, Subscriber } from '../data/types'
import { Button, Checkbox, closeDialog, closePop, Field, IconButton, InlineEdit, openDialog, openPop, Select, toast } from '../ui'
import { SOURCES, STATUS } from './Subscribers'

/** The words of a cell. */
export function cellText(db: Db, s: Subscriber, key: string): string {
  if (key === 'groups') return s.groups.map((g) => ops.groupName(db, g)).join(' · ')
  if (key === 'source') return SOURCES[s.source]
  const f = db.fields?.find((x) => x.id === key)
  return f ? valueText(f, s.extra?.[key]) : key === 'name' ? s.name : key === 'email' ? s.email : ops.when(s.joined)
}

/* Conditions and sort levels, in one quiet strip under the tools */
const firstRule = (c: Column): Rule => ({ key: c.key, op: opsFor(c.type)[0], value: '' })
export function Tray({ spec, set, onClose }: { spec: Spec; set: (p: Partial<Spec>) => void; onClose: () => void }) {
  const { db } = useData(), columns = columnsOf(db.fields), rule = (i: number, r?: Rule) => set({ rules: spec.rules.flatMap((x, k) => (k !== i ? [x] : r ? [r] : [])) }), names = columns.map((c) => ({ value: c.key, label: c.name })), left = names.filter((n) => !spec.sort.some((s) => s.key === n.value))
  return (
    <section className="tray" aria-label="תנאים ומיון">
      <div className="trayPart"><h2>תנאים</h2><div className="grow">
        {spec.rules.length > 1 && <Select label="איך התנאים פועלים יחד" value={spec.all ? 'all' : 'any'} onChange={(v) => set({ all: v === 'all' })} options={[{ value: 'all', label: 'כל התנאים מתקיימים' }, { value: 'any', label: 'אחד התנאים מתקיים' }]} />}
        {spec.rules.map((r, i) => { const c = columns.find((x) => x.key === r.key); return (
          <div className="trayRow" key={i}>
            <Select label={`תנאי ${i + 1}: עמודה`} value={r.key} placeholder="שדה שנמחק" onChange={(key) => rule(i, firstRule(columns.find((x) => x.key === key)!))} options={names} />
            {c && <Select label={`תנאי ${i + 1}: יחס`} value={r.op} onChange={(op) => rule(i, { ...r, op: op as Op, value: (op === 'recent') === (r.op === 'recent') ? r.value : '' })} options={opsFor(c.type).map((o) => ({ value: o, label: OPS[o] }))} />}
            {c && !bare(r.op) && <Value c={c} r={r} n={i + 1} db={db} onChange={(value) => rule(i, { ...r, value })} />}
            <IconButton icon="x" label={`הסרת תנאי ${i + 1}`} onClick={() => rule(i)} />
          </div>) })}
        {spec.rules.length < LIMITS.rules && <Button icon="plus" cls="trayAdd" onClick={() => set({ rules: [...spec.rules, firstRule(columns.find((c) => c.key === db.fields?.[0]?.id) ?? columns[0])] })}>תנאי</Button>}
      </div></div>
      <div className="trayPart"><h2>מיון</h2><div className="grow">
        {spec.sort.map((l, i) => { const c = columns.find((x) => x.key === l.key), change = (p: Partial<typeof l>) => set({ sort: spec.sort.map((x, k) => (k === i ? { ...x, ...p } : x)) }); return (
          <div className="trayRow" key={l.key}>
            <Select label={`מיון ${i + 1}: עמודה`} value={l.key} placeholder="שדה שנמחק" onChange={(key) => change({ key })} options={names.filter((n) => n.value === l.key || left.includes(n))} />
            <Select label={`מיון ${i + 1}: כיוון`} value={l.up ? 'up' : 'down'} onChange={(v) => change({ up: v === 'up' })} options={[{ value: 'up', label: c?.type === 'date' ? 'מהמוקדם למאוחר' : c?.type === 'number' ? 'מהקטן לגדול' : 'א עד ת' }, { value: 'down', label: c?.type === 'date' ? 'מהמאוחר למוקדם' : c?.type === 'number' ? 'מהגדול לקטן' : 'ת עד א' }]} />
            {spec.sort.length > 1 && <IconButton icon="x" label={`הסרת מיון ${i + 1}`} onClick={() => set({ sort: spec.sort.filter((x) => x !== l) })} />}
          </div>) })}
        {spec.sort.length < LIMITS.sort && !!left.length && <Button icon="plus" cls="trayAdd" onClick={() => set({ sort: [...spec.sort, { key: left[0].value, up: true }] })}>ואחר כך לפי</Button>}
      </div></div>
      <IconButton icon="x" cls="trayClose" label="סגירת התנאים" onClick={onClose} />
    </section>
  )
}
function Value({ c, r, n, db, onChange }: { c: Column; r: Rule; n: number; db: Db; onChange: (v: string) => void }) {
  const label = `תנאי ${n}: ערך`, options = c.type === 'groups' ? db.groups.map((g) => ({ value: g.id, label: g.name })) : c.type === 'source' ? Object.entries(SOURCES).map(([value, l]) => ({ value, label: l })) : c.type === 'choice' ? (db.fields?.find((f) => f.id === c.key)?.options ?? []).map((o) => ({ value: o, label: o })) : undefined
  if (options) return <Select label={label} value={r.value} placeholder="בחירה" onChange={onChange} options={options} />
  const number = c.type === 'number' || r.op === 'recent'
  return <input className="trayValue" aria-label={label} dir={number || c.type === 'date' || c.type === 'mail' ? 'ltr' : 'auto'} inputMode={number ? 'decimal' : undefined} placeholder={r.op === 'recent' ? '30' : c.type === 'date' ? '5.3.2027' : 'ערך'} value={r.value} maxLength={LIMITS.value} onChange={(e) => onChange(e.target.value)} />
}

/* Columns */
function ColumnList({ cols, onChange }: { cols: string[]; onChange: (cols: string[]) => void }) {
  const { db } = useData(), [on, set] = useState(cols), flip = (key: string, v: boolean) => { const next = v ? [...on, key] : on.filter((x) => x !== key); set(next); onChange(next) }
  return <div className="picker">{columnsOf(db.fields).slice(1).map((c) => <Checkbox key={c.key} checked={on.includes(c.key)} onChange={(v) => flip(c.key, v)}>{c.name}</Checkbox>)}{can('people') && <><hr /><Button icon="adjust" onClick={() => { closePop(); fieldsDialog() }}>שדות של העסק</Button></>}</div>
}
export const pickColumns = (el: HTMLElement, cols: string[], onChange: (cols: string[]) => void) => (el.getAttribute('aria-expanded') === 'true' ? closePop() : openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <ColumnList cols={cols} onChange={onChange} /> }))
/** Widths for the shown columns. The default choice keeps the widths of the design. */
export function gridOf(spec: Spec, db: Db) {
  const keys = columnsOf(db.fields).map((c) => c.key).filter((k) => k !== 'name' && spec.cols.includes(k)), plain = keys.join() === COLS.join()
  const w: Record<string, [string, number]> = { email: ['minmax(180px, 1.5fr)', 180], groups: ['minmax(110px, 1.1fr)', 110], joined: ['134px', 134], source: ['112px', 112] }, own: [string, number] = ['minmax(104px, 1fr)', 104]
  const all = [['18px', 18], ['minmax(150px, 1.05fr)', 150], ...keys.map((k) => w[k] ?? own), ...(spec.view === 'active' ? [] : [['92px', 92]]), ['28px', 28]] as [string, number][]
  return { keys, extra: keys.filter((k) => !COLS.includes(k)), plain, style: { '--grid': all.map((x) => x[0]).join(' '), '--least': all.reduce((n, x) => n + x[1] + 14, 6) + 'px' } as React.CSSProperties }
}

/* The business's own fields */
export const fieldsDialog = (start?: 'new') => openDialog({ title: 'שדות של העסק', body: <Fields start={start} /> })
function Fields({ start }: { start?: 'new' }) {
  const { db } = useData(), fields = db.fields ?? [], [edit, setEdit] = useState<OwnField | 'new' | undefined>(start)
  if (edit) return <FieldForm key={edit === 'new' ? 'new' : edit.id} f={edit === 'new' ? undefined : edit} done={() => (start ? closeDialog() : setEdit(undefined))} />
  return (
    <div className="stack">
      {fields.length ? <ul className="setList">{fields.map((f) => <li key={f.id}><div className="grow"><b><bdi>{f.name}</bdi></b><small>{FIELD_TYPES[f.type]}{f.options && ` · ${f.options.length === 1 ? 'אפשרות אחת' : `${f.options.length} אפשרויות`}`}</small></div><IconButton icon="pencil" label={`עריכת ${f.name}`} onClick={() => setEdit(f)} /><IconButton icon="trash" label={`מחיקת ${f.name}`} onClick={() => act({ do: 'deleteField', id: f.id }, `״${f.name}״ נמחק`, true)} /></li>)}</ul> : <p className="quiet">כאן מוסיפים פרטים שחשובים לעסק, כמו עיר, טלפון או תאריך. הם מופיעים אצל כל מנוי, ואפשר לסנן ולמיין לפיהם.</p>}
      <div className="row"><Button cls="dark" icon="plus" disabled={fields.length >= LIMITS.fields} onClick={() => setEdit('new')}>שדה חדש</Button><Button onClick={closeDialog}>סגירה</Button></div>
    </div>
  )
}
function FieldForm({ f, done }: { f?: OwnField; done: () => void }) {
  const [name, setName] = useState(f?.name ?? ''), [type, setType] = useState<FieldType>(f?.type ?? 'text'), [text, setText] = useState(f?.options?.join('\n') ?? ''), [error, setError] = useState<string>()
  const save = () => {
    const options = type === 'choice' ? { options: cleanOptions(text.split('\n')) } : {}
    const bad = f ? act({ do: 'editField', id: f.id, name, ...options }, 'השדה עודכן', true) : act({ do: 'addField', id: newId('f'), name, type, ...options }, 'השדה נוסף')
    if (bad) setError(bad); else done()
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save() }}>
      <Field label="שם השדה" error={error}>{(id, d) => <input id={id} data-autofocus="" autoFocus autoComplete="off" maxLength={40} value={name} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setName(e.target.value); setError(undefined) }} />}</Field>
      {!f && <div className="field"><label id="fieldType">מה נרשם בו</label><Select labelledBy="fieldType" id="fieldTypeSelect" value={type} onChange={(v) => { setType(v as FieldType); setError(undefined) }} options={Object.entries(FIELD_TYPES).map(([value, label]) => ({ value, label }))} /></div>}
      {type === 'choice' && <Field label="האפשרויות, אחת בכל שורה">{(id) => <textarea id={id} rows={6} value={text} onChange={(e) => { setText(e.target.value); setError(undefined) }} />}</Field>}
      {f && type === 'choice' && <p className="quiet">אפשרות שהוסרה נשארת אצל מי שכבר נבחרה להם.</p>}
      <div className="row"><Button type="submit" cls="dark">{f ? 'שמירה' : 'הוספה'}</Button><Button onClick={done}>ביטול</Button></div>
    </form>
  )
}
/** The fields of one person, edited in place. */
export function OwnFields({ s }: { s: Subscriber }) {
  const { db } = useData(), may = can('people'), fields = (db.fields ?? []).filter((f) => may || s.extra?.[f.id]), save = (f: OwnField, v: string) => { const bad = act({ do: 'setField', id: s.id, field: f.id, value: v }, `${f.name}: ${v ? 'נשמר' : 'נוקה'}`, true); if (bad) toast(bad) }
  if (!fields.length && !may) return <p className="quiet">לא נרשמו פרטים.</p>
  return (
    <div className="ownFields">
      {fields.map((f) => { const v = s.extra?.[f.id] ?? '', shown = f.type === 'date' ? dayText(v) : v; return (
        <div key={f.id}><span id={'of' + f.id}>{f.name}</span>
          {!may ? <bdi>{valueText(f, v)}</bdi> : f.type === 'choice' ? <Select labelledBy={'of' + f.id} id={'ofs' + f.id} value={v} placeholder="ללא" onChange={(x) => save(f, x)} options={[{ value: '', label: 'ללא' }, ...[...new Set([...(f.options ?? []), ...(v ? [v] : [])])].map((o) => ({ value: o, label: o }))]} />
            : f.type === 'check' ? <Checkbox label={f.name} checked={!!v} onChange={(on) => save(f, on ? '1' : '')} />
              : <InlineEdit value={shown} label={f.name} placeholder="הוספה" ltr={f.type !== 'text'} validate={(x) => { const r = cleanValue(f, x); return 'error' in r ? r.error : undefined }} onSave={(x) => save(f, x)} />}
        </div>) })}
      {may && (db.fields?.length ?? 0) < LIMITS.fields && <Button icon="plus" cls="chipAdd" onClick={() => fieldsDialog('new')}>שדה חדש</Button>}
    </div>
  )
}

/* Views */
export function nameView(spec: Spec, view: SavedView | undefined, done: (id: string) => void) { openDialog({ title: view ? 'שם התצוגה' : 'תצוגה חדשה', body: <NameView spec={spec} view={view} done={done} /> }) }
function NameView({ spec, view, done }: { spec: Spec; view?: SavedView; done: (id: string) => void }) {
  const [name, setName] = useState(view?.name ?? ''), [error, setError] = useState<string>()
  const save = () => { const id = view?.id ?? newId('v'), bad = act({ do: 'saveView', id, name, spec: view?.spec ?? spec }, 'התצוגה נשמרה', !!view); if (bad) return setError(bad); closeDialog(); done(id) }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save() }}>
      <Field label="שם" error={error}>{(id, d) => <input id={id} data-autofocus="" autoComplete="off" maxLength={30} value={name} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setName(e.target.value); setError(undefined) }} />}</Field>
      {!view && <p className="quiet">הסינון, המיון והעמודות יישמרו בלשונית, וכל הצוות יראה אותה.</p>}
      <div className="row"><Button type="submit" cls="dark">שמירה</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
/** The rows and columns on the screen, as a file. It is written in the log first; without that there is no file. */
export async function download(list: Subscriber[], spec: Spec, name: string) {
  const db = current(), a = { do: 'exportList', count: list.length, name } as const, columns = columnsOf(db.fields).filter((c) => c.key === 'name' || spec.cols.includes(c.key))
  if (connected ? !(await send(a)) : act(a)) return
  const csv = toCsv([...columns.map((c) => c.name), 'מצב'], list.map((s) => [...columns.map((c) => (c.key === 'joined' ? new Date(s.joined).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }) : c.type === 'number' ? s.extra?.[c.key] ?? '' : cellText(db, s, c.key))), STATUS[s.status]]))
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a')
  link.href = url; link.download = `מנויים - ${name}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast(list.length === 1 ? 'הורדה שורה אחת' : `הורדו ${ops.num(list.length)} שורות`)
}
