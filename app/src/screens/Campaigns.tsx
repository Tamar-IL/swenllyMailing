import { useEffect, useMemo, useRef, useState } from 'react'
import { contentOf, copyToDraft, docOf, hasEdits, liveContent, reopen, subjectOf, useContent, useLooked, wholeContent, withPictures } from '../data/content'
import type { Action } from '../data/actions'
import { connected } from '../data/api'
import { act, can, commit, db as current, load, me, useData } from '../data/db'
import { pair, useDates } from '../data/dates'
import { daysFor } from '../data/opening'
import * as ops from '../data/ops'
import { runSender } from '../data/sender'
import type { Campaign, Db } from '../data/types'
import { toBin } from '../data/drafts'
import { NOTE_MAX } from '../data/draft'
import { navigate, useRoute } from '../shell/router'
import { Bars, Button, Calendar, Chip, closeDialog, confirmDialog, Count, Field, Fold, FoldAll, groupBy, Icon, IconButton, LaibyNote, openDialog, openMenu, openPop, closePop, Progress, Radio, SearchTool, Select, SkeletonRows, StateMessage, Status, Tabs, toast, ToolButton, useFolds, type MenuItem, type Tone } from '../ui'
import { BlockView } from '../workspace/Blocks'
import { openBubble } from '../shell/Bubble'
import { binned, edit as editMail, removeDoc, useWorkspace, writeDoc } from '../workspace/store'
import { MailArt, MailNow, Turn } from './MailArt'
import { ListFrame, LoadError, MadeBy, PanelHead, rowKeys, When } from './frame'

type View = 'all' | 'draft' | 'scheduled' | 'sent' | 'archive'
const VIEWS: Record<View, string> = { all: 'הכול', draft: 'טיוטות', scheduled: 'מתוזמנים', sent: 'נשלחו', archive: 'ארכיון' }
const TONE: Record<Campaign['status'], Tone> = { draft: 'off', scheduled: 'wait', sending: 'busy', sent: 'live' }
const STATUS: Record<Campaign['status'], string> = { draft: 'טיוטה', scheduled: 'מתוזמן', sending: 'בשליחה', sent: 'נשלח' }
type Order = 'date' | 'name'
const kept: { view: View; q: string; audience: string; order: Order; folds: Record<string, boolean> } = { view: 'all', q: '', audience: '', order: 'date', folds: {} }
const to = (n: number) => (n === 1 ? 'נמען אחד' : `${ops.num(n)} נמענים`)
const matches = (c: Campaign, v: View) => (v === 'archive' ? !!c.archived : !c.archived && (v === 'all' || c.status === v || (v === 'sent' && c.status === 'sending')))

/* Commands */
const edit = (c: Campaign) => { writeDoc((docOf(c) ?? link(c)).id); editMail() }
/** A mail that has no conversation in this browser gets one before it is edited. */
const link = (c: Campaign) => reopen(c, (docId) => commit({ ...current(), campaigns: current().campaigns.map((x) => (x.id === c.id ? { ...x, docId } : x)) }))
async function duplicate(c: Campaign) { let content; try { content = await wholeContent(c) } catch (e) { return toast((e as Error).message) } const d = copyToDraft(c, content); if (!connected) commit(ops.syncDrafts(current(), [d, ...docs()])); writeDoc(d.id); editMail(); toast('נוצרה טיוטה חדשה') }
/** Applies a send transition, or says why it is no longer possible. */
/** The mail that was planned from this page, a moment ago. */
let planned = ''
export const plannedHere = (id: string) => planned === id
const attempt = (a: Action, message: string, undo = true) => { if (a.do === 'plan') planned = a.id; const why = act(a, message, undo); if (why) toast(why); return !why }
const cancelPlan = (c: Campaign) => attempt({ do: 'unplan', id: c.id }, 'התזמון בוטל והדיוור חזר לטיוטות')
const refresh = (c: Campaign) => (connected ? void openDialog({ title: 'עדכון הדיוור המתוזמן', cls: 'planDlg', body: <Renew c={c} /> }) : withPictures(liveContent(c), c, (content, rev) => attempt({ do: 'content', id: c.id, title: c.title, content, rev }, 'הדיוור המתוזמן עודכן'), toast))
const setArchived = (c: Campaign, on: boolean) => attempt({ do: 'archive', id: c.id, on }, on ? 'הועבר לארכיון' : 'הוחזר מהארכיון')
function remove(c: Campaign) {
  const doc = docOf(c), here = location.hash
  if (connected) return void toBin(doc, c.id).then((gone) => { if (gone && location.hash === here && here.includes(c.id)) navigate('campaigns') })
  if (current().campaigns.find((x) => x.id === c.id)?.status !== 'draft') return toast('מצב הדיוור השתנה, והפעולה לא בוצעה')
  const gone = () => { act({ do: 'discard', id: c.id }); navigate('campaigns') }
  // Written on another device: this browser holds nothing it could bring back, so it asks first.
  if (!doc) return confirmDialog({ title: `למחוק את ״${c.title}״?`, text: 'הטיוטה נכתבה במכשיר אחר, ולכן אי אפשר לשחזר אותה מכאן.', action: 'מחיקת הטיוטה', run: () => { gone(); toast('הטיוטה נמחקה') } })
  const back = removeDoc(doc); if (location.hash !== here) location.hash = here
  gone(); toast(binned().some((x) => x.doc === doc) ? 'הטיוטה נמחקה' : 'הטיוטה נמחקה. היא גדולה מדי לסל המחזור', { label: 'ביטול', run: back })
}
const followUp = (c: Campaign) => openBubble(`לכתוב דיוור המשך ל״${c.title}״`)
let docs = () => [] as { id: number; kind?: string; title: string }[]

