import { useEffect, useMemo, useState } from 'react'
import { contentOf, copyToDraft, docOf, subjectOf } from '../data/content'
import { commit, db as current, load, useData } from '../data/db'
import * as ops from '../data/ops'
import { runSender } from '../data/sender'
import type { Campaign, Db } from '../data/types'
import { navigate, useRoute } from '../shell/router'
import { Button, Calendar, closeDialog, confirmDialog, Field, Icon, IconButton, LaibyNote, openDialog, openMenu, Progress, SearchField, Select, SkeletonRows, StateMessage, Status, Tabs, toast, type MenuItem, type Tone } from '../ui'
import { BlockView } from '../workspace/Blocks'
import { panel, newSession, openChat, removeDoc, useWorkspace } from '../workspace/store'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

type View = 'all' | 'draft' | 'scheduled' | 'sent' | 'archive'
const VIEWS: Record<View, string> = { all: 'הכול', draft: 'טיוטות', scheduled: 'מתוזמנים', sent: 'נשלחו', archive: 'ארכיון' }
const TONE: Record<Campaign['status'], Tone> = { draft: 'off', scheduled: 'wait', sending: 'busy', sent: 'live' }
const STATUS: Record<Campaign['status'], string> = { draft: 'טיוטה', scheduled: 'מתוזמן', sending: 'בשליחה', sent: 'נשלח' }
const ICON = { draft: 'draft', scheduled: 'schedule', sending: 'mail', sent: 'mail' } as const
const kept: { view: View; q: string } = { view: 'all', q: '' }
const to = (n: number) => (n === 1 ? 'נמען אחד' : `${ops.num(n)} נמענים`)
const matches = (c: Campaign, v: View) => (v === 'archive' ? !!c.archived : !c.archived && (v === 'all' || c.status === v || (v === 'sent' && c.status === 'sending')))

/* Commands */
const edit = (c: Campaign) => { openChat(c.docId!); if (innerWidth <= 850) panel(1) }
function duplicate(c: Campaign) { const d = copyToDraft(c); commit(ops.syncDrafts(current(), [d, ...docs()])); openChat(d.id); toast('נוצרה טיוטה חדשה') }
const cancelPlan = (c: Campaign) => commit(ops.unschedule(current(), c.id), 'התזמון בוטל והדיוור חזר לטיוטות', true)
const setArchived = (c: Campaign, on: boolean) => commit(ops.archive(current(), c.id, on), on ? 'הועבר לארכיון' : 'הוחזר מהארכיון', true)
function remove(c: Campaign) {
  confirmDialog({ title: 'למחוק את הטיוטה?', text: `הטיוטה ״${c.title}״ והשיחה שיצרה אותה יימחקו מהמכשיר הזה.`, action: 'מחיקת הטיוטה', run: () => {
    const doc = docOf(c), here = location.hash
    if (doc) { removeDoc(doc); if (location.hash !== here) location.hash = here }
    commit(ops.removeCampaign(current(), c.id)); toast('הטיוטה נמחקה'); navigate('campaigns')
  } })
}
const followUp = (c: Campaign) => newSession(`לכתוב דיוור המשך ל״${c.title}״`)
let docs = () => [] as { id: number; kind?: string; title: string }[]

function rowMenu(c: Campaign, el: HTMLElement) {
  const items: MenuItem[] = c.status === 'draft' ? [{ icon: 'draft', label: 'עריכה עם לייבי', run: () => edit(c) }, { icon: 'schedule', label: 'תזמון', run: () => plan(c) }]
    : c.status === 'scheduled' ? [{ icon: 'draft', label: 'עריכה עם לייבי', run: () => edit(c) }, { icon: 'schedule', label: 'שינוי המועד', run: () => plan(c) }, { icon: 'undo', label: 'ביטול התזמון', run: () => cancelPlan(c) }]
      : c.status === 'sent' ? [{ icon: 'bubble', label: 'דיוור המשך', run: () => followUp(c) }, { icon: 'archive', label: c.archived ? 'החזרה מהארכיון' : 'העברה לארכיון', run: () => setArchived(c, !c.archived) }] : []
  openMenu(el, [...items, ...(c.status === 'sending' ? [] : [{ icon: 'copy' as const, label: 'שכפול', run: () => duplicate(c) }]), ...(c.status === 'draft' ? [null, { icon: 'trash' as const, label: 'מחיקה', danger: true, run: () => remove(c) }] : [])])
}

