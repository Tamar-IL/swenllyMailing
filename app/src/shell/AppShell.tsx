import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button, Icon, IconButton, Logo } from '../ui/core'
import type { IconName } from '../ui/icons'
import { openMenu, confirmDialog, toast, closeDialog, onDialogOpen, openDialog } from '../ui/overlay'
import * as d from '../workspace/dialogs'
import type { Doc } from '../workspace/model'
import { fullDate, hour } from '../data/calendar'
import { api, connected } from '../data/api'
import { db, useData } from '../data/db'
import { emit, newSession, openChat, removeDoc, save, sideFits, shell, SPLIT, toggleSide, useWorkspace, ws } from '../workspace/store'
import { addressOf } from '../data/join'
import { copyString } from '../ui/overlay'
import { Bubble } from './Bubble'
import { openSupport } from './Support'
import { byLaiby, navigate, useRoute } from './router'

type Place = { to: string; label: string; icon: IconName; also?: string }
const MAIN: Place[] = [{ to: 'home', label: 'סקירה', icon: 'reports' }, { to: 'campaigns', label: 'דיוורים', icon: 'mail', also: 'write' }, { to: 'subscribers', label: 'מנויים', icon: 'contacts' }, { to: 'groups', label: 'קבוצות', icon: 'tag' }]
const TOOLS: Place[] = [{ to: 'templates', label: 'תבניות', icon: 'template' }, { to: 'files', label: 'קבצים', icon: 'attachment' }, { to: 'import', label: 'ייבוא רשימה', icon: 'import' }, { to: 'domain', label: 'דומיין', icon: 'link' }]
/** Where the owner last worked alone, so switching back returns there. */
let lastPlace = 'home'
export const REFERENCE = location.hash.includes('reference') // hides the added links, for overlay comparison with the prototype
const go = (to: string) => { ws.overlay = false; navigate(to) }

/** A conversation with a scheduled mail cannot be deleted, so nothing is cancelled silently. */
function removeChat(doc: Doc) {
  const mail = db().campaigns.find((c) => c.docId === doc.id && c.status === 'scheduled')
  if (mail) return confirmDialog({ title: 'הדיוור מתוזמן לשליחה', text: `״${doc.title}״ יישלח ב${fullDate(new Date(mail.at!))}, ${hour(mail.at!)}. כדי למחוק את השיחה צריך קודם לבטל את התזמון.`, action: 'לדיוור המתוזמן', tone: 'dark', run: () => go('campaigns/' + mail.id) })
  confirmDialog({ title: 'למחוק את השיחה?', text: `השיחה ״${doc.title}״ תימחק מההיסטוריה במכשיר הזה.`, action: 'מחיקת השיחה', run: () => { const back = removeDoc(doc); toast('השיחה נמחקה', { label: 'ביטול', run: back }) } })
}

function chatMenu(doc: Doc, el: HTMLElement) {
  openMenu(el, [
    { icon: 'pencil', label: 'שינוי שם', run: () => d.rename(doc) },
    { icon: doc.unread ? 'check' : 'envelope', label: doc.unread ? 'סימון כנקראה' : 'סימון כלא נקראה', run: () => { doc.unread = !doc.unread; save(); emit() } },
    { icon: 'pin', label: doc.pin ? 'ביטול נעיצה' : 'נעיצה', run: () => { doc.pin = !doc.pin; save(); emit() } },
    { icon: 'trash', label: 'מחיקה', danger: true, run: () => removeChat(doc) },
  ])
}

function History() {
  useData() // deleting a conversation needs to know about its scheduled mail
  const { data, current } = useWorkspace(), route = useRoute()
  const groups = ['נעוצות', 'היום', 'אתמול', 'השבוע'].map((day) => ({ day, docs: data.filter((x) => (x.pin ? 'נעוצות' : x.day) === day) })).filter((g) => g.docs.length)
  if (!groups.length) return <small>השיחות שלך יופיעו כאן</small>
  return groups.flatMap((g) => [
    <div className="group" key={g.day}>{g.day}</div>,
    ...g.docs.map((x) => (
      <div key={x.id} className={'hist' + (current === x && route.path === '' ? ' selected' : '') + (x.unread ? ' unread' : '')}>
        <button type="button" onClick={() => openChat(x.id)} data-tip={x.title} data-tip-overflow=""><span>{x.title}</span></button>
        <IconButton icon="dots" label="אפשרויות שיחה" cls="dots" aria-haspopup="menu" onClick={(e) => chatMenu(x, e.currentTarget)} />
      </div>
    )),
  ])
}

