import { useEffect, useMemo, useRef, useState } from 'react'
import { commit, db as current, load, useData } from '../data/db'
import { addressError, clean, suggestion } from '../data/email'
import * as ops from '../data/ops'
import type { Source, Subscriber, SubscriberStatus } from '../data/types'
import { navigate, useRoute } from '../shell/router'
import { Button, Checkbox, Chip, closeDialog, closePop, confirmDialog, copyString, Field, Fold, FoldAll, groupBy, IconButton, InlineEdit, LaibyNote, openDialog, openMenu, openPop, Radio, SearchTool, SkeletonRows, StateMessage, Status, Tabs, toast, ToolButton, useFolds, type MenuItem, type Tone } from '../ui'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

const TONE: Record<SubscriberStatus, Tone> = { active: 'live', pending: 'wait', removed: 'off', blocked: 'bad' }
export const STATUS: Record<SubscriberStatus, string> = { active: 'פעיל', pending: 'ממתין לאישור', removed: 'הוסר', blocked: 'חסום' }
export const SOURCES: Record<Source, string> = { mail: 'בקשה במייל', form: 'טופס הרשמה', import: 'ייבוא רשימה', manual: 'הוספה ידנית' }
const VIEWS = { active: 'פעילים', pending: 'ממתינים לאישור', removed: 'הוסרו', blocked: 'חסומים', all: 'הכול' }
const PAGE = 80
const people = (n: number) => (n === 1 ? 'מנוי אחד' : `${ops.num(n)} מנויים`)
/** Filters outlive the screen, so returning to the list finds it as it was left. */
const kept: { filter: ops.Filter; sort: { key: 'joined' | 'name'; up: boolean }; noted: boolean; folds: Record<string, boolean>; panel: Record<string, boolean> } = { filter: { view: 'active', q: '', group: '', source: '' }, sort: { key: 'joined', up: false }, noted: false, folds: {}, panel: {} }
export const showPending = () => { kept.filter = { view: 'pending', q: '', group: '', source: '' }; navigate('subscribers') }

/** People are grouped the way they are sorted: by month of joining, or by first letter. */
const groupOf = (key: 'joined' | 'name') => (s: Subscriber) => {
  if (key === 'joined') return { key: ops.month(s.joined), label: ops.month(s.joined) }
  const label = s.name ? s.name.trim()[0].toUpperCase() : 'ללא שם'
  return { key: label, label }
}

/* Group assignment, shared by the bulk bar and the detail panel */
function GroupPicker({ ids }: { ids: string[] }) {
  const { db } = useData(), set = useMemo(() => new Set(ids), [ids]), chosen = db.subscribers.filter((s) => set.has(s.id)), [name, setName] = useState(''), [error, setError] = useState<string>()
  const create = () => { const bad = ops.nameError(db, name); if (bad) return setError(bad); const g = ops.createGroup(db, name); commit(ops.setGroup(g.db, ids, g.id, true)); setName('') }
  return (
    <div className="picker">
      {db.groups.map((g) => { const n = chosen.filter((s) => s.groups.includes(g.id)).length; return <Checkbox key={g.id} checked={n === chosen.length} mixed={n > 0 && n < chosen.length} onChange={(on) => commit(ops.setGroup(current(), ids, g.id, on))}>{g.name}</Checkbox> })}
      <form onSubmit={(e) => { e.preventDefault(); create() }}><input value={name} placeholder="קבוצה חדשה" aria-label="שם לקבוצה חדשה" maxLength={40} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(undefined) }} /><IconButton type="submit" icon="plus" label="יצירת קבוצה והוספה" /></form>
      {error && <small className="error" role="alert">{error}</small>}
    </div>
  )
}
const pickGroups = (el: HTMLElement, ids: string[]) => (el.getAttribute('aria-expanded') === 'true' ? closePop() : openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <GroupPicker ids={ids} /> }))

