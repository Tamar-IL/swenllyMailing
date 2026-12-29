import { useEffect, useMemo, useRef, useState } from 'react'
import { mayDo } from '../data/roles'
import { act, arrived, can as allowed, db as current, load, me, newId, useData } from '../data/db'
import { api, connected } from '../data/api'
import { addressOf, freeSlug } from '../data/join'
import { addressError, clean, suggestion } from '../data/email'
import * as ops from '../data/ops'
import { pair, useDates } from '../data/dates'
import { daysLeft } from '../data/trash'
import type { Db, Source, Subscriber, SubscriberStatus } from '../data/types'
import { navigate, useRoute } from '../shell/router'
import { Button, Checkbox, Chip, closeDialog, closePop, confirmDialog, copyString, Field, Fold, FoldAll, groupBy, Count, IconButton, InlineEdit, LaibyNote, openDialog, openMenu, openPop, Radio, SearchTool, SkeletonRows, StateMessage, Status, Tabs, toast, ToolButton, Trend, useFolds, type MenuItem, type Tone } from '../ui'
import { ListFrame, LoadError, MadeBy, More, PanelHead, rowKeys, When } from './frame'

const TONE: Record<SubscriberStatus, Tone> = { active: 'live', removed: 'off', blocked: 'bad' }
export const STATUS: Record<SubscriberStatus, string> = { active: 'פעיל', removed: 'הוסר', blocked: 'חסום' }
export const SOURCES: Record<Source, string> = { mail: 'בקשה במייל', form: 'טופס הרשמה', import: 'ייבוא רשימה', manual: 'הוספה ידנית' }
const VIEWS = { active: 'פעילים', removed: 'הוסרו', blocked: 'חסומים', all: 'הכול' }
const PAGE = 80
const people = (n: number) => (n === 1 ? 'מנוי אחד' : `${ops.num(n)} מנויים`)
/** Filters outlive the screen, so returning to the list finds it as it was left. */
const kept: { filter: ops.Filter; sort: { key: 'joined' | 'name'; up: boolean }; noted: boolean; folds: Record<string, boolean>; panel: Record<string, boolean> } = { filter: { view: 'active', q: '', group: '', source: '' }, sort: { key: 'joined', up: false }, noted: false, folds: {}, panel: {} }
export const showGroup = (group: string) => { kept.filter = { view: 'active', q: '', group, source: '' }; navigate('subscribers') }