/* Audience, time and the final confirmation */
const audienceOptions = (db: Db) => [{ value: 'all', label: 'כל המנויים', hint: ops.num(ops.recipients(db, 'all').length) }, ...db.groups.map((g) => ({ value: g.id, label: g.name, hint: ops.num(ops.recipients(db, g.id).length) }))]
function Audience({ value, onChange, db }: { value: string; onChange: (v: string) => void; db: Db }) {
  const wait = ops.waitingIn(db, value)
  return <Field label="קהל" hint={wait ? `${wait === 1 ? 'מנוי אחד שממתין' : `${ops.num(wait)} שממתינים`} לאישור לא ${wait === 1 ? 'יקבל' : 'יקבלו'} את הדיוור` : undefined}>{(id) => <Select id={id} labelledBy={id + 'l'} value={value} onChange={onChange} options={audienceOptions(db)} />}</Field>
}
const HOURS = Array.from({ length: 28 }, (_, i) => { const h = 8 + Math.floor(i / 2); return { value: `${h}:${i % 2 ? '30' : '00'}`, label: `${h}:${i % 2 ? '30' : '00'}` } })
const at = (day: Date, hour: string) => { const [h, m] = hour.split(':').map(Number), d = new Date(day); d.setHours(h, m, 0, 0); return d }
/** The next open morning: a safe default that is never a closed day. */
function firstSlot() { const d = at(new Date(), '9:00'); d.setDate(d.getDate() + 1); while (ops.slotError(d)) d.setDate(d.getDate() + 1); return d }