function GroupManager() {
  const { db } = useData(), [name, setName] = useState(''), [error, setError] = useState<string>(), [removing, setRemoving] = useState('')
  const create = () => { const bad = ops.nameError(db, name); if (bad) return setError(bad); commit(ops.createGroup(db, name).db); setName('') }
  return (
    <>
      <div className="groupList">{db.groups.map((g) => {
        const planned = db.campaigns.filter((c) => c.audience === g.id && c.status === 'scheduled').length
        return removing === g.id
          ? <div key={g.id} className="ask"><span className="grow">למחוק את ״{g.name}״? המנויים יישארו ברשימה{planned ? `, ו${planned === 1 ? 'דיוור מתוזמן אחד יחזור' : `־${planned} דיוורים מתוזמנים יחזרו`} לטיוטה בלי קהל` : ''}.</span><span className="row"><Button onClick={() => setRemoving('')}>ביטול</Button><Button cls="red" onClick={() => { commit(ops.deleteGroup(current(), g.id), 'הקבוצה נמחקה', true); setRemoving('') }}>מחיקה</Button></span></div>
          : <div key={g.id}><InlineEdit value={g.name} label="שם הקבוצה" validate={(v) => ops.nameError(db, v, g.id)} onSave={(v) => commit(ops.renameGroup(db, g.id, v))} /><small>{people(db.subscribers.filter((s) => s.groups.includes(g.id) && s.status === 'active').length)}</small><IconButton icon="trash" label={`מחיקת ${g.name}`} onClick={() => setRemoving(g.id)} /></div>
      })}{!db.groups.length && <p>קבוצה עוזרת לכתוב רק למי שהנושא נוגע לו.</p>}</div>
      <form className="addLine" onSubmit={(e) => { e.preventDefault(); create() }}><input data-autofocus="" value={name} placeholder="שם לקבוצה חדשה" aria-label="שם לקבוצה חדשה" maxLength={40} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(undefined) }} /><Button type="submit" cls="dark">יצירה</Button></form>
      {error && <small className="error" role="alert">{error}</small>}
    </>
  )
}
const manageGroups = () => openDialog({ title: 'קבוצות', body: <GroupManager /> })