/** Two ways to work, one click apart. A mail that is open stays open on the other side. */
function Ways() {
  const hands = !byLaiby(), { path, id } = useRoute()
  if (REFERENCE) return null
  if (hands) lastPlace = path === 'import' ? 'import' : path + (path === 'write' && id ? '/' + id : '')
  const alone = () => go(ws.current && !ws.current.kind && !ws.job ? 'write/' + ws.current.id : lastPlace.startsWith('write') ? 'campaigns' : lastPlace)
  return (
    <div className="ways" role="group" aria-label="אופן העבודה">
      <IconButton icon="bubble" label="עבודה עם לייבי" aria-pressed={!hands} onClick={() => { if (hands) { if (path !== 'write') openChat(); else go('') } }} />
      <IconButton icon="pencil" label="עבודה בעצמי" aria-pressed={hands} onClick={() => { if (!hands) alone() }} />
    </div>
  )
}
const Places = ({ list, compact }: { list: Place[]; compact?: boolean }) => {
  const { path } = useRoute()
  return list.map((n) => <Button key={n.to} icon={n.icon} aria-label={compact ? n.label : undefined} tip={compact ? n.label : undefined} aria-current={path === n.to || path === n.also ? 'page' : undefined} onClick={() => go(n.to)}>{!compact && n.label}</Button>)
}
function Sidebar() {
  useRoute()
  return byLaiby() || REFERENCE ? <Conversations /> : <Desk />
}
/** With Laiby: conversations. */
function Conversations() {
  return (
    <aside aria-label="ניווט והיסטוריה">
      <div className="bar"><Logo /><div className="row"><Ways />{REFERENCE && <IconButton icon="find" label="חיפוש בשיחות" onClick={d.finder} />}<IconButton icon="menu" label="כיווץ סרגל הצד" onClick={toggleSide} /></div></div>
      <nav className="actions" aria-label="ראשי">
        <Button icon="compose" onClick={() => newSession()}>שיחה חדשה</Button>
        {!REFERENCE && <IconButton icon="find" label="חיפוש בשיחות" cls="findChat" onClick={d.finder} />}
        <Button icon="star" aria-label="מועדפים" onClick={d.favorites}>מועדפים</Button>
      </nav>
      <div className="list"><History /></div>
      <Profile />
    </aside>
  )
}
/** Alone: the whole product. */
function Desk() {
  const { db } = useData(), address = addressOf(db.studio, '')
  return (
    <aside className="desk" aria-label="ניווט">
      <div className="bar"><Logo /><div className="row"><Ways /><IconButton icon="menu" label="כיווץ סרגל הצד" onClick={toggleSide} /></div></div>
      <nav className="places" aria-label="ראשי"><Places list={MAIN} /></nav>
      <nav className="places" aria-label="כלים"><Places list={TOOLS} /></nav>
      {!!db.studio.handle && <button type="button" className="joinTag" aria-label={`העתקת כתובת ההצטרפות ${address}`} data-tip="העתקה" onClick={() => void copyString(address)}><small>כתובת ההצטרפות</small><bdi dir="ltr">{address}</bdi><Icon name="copy" /></button>}
      <Profile />
    </aside>
  )
}
const Help = () => <IconButton icon="help" label="הודעה לתמיכה" cls="toSupport" onClick={openSupport} />
function Profile() {
  const { db } = useData()
  if (!connected) return <div className="profile"><div className="avatar">תא</div><div><b>תמר אביטן</b><small>סטודיו אגוז · {REFERENCE ? 'חשבון הדגמה' : 'הדגמה'}</small></div>{!REFERENCE && <Help />}</div>
  return <div className="profile"><div className="avatar">{db.studio.name[0]}</div><b className="grow">{db.studio.name}</b><Help /><Button cls="link" onClick={() => void api.leave().finally(() => location.reload())}>יציאה</Button></div>
}
function SlimSidebar() {
  useRoute()
  if (!byLaiby() && !REFERENCE) return (
    <aside className="slim desk" aria-label="ניווט">
      <IconButton icon="menu" label="הרחבת סרגל הצד" onClick={toggleSide} />
      <Ways />
      <nav className="places" aria-label="ראשי"><Places list={MAIN} compact /></nav>
      <nav className="places" aria-label="כלים"><Places list={TOOLS} compact /></nav>
      <Help />
    </aside>
  )
  return (
    <aside className="slim" aria-label="ניווט">
      <IconButton icon="menu" label="הרחבת סרגל הצד" onClick={toggleSide} />
      <Ways />
      <nav className="actions" aria-label="ראשי"><IconButton icon="compose" label="שיחה חדשה" onClick={() => newSession()} /><IconButton icon="find" label="חיפוש בשיחות" onClick={d.finder} /></nav>
      <IconButton icon="star" label="מועדפים" onClick={d.favorites} />
      {!REFERENCE && <Help />}
      <div className="avatar">תא</div>
    </aside>
  )
}