function rowMenu(c: Campaign, el: HTMLElement) {
  const items: MenuItem[] = c.status === 'draft' ? [...(can('write') ? [{ icon: 'draft' as const, label: 'עריכה', run: () => edit(c) }] : []), ...(can('send') ? [{ icon: 'schedule' as const, label: 'תזמון', run: () => plan(c) }] : can('write') ? [{ icon: 'enter' as const, label: 'העברה לשליחה', run: () => handOver(c) }] : [])]
    : c.status === 'scheduled' ? !can('send') ? [] : [...(can('write') ? [{ icon: 'draft' as const, label: 'עריכה', run: () => edit(c) }] : []), { icon: 'schedule', label: 'שינוי המועד', run: () => plan(c) }, { icon: 'undo', label: 'ביטול התזמון', run: () => cancelPlan(c) }]
      : c.status === 'sent' ? [{ icon: 'bubble', label: 'דיוור המשך', run: () => followUp(c) }, ...(can('send') ? [{ icon: 'archive' as const, label: c.archived ? 'החזרה מהארכיון' : 'העברה לארכיון', run: () => setArchived(c, !c.archived) }] : [])] : []
  openMenu(el, [...items, ...(c.status === 'sending' || !can('write') ? [] : [{ icon: 'copy' as const, label: 'שכפול', run: () => duplicate(c) }]), ...(c.status === 'draft' && can('write') ? [...(items.length ? [null] : []), { icon: 'trash' as const, label: 'מחיקה', danger: true, run: () => remove(c) }] : [])])
}

/* Audience, time and the final confirmation */
const audienceOptions = (db: Db) => [{ value: 'all', label: 'כל המנויים', hint: ops.num(ops.recipients(db, 'all').length) }, ...db.groups.map((g) => ({ value: g.id, label: g.name, hint: ops.num(ops.recipients(db, g.id).length) }))]
function Audience({ value, onChange, db }: { value: string; onChange: (v: string) => void; db: Db }) {
  return <Field label="קהל">{(id) => <Select id={id} labelledBy={id + 'l'} value={value} onChange={onChange} placeholder="בחירת קהל" options={audienceOptions(db)} />}</Field>
}
const HOURS = Array.from({ length: 28 }, (_, i) => { const h = 8 + Math.floor(i / 2); return { value: `${h}:${i % 2 ? '30' : '00'}`, label: `${h}:${i % 2 ? '30' : '00'}` } })
const at = (day: Date, hour: string) => { const [h, m] = hour.split(':').map(Number), d = new Date(day); d.setHours(h, m, 0, 0); return d }
/** The next open morning: a safe default that is never a closed day. */
function firstSlot() { const d = at(ops.wall(new Date()), '9:00'); d.setDate(d.getDate() + 1); while (ops.slotError(ops.instant(d))) d.setDate(d.getDate() + 1); return d }

