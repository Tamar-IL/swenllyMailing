import { useEffect, useMemo, useRef, useState } from 'react'
import { mayDo } from '../data/roles'
import { act, arrived, can as allowed, db as current, load, me, newId, useData } from '../data/db'
import { api, connected } from '../data/api'
import { addressOf, freeSlug } from '../data/join'
import { addressError, clean, suggestion } from '../data/email'
import * as ops from '../data/ops'
import { contentOf } from '../data/content'
import { spaced } from '../data/space'
import { arrange, COLS, columnsOf, opsFor, pick, PLAIN, readSpec, sameSpec, working, type Spec } from '../data/table'
import { pair, useDates } from '../data/dates'
import { daysLeft } from '../data/trash'
import type { Db, Source, Subscriber, SubscriberStatus } from '../data/types'
import { navigate, useRoute } from '../shell/router'
import { Button, Checkbox, Chip, closeDialog, closePop, confirmDialog, copyString, Field, Fold, FoldAll, groupBy, Count, IconButton, InlineEdit, LaibyNote, openDialog, openMenu, openPop, Radio, SearchTool, SkeletonRows, StateMessage, Status, Tabs, toast, ToolButton, Trend, useFolds, type MenuItem, type Tone } from '../ui'
import { cellText, download, gridOf, nameView, OwnFields, pickColumns, Tray } from './PeopleTable'
import { Face, FaceEdit } from './Face'
import { ListFrame, LoadError, MadeBy, More, PanelHead, rowKeys, When } from './frame'

const TONE: Record<SubscriberStatus, Tone> = { active: 'live', removed: 'off', blocked: 'bad' }
export const STATUS: Record<SubscriberStatus, string> = { active: 'פעיל', removed: 'הוסר', blocked: 'חסום' }
export const SOURCES: Record<Source, string> = { mail: 'בקשה במייל', form: 'טופס הרשמה', import: 'ייבוא רשימה', manual: 'הוספה ידנית' }
const VIEWS = { active: 'פעילים', removed: 'הוסרו', blocked: 'חסומים', all: 'הכול' }
const PAGE = 80
const people = (n: number) => (n === 1 ? 'מנוי אחד' : `${ops.num(n)} מנויים`)
/** Filters outlive the screen, so returning to the list finds it as it was left. */
const COLUMNS = spaced('laiby.columns')
const myColumns = (): string[] => { try { const c = JSON.parse(localStorage.getItem(COLUMNS) ?? 'null') as unknown; return Array.isArray(c) ? readSpec({ cols: c }).cols : COLS } catch { return COLS } }
const plain = (): Spec => ({ ...PLAIN, cols: myColumns() })
const kept: { spec: Spec; q: string; /** The saved view it started from. */ base: string; tray: boolean; noted: boolean; folds: Record<string, boolean>; panel: Record<string, boolean> } = { spec: plain(), q: '', base: '', tray: false, noted: false, folds: {}, panel: {} }
export const showGroup = (group: string) => { kept.spec = { ...plain(), group }; kept.q = ''; kept.base = ''; navigate('subscribers') }

/** People are grouped the way they are sorted: by month, by first letter, or by the value itself where values repeat. */
const groupOf = (db: Db, key: string) => {
  const f = db.fields?.find((x) => x.id === key)
  return (s: Subscriber) => {
    if (key === 'joined') return { key: ops.month(s.joined), label: pair(ops.month(s.joined), ops.monthHebrew(s.joined)) }
    if (key === 'name') { const label = s.name ? s.name.trim()[0].toUpperCase() : 'ללא שם'; return { key: label, label } }
    const v = f?.type === 'date' && s.extra?.[key] ? ops.month(s.extra[key] + 'T12:00:00Z') : key === 'groups' || key === 'source' || f?.type === 'choice' || f?.type === 'check' ? cellText(db, s, key) : undefined
    return v === undefined ? { key: '*', label: 'כל הרשימה' } : { key: key + ' ' + v, label: v || (f ? `${f.name}: ריק` : 'ללא קבוצה') }
  }
}