/* Pane sizes live on <main> as --sw and --pct, exactly as in the prototype. */
function sizes(main: HTMLElement) {
  const pair = () => main.querySelector<HTMLElement>('.pair')?.offsetWidth || 0
  const split = !!main.querySelector('.divide')
  if (sideFits()) ws.sw = Math.min(Math.max(ws.sw, 215), Math.min(390, innerWidth - (split || pair() ? 790 : 520)))
  main.style.setProperty('--sw', ws.sw + 'px')
  const w = pair(), min = w ? Math.min(49, 37000 / w) : 30
  // Every screen keeps its own split, so widening a mail preview never widens a contact card.
  const pct = (ws.split[shell.key] = Math.max(min, Math.min(100 - min, ws.split[shell.key])))
  main.style.setProperty('--pct', pct + '%')
  main.querySelectorAll('.divider').forEach((el) => {
    const s = el.classList.contains('historybar')
    el.setAttribute('aria-valuenow', String(Math.round(s ? ws.sw : pct)))
    el.setAttribute('aria-valuemin', String(s ? 215 : Math.ceil(min))); el.setAttribute('aria-valuemax', String(s ? 390 : Math.round(100 - min)))
  })
}
export function Divider({ side }: { side?: boolean }) {
  const main = (el: Element) => el.closest('main')!
  const reset = (el: Element) => { if (side) ws.sw = 226; else ws.split[shell.key] = SPLIT[shell.key]; sizes(main(el)) }
  return (
    <div
      tabIndex={0} role="separator" aria-orientation="vertical" aria-label={side ? 'רוחב ההיסטוריה' : 'רוחב התוצר'} data-tip="גרירה לשינוי רוחב · לחיצה כפולה לאיפוס"
      className={'divider ' + (side ? 'historybar' : 'divide')} onDoubleClick={(e) => reset(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') return reset(e.currentTarget)
        if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
        e.preventDefault(); const n = e.key === 'ArrowLeft' ? 1 : -1
        if (side) ws.sw += n * 16; else ws.split[shell.key] -= n * 3
        sizes(main(e.currentTarget))
      }}
      onPointerDown={(e) => {
        const el = e.currentTarget, m = main(el)
        el.setPointerCapture(e.pointerId); m.classList.add('drag')
        el.onpointermove = (p) => { if (side) ws.sw = innerWidth - p.clientX; else ws.split[shell.key] = p.clientX / m.querySelector<HTMLElement>('.pair')!.offsetWidth * 100; sizes(m) }
        el.onlostpointercapture = () => { m.classList.remove('drag'); el.onpointermove = null }
      }}
    />
  )
}

/** Every screen renders inside this shell. `cls` carries the pane layout (split, solo, focus, view). */
export function AppShell({ cls = '', children }: { cls?: string; children: ReactNode }) {
  const { collapsed, overlay } = useWorkspace(), ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => sizes(ref.current!))
  useEffect(() => {
    let last = innerWidth
    const f = () => { if (innerWidth === last) return; last = innerWidth; if (innerWidth <= 850 && ws.layout === 'focus') { ws.view = true; ws.layout = 'split' } if (sideFits()) ws.overlay = false; emit() }
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  useEffect(() => onDialogOpen(() => { if (ws.overlay) { ws.overlay = false; emit() } }), [])
  return (
    <>
      <main ref={ref} className={cls}>
        {sideFits() && (collapsed ? <SlimSidebar /> : <><Sidebar /><Divider side /></>)}
        {children}
      </main>
      {overlay && <div className="overlay" onClick={(e) => { if ((e.target as Element).className === 'overlay') toggleSide() }}><Sidebar /></div>}
      {!byLaiby() && !REFERENCE && <Bubble />}
    </>
  )
}
export const MenuButton = () => (sideFits() ? null : <IconButton icon="menu" label={byLaiby() ? 'היסטוריית שיחות' : 'תפריט'} onClick={toggleSide} />)
export const DemoBadge = ({ children, text = 'מצב הדגמה' }: { children: ReactNode; text?: string }) => <button type="button" className="demo" onClick={() => openDialog({ title: text, body: <>{children}<Button cls="dark" onClick={closeDialog}>הבנתי</Button></> })}>{text}</button>