/** False once the dialog is closed. Closing it while pictures upload means no: nothing may be planned or sent after that. */
function useOpen() { const open = useRef(true); useEffect(() => { open.current = true; return () => { open.current = false } }, []); return open }
/** The next open days, as one-click choices. */
function openDays(n = 3) { const d = at(ops.wall(new Date()), '9:00'), out: Date[] = []; while (out.length < n) { d.setDate(d.getDate() + 1); if (!ops.slotError(ops.instant(d))) out.push(new Date(d)) } return out }
const dayMark = (d: Date) => ({ text: ops.hebrewNumeral(d), name: ops.holiday(d)?.name })
function dayName(d: Date) { const t = ops.wall(new Date()); t.setDate(t.getDate() + 1); return t.toDateString() === d.toDateString() ? 'מחר' : d.toLocaleDateString('he-IL', { weekday: 'long' }) }
/** Choices on one side, and on the other the mail as it will look in the inbox. */
function Outbox({ c, children }: { c: Campaign; children: React.ReactNode }) {
  const { db } = useData()
  return <div className="outbox"><div className="plan">{children}</div><div className="inbox" aria-label="כך המייל ייראה"><header><span className="avatar" aria-hidden="true">{ops.initials(db.studio.name)}</span><div><b>{db.studio.name}</b><span>{subjectOf(c)}</span></div></header><MailNow c={c} width={330} /></div></div>
}
function Plan({ c: { id } }: { c: Campaign }) {
  const { db } = useData(), c = db.campaigns.find((x) => x.id === id), [begin] = useState(() => (c?.at ? ops.wall(new Date(c.at)) : firstSlot())), [day, setDay] = useState(begin), [hour, setHour] = useState(`${begin.getHours()}:${begin.getMinutes() ? '30' : '00'}`), [audience, setAudience] = useState(c?.audience ?? ''), [busy, setBusy] = useState(false), open = useOpen(), eye = useLooked(c)
  if (!c || !ops.canPlan(c)) return <Gone />
  const fixed = c.status === 'scheduled' && !!c.content, slot = ops.instant(at(day, hour)), bad = ops.slotError(slot), count = ops.recipients(db, audience).length, content = contentOf(c), warnings = ops.filterCheck(content), missing = ops.sendError(db, audience, content, slot)
  const go = () => { if (ops.sendError(current(), audience, content, slot)) return toast('המועד כבר אינו פתוח לשליחה'); const done = `הדיוור תוזמן ל${ops.fullDate(slot)}, ${hour}`; if (fixed) { closeDialog(); return void attempt({ do: 'move', id, audience, at: slot.toISOString() }, done) } setBusy(true); withPictures(content, c, (ready, rev) => { if (!open.current) return; closeDialog(); attempt({ do: 'plan', id, title: c.title, audience, at: slot.toISOString(), content: ready, rev }, done) }, (why) => { if (!open.current) return; setBusy(false); toast(why) }, eye.turn) }
  return (
    <Outbox c={c}>
      <Audience db={db} value={audience} onChange={setAudience} />
      <div className="field"><span className="fieldName">מועד</span><div className="chips">{openDays().map((d) => <button type="button" key={d.getTime()} className="toggle" aria-pressed={d.toDateString() === day.toDateString()} onClick={() => setDay(d)}>{dayName(d)}</button>)}</div></div>
      <Calendar key={day.getMonth()} value={day} onChange={setDay} min={ops.wall(new Date())} blocked={ops.dayClosed} mark={dayMark} caption={(m) => ops.hebrewMonths(m.getFullYear(), m.getMonth())} />
      <Field label="שעה" error={bad}>{(id) => <Select id={id} labelledBy={id + 'l'} value={hour} onChange={setHour} invalid={!!bad} options={HOURS.map((h) => ({ ...h, disabled: !!ops.slotError(ops.instant(at(day, h.value))) }))} />}</Field>
      {!!warnings.length && <Warnings list={warnings} />}
      <Pace db={db} count={count} />
      {!fixed && <Newer {...eye} c={c} />}
      <div className="planEnd"><p>{bad ? <span className="quiet">יש לבחור מועד פתוח לשליחה.</span> : missing ? <span className="quiet">{missing}.</span> : <><b>{ops.fullDate(slot)}, {hour}</b><small>{ops.hebrewDate(slot)} · {to(count)}</small></>}</p><Button cls="dark" disabled={!!missing || busy || (!fixed && eye.changed)} onClick={go}>{busy ? 'מעלה תמונות…' : c.status === 'scheduled' ? 'עדכון המועד' : 'תזמון'}</Button></div>
    </Outbox>
  )
}
export const plan = (c: Campaign) => openDialog({ title: c.status === 'scheduled' ? 'שינוי המועד' : 'תזמון הדיוור', cls: 'planDlg', body: <Plan c={c} /> })
const Gone = () => <><p>השליחה כבר התחילה, ולכן אי אפשר לשנות את הדיוור.</p><Button cls="dark" onClick={closeDialog}>סגירה</Button></>
function SendNow({ c: { id } }: { c: Campaign }) {
  const { db } = useData(), c = db.campaigns.find((x) => x.id === id), [audience, setAudience] = useState(c?.audience ?? ''), [, recheck] = useState(0), [busy, setBusy] = useState(false), open = useOpen(), eye = useLooked(c)
  if (!c || !ops.canPlan(c)) return <Gone />
  const content = contentOf(c), count = ops.recipients(db, audience).length, warnings = ops.filterCheck(content), closed = ops.slotError(new Date()), missing = ops.sendError(db, audience, content)
  // The dialog can stay open past closing time, so everything is checked again at the click.
  const go = () => {
    if (ops.sendError(current(), audience, content)) return recheck((n) => n + 1)
    setBusy(true); withPictures(content, c, (ready, rev) => { if (!open.current) return; closeDialog(); attempt({ do: 'send', id, title: c.title, audience, content: ready, rev }, connected ? 'השליחה התחילה' : 'השליחה לדוגמה התחילה', false) }, (why) => { if (!open.current) return; setBusy(false); toast(why) }, eye.turn)
  }
  return (
    <Outbox c={c}>
      <Audience db={db} value={audience} onChange={setAudience} />
      {!missing && !closed && <p className="reachOut"><b className="big28">{ops.num(count)}</b> {count === 1 ? 'נמען יקבל את המייל' : 'נמענים יקבלו את המייל'}</p>}
      <dl className="facts"><dt>הסרה</dt><dd>תשובת ״הסרה״ מסירה מיד מהרשימה</dd></dl>
      {!!warnings.length && <Warnings list={warnings} />}
      {closed ? <p className="blockedNow"><Icon name="alert" /><span>{closed}. אפשר לתזמן למועד הפתוח הבא.</span></p> : <p className="quiet">אי אפשר לבטל דיוור אחרי שהשליחה התחילה.</p>}
      {!closed && <Pace db={db} count={count} now />}
      {!closed && <Newer {...eye} c={c} />}
      <div className="planEnd">{closed ? <Button cls="dark" onClick={() => plan(c)}>בחירת מועד</Button> : <Button cls="dark" disabled={!!missing || busy || eye.changed} onClick={go}>{busy ? 'מעלה תמונות…' : missing ?? `שליחה ל־${to(count)}`}</Button>}<Button onClick={closeDialog}>ביטול</Button></div>
    </Outbox>
  )
}
/** What was written since the mail was approved goes into it only after someone who may send looked at it. */
function Renew({ c: { id } }: { c: Campaign }) {
  const { db } = useData(), c = db.campaigns.find((x) => x.id === id), [busy, setBusy] = useState(false), open = useOpen(), eye = useLooked(c)
  if (!c || c.status !== 'scheduled') return <Gone />
  const now: Campaign = { ...c, status: 'draft' }, content = contentOf(now), warnings = ops.filterCheck(content), missing = ops.contentError(content), by = c.edited?.by && c.edited.by !== me()?.id ? db.names?.[c.edited.by] : undefined
  const go = () => { setBusy(true); withPictures(content, now, (ready, rev) => { if (!open.current) return; closeDialog(); attempt({ do: 'content', id, title: c.title, content: ready, rev }, 'הדיוור המתוזמן עודכן') }, (why) => { if (!open.current) return; setBusy(false); toast(why) }, eye.turn) }
  return (
    <Outbox c={now}>
      <p>כך ייראה המייל אחרי העדכון. הקהל והמועד לא משתנים.</p>
      {by && <p className="quiet">עריכה אחרונה: <bdi>{by}</bdi></p>}
      {!!warnings.length && <Warnings list={warnings} />}
      <Newer {...eye} c={c} />
      <div className="planEnd"><Button cls="dark" disabled={!!missing || busy || eye.changed} onClick={go}>{busy ? 'מעלה תמונות…' : missing ?? 'עדכון הדיוור'}</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </Outbox>
  )
}
/** The draft was saved by someone else while the dialog was open. */
const Newer = ({ changed, look, c }: { changed: boolean; look: () => void; c: Campaign }) => { const who = c.edited?.by && current().names?.[c.edited.by]; return changed ? <div className="warnings" role="alert"><Icon name="alert" /><div><b>המייל השתנה עכשיו</b>{who && <span>עריכה אחרונה: <bdi>{who}</bdi>. </span>}כדאי לעבור עליו שוב. <Button cls="link" onClick={look}>עברתי על המייל</Button></div></div> : null }
export const send = (c: Campaign) => openDialog({ title: 'שליחה עכשיו', cls: 'planDlg', body: <SendNow c={c} /> })
/** A new business sends a little more every day, so a long list takes a few. Said before the send, not after it. */
const Pace = ({ db, count, now }: { db: Db; count: number; now?: boolean }) => { const r = db.studio.room, left = now ? r?.left ?? 0 : r?.day ?? 0; return r && count > left ? <p className="quiet">עסק חדש מתחיל בהדרגה: {left ? `ביום הראשון ייצאו עד ${ops.num(left)} מיילים` : 'המכסה להיום נוצלה'}, והשאר בימים הבאים. בסך הכול כ־{daysFor(count, r.day, left)} ימים.</p> : null }
const Warnings = ({ list }: { list: ops.Warning[] }) => <div className="warnings"><Icon name="alert" /><div><b>ייתכן שהסינון יחסום חלק מהתוכן</b><ul>{[...new Set(list.map((w) => w.text))].map((t) => <li key={t}>{t}</li>)}</ul></div></div>