/* Group assignment, shared by the bulk bar and the detail panel */
function GroupPicker({ ids }: { ids: string[] }) {
  const { db } = useData(), set = useMemo(() => new Set(ids), [ids]), chosen = db.subscribers.filter((s) => set.has(s.id)), [name, setName] = useState(''), [error, setError] = useState<string>()
  const create = () => { const bad = ops.nameError(db, name); if (bad) return setError(bad); const id = newId('g'); act({ do: 'createGroup', id, name, slug: freeSlug(ops.slugs(db)) }); act({ do: 'group', ids, group: id, on: true }); setName('') }
  return (
    <div className="picker">
      {db.groups.map((g) => { const n = chosen.filter((s) => s.groups.includes(g.id)).length; return <Checkbox key={g.id} checked={n === chosen.length} mixed={n > 0 && n < chosen.length} onChange={(on) => act({ do: 'group', ids, group: g.id, on })}>{g.name}</Checkbox> })}
      <form onSubmit={(e) => { e.preventDefault(); create() }}><input value={name} placeholder="קבוצה חדשה" aria-label="שם לקבוצה חדשה" maxLength={40} aria-invalid={!!error} onChange={(e) => { setName(e.target.value); setError(undefined) }} /><IconButton type="submit" icon="plus" label="יצירת קבוצה והוספה" /></form>
      {error && <small className="error" role="alert">{error}</small>}
    </div>
  )
}
const pickGroups = (el: HTMLElement, ids: string[]) => (el.getAttribute('aria-expanded') === 'true' ? closePop() : openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <GroupPicker ids={ids} /> }))