function AddOne() {
  const { db } = useData(), [email, setEmail] = useState(''), [name, setName] = useState(''), [groups, setGroups] = useState<string[]>([]), [error, setError] = useState<string>(), hint = suggestion(email)
  const go = () => {
    const r = ops.addSubscriber(db, { email, name, groups })
    if ('error' in r) return setError(r.error)
    closeDialog(); commit(r.db, 'נוסף לממתינים לאישור'); kept.filter = { ...kept.filter, view: 'pending', q: '' }; navigate('subscribers/' + r.id)
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); go() }}>
      <Field label="כתובת מייל" error={error} hint={hint && <>הכוונה ל־<bdi dir="ltr">{hint}</bdi>? <Button cls="link" onClick={() => setEmail(hint)}>תיקון</Button></>}>{(id, d) => <input id={id} data-autofocus="" type="text" inputMode="email" autoComplete="off" dir="ltr" value={email} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setEmail(e.target.value); setError(undefined) }} />}</Field>
      <Field label="שם (לא חובה)">{(id) => <input id={id} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      {!!db.groups.length && <div className="field"><label>קבוצות</label><div className="chips">{db.groups.map((g) => <button type="button" key={g.id} className="toggle" aria-pressed={groups.includes(g.id)} onClick={() => setGroups(groups.includes(g.id) ? groups.filter((x) => x !== g.id) : [...groups, g.id])}>{g.name}</button>)}</div></div>}
      <p className="quiet">הנמען יקבל בקשת אישור, ויצטרף רק אחרי תשובת ״כן״.</p>
      <div className="row"><Button type="submit" cls="dark">הוספה</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
const addMenu = (el: HTMLElement) => openMenu(el, [{ icon: 'person', label: 'כתובת אחת', run: () => openDialog({ title: 'הוספת מנוי', body: <AddOne /> }) }, { icon: 'import', label: 'ייבוא רשימה', run: () => navigate('import') }])

const removeOne = (chosen: string[], done?: () => void) => {
  const set = new Set(chosen), ids = current().subscribers.filter((s) => set.has(s.id) && (s.status === 'active' || s.status === 'pending')).map((s) => s.id), n = ids.length
  confirmDialog({ title: n === 1 ? 'להסיר את המנוי?' : `להסיר ${people(n)}?`, text: n === 1 ? 'לא יישלחו עוד דיוורים לכתובת הזאת. כדי לחזור, הנמען יצטרך להירשם מחדש.' : 'לא יישלחו אליהם עוד דיוורים. כדי לחזור לרשימה, הנמענים יצטרכו להירשם מחדש.', action: 'הסרה', run: () => { commit(ops.removeSubscribers(current(), ids), n === 1 ? 'המנוי הוסר' : `${people(n)} הוסרו`, true); done?.() } })
}
function rowMenu(s: Subscriber, el: HTMLElement) {
  const can = s.status === 'active' || s.status === 'pending'
  openMenu(el, [
    { icon: 'person', label: 'פרטי המנוי', run: () => navigate('subscribers/' + s.id) },
    { icon: 'copy', label: 'העתקת הכתובת', run: () => void copyString(s.email) },
    ...(can ? [{ icon: 'tag', label: 'קבוצות', run: () => { if (el.isConnected) pickGroups(el, [s.id]) } }, { icon: 'trash', label: 'הסרה מהרשימה', danger: true, run: () => removeOne([s.id]) }] as MenuItem[] : []),
  ])
}

function FilterPop({ value, onChange }: { value: ops.Filter; onChange: (f: ops.Filter) => void }) {
  const { db } = useData(), [f, set] = useState(value), put = (p: Partial<ops.Filter>) => { const n = { ...f, ...p }; set(n); onChange(n) }
  const list = (name: string, title: string, options: [string, string][], v: string, pick: (v: string) => void) => <fieldset><legend>{title}</legend>{options.map(([k, l]) => <Radio key={k} name={name} checked={v === k} onChange={() => pick(k)}>{l}</Radio>)}</fieldset>
  return <div className="filterPop">{list('fg', 'קבוצה', [['', 'כל הקבוצות'], ...db.groups.map((g): [string, string] => [g.id, g.name]), ['none', 'ללא קבוצה']], f.group, (group) => put({ group }))}{list('fs', 'מקור', [['', 'כל המקורות'], ...Object.entries(SOURCES)], f.source, (source) => put({ source }))}</div>
}

export function Subscribers() {
  const { status, db } = useData(), { id } = useRoute(), [filter, setF] = useState(kept.filter), [sort, setS] = useState(kept.sort), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()), [limit, setLimit] = useState(PAGE), [noted, setNoted] = useState(kept.noted)
  const scroller = useRef<HTMLDivElement>(null), last = useRef(-1)
  useEffect(() => { setF(kept.filter) }, [id]) // a new subscriber may have moved the view to "pending"
  const set = (p: Partial<ops.Filter>) => { kept.filter = { ...kept.filter, ...p }; setF(kept.filter); setChosen(new Set()); setLimit(PAGE); last.current = -1; if (scroller.current) scroller.current.scrollTop = 0 }
  const order = (key: 'joined' | 'name', up: boolean) => { kept.sort = { key, up }; setS(kept.sort); last.current = -1 }
  const sortMenu = (el: HTMLElement) => openMenu(el, ([['joined', false, 'הצטרפו לאחרונה'], ['joined', true, 'הוותיקים תחילה'], ['name', true, 'שם, א עד ת'], ['name', false, 'שם, ת עד א']] as const).map(([key, up, label]) => ({ label, checked: sort.key === key && sort.up === up, run: () => order(key, up) })))
  const typos = useMemo(() => ops.suspicious(db), [db]), [onlyTypos, setOnly] = useState(false)
  const list = useMemo(() => {
    const l = onlyTypos ? typos : ops.filterSubscribers(db, filter), d = sort.up ? 1 : -1
    return [...l].sort((a, b) => d * (sort.key === 'joined' ? a.joined.localeCompare(b.joined) : (a.name || a.email).localeCompare(b.name || b.email, 'he')))
  }, [db, filter, sort, onlyTypos, typos])
  const counts = useMemo(() => Object.fromEntries(Object.keys(VIEWS).map((v) => [v, v === 'all' ? db.subscribers.length : db.subscribers.filter((s) => s.status === v).length])), [db])
  const narrowed = !!(filter.q || filter.group || filter.source || onlyTypos)
  const groups = useMemo(() => groupBy(list, groupOf(sort.key)), [list, sort.key]), folds = useFolds(kept.folds, groups, narrowed)
  // Long lists render in steps. Groups below the last rendered row wait for the next step.
  const shown: { key: string; label: string; total: number; ids: string[]; rows: Subscriber[]; from: number }[] = []
  let drawn = 0, more = false
  for (const g of groups) { if (drawn >= limit) { more = true; break } const rows = folds.isOpen(g.key) ? g.rows.slice(0, limit - drawn) : []; shown.push({ key: g.key, label: g.label, total: g.rows.length, ids: g.rows.map((s) => s.id), rows, from: drawn }); drawn += rows.length; if (rows.length && rows.length < g.rows.length) { more = true; break } }
  const visible = shown.flatMap((g) => g.rows), open = db.subscribers.find((s) => s.id === id), ids = useMemo(() => list.filter((s) => chosen.has(s.id)).map((s) => s.id), [list, chosen])
  const select = (at: number, on: boolean, range: boolean) => {
    // A range covers only rows that can be seen, never people inside a closed group.
    const next = new Set(chosen), [a, b] = range && last.current >= 0 ? [Math.min(at, last.current), Math.max(at, last.current)] : [at, at]
    for (const s of visible.slice(a, b + 1)) if (on) next.add(s.id); else next.delete(s.id)
    last.current = at; setChosen(next)
  }
  const pickAll = (ids: string[], on: boolean) => { const next = new Set(chosen); for (const id of ids) if (on) next.add(id); else next.delete(id); last.current = -1; setChosen(next) }
  const filterButton = useRef<HTMLButtonElement>(null), active = !!(filter.group || filter.source), toggleFilter = () => { const el = filterButton.current!; if (el.getAttribute('aria-expanded') === 'true') closePop(); else openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <FilterPop value={filter} onChange={set} /> }) }
  const ready = status === 'ready', none = ready && !db.subscribers.length

  let body
  if (status === 'error') body = <LoadError retry={load} />
  else if (!ready) body = <SkeletonRows rows={12} />
  else if (none) body = <StateMessage icon="contacts" title="עדיין אין מנויים" action={<div className="row"><Button cls="dark" icon="import" onClick={() => navigate('import')}>ייבוא רשימה</Button><Button cls="line" onClick={() => openDialog({ title: 'הוספת מנוי', body: <AddOne /> })}>הוספת כתובת</Button></div>}>אפשר להתחיל מרשימה קיימת. כל נמען יאשר את ההצטרפות לפני שיקבל דיוור.</StateMessage>
  else body = (
    <div className="table people" onKeyDown={rowKeys}>
      {shown.map((g) => { const n = g.ids.filter((x) => chosen.has(x)).length; return (
        <Fold key={g.key} label={g.label} count={g.total} open={folds.isOpen(g.key)} onToggle={() => { last.current = -1; folds.toggle(g.key) }}>
          <div role="table" aria-label={`מנויים: ${g.label}`} aria-rowcount={g.total + 1}>
            <div className="tr head" role="row"><span role="columnheader" className="cCheck"><Checkbox label={`בחירת כל המנויים: ${g.label}`} checked={n === g.total} mixed={n > 0 && n < g.total} onChange={(on) => pickAll(g.ids, on)} /></span><span role="columnheader" className="cName">שם</span><span role="columnheader" className="cMail">כתובת</span><span role="columnheader" className="cGroups">קבוצות</span><span role="columnheader" className="cDate">הצטרפות</span><span role="columnheader" className="cStatus">מצב</span><span role="columnheader" className="cDots"><span className="visuallyHidden">פעולות</span></span></div>
            {g.rows.map((s, i) => (
            <div key={s.id} className={'tr' + (s.id === id ? ' selected' : '') + (chosen.has(s.id) ? ' chosen' : '')} role="row" onClick={(e) => { if (!(e.target as Element).closest('button,label,input')) navigate('subscribers/' + s.id) }}>
          <span role="cell" className="cCheck"><Checkbox label={`בחירת ${s.name || s.email}`} checked={chosen.has(s.id)} onChange={(on, e) => select(g.from + i, on, !!(e.nativeEvent as MouseEvent).shiftKey)} /></span>
          <span role="cell" className="cName"><button type="button" className="rowMain" aria-current={s.id === id || undefined} onClick={() => navigate('subscribers/' + s.id)}>{s.name || <span className="quiet">ללא שם</span>}</button></span>
          <span role="cell" className="cMail"><bdi dir="ltr">{s.email}</bdi></span>
          <span role="cell" className="cGroups">{s.groups.map((g) => ops.groupName(db, g)).join(' · ')}</span>
          <span role="cell" className="cDate">{ops.when(s.joined)}</span>
          <span role="cell" className="cStatus"><Status tone={TONE[s.status]}>{STATUS[s.status]}</Status></span>
          <span role="cell" className="cDots"><IconButton icon="dots" cls="dots" label={`פעולות עבור ${s.name || s.email}`} aria-haspopup="menu" onClick={(e) => rowMenu(s, e.currentTarget)} /></span>
        </div>
            ))}
          </div>
        </Fold>
      ) })}
      {more && <More key={limit} onSeen={() => setLimit((n) => n + PAGE * 2)} />}
      {!list.length && <StateMessage icon="find" title="לא נמצאו מנויים" action={<Button cls="line" onClick={() => { setOnly(false); set({ q: '', group: '', source: '', ...(filter.q || active ? {} : { view: 'all' }) }) }}>{filter.q || active ? 'ניקוי החיפוש והסינון' : 'הצגת כל המנויים'}</Button>}>{filter.q ? <>אין תוצאה עבור ״{filter.q}״{filter.view !== 'all' && ` בין ה${VIEWS[filter.view]}`}.</> : 'אין מנויים שמתאימים לסינון הזה.'}</StateMessage>}
    </div>
  )

  return (
    <ListFrame title="מנויים" onClose={() => navigate('subscribers')} actions={!none && <><IconButton icon="tag" label="ניהול קבוצות" onClick={manageGroups} disabled={!ready} /><Button cls="dark" icon="plus" aria-haspopup="menu" disabled={!ready} onClick={(e) => addMenu(e.currentTarget)}><span className="wideLabel">הוספה</span></Button></>}
      detail={open && <Detail key={open.id} s={open} />}>
      {!none && status !== 'error' && <>
        <div className="toolbar"><Tabs label="מצב המנויים" value={onlyTypos ? '' : filter.view} onChange={(v) => { setOnly(false); set({ view: v as ops.SubscriberView }) }} items={Object.entries(VIEWS).map(([value, label]) => ({ value, label, count: ready ? counts[value] : undefined }))} /></div>
        <div className="listTools">{ids.length
          ? <div className="bulk" role="toolbar" aria-label="פעולות על הבחירה"><IconButton icon="x" label="ביטול הבחירה" onClick={() => setChosen(new Set())} /><b role="status">{ids.length === 1 ? 'מנוי אחד נבחר' : `${ops.num(ids.length)} נבחרו`}</b>{ids.length < list.length && <Button onClick={() => setChosen(new Set(list.map((s) => s.id)))}>בחירת כל ה־{ops.num(list.length)}</Button>}<Button icon="tag" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, ids)}>קבוצות</Button><Button icon="trash" cls="danger" disabled={!db.subscribers.some((s) => chosen.has(s.id) && (s.status === 'active' || s.status === 'pending'))} onClick={() => removeOne(ids, () => setChosen(new Set()))}>הסרה</Button></div>
          : <>
            <ToolButton ref={filterButton} icon="lines" label="סינון" on={active} className="filter" aria-haspopup="dialog" aria-expanded="false" disabled={!ready} onClick={toggleFilter} />
            <ToolButton icon="sort" label="מיון" className="sort" aria-haspopup="menu" disabled={!ready} onClick={(e) => sortMenu(e.currentTarget)} />
            <SearchTool value={filter.q} placeholder="שם או כתובת" onChange={(q) => { setOnly(false); set({ q }) }} />
            {onlyTypos && <Chip label="ביטול הסינון" onRemove={() => setOnly(false)}>כתובות לבדיקה</Chip>}
            {!onlyTypos && filter.group && <Chip label="ביטול סינון הקבוצה" onRemove={() => set({ group: '' })}>{filter.group === 'none' ? 'ללא קבוצה' : ops.groupName(db, filter.group)}</Chip>}
            {!onlyTypos && filter.source && <Chip label="ביטול סינון המקור" onRemove={() => set({ source: '' })}>{SOURCES[filter.source as Source]}</Chip>}
            <small className="count" role="status">{ready && narrowed ? people(list.length) : ''}</small>
            {groups.length > 1 && <FoldAll any={folds.any} onClick={folds.toggleAll} />}
          </>}</div>
      </>}
      <div className="scroll" ref={scroller} data-scroll="" key={status}>
        {ready && !!typos.length && !noted && !onlyTypos && <LaibyNote action="לבדיקה" onAction={() => { setOnly(true); setChosen(new Set()) }} onDismiss={() => { kept.noted = true; setNoted(true) }}>{typos.length === 1 ? 'בכתובת אחת שממתינה לאישור יש כנראה שגיאת הקלדה' : `ב־${typos.length} כתובות שממתינות לאישור יש כנראה שגיאת הקלדה`}, ולכן בקשת האישור לא הגיעה.</LaibyNote>}
        {body}
      </div>
    </ListFrame>
  )
}
function More({ onSeen }: { onSeen: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { const o = new IntersectionObserver((e) => { if (e[0].isIntersecting) onSeen() }, { rootMargin: '500px' }); o.observe(ref.current!); return () => o.disconnect() }, [])
  return <div ref={ref} style={{ height: 1 }} />
}