function Plan({ c }: { c: Campaign }) {
  const { db } = useData(), begin = c.at ? new Date(c.at) : firstSlot(), [day, setDay] = useState(begin), [hour, setHour] = useState(`${begin.getHours()}:${begin.getMinutes() ? '30' : '00'}`), [audience, setAudience] = useState(c.audience)
  const slot = at(day, hour), bad = ops.slotError(slot), count = ops.recipients(db, audience).length, warnings = ops.filterCheck(contentOf(c))
  return (
    <div className="plan">
      <Audience db={db} value={audience} onChange={setAudience} />
      <Calendar value={day} onChange={setDay} min={new Date()} blocked={ops.dayClosed} />
      <Field label="שעה" error={bad}>{(id) => <Select id={id} labelledBy={id + 'l'} value={hour} onChange={setHour} invalid={!!bad} options={HOURS.map((h) => ({ ...h, disabled: !!ops.slotError(at(day, h.value)) }))} />}</Field>
      {!!warnings.length && <Warnings list={warnings} />}
      <div className="planEnd"><p>{bad ? <span className="quiet">יש לבחור מועד פתוח לשליחה.</span> : <><b>{ops.fullDate(slot)}, {hour}</b><small>{ops.hebrewDate(slot)} · {to(count)}</small></>}</p><Button cls="dark" disabled={!!bad || !count} onClick={() => { closeDialog(); commit(ops.schedule(current(), c.id, slot, audience), `הדיוור תוזמן ל${ops.fullDate(slot)}, ${hour}`, true) }}>{c.status === 'scheduled' ? 'עדכון המועד' : 'תזמון'}</Button></div>
    </div>
  )
}
const plan = (c: Campaign) => openDialog({ title: c.status === 'scheduled' ? 'שינוי המועד' : 'תזמון הדיוור', cls: 'planDlg', body: <Plan c={c} /> })
function SendNow({ c }: { c: Campaign }) {
  const { db } = useData(), [audience, setAudience] = useState(c.audience), count = ops.recipients(db, audience).length, warnings = ops.filterCheck(contentOf(c)), closed = ops.slotError(new Date())
  return (
    <div className="plan">
      <Audience db={db} value={audience} onChange={setAudience} />
      <dl className="facts"><dt>נושא</dt><dd>{subjectOf(c)}</dd><dt>הסרה</dt><dd>תשובת ״הסרה״ מסירה מיד מהרשימה</dd></dl>
      {!!warnings.length && <Warnings list={warnings} />}
      {closed ? <p className="blockedNow"><Icon name="alert" /><span>{closed}. אפשר לתזמן למועד הפתוח הבא.</span></p> : <p className="quiet">אי אפשר לבטל דיוור אחרי שהשליחה התחילה.</p>}
      <div className="planEnd">{closed ? <Button cls="dark" onClick={() => plan(c)}>בחירת מועד</Button> : <Button cls="dark" disabled={!count} onClick={() => { closeDialog(); const d = ops.setAudience(current(), c.id, audience); commit(ops.beginSend(d, c.id, contentOf(c), c.title), 'השליחה לדוגמה התחילה') }}>{count ? `שליחה ל־${to(count)}` : 'אין נמענים בקבוצה'}</Button>}<Button onClick={closeDialog}>ביטול</Button></div>
    </div>
  )
}
const send = (c: Campaign) => openDialog({ title: 'שליחה עכשיו', body: <SendNow c={c} /> })
const Warnings = ({ list }: { list: ops.Warning[] }) => <div className="warnings"><Icon name="alert" /><div><b>ייתכן שהסינון יחסום חלק מהתוכן</b><ul>{[...new Set(list.map((w) => w.text))].map((t) => <li key={t}>{t}</li>)}</ul></div></div>