function AddOne() {
  const { db } = useData(), [email, setEmail] = useState(''), [name, setName] = useState(''), [groups, setGroups] = useState<string[]>([]), [error, setError] = useState<string>(), hint = suggestion(email)
  const go = () => {
    const id = newId('s'), bad = act({ do: 'add', id, email, name, groups }, 'נוסף לרשימה')
    if (bad) return setError(bad)
    kept.spec = { ...plain() }; kept.q = ''; kept.base = ''; closeDialog(); navigate('subscribers/' + id)
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); go() }}>
      <Field label="כתובת מייל" error={error} hint={hint && <>הכוונה ל־<bdi dir="ltr">{hint}</bdi>? <Button cls="link" onClick={() => setEmail(hint)}>תיקון</Button></>}>{(id, d) => <input id={id} data-autofocus="" type="text" inputMode="email" autoComplete="off" dir="ltr" value={email} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setEmail(e.target.value); setError(undefined) }} />}</Field>
      <Field label="שם (לא חובה)">{(id) => <input id={id} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      {!!db.groups.length && <div className="field"><label>קבוצות</label><div className="chips">{db.groups.map((g) => <button type="button" key={g.id} className="toggle" aria-pressed={groups.includes(g.id)} onClick={() => setGroups(groups.includes(g.id) ? groups.filter((x) => x !== g.id) : [...groups, g.id])}>{g.name}</button>)}</div></div>}
      <p className="quiet">מוסיפים רק מי שביקשו לקבל דיוורים. ההוספה נרשמת עם התאריך.</p>
      <div className="row"><Button type="submit" cls="dark">הוספה</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
const addMenu = (el: HTMLElement) => openMenu(el, [{ icon: 'person', label: 'כתובת אחת', run: () => openDialog({ title: 'הוספת מנוי', body: <AddOne /> }) }, ...(allowed('import') ? [{ icon: 'import' as const, label: 'ייבוא רשימה', run: () => navigate('import') }] : [])])

const removeOne = (chosen: string[], done?: () => void) => {
  const set = new Set(chosen), ids = current().subscribers.filter((s) => set.has(s.id) && s.status === 'active').map((s) => s.id), n = ids.length
  // Reversible at once and for thirty days, so there is nothing to ask first.
  act({ do: 'remove', ids }, n === 1 ? 'המנוי הוסר' : `${people(n)} הוסרו`, true); done?.()
}
/** An address that the studio itself wrote into a mail stays there, so whoever erases hears where. */
const namedIn = (s: Subscriber) => { const mails = [s, ...(s.consent.past ?? [])].map((x) => x.email.toLowerCase()), l = current().campaigns.filter((c) => { const t = JSON.stringify([c.title, ops.canPlan(c) ? contentOf(c) : []]).toLowerCase(); return mails.some((m) => t.includes(m)) }).map((c) => `״${c.title}״`); return l.length ? <><br /><br />הכתובת כתובה גם בתוך {l.slice(0, 5).join(', ')}{l.length > 5 && ` ועוד ${l.length - 5}`}. שם צריך למחוק אותה ידנית.</> : null }
const eraseOne = (s: Subscriber) => confirmDialog({
  title: 'מחיקת כל הפרטים', action: 'מחיקה לצמיתות', run: () => { if (!act({ do: 'erase', id: s.id }, 'כל הפרטים נמחקו')) navigate('subscribers') },
  text: <>השם, {s.face && 'התמונה, '}הכתובת <bdi dir="ltr">{s.email}</bdi>, מה שנכתב ומה שנשלח יימחקו מיד, גם מיומן הפעילות. אי אפשר לשחזר. מספרי התוצאות של דיוורים שנשלחו יישארו, בלי פרטים. הכתובת לא תחזור לרשימה בייבוא או בהוספה ידנית, אלא רק אם הנמען יכתוב שוב.{namedIn(s)}</>,
})
function rowMenu(s: Subscriber, el: HTMLElement) {
  const can = s.status === 'active' && allowed('people')
  openMenu(el, [
    { icon: 'person', label: 'פרטי המנוי', run: () => navigate('subscribers/' + s.id) },
    { icon: 'copy', label: 'העתקת הכתובת', run: () => void copyString(s.email) },
    ...(can ? [{ icon: 'tag', label: 'קבוצות', run: () => { if (el.isConnected) pickGroups(el, [s.id]) } }, { icon: 'trash', label: 'הסרה מהרשימה', danger: true, run: () => removeOne([s.id]) }] as MenuItem[] : []),
  ])
}

type Quick = Pick<Spec, 'group' | 'source'>
function FilterPop({ value, onChange, more }: { value: Quick; onChange: (f: Quick) => void; more: () => void }) {
  const { db } = useData(), [f, set] = useState(value), put = (p: Partial<Quick>) => { const n = { ...f, ...p }; set(n); onChange(n) }
  const list = (name: string, title: string, options: [string, string][], v: string, pick: (v: string) => void) => <fieldset><legend>{title}</legend>{options.map(([k, l]) => <Radio key={k} name={name} checked={v === k} onChange={() => pick(k)}>{l}</Radio>)}</fieldset>
  return <div className="filterPop">{list('fg', 'קבוצה', [['', 'כל הקבוצות'], ...db.groups.map((g): [string, string] => [g.id, g.name]), ['none', 'ללא קבוצה']], f.group, (group) => put({ group }))}{list('fs', 'מקור', [['', 'כל המקורות'], ...Object.entries(SOURCES)], f.source, (source) => put({ source }))}<hr /><Button icon="adjust" onClick={() => { closePop(); more() }}>לפי כל עמודה</Button></div>
}

export function Subscribers() {
  const { status, db } = useData(), dates = useDates(), { id } = useRoute(), [spec, setSpec] = useState(kept.spec), [q, setQ] = useState(kept.q), [base, setB] = useState(kept.base), [tray, setT] = useState(kept.tray), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()), [limit, setLimit] = useState(PAGE), [noted, setNoted] = useState(kept.noted)
  const scroller = useRef<HTMLDivElement>(null), last = useRef(-1)
  useEffect(() => { setSpec(kept.spec); setQ(kept.q); setB(kept.base) }, [id]) // a new subscriber may have moved the view
  const filter = { ...spec, q }, saved = db.views?.find((v) => v.id === base), setTray = (v: boolean) => { kept.tray = v; setT(v) }
  const set = ({ q: word, ...p }: Partial<Spec & { q: string }>, from = kept.base) => { kept.spec = { ...kept.spec, ...p }; kept.q = word ?? kept.q; kept.base = from; setSpec(kept.spec); setQ(kept.q); setB(from); setChosen(new Set()); setLimit(PAGE); last.current = -1; if (scroller.current) scroller.current.scrollTop = 0 }
  const order = (key: 'joined' | 'name', up: boolean) => set({ sort: [{ key, up }] })
  const show = (v: string) => { setOnly(false); const own = db.views?.find((x) => 'v:' + x.id === v); if (own) set({ ...own.spec, q: '' }, own.id); else set(kept.base ? { ...plain(), view: v as Spec['view'], q: '' } : { view: v as Spec['view'] }, '') }
  const columns = (cols: string[]) => { set({ cols }); if (!kept.base) try { localStorage.setItem(COLUMNS, JSON.stringify(cols)) } catch { /* until the page closes */ } }
  const sortMenu = (el: HTMLElement) => openMenu(el, ([['joined', false, 'הצטרפו לאחרונה'], ['joined', true, 'הוותיקים תחילה'], ['name', true, 'שם, א עד ת'], ['name', false, 'שם, ת עד א']] as const).map(([key, up, label]) => ({ label, checked: spec.sort.length === 1 && spec.sort[0].key === key && spec.sort[0].up === up, run: () => order(key, up) } as MenuItem)).concat([null, { icon: 'adjust', label: 'לפי עמודות אחרות', run: () => setTray(true) }]))
  const typos = useMemo(() => ops.suspicious(db), [db]), [onlyTypos, setOnly] = useState(false)
  const list = useMemo(() => {
    return arrange(onlyTypos ? typos : pick(db.subscribers, spec, db.fields, q), spec, db.fields, (s, key) => cellText(db, s, key))
  }, [db, spec, q, onlyTypos, typos])
  const counts = useMemo(() => Object.fromEntries(Object.keys(VIEWS).map((v) => [v, v === 'all' ? db.subscribers.length : db.subscribers.filter((s) => s.status === v).length])), [db])
  const sizes = useMemo(() => Object.fromEntries((db.views ?? []).map((v) => [v.id, pick(db.subscribers, v.spec, db.fields).length])), [db])
  const narrowed = !!(filter.q || filter.group || filter.source || onlyTypos || working(spec, db.fields).length)
  const groups = useMemo(() => groupBy(list, groupOf(db, spec.sort[0].key)), [list, spec.sort, dates]), folds = useFolds(kept.folds, groups, narrowed)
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
  const filterButton = useRef<HTMLButtonElement>(null), active = !!(filter.group || filter.source || working(spec, db.fields).length), grid = gridOf(spec, db), toggleFilter = () => { const el = filterButton.current!; if (el.getAttribute('aria-expanded') === 'true') closePop(); else openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <FilterPop value={{ group: spec.group, source: spec.source }} onChange={(f) => set(f)} more={() => { if (!kept.spec.rules.length) set({ rules: [{ key: db.fields?.[0]?.id ?? 'name', op: opsFor(db.fields?.[0]?.type ?? 'name')[0], value: '' }] }); setTray(true) }} /> }) }
  const viewMenu = (el: HTMLElement) => {
    const mine = allowed('people'), name = saved?.name ?? VIEWS[spec.view], items: MenuItem[] = [
      ...(mine && saved && !sameSpec(spec, saved.spec) ? [{ icon: 'check' as const, label: `שמירת השינויים ב״${saved.name}״`, run: () => { const bad = act({ do: 'saveView', id: saved.id, name: saved.name, spec }, 'התצוגה עודכנה', true); if (bad) toast(bad) } }] : []),
      ...(mine ? [{ icon: 'plus' as const, label: 'שמירה כתצוגה חדשה', run: () => nameView(spec, undefined, (v) => set({}, v)) }] : []),
      ...(mine && saved ? [{ icon: 'pencil' as const, label: 'שינוי שם התצוגה', run: () => nameView(spec, saved, () => {}) }, { icon: 'trash' as const, label: 'מחיקת התצוגה', danger: true, run: () => { act({ do: 'deleteView', id: saved.id }, `התצוגה ״${saved.name}״ נמחקה`, true); set({ ...plain(), q: '' }, '') } }] : []),
      ...(mayDo(me(), 'exportList') ? [...(mine ? [null] : []), { icon: 'down' as const, label: 'הורדה לאקסל', run: () => void download(list, spec, name) }] : []),
    ]
    if (items.length) openMenu(el, items)
  }
  const ready = status === 'ready', none = ready && !db.subscribers.length

  const off = (key: string) => (grid.keys.includes(key) ? undefined : '')
  let body
  if (status === 'error') body = <LoadError retry={load} />
  else if (!ready) body = <SkeletonRows rows={12} />
  else if (none) body = <StateMessage icon="contacts" title="עדיין אין מנויים" action={(allowed('people') || allowed('import')) && <div className="row">{allowed('import') && <Button cls="dark" icon="import" onClick={() => navigate('import')}>ייבוא רשימה</Button>}{allowed('people') && <Button cls="line" onClick={() => openDialog({ title: 'הוספת מנוי', body: <AddOne /> })}>הוספת כתובת</Button>}</div>}>מי ששולחים מייל לכתובת <bdi dir="ltr">{addressOf(db.studio, '')}</bdi> מצטרפים מיד.{allowed('import') && ' אפשר גם להתחיל מרשימה קיימת.'}</StateMessage>
  else body = (
    <div className={'table people' + (filter.view === 'active' && !onlyTypos ? ' oneState' : '') + (grid.plain ? '' : ' custom')} style={grid.plain ? undefined : grid.style} onKeyDown={rowKeys}>
      {shown.map((g) => { const n = g.ids.filter((x) => chosen.has(x)).length; return (
        <Fold key={g.key} label={g.label} count={g.total} open={folds.isOpen(g.key)} onToggle={() => { last.current = -1; folds.toggle(g.key) }}>
          <div role="table" data-fixed={allowed('people') ? undefined : ''} aria-label={`מנויים: ${g.label}`} aria-rowcount={g.total + 1}>
            <div className="tr head" role="row"><span role="columnheader" className="cCheck"><Checkbox label={`בחירת כל המנויים: ${g.label}`} checked={n === g.total} mixed={n > 0 && n < g.total} onChange={(on) => pickAll(g.ids, on)} /></span><span role="columnheader" className="cName">שם</span><span role="columnheader" className="cMail" data-off={off('email')}>כתובת</span><span role="columnheader" className="cGroups" data-off={off('groups')}>קבוצות</span><span role="columnheader" className="cDate" data-off={off('joined')}>הצטרפות</span>{grid.extra.map((k) => <span key={k} role="columnheader" className="cOwn">{columnsOf(db.fields).find((c) => c.key === k)!.name}</span>)}<span role="columnheader" className="cStatus">מצב</span><span role="columnheader" className="cDots"><span className="visuallyHidden">פעולות</span></span></div>
            {g.rows.map((s, i) => (
            <div key={s.id} className={'tr' + (s.id === id ? ' selected' : '') + (chosen.has(s.id) ? ' chosen' : '') + (arrived(s.id) ? ' arrived' : '')} role="row" onClick={(e) => { if (!(e.target as Element).closest('button,label,input')) navigate('subscribers/' + s.id) }}>
          <span role="cell" className="cCheck"><Checkbox label={`בחירת ${s.name || s.email}`} checked={chosen.has(s.id)} onChange={(on, e) => select(g.from + i, on, !!(e.nativeEvent as MouseEvent).shiftKey)} /></span>
          <span role="cell" className="cName"><Face s={s} /><button type="button" className="rowMain" aria-current={s.id === id || undefined} onClick={() => navigate('subscribers/' + s.id)}>{s.name || <span className="quiet">ללא שם</span>}</button></span>
          <span role="cell" className="cMail" data-off={off('email')}><bdi dir="ltr">{s.email}</bdi></span>
          <span role="cell" className="cGroups" data-off={off('groups')}>{s.groups.map((g) => ops.groupName(db, g)).join(' · ')}</span>
          <span role="cell" className="cDate" data-off={off('joined')}><When at={s.joined} /></span>
          {grid.extra.map((k) => <span key={k} role="cell" className="cOwn"><bdi>{cellText(db, s, k)}</bdi></span>)}
          <span role="cell" className="cStatus"><Status tone={TONE[s.status]}>{STATUS[s.status]}</Status></span>
          <span role="cell" className="cDots"><IconButton icon="dots" cls="dots" label={`פעולות עבור ${s.name || s.email}`} aria-haspopup="menu" onClick={(e) => rowMenu(s, e.currentTarget)} /></span>
        </div>
            ))}
          </div>
        </Fold>
      ) })}
      {more && <More key={limit} onSeen={() => setLimit((n) => n + PAGE * 2)} />}
      {!list.length && <StateMessage icon="find" title="לא נמצאו מנויים" action={<Button cls="line" onClick={() => { setOnly(false); set({ q: '', group: '', source: '', rules: [], ...(filter.q || active ? {} : { view: 'all' }) }) }}>{filter.q || active ? 'ניקוי החיפוש והסינון' : 'הצגת כל המנויים'}</Button>}>{filter.q ? <>אין תוצאה עבור ״{filter.q}״{filter.view !== 'all' && ` בין ה${VIEWS[filter.view]}`}.</> : 'אין מנויים שמתאימים לסינון הזה.'}</StateMessage>}
    </div>
  )

  return (
    <ListFrame title="מנויים" onClose={() => navigate('subscribers')} actions={!none && allowed('people') && <Button cls="dark" icon="plus" aria-haspopup="menu" disabled={!ready} onClick={(e) => addMenu(e.currentTarget)}><span className="wideLabel">הוספה</span></Button>}
      detail={open && <Detail key={open.id} s={open} />}>
      {!none && status !== 'error' && <>
        <div className="toolbar"><Tabs label="מצב המנויים" value={onlyTypos ? '' : saved ? 'v:' + saved.id : filter.view} onChange={show} items={[...Object.entries(VIEWS).map(([value, label]) => ({ value, label, count: ready ? counts[value] : undefined })), ...(db.views ?? []).map((v) => ({ value: 'v:' + v.id, label: v.name, count: ready ? sizes[v.id] : undefined }))]} /></div>
        <div className="listTools">{ids.length
          ? <div className="bulk" role="toolbar" aria-label="פעולות על הבחירה"><IconButton icon="x" label="ביטול הבחירה" onClick={() => setChosen(new Set())} /><b role="status">{ids.length === 1 ? 'מנוי אחד נבחר' : `${ops.num(ids.length)} נבחרו`}</b>{ids.length < list.length && <Button onClick={() => setChosen(new Set(list.map((s) => s.id)))}>בחירת כל ה־{ops.num(list.length)}</Button>}<Button icon="tag" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, ids)}>קבוצות</Button><Button icon="trash" cls="danger" disabled={!db.subscribers.some((s) => chosen.has(s.id) && s.status === 'active')} onClick={() => removeOne(ids, () => setChosen(new Set()))}>הסרה</Button></div>
          : <>
            <ToolButton ref={filterButton} icon="lines" label="סינון" on={active} className="filter" aria-haspopup="dialog" aria-expanded="false" disabled={!ready} onClick={toggleFilter} />
            <ToolButton icon="sort" label="מיון" className="sort" aria-haspopup="menu" disabled={!ready} onClick={(e) => sortMenu(e.currentTarget)} />
            <ToolButton icon="columns" label="עמודות" className="toColumns" aria-haspopup="dialog" aria-expanded="false" disabled={!ready} onClick={(e) => pickColumns(e.currentTarget, spec.cols, columns)} />
            <ToolButton icon="eye" label="תצוגות והורדה" className="toViews" on={!!saved && !sameSpec(spec, saved.spec)} aria-haspopup="menu" disabled={!ready} onClick={(e) => viewMenu(e.currentTarget)} />
            <SearchTool value={filter.q} placeholder="שם או כתובת" onChange={(q) => { setOnly(false); set({ q }) }} />
            {onlyTypos && <Chip label="ביטול הסינון" onRemove={() => setOnly(false)}>כתובות לבדיקה</Chip>}
            {!onlyTypos && filter.group && <Chip label="ביטול סינון הקבוצה" onRemove={() => set({ group: '' })}>{filter.group === 'none' ? 'ללא קבוצה' : ops.groupName(db, filter.group)}</Chip>}
            {!onlyTypos && filter.source && <Chip label="ביטול סינון המקור" onRemove={() => set({ source: '' })}>{SOURCES[filter.source as Source]}</Chip>}
            {!onlyTypos && !tray && working(spec, db.fields).length > 0 && <Chip label="ביטול התנאים" onRemove={() => set({ rules: [] })}><button type="button" className="link" onClick={() => setTray(true)}>{spec.rules.length === 1 ? 'תנאי אחד' : `${spec.rules.length} תנאים`}</button></Chip>}
            <small className="count" role="status">{ready && narrowed ? people(list.length) : ''}</small>
            {groups.length > 1 && <FoldAll any={folds.any} onClick={folds.toggleAll} />}
          </>}</div>
        {tray && ready && !ids.length && <Tray spec={spec} set={(p) => { setOnly(false); set(p) }} onClose={() => setTray(false)} />}
      </>}
      <div className="scroll" ref={scroller} data-scroll="" key={status}>
        {ready && allowed('people') && !!typos.length && !noted && !onlyTypos && <LaibyNote action="לבדיקה" onAction={() => { setOnly(true); setChosen(new Set()) }} onDismiss={() => { kept.noted = true; setNoted(true) }}>{typos.length === 1 ? 'בכתובת אחת' : `ב־${typos.length} כתובות`} יש כנראה שגיאת הקלדה, ולכן דיוורים לא יגיעו {typos.length === 1 ? 'אליה' : 'אליהן'}.</LaibyNote>}
        {ready && !none && filter.view === 'active' && !narrowed && db.subscribers.length > 20 && <Growth db={db} />}
        {body}
      </div>
    </ListFrame>
  )
}
/** How the list grew. It steps aside as soon as the owner searches or filters. */
function Growth({ db }: { db: Db }) {
  const points = useMemo(() => ops.growth(db), [db]), now = points.at(-1)!.n, month = now - points.at(-2)!.n
  return <section className="growth" aria-label="גדילת הרשימה"><div><b className="big28"><Count n={now} /></b><span>מנויים פעילים</span><small>{month === 0 ? 'בלי שינוי החודש' : <><bdi dir="ltr">{(month > 0 ? '+' : '−') + ops.num(Math.abs(month))}</bdi> מתחילת החודש</>}</small></div><Trend name="מנויים פעילים בכל חודש" points={points} show={ops.num} /></section>
}