function Detail({ s }: { s: Subscriber }) {
  const { db } = useData(), can = s.status === 'active' || s.status === 'pending', hint = s.status === 'pending' ? suggestion(s.email) : undefined, mails = ops.deliveries(db, s), [all, setAll] = useState(false), [, redraw] = useState(0), close = () => navigate('subscribers')
  const fold = (key: string) => ({ plain: true, open: kept.panel[key] ?? true, onToggle: () => { kept.panel[key] = !(kept.panel[key] ?? true); redraw((n) => n + 1) } })
  const address = (v: string) => {
    if (clean(v) === s.email) return
    const go = () => { const r = ops.changeAddress(current(), s.id, v); if ('error' in r) toast(r.error); else commit(r.db, 'הכתובת עודכנה וממתינה לאישור', true) }
    if (s.status !== 'active') return go()
    confirmDialog({ title: 'לשנות את הכתובת?', text: 'הכתובת החדשה תצטרך לאשר את ההצטרפות. עד אז לא יישלחו אליה דיוורים.', action: 'שינוי הכתובת', tone: 'dark', run: go })
  }
  const check = (v: string) => addressError(v) ?? (db.subscribers.some((x) => x.id !== s.id && x.email === clean(v)) ? 'הכתובת כבר קיימת ברשימה' : undefined)
  return (
    <section className="art detail" aria-label="פרטי המנוי">
      <PanelHead title="פרטי המנוי" onClose={close}><IconButton icon="copy" label="העתקת הכתובת" onClick={() => void copyString(s.email)} />{can && <IconButton icon="trash" label="הסרה מהרשימה" onClick={() => removeOne([s.id])} />}</PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who">
          <InlineEdit cls="big" value={s.name} label="שם" placeholder="ללא שם" onSave={(v) => commit(ops.renameSubscriber(db, s.id, v), 'השם עודכן', true)} />
          {can ? <InlineEdit value={s.email} label="כתובת" ltr validate={check} onSave={address} /> : <bdi dir="ltr" className="plainMail">{s.email}</bdi>}
          <Status tone={TONE[s.status]}>{STATUS[s.status]}</Status>
        </div>
        {hint && <LaibyNote action="תיקון" onAction={() => address(hint)}>הכוונה כנראה ל־<bdi dir="ltr">{hint}</bdi></LaibyNote>}
        {can && <Fold label="קבוצות" count={s.groups.length || undefined} {...fold('groups')}><div className="chips">{s.groups.map((g) => <Chip key={g} label={`הסרה מ${ops.groupName(db, g)}`} onRemove={() => commit(ops.setGroup(db, [s.id], g, false), 'הוסר מהקבוצה', true)}>{ops.groupName(db, g)}</Chip>)}<Button icon="plus" cls="chipAdd" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, [s.id])}>{s.groups.length ? 'עריכה' : 'הוספה לקבוצה'}</Button></div></Fold>}
        <Fold label="אישור הדיוור" {...fold('consent')}>
          <ol className="trail">
            {s.consent.past?.map((p, i) => <li key={i} className="done"><span>כתובת קודמת</span><small><bdi dir="ltr">{p.email}</bdi> · {p.confirm ? `אושרה בתשובת ״${p.confirm.text}״` : 'לא אושרה'}</small><time dateTime={(p.confirm ?? p.request).at}>{ops.when((p.confirm ?? p.request).at, true)}</time></li>)}
            <li><span>{SOURCES[s.source]}</span><small>{s.consent.request.text}</small><time dateTime={s.consent.request.at}>{ops.when(s.consent.request.at, true)}</time></li>
            {s.consent.confirm ? <li className="done"><span>ההצטרפות אושרה</span><small>התשובה שהתקבלה: ״{s.consent.confirm.text}״</small><time dateTime={s.consent.confirm.at}>{ops.when(s.consent.confirm.at, true)}</time></li> : s.status === 'pending' && <li className="open"><span>ממתין לתשובת ״כן״</span><small>עד לאישור לא יישלחו דיוורים. בקשה שלא נענית נמחקת אחרי 7 ימים.</small></li>}
            {s.ended && <li className="ended"><span>{STATUS[s.status]}</span><small>{s.ended.reason}</small><time dateTime={s.ended.at}>{ops.when(s.ended.at, true)}</time></li>}
          </ol>
          {s.status === 'pending' && <Button cls="line" icon="repeat" onClick={() => toast('הדגמה: בקשת האישור הייתה נשלחת שוב')}>שליחת הבקשה שוב</Button>}
          {s.status === 'removed' && <p className="quiet">רק בקשה חדשה מהנמען תחזיר אותו לרשימה.</p>}
        </Fold>
        {(s.status !== 'pending' || !!mails.length) && <Fold label="דיוורים שנשלחו" count={mails.length || undefined} {...fold('mails')}>{mails.length ? <ul className="plain">{(all ? mails : mails.slice(0, 5)).map((c) => <li key={c.id}><button type="button" onClick={() => navigate('campaigns/' + c.id)}><span>{c.title}</span><small>{ops.when(c.at!)}</small></button></li>)}</ul> : <p className="quiet">עוד לא נשלח דיוור מאז ההצטרפות.</p>}{mails.length > 5 && !all && <Button cls="link" onClick={() => setAll(true)}>הצגת כל {mails.length} הדיוורים</Button>}</Fold>}
      </div>
    </section>
  )
}