/* From whoever writes to whoever may send, and back */
/** It was passed on and nobody dealt with it yet. */
export const waitsFor = (c: Campaign) => c.status === 'draft' && !!c.hand && !c.hand.back
const Note = ({ id, value, onChange, hint }: { id: string; value: string; onChange: (v: string) => void; hint: string }) => <textarea id={id} rows={3} maxLength={NOTE_MAX} placeholder={hint} value={value} onChange={(e) => onChange(e.target.value)} />
function HandOver({ c: { id } }: { c: Campaign }) {
  const { db } = useData(), c = db.campaigns.find((x) => x.id === id), [audience, setAudience] = useState(c?.audience ?? 'all'), [note, setNote] = useState(waitsFor(c!) ? c?.hand?.note ?? '' : ''), [busy, setBusy] = useState(false), open = useOpen(), eye = useLooked(c)
  if (!c || c.status !== 'draft') return <Gone />
  const content = contentOf(c), missing = !audience ? 'יש לבחור קהל' : ops.contentError(content)
  const go = () => { setBusy(true); withPictures(content, c, () => { if (!open.current) return; closeDialog(); attempt({ do: 'handDraft', id, audience, note }, 'הטיוטה הועברה לשליחה', false) }, (why) => { if (!open.current) return; setBusy(false); toast(why) }, eye.turn) }
  return (
    <Outbox c={c}>
      <p className="quiet">מי שיכולים לשלוח יקבלו הודעה בפעמון, יעברו על המייל וישלחו אותו.</p>
      <Audience db={db} value={audience} onChange={setAudience} />
      <Field label="הערה למי ששולחים">{(id) => <Note id={id} value={note} onChange={setNote} hint="למשל: כדאי לשלוח לפני יום חמישי" />}</Field>
      <Newer {...eye} c={c} />
      <div className="planEnd"><Button cls="dark" disabled={!!missing || busy || eye.changed} onClick={go}>{busy ? 'שומר…' : missing ?? (waitsFor(c) ? 'עדכון' : 'העברה לשליחה')}</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </Outbox>
  )
}
export const handOver = (c: Campaign) => openDialog({ title: 'העברה לשליחה', cls: 'planDlg', body: <HandOver c={c} /> })
function Return({ c }: { c: Campaign }) {
  const [note, setNote] = useState(''), own = c.hand?.by === me()?.id
  return <><Field label={own ? 'הערה' : 'מה לתקן?'}>{(id) => <Note id={id} value={note} onChange={setNote} hint="אפשר גם בלי הערה" />}</Field><Button cls="dark" onClick={() => { closeDialog(); attempt({ do: 'returnDraft', id: c.id, note }, 'הטיוטה הוחזרה', false) }}>{own ? 'ביטול ההעברה' : 'החזרה לתיקון'}</Button></>
}
function Handed({ c, db }: { c: Campaign; db: Db }) {
  const h = c.hand; if (!h || c.status !== 'draft') return null
  const who = (h.by && db.names?.[h.by]) || 'מישהו מהצוות', mine = h.by === me()?.id
  return <div className="handed"><Icon name={h.back ? 'undo' : 'enter'} /><div><b>{h.back ? 'הוחזרה לתיקון' : 'ממתינה לאישור'}</b><small>{who} · {ops.when(h.at, true)}</small>{h.note && <p>{h.note}</p>}</div>{!h.back && (can('send') || mine) && <Button cls="link" onClick={() => openDialog({ title: mine ? 'ביטול ההעברה' : 'החזרה לתיקון', body: <Return c={c} /> })}>{mine ? 'ביטול ההעברה' : 'החזרה לתיקון'}</Button>}</div>
}