/* List */
export function Campaigns() {
  const { status, db } = useData(), w = useWorkspace(), { id } = useRoute(), [view, setView] = useState(kept.view), [q, setQ] = useState(kept.q)
  docs = () => w.data
  useEffect(() => { if (status !== 'ready') return; const next = db.campaigns.length || !location.hash.includes('state=empty') ? ops.syncDrafts(db, w.data) : db; if (next !== db) commit(next); runSender() }, [status, db, w.n])
  const ready = status === 'ready', open = db.campaigns.find((c) => c.id === id)
  const found = useMemo(() => { const s = q.trim().toLowerCase(); return s ? db.campaigns.filter((c) => (c.title + ' ' + subjectOf(c)).toLowerCase().includes(s)) : db.campaigns }, [db, q, w.n])
  const list = found.filter((c) => matches(c, view))
  const groups = ([['scheduled', 'מתוזמנים'], ['draft', 'טיוטות'], ['sent', 'נשלחו']] as const).map(([k, title]) => ({ k, title, rows: list.filter((c) => c.status === k || (k === 'sent' && c.status === 'sending')).sort((a, b) => (k === 'scheduled' ? a.at!.localeCompare(b.at!) : k === 'sent' ? b.at!.localeCompare(a.at!) : b.updated.localeCompare(a.updated))) })).filter((g) => g.rows.length)
  const none = ready && !db.campaigns.length, create = <Button cls="dark" icon="plus" onClick={() => newSession()}><span className="wideLabel">דיוור חדש</span></Button>

  let body
  if (status === 'error') body = <LoadError retry={load} />
  else if (!ready) body = <SkeletonRows rows={9} />
  else if (none) body = <StateMessage icon="mail" title="הדיוור הראשון מתחיל בשיחה" action={create}>מספרים ללייבי מה רוצים לשלוח ולמי, והטיוטה תופיע כאן.</StateMessage>
  else if (!list.length) body = <StateMessage icon={q ? 'find' : view === 'archive' ? 'archive' : 'mail'} title={q ? 'לא נמצאו דיוורים' : view === 'archive' ? 'הארכיון ריק' : `אין ${VIEWS[view]}`} action={q ? <Button cls="line" onClick={() => { kept.q = ''; setQ('') }}>ניקוי החיפוש</Button> : view === 'draft' ? create : undefined}>{q ? <>אין תוצאה עבור ״{q}״{view !== 'all' && ` תחת ״${VIEWS[view]}״`}.</> : { all: '', draft: 'כל מייל שנכתב עם לייבי יופיע כאן.', scheduled: 'דיוור שנקבע לו מועד יופיע כאן עד לשליחה.', sent: 'דיוורים שנשלחו יופיעו כאן עם התוצאות.', archive: 'דיוורים ישנים אפשר להעביר לכאן מתפריט הפעולות.' }[view]}</StateMessage>
  else body = <div className="table mails" onKeyDown={rowKeys}>{groups.map((g) => (
    <section key={g.k} aria-label={g.title}>{(view === 'all' || view === 'archive') && <h2>{g.title}</h2>}{g.rows.map((c) => <Row key={c.id} c={c} db={db} selected={c.id === id} />)}</section>
  ))}</div>
  return (
    <ListFrame title="דיוורים" pane="mail" onClose={() => navigate('campaigns')} actions={!none && create} detail={open && <Detail key={open.id} c={open} />}>
      {!none && status !== 'error' && <div className="toolbar"><Tabs label="מצב הדיוורים" value={view} onChange={(v) => { kept.view = v as View; setView(v as View) }} items={(Object.keys(VIEWS) as View[]).map((v) => ({ value: v, label: VIEWS[v], count: ready ? found.filter((c) => matches(c, v)).length : undefined }))} /><div className="row"><SearchField value={q} placeholder="חיפוש דיוור" onChange={(v) => { kept.q = v; setQ(v) }} /></div></div>}
      <div className="scroll" data-scroll="" key={status + view}>{body}</div>
    </ListFrame>
  )
}
function Row({ c, db, selected }: { c: Campaign; db: Db; selected: boolean }) {
  const r = c.results, go = () => navigate('campaigns/' + c.id)
  return (
    <div className={'tr' + (selected ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) go() }}>
      <span className="cIcon"><Icon name={ICON[c.status]} /></span>
      <span className="cName"><button type="button" className="rowMain" aria-current={selected || undefined} onClick={go}>{c.title}</button><small>{subjectOf(c)}</small></span>
      <span className="cGroups">{ops.groupName(db, c.audience)}</span>
      <span className="cResult">{c.status === 'sending' ? <><Status tone="busy">{ops.num(r!.delivered)} מתוך {ops.num(r!.sent)}</Status><Progress value={r!.delivered} max={r!.sent} label={`שליחת ${c.title}`} /></> : r ? `${ops.num(r.delivered)} נמסרו · ${r.replies === 1 ? 'תשובה אחת' : `${ops.num(r.replies)} תשובות`}` : c.status === 'scheduled' ? `יישלח ל־${to(ops.recipients(db, c.audience).length)}` : ''}</span>
      <span className="cDate">{c.status === 'draft' ? ops.when(c.updated) : ops.when(c.at!, c.status === 'scheduled')}</span>
      <span className="cDots">{c.status !== 'sending' && <IconButton icon="dots" cls="dots" label={`פעולות עבור ${c.title}`} aria-haspopup="menu" onClick={(e) => rowMenu(c, e.currentTarget)} />}</span>
    </div>
  )
}