/** The mails this person got. With a server the send log answers, once per opened panel. */
function useMails(db: Db, s: Subscriber) {
  const [ids, set] = useState<string[]>([])
  useEffect(() => { if (!connected) return; let on = true; api.mailsTo(s.id).then((x) => on && set(x), () => {}); return () => { on = false } }, [s.id])
  return connected ? ids.flatMap((id) => db.campaigns.find((c) => c.id === id) ?? []) : ops.deliveries(db, s)
}
function Detail({ s }: { s: Subscriber }) {
  const { db } = useData(), can = s.status === 'active' && allowed('people'), hint = can ? suggestion(s.email) : undefined, mails = useMails(db, s), [all, setAll] = useState(false), [, redraw] = useState(0), close = () => navigate('subscribers')
  const fold = (key: string) => ({ plain: true, open: kept.panel[key] ?? true, onToggle: () => { kept.panel[key] = !(kept.panel[key] ?? true); redraw((n) => n + 1) } })
  const address = (v: string) => {
    if (clean(v) === s.email) return
    const bad = act({ do: 'address', id: s.id, email: v }, 'הכתובת עודכנה', true)
    if (bad) toast(bad)
  }
  const check = (v: string) => addressError(v) ?? (db.subscribers.some((x) => x.id !== s.id && x.email === clean(v)) ? 'הכתובת כבר קיימת ברשימה' : undefined)
  return (
    <section className="art detail" aria-label="פרטי המנוי">
      <PanelHead title="פרטי המנוי" onClose={close}><IconButton icon="copy" label="העתקת הכתובת" onClick={() => void copyString(s.email)} />{can && <IconButton icon="trash" label="הסרה מהרשימה" onClick={() => removeOne([s.id])} />}</PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who">
          {allowed('people') ? <FaceEdit s={s} /> : <Face s={s} />}
          <InlineEdit cls="big" fixed={!allowed('people')} value={s.name} label="שם" placeholder="ללא שם" onSave={(v) => act({ do: 'rename', id: s.id, name: v }, 'השם עודכן', true)} />
          {can ? <InlineEdit value={s.email} label="כתובת" ltr validate={check} onSave={address} /> : <bdi dir="ltr" className="plainMail">{s.email}</bdi>}
          <Status tone={TONE[s.status]}>{STATUS[s.status]}</Status>
        </div>
        {hint && <LaibyNote action="תיקון" onAction={() => address(hint)}>הכוונה כנראה ל־<bdi dir="ltr">{hint}</bdi></LaibyNote>}
        {!can && s.status === 'active' && !!s.groups.length && <Fold label="קבוצות" count={s.groups.length} {...fold('groups')}><div className="chips">{s.groups.map((g) => <Chip key={g}>{ops.groupName(db, g)}</Chip>)}</div></Fold>}
        {can && <Fold label="קבוצות" count={s.groups.length || undefined} {...fold('groups')}><div className="chips">{s.groups.map((g) => <Chip key={g} label={`הסרה מ${ops.groupName(db, g)}`} onRemove={() => act({ do: 'group', ids: [s.id], group: g, on: false }, 'הוסר מהקבוצה', true)}>{ops.groupName(db, g)}</Chip>)}<Button icon="plus" cls="chipAdd" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, [s.id])}>{s.groups.length ? 'עריכה' : 'הוספה לקבוצה'}</Button></div></Fold>}
        {(allowed('people') || Object.keys(s.extra ?? {}).length > 0) && <Fold label="פרטים" {...fold('own')}><OwnFields s={s} /></Fold>}
        <Fold label="ההצטרפות" {...fold('consent')}>
          <ol className="trail">
            {s.consent.past?.map((p, i) => <li key={i}><span>{p.email === s.email ? 'הצטרפות קודמת' : 'כתובת קודמת'}</span><small>{p.email !== s.email && <><bdi dir="ltr">{p.email}</bdi> · </>}{p.request.text}</small><When at={p.request.at} time /></li>)}
            <li className="done"><span>{SOURCES[s.source]}</span><small>{s.source === 'mail' ? `״${s.consent.request.text}״` : s.consent.request.text}</small><When at={s.consent.request.at} time /></li>
            {s.ended && <li className="ended"><span>{STATUS[s.status]}</span><small>{s.ended.reason}</small><When at={s.ended.at} time /></li>}
          </ol>
          {s.status === 'removed' && (s.ended?.mine && allowed('people') && daysLeft(s.ended.at) > 0 ? <Button cls="line" icon="undo" onClick={() => act({ do: 'restore', ids: [s.id] }, 'המנוי חזר לרשימה', true)}>החזרה לרשימה</Button> : <p className="quiet">רק מייל חדש מהנמען לכתובת ההצטרפות יחזיר אותו לרשימה.</p>)}
        </Fold>
        <Fold label="דיוורים שנשלחו" count={mails.length || undefined} {...fold('mails')}>{mails.length ? <ul className="plain">{(all ? mails : mails.slice(0, 5)).map((c) => <li key={c.id}><button type="button" onClick={() => navigate('campaigns/' + c.id)}><span>{c.title}</span><small>{ops.when(c.at!)}</small></button></li>)}</ul> : <p className="quiet">עוד לא נשלח דיוור מאז ההצטרפות.</p>}{mails.length > 5 && !all && <Button cls="link" onClick={() => setAll(true)}>הצגת כל {mails.length} הדיוורים</Button>}</Fold>
        <MadeBy of={s} />
        {mayDo(me(), 'erase') && <Button cls="link start quietLink" onClick={() => eraseOne(s)}>מחיקת כל הפרטים, לבקשת הנמען</Button>}
      </div>
    </section>
  )
}