/** The seeded schedule has no frozen content yet; it gets the conversation as it is now. */
const freeze = (db: Db) => db.campaigns.reduce((d, c) => (c.status === 'scheduled' && !c.content && docOf(c) ? ops.updateContent(d, c.id, liveContent(c)) : d), db)

/** Every mail written here is a draft in the list. Each screen that shows campaigns keeps the two in step. */
export function useDrafts() {
  const { status, db } = useData(), w = useWorkspace()
  docs = () => w.data
  useEffect(() => { if (status !== 'ready') return; if (connected) { const next = ops.joinDocs(db, w.data); if (next !== db) commit(next); return }
    const next = db.campaigns.length || !location.hash.includes('state=empty') ? freeze(ops.syncDrafts(db, w.data)) : db
    if (next !== db) commit(next)
    runSender() }, [status, db, w.n])
}
/** What goes out next, or is going out now. */
export const nextOf = (db: Db) => db.campaigns.filter((c) => !c.archived && (c.status === 'sending' || c.status === 'scheduled')).sort((a, b) => Number(b.status === 'sending') - Number(a.status === 'sending') || a.at!.localeCompare(b.at!))[0] as Campaign | undefined

/* List */
export function Campaigns() {
  const { status, db } = useData(), w = useWorkspace(), { id } = useRoute(), [view, setView] = useState(kept.view), [q, setQ] = useState(kept.q), [audience, setA] = useState(kept.audience), [order, setO] = useState(kept.order)
  useDrafts(); useDates()
  const ready = status === 'ready', open = db.campaigns.find((c) => c.id === id)
  const found = useMemo(() => { const s = q.trim().toLowerCase(); return db.campaigns.filter((c) => (!audience || c.audience === audience) && (!s || (c.title + ' ' + subjectOf(c)).toLowerCase().includes(s))) }, [db, q, audience, w.n])
  const list = found.filter((c) => matches(c, view)), narrowed = !!(q || audience)
  const byStage = ([['scheduled', 'מתוזמנים'], ['draft', 'טיוטות'], ['sent', 'נשלחו']] as const).map(([k, label]) => ({ key: k, label, rows: list.filter((c) => c.status === k || (k === 'sent' && c.status === 'sending')).sort((a, b) => (order === 'name' ? a.title.localeCompare(b.title, 'he') : k === 'scheduled' ? a.at!.localeCompare(b.at!) : k === 'sent' ? b.at!.localeCompare(a.at!) : b.updated.localeCompare(a.updated))) })).filter((g) => g.rows.length)
  // Sent mail piles up, so its own views are grouped by month. The other views are one group, and one group needs no heading.
  const groups = (view === 'sent' || view === 'archive') && order === 'date' ? groupBy(byStage.flatMap((g) => g.rows), (c) => ({ key: ops.month(c.at!), label: pair(ops.month(c.at!), ops.monthHebrew(c.at!)) })) : byStage, headed = view === 'all' || groups.length > 1
  const folds = useFolds(kept.folds, groups, narrowed, 40)
  const filterPop = (el: HTMLElement) => (el.getAttribute('aria-expanded') === 'true' ? closePop() : openPop({ anchor: el, owner: el, cls: 'pickerPop', focus: true, body: <AudienceFilter db={db} value={audience} onChange={(v) => { kept.audience = v; setA(v) }} /> }))
  const sortMenu = (el: HTMLElement) => openMenu(el, ([['date', 'לפי מועד'], ['name', 'לפי שם']] as const).map(([k, label]) => ({ label, checked: order === k, run: () => { kept.order = k; setO(k) } })))
  const clear = () => { kept.q = kept.audience = ''; setQ(''); setA('') }
  const none = ready && !db.campaigns.length, create = can('write') && <Button cls="dark" icon="plus" onClick={() => navigate('templates')}><span className="wideLabel">דיוור חדש</span></Button>

  const next = view === 'all' && !narrowed && ready ? nextOf(db) : undefined

  let body
  if (status === 'error') body = <LoadError retry={load} />
  else if (!ready) body = <SkeletonRows rows={9} />
  else if (none) body = <StateMessage icon="mail" title="הדיוור הראשון מחכה לך" action={create}>מתחילים מתבנית או מדף ריק. אפשר גם לבקש מלייבי לכתוב.</StateMessage>
  else if (!list.length) body = <StateMessage icon={narrowed ? 'find' : view === 'archive' ? 'archive' : 'mail'} title={narrowed ? 'לא נמצאו דיוורים' : view === 'archive' ? 'הארכיון ריק' : `אין ${VIEWS[view]}`} action={narrowed ? <Button cls="line" onClick={clear}>ניקוי החיפוש והסינון</Button> : view === 'draft' ? create : undefined}>{audience && !q ? 'אין דיוורים לקהל הזה בתצוגה הזאת.' : q ? <>אין תוצאה עבור ״{q}״{view !== 'all' && ` תחת ״${VIEWS[view]}״`}.</> : { all: '', draft: 'כל מייל שנכתב יופיע כאן.', scheduled: 'דיוור שנקבע לו מועד יופיע כאן עד לשליחה.', sent: 'דיוורים שנשלחו יופיעו כאן עם התוצאות.', archive: 'דיוורים ישנים אפשר להעביר לכאן מתפריט הפעולות.' }[view]}</StateMessage>
  else body = <div className="table mails" onKeyDown={rowKeys}>{groups.map((g) => { const rows = g.rows.map((c) => <Row key={c.id} c={c} db={db} selected={c.id === id} />); return headed ? <Fold key={g.key} label={g.label} count={g.rows.length} open={folds.isOpen(g.key)} onToggle={() => folds.toggle(g.key)}>{rows}</Fold> : <section key={g.key} aria-label={g.label}>{rows}</section> })}</div>
  return (
    <ListFrame title="דיוורים" pane="mail" onClose={() => navigate('campaigns')} actions={!none && create} detail={open && <Detail key={open.id} c={open} />}>
      {!none && status !== 'error' && <>
        <div className="toolbar"><Tabs label="מצב הדיוורים" value={view} onChange={(v) => { kept.view = v as View; setView(v as View) }} items={(Object.keys(VIEWS) as View[]).map((v) => ({ value: v, label: VIEWS[v], count: ready ? found.filter((c) => matches(c, v)).length : undefined }))} /></div>
        <div className="listTools">
          <ToolButton icon="lines" label="סינון" on={!!audience} className="filter" aria-haspopup="dialog" aria-expanded="false" disabled={!ready} onClick={(e) => filterPop(e.currentTarget)} />
          <ToolButton icon="sort" label="מיון" className="sort" aria-haspopup="menu" disabled={!ready} onClick={(e) => sortMenu(e.currentTarget)} />
          <SearchTool value={q} placeholder="שם או נושא" onChange={(v) => { kept.q = v; setQ(v) }} />
          {audience && <Chip label="ביטול סינון הקהל" onRemove={() => { kept.audience = ''; setA('') }}>{ops.groupName(db, audience)}</Chip>}
          <small className="count" role="status">{ready && narrowed ? (list.length === 1 ? 'דיוור אחד' : `${ops.num(list.length)} דיוורים`) : ''}</small>
          {headed && groups.length > 1 && <FoldAll any={folds.any} onClick={folds.toggleAll} />}
        </div>
      </>}
      <div className="scroll" data-scroll="" key={status + view}>{next && <NextUp c={next} db={db} />}{body}</div>
    </ListFrame>
  )
}
function AudienceFilter({ db, value, onChange }: { db: Db; value: string; onChange: (v: string) => void }) {
  const [v, set] = useState(value)
  return <div className="filterPop"><fieldset><legend>קהל</legend>{[['', 'הכול'], ['all', 'כל המנויים'], ...db.groups.map((g) => [g.id, g.name])].map(([k, l]) => <Radio key={k} name="fa" checked={v === k} onChange={() => { set(k); onChange(k) }}>{l}</Radio>)}</fieldset></div>
}
/** What goes out next, with the mail itself. While it is being sent, this is where it is seen happening. */
export function NextUp({ c, db }: { c: Campaign; db: Db }) {
  const sending = c.status === 'sending', r = c.results, out = r ? r.out ?? r.delivered : 0, later = sending ? ops.resumesAt(new Date()) : undefined
  const sign = c.id + c.status + c.at, was = useRef(sign), [beat, setBeat] = useState(0)
  useEffect(() => { if (was.current !== sign) { was.current = sign; setBeat((n) => n + 1) } }, [sign])
  return (
    <section className="joinHero nextUp" aria-label={sending ? 'דיוור בשליחה' : 'הדיוור הבא'}>
      <Turn beat={beat} />
      <div>
        <small>{sending ? (later ? 'השליחה בהפסקה' : 'נשלח עכשיו') : `הדיוור הבא · ${ops.until(c.at!)}`}</small>
        <h2>{c.title}</h2>
        {sending ? <><Progress value={out} max={r!.sent} label={`שליחת ${c.title}`} /><p role="status">{ops.num(out)} מתוך {ops.num(r!.sent)}{later && ` · ממשיך ב${ops.fullDate(later)}, ${ops.hour(later.toISOString())}`}</p></>
          : <p>{ops.fullDate(new Date(c.at!))}, {ops.hour(c.at!)} · {ops.audienceOf(db, c)}, {to(ops.recipients(db, c.audience).length)}</p>}
        <Button cls="onPine" onClick={() => navigate('campaigns/' + c.id)}>{sending ? 'מעקב' : 'פתיחת הדיוור'}</Button>
      </div>
      <MailArt c={c} width={272} blocks={4} />
    </section>
  )
}
const Nums = ({ list }: { list: [n: string, label: string][] }) => <span className="nums">{list.map(([n, label]) => <span key={label}><b>{n}</b><small>{label}</small></span>)}</span>
export const percent = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 1 }) + '%'
function Row({ c, db, selected }: { c: Campaign; db: Db; selected: boolean }) {
  const r = c.results, go = () => navigate('campaigns/' + c.id)
  return (
    <div className={'tr' + (selected ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) go() }}>
      <span className="cArt"><MailArt c={c} width={104} blocks={2} /></span>
      <span className="cName"><button type="button" className="rowMain" aria-current={selected || undefined} onClick={go}>{c.title}</button><small>{subjectOf(c)}</small></span>
      <span className="cGroups">{ops.audienceOf(db, c)}</span>
      <span className="cResult">{c.status === 'sending' ? <><Status tone="busy">{ops.num(r!.out ?? r!.delivered)} מתוך {ops.num(r!.sent)}</Status><Progress value={r!.out ?? r!.delivered} max={r!.sent} label={`שליחת ${c.title}`} /></> : r ? <Nums list={[[ops.num(r.delivered), 'נמסרו'], [ops.num(r.replies), 'תשובות'], [percent(ops.replyRate(c)), 'השיבו']]} /> : c.missed ? 'לא נשלח במועד' : waitsFor(c) ? <Status tone="wait">ממתין לאישור</Status> : c.status === 'draft' && c.hand?.back ? 'הוחזרה לתיקון' : c.status === 'scheduled' ? <Nums list={[[ops.num(ops.recipients(db, c.audience).length), 'נמענים']]} /> : ''}</span>
      <span className="cDate"><When at={c.status === 'draft' ? c.updated : c.at!} time={c.status === 'scheduled'} /></span>
      <span className="cDots">{c.status !== 'sending' && <IconButton icon="dots" cls="dots" label={`פעולות עבור ${c.title}`} aria-haspopup="menu" onClick={(e) => rowMenu(c, e.currentTarget)} />}</span>
    </div>
  )
}