/* Detail: facts, results, then the mail itself */
const rate = (c: Campaign) => c.results!.replies / c.results!.delivered * 100
/** Compares replies with earlier campaigns to the same audience. Silent when there is too little to compare. */
export function insight(db: Db, c: Campaign) {
  const past = db.campaigns.filter((x) => x.status === 'sent' && x.id !== c.id && x.audience === c.audience && x.at! < c.at!)
  if (c.status !== 'sent' || past.length < 2 || !c.results!.replies) return
  const mean = past.reduce((n, x) => n + rate(x), 0) / past.length, now = rate(c), f = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 1 }) + '%'
  if (Math.abs(now - mean) < mean * .1) return
  return `שיעור התשובות ${now > mean ? 'גבוה' : 'נמוך'} מהממוצע בקהל הזה: ${f(now)} לעומת ${f(mean)}.`
}
function Detail({ c }: { c: Campaign }) {
  const { db } = useData(), r = c.results, list = contentOf(c), warnings = ops.filterCheck(list), note = insight(db, c), count = ops.recipients(db, c.audience).length
  return (
    <section className="art detail mailDetail" aria-label="פרטי הדיוור">
      <PanelHead title={c.title} onClose={() => navigate('campaigns')} meta={<Status tone={TONE[c.status]}>{STATUS[c.status]}</Status>}>
        {(c.status === 'draft' || c.status === 'scheduled') && <IconButton icon="draft" label="עריכה עם לייבי" onClick={() => edit(c)} />}
        {c.status !== 'sending' && <IconButton icon="copy" label="שכפול" onClick={() => duplicate(c)} />}
        {c.status === 'sent' && <IconButton icon="archive" label={c.archived ? 'החזרה מהארכיון' : 'העברה לארכיון'} onClick={() => setArchived(c, !c.archived)} />}
        {c.status === 'draft' && <IconButton icon="trash" label="מחיקת הטיוטה" onClick={() => remove(c)} />}
      </PanelHead>
      <div className="detailBody" data-scroll="">
        <dl className="facts">
          <dt>קהל</dt><dd>{ops.groupName(db, c.audience)}{!r && <small> · {to(count)}</small>}</dd>
          {c.status !== 'draft' && <><dt>{c.status === 'scheduled' ? 'מועד' : 'נשלח'}</dt><dd>{ops.fullDate(new Date(c.at!))}, {new Date(c.at!).toLocaleTimeString('he-IL', { hour: 'numeric', minute: '2-digit' })}</dd></>}
          {!r && <><dt>סינון</dt><dd>{warnings.length ? 'נמצא תוכן שעלול להיחסם' : 'אין קישורים חיצוניים או תמונות כבדות'}</dd></>}
        </dl>
        {!r && !!warnings.length && <Warnings list={warnings} />}
        {c.status === 'sending' && <div className="sendingNow"><Progress value={r!.delivered} max={r!.sent} label="התקדמות השליחה" /><small role="status">{ops.num(r!.delivered)} מתוך {ops.num(r!.sent)} נמסרו</small></div>}
        {c.status === 'sent' && <dl className="figures"><Figure n={r!.delivered} label="נמסרו" /><Figure n={r!.replies} label="תשובות" /><Figure n={r!.removed} label="ביקשו הסרה" /><Figure n={r!.bounced} label="לא נמסרו" /><Figure n={r!.complaints} label="סומנו כזבל" /></dl>}
        {note && <LaibyNote action="דיוור המשך" onAction={() => followUp(c)}>{note}</LaibyNote>}
        <article className="mail" aria-label="תצוגת המייל">{list.map((b, i) => <BlockView key={i} b={b} n={-1} kind={undefined} />)}</article>
      </div>
      {c.status === 'draft' && <div className="bar"><Button onClick={() => plan(c)} icon="schedule">תזמון</Button><Button cls="dark" onClick={() => send(c)}>שליחה</Button></div>}
      {c.status === 'scheduled' && <div className="bar"><Button onClick={() => cancelPlan(c)}>ביטול התזמון</Button><Button cls="dark" icon="schedule" onClick={() => plan(c)}>שינוי המועד</Button></div>}
    </section>
  )
}
const Figure = ({ n, label }: { n: number; label: string }) => <div><dt>{label}</dt><dd>{ops.num(n)}</dd></div>