/** People are grouped the way they are sorted: by month of joining, or by first letter. */
const groupOf = (key: 'joined' | 'name') => (s: Subscriber) => {
  if (key === 'joined') return { key: ops.month(s.joined), label: pair(ops.month(s.joined), ops.monthHebrew(s.joined)) }
  const label = s.name ? s.name.trim()[0].toUpperCase() : 'ללא שם'
  return { key: label, label }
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
    kept.filter = { ...kept.filter, view: 'active', q: '' }; closeDialog(); navigate('subscribers/' + id)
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
const eraseOne = (s: Subscriber) => confirmDialog({
  title: 'מחיקת כל הפרטים', action: 'מחיקה לצמיתות', run: () => { if (!act({ do: 'erase', id: s.id }, 'כל הפרטים נמחקו')) navigate('subscribers') },
  text: <>השם, הכתובת <bdi dir="ltr">{s.email}</bdi>, מה שנכתב ומה שנשלח יימחקו מיד, גם מיומן הפעילות. אי אפשר לשחזר. מספרי התוצאות של דיוורים שנשלחו יישארו, בלי פרטים. הכתובת לא תחזור לרשימה בייבוא או בהוספה ידנית, אלא רק אם הנמען יכתוב שוב.</>,
})
function rowMenu(s: Subscriber, el: HTMLElement) {
  const can = s.status === 'active' && allowed('people')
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
  const { status, db } = useData(), dates = useDates(), { id } = useRoute(), [filter, setF] = useState(kept.filter), [sort, setS] = useState(kept.sort), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()), [limit, setLimit] = useState(PAGE), [noted, setNoted] = useState(kept.noted)
  const scroller = useRef<HTMLDivElement>(null), last = useRef(-1)
  useEffect(() => { setF(kept.filter) }, [id]) // a new subscriber may have moved the view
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
  const groups = useMemo(() => groupBy(list, groupOf(sort.key)), [list, sort.key, dates]), folds = useFolds(kept.folds, groups, narrowed)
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
  else if (none) body = <StateMessage icon="contacts" title="עדיין אין מנויים" action={(allowed('people') || allowed('import')) && <div className="row">{allowed('import') && <Button cls="dark" icon="import" onClick={() => navigate('import')}>ייבוא רשימה</Button>}{allowed('people') && <Button cls="line" onClick={() => openDialog({ title: 'הוספת מנוי', body: <AddOne /> })}>הוספת כתובת</Button>}</div>}>מי ששולחים מייל לכתובת <bdi dir="ltr">{addressOf(db.studio, '')}</bdi> מצטרפים מיד.{allowed('import') && ' אפשר גם להתחיל מרשימה קיימת.'}</StateMessage>
  else body = (
    <div className={'table people' + (filter.view === 'active' && !onlyTypos ? ' oneState' : '')} onKeyDown={rowKeys}>
      {shown.map((g) => { const n = g.ids.filter((x) => chosen.has(x)).length; return (
        <Fold key={g.key} label={g.label} count={g.total} open={folds.isOpen(g.key)} onToggle={() => { last.current = -1; folds.toggle(g.key) }}>
          <div role="table" data-fixed={allowed('people') ? undefined : ''} aria-label={`מנויים: ${g.label}`} aria-rowcount={g.total + 1}>
            <div className="tr head" role="row"><span role="columnheader" className="cCheck"><Checkbox label={`בחירת כל המנויים: ${g.label}`} checked={n === g.total} mixed={n > 0 && n < g.total} onChange={(on) => pickAll(g.ids, on)} /></span><span role="columnheader" className="cName">שם</span><span role="columnheader" className="cMail">כתובת</span><span role="columnheader" className="cGroups">קבוצות</span><span role="columnheader" className="cDate">הצטרפות</span><span role="columnheader" className="cStatus">מצב</span><span role="columnheader" className="cDots"><span className="visuallyHidden">פעולות</span></span></div>
            {g.rows.map((s, i) => (
            <div key={s.id} className={'tr' + (s.id === id ? ' selected' : '') + (chosen.has(s.id) ? ' chosen' : '') + (arrived(s.id) ? ' arrived' : '')} role="row" onClick={(e) => { if (!(e.target as Element).closest('button,label,input')) navigate('subscribers/' + s.id) }}>
          <span role="cell" className="cCheck"><Checkbox label={`בחירת ${s.name || s.email}`} checked={chosen.has(s.id)} onChange={(on, e) => select(g.from + i, on, !!(e.nativeEvent as MouseEvent).shiftKey)} /></span>
          <span role="cell" className="cName"><Face s={s} /><button type="button" className="rowMain" aria-current={s.id === id || undefined} onClick={() => navigate('subscribers/' + s.id)}>{s.name || <span className="quiet">ללא שם</span>}</button></span>
          <span role="cell" className="cMail"><bdi dir="ltr">{s.email}</bdi></span>
          <span role="cell" className="cGroups">{s.groups.map((g) => ops.groupName(db, g)).join(' · ')}</span>
          <span role="cell" className="cDate"><When at={s.joined} /></span>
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
    <ListFrame title="מנויים" onClose={() => navigate('subscribers')} actions={!none && allowed('people') && <Button cls="dark" icon="plus" aria-haspopup="menu" disabled={!ready} onClick={(e) => addMenu(e.currentTarget)}><span className="wideLabel">הוספה</span></Button>}
      detail={open && <Detail key={open.id} s={open} />}>
      {!none && status !== 'error' && <>
        <div className="toolbar"><Tabs label="מצב המנויים" value={onlyTypos ? '' : filter.view} onChange={(v) => { setOnly(false); set({ view: v as ops.SubscriberView }) }} items={Object.entries(VIEWS).map(([value, label]) => ({ value, label, count: ready ? counts[value] : undefined }))} /></div>
        <div className="listTools">{ids.length
          ? <div className="bulk" role="toolbar" aria-label="פעולות על הבחירה"><IconButton icon="x" label="ביטול הבחירה" onClick={() => setChosen(new Set())} /><b role="status">{ids.length === 1 ? 'מנוי אחד נבחר' : `${ops.num(ids.length)} נבחרו`}</b>{ids.length < list.length && <Button onClick={() => setChosen(new Set(list.map((s) => s.id)))}>בחירת כל ה־{ops.num(list.length)}</Button>}<Button icon="tag" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, ids)}>קבוצות</Button><Button icon="trash" cls="danger" disabled={!db.subscribers.some((s) => chosen.has(s.id) && s.status === 'active')} onClick={() => removeOne(ids, () => setChosen(new Set()))}>הסרה</Button></div>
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
const Face = ({ s }: { s: Subscriber }) => <span className="avatar" aria-hidden="true">{s.name ? ops.initials(s.name) : s.email[0].toUpperCase()}</span>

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
          <Face s={s} />
          <InlineEdit cls="big" fixed={!allowed('people')} value={s.name} label="שם" placeholder="ללא שם" onSave={(v) => act({ do: 'rename', id: s.id, name: v }, 'השם עודכן', true)} />
          {can ? <InlineEdit value={s.email} label="כתובת" ltr validate={check} onSave={address} /> : <bdi dir="ltr" className="plainMail">{s.email}</bdi>}
          <Status tone={TONE[s.status]}>{STATUS[s.status]}</Status>
        </div>
        {hint && <LaibyNote action="תיקון" onAction={() => address(hint)}>הכוונה כנראה ל־<bdi dir="ltr">{hint}</bdi></LaibyNote>}
        {!can && s.status === 'active' && !!s.groups.length && <Fold label="קבוצות" count={s.groups.length} {...fold('groups')}><div className="chips">{s.groups.map((g) => <Chip key={g}>{ops.groupName(db, g)}</Chip>)}</div></Fold>}
        {can && <Fold label="קבוצות" count={s.groups.length || undefined} {...fold('groups')}><div className="chips">{s.groups.map((g) => <Chip key={g} label={`הסרה מ${ops.groupName(db, g)}`} onRemove={() => act({ do: 'group', ids: [s.id], group: g, on: false }, 'הוסר מהקבוצה', true)}>{ops.groupName(db, g)}</Chip>)}<Button icon="plus" cls="chipAdd" aria-haspopup="true" onClick={(e) => pickGroups(e.currentTarget, [s.id])}>{s.groups.length ? 'עריכה' : 'הוספה לקבוצה'}</Button></div></Fold>}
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