/* Detail: facts, results, then the mail itself */
/** Compares replies with earlier campaigns to the same audience. Silent when there is too little to compare. */
export function insight(db: Db, c: Campaign) {
  const past = db.campaigns.filter((x) => x.status === 'sent' && x.id !== c.id && x.audience === c.audience && x.at! < c.at!)
  if (c.status !== 'sent' || past.length < 2 || !c.results!.replies) return
  const mean = past.reduce((n, x) => n + ops.replyRate(x), 0) / past.length, now = ops.replyRate(c), f = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 1 }) + '%'
  if (Math.abs(now - mean) < mean * .1) return
  return `שיעור התשובות ${now > mean ? 'גבוה' : 'נמוך'} מהממוצע בקהל הזה: ${f(now)} לעומת ${f(mean)}.`
}
function Detail({ c }: { c: Campaign }) {
  const { db } = useData(), r = c.results, { list, state, retry } = useContent(c), warnings = ops.filterCheck(list), count = ops.recipients(db, c.audience).length, later = c.status === 'sending' ? ops.resumesAt(new Date()) : undefined
  return (
    <section className="art detail mailDetail" aria-label="פרטי הדיוור">
      <PanelHead title={c.title} onClose={() => navigate('campaigns')} meta={waitsFor(c) ? <Status tone="wait">ממתין לאישור</Status> : <Status tone={TONE[c.status]}>{STATUS[c.status]}</Status>}>
        {ops.canPlan(c) && can('write') && <IconButton icon="draft" label="עריכה" onClick={() => edit(c)} />}
        {c.status !== 'sending' && can('write') && <IconButton icon="copy" label="שכפול" onClick={() => duplicate(c)} />}
        {c.status === 'sent' && can('send') && <IconButton icon="archive" label={c.archived ? 'החזרה מהארכיון' : 'העברה לארכיון'} onClick={() => setArchived(c, !c.archived)} />}
        {c.status === 'draft' && can('write') && <IconButton icon="trash" label="מחיקת הטיוטה" onClick={() => remove(c)} />}
      </PanelHead>
      <div className="detailBody" data-scroll="">
        <dl className="facts">
          <dt>קהל</dt><dd>{ops.audienceOf(db, c)}{!r && c.audience && <small> · {to(count)}</small>}</dd>
          {c.status !== 'draft' && <><dt>{c.status === 'scheduled' ? 'מועד' : 'נשלח'}</dt><dd>{ops.fullDate(new Date(c.at!))}, {ops.hour(c.at!)}<small> · {ops.hebrewDate(new Date(c.at!))}</small></dd></>}
          {!r && <><dt>סינון</dt><dd>{warnings.length ? 'נמצא תוכן שעלול להיחסם' : 'אין קישורים חיצוניים או תמונות כבדות'}</dd></>}
        </dl>
        <Handed c={c} db={db} />
        {c.missed && <div className="warnings"><Icon name="alert" /><div><b>הדיוור לא נשלח במועד</b><p>הוא היה מתוזמן ל{ops.fullDate(new Date(c.missed))}, {ops.hour(c.missed)}. אפשר לבחור מועד חדש.</p></div></div>}
        {can('send') && hasEdits(c) && <LaibyNote action="עדכון הדיוור" onAction={() => refresh(c)}>בשיחה יש שינויים שעוד לא נכנסו לדיוור המתוזמן.</LaibyNote>}
        {!r && !!warnings.length && <Warnings list={warnings} />}
        {c.status === 'sending' && <div className="sendingNow"><Progress value={r!.out ?? r!.delivered} max={r!.sent} label="התקדמות השליחה" /><small role="status">{ops.num(r!.out ?? r!.delivered)} מתוך {ops.num(r!.sent)} {r!.out == null ? 'נמסרו' : 'נשלחו'}{later && `. השליחה תימשך ב${ops.fullDate(later)}, ${ops.hour(later.toISOString())}`}</small></div>}
        {c.status === 'sent' && <Report c={c} db={db} />}
        {state === 'loading' ? <SkeletonRows rows={4} /> : state === 'error' ? <LoadError retry={retry} /> : <article className={connected ? 'mail asSent' : 'mail'} aria-label="תצוגת המייל">{list.map((b, i) => <BlockView key={i} b={b} n={-1} kind={undefined} />)}</article>}
        <MadeBy of={c} />
      </div>
      {c.status === 'draft' && can('send') && <div className="bar"><Button onClick={() => plan(c)} icon="schedule">תזמון</Button><Button cls="dark" onClick={() => send(c)}>שליחה</Button></div>}
      {c.status === 'draft' && !can('send') && can('write') && !waitsFor(c) && <div className="bar"><Button cls="dark" onClick={() => handOver(c)}>העברה לשליחה</Button></div>}
      {c.status === 'scheduled' && can('send') && <div className="bar"><Button onClick={() => cancelPlan(c)}>ביטול התזמון</Button><Button cls="dark" icon="schedule" onClick={() => plan(c)}>שינוי המועד</Button></div>}
    </section>
  )
}
/** Replies come first: in this market they are the honest sign that a mail was read. Then where the mail got to. */
function Report({ c, db }: { c: Campaign; db: Db }) {
  const r = c.results!, waiting = r.out == null ? 0 : r.out - r.delivered - r.bounced, past = ops.replyHistory(db, c), others = past.filter((x) => x.id !== c.id), mean = others.length ? others.reduce((n, x) => n + ops.replyRate(x), 0) / others.length : undefined, note = insight(db, c)
  return (
    <div className="report">
      <div className="reportTop"><div><b className="big28"><Count n={r.replies} /></b><span>{r.replies === 1 ? 'תשובה' : 'תשובות'}</span></div>{!!r.replies && <p>{percent(ops.replyRate(c))} מהמיילים שנמסרו קיבלו תשובה</p>}</div>
      {others.length > 1 && <><Bars name="שיעור התשובות בדיוורים לאותו קהל" on={c.id} mean={mean} show={percent} pick={(id) => navigate('campaigns/' + id)} bars={past.map((x) => ({ id: x.id, label: x.title, tick: ops.dayMonth(x.at!), n: ops.replyRate(x) }))} />
        <p className="reportNote">{note ?? `הממוצע בדיוורים הקודמים לאותו קהל: ${percent(mean!)}.`} <Button cls="link" onClick={() => followUp(c)}>דיוור המשך</Button></p></>}
      <div className="reach" aria-hidden="true"><i style={{ flexGrow: r.delivered }} />{waiting > 0 && <i className="onWay" style={{ flexGrow: waiting }} />}{r.bounced > 0 && <i className="bad" style={{ flexGrow: r.bounced }} />}</div>
      <dl className="figures"><Figure n={r.delivered} label="נמסרו" />{waiting > 0 && <Figure n={waiting} label="בדרך" />}<Figure n={r.bounced} label="לא נמסרו" /><Figure n={r.removed} label="ביקשו הסרה" /><Figure n={r.complaints} label="סומנו כזבל" /></dl>
    </div>
  )
}
const Figure = ({ n, label }: { n: number; label: string }) => <div><dt>{label}</dt><dd>{ops.num(n)}</dd></div>
