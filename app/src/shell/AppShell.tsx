import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button, Icon, IconButton, Logo } from '../ui/core'
import type { IconName } from '../ui/icons'
import { openMenu, confirmDialog, toast, closeDialog, onDialogOpen, openDialog } from '../ui/overlay'
import * as d from '../workspace/dialogs'
import type { Doc } from '../workspace/model'
import { fullDate, hour } from '../data/calendar'
import { api, connected } from '../data/api'
import { can, db, load, me, place, useData } from '../data/db'
import { toBin } from '../data/drafts'
import { ROLES } from '../data/roles'
import { emit, newSession, openChat, refOf, removeDoc, save, sideFits, shell, SPLIT, toggleSide, useWorkspace, ws } from '../workspace/store'
import { addressOf } from '../data/join'
import { copyString } from '../ui/overlay'
import { Bubble } from './Bubble'
import { openExport } from './Export'
import { startPick } from './Pick'
import { mayRead } from '../data/activity'
import { openSupport } from './Support'
import { byLaiby, navigate, useRoute } from './router'

type Place = { to: string; label: string; icon: IconName; also?: string }
const MAIN: Place[] = [{ to: 'home', label: 'סקירה', icon: 'reports' }, { to: 'campaigns', label: 'דיוורים', icon: 'mail', also: 'write' }, { to: 'subscribers', label: 'מנויים', icon: 'contacts' }, { to: 'groups', label: 'קבוצות', icon: 'tag' }]
const TOOLS: Place[] = [{ to: 'templates', label: 'תבניות', icon: 'template' }, { to: 'files', label: 'קבצים', icon: 'attachment' }, { to: 'import', label: 'ייבוא רשימה', icon: 'import' }, { to: 'domain', label: 'דומיין', icon: 'link' }]
/** For whoever runs Laiby itself. */
const RUN: Place[] = [{ to: 'tickets', label: 'פניות לתמיכה', icon: 'chats' }, { to: 'businesses', label: 'עסקים', icon: 'team' }]
/** Where the owner last worked alone, so switching back returns there. */
let lastPlace = 'home'
export const REFERENCE = location.hash.includes('reference') // hides the added links, for overlay comparison with the prototype
const go = (to: string) => { ws.overlay = false; navigate(to) }

/** A conversation with a scheduled mail cannot be deleted, so nothing is cancelled silently. */
function removeChat(doc: Doc) {
  const mail = db().campaigns.find((c) => c.docId === doc.id && c.status === 'scheduled')
  if (mail) return confirmDialog({ title: 'הדיוור מתוזמן לשליחה', text: `״${doc.title}״ יישלח ב${fullDate(new Date(mail.at!))}, ${hour(mail.at!)}. כדי למחוק את השיחה צריך קודם לבטל את התזמון.`, action: 'לדיוור המתוזמן', tone: 'dark', run: () => go('campaigns/' + mail.id) })
  // A draft belongs to the business, so it goes to the bin that everyone shares.
  if (doc.rev && (doc.kind || db().campaigns.some((c) => c.id === doc.key && c.status === 'draft'))) return void toBin(doc, doc.key!)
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
  const groups = ['נעוצות', 'היום', 'אתמול', 'השבוע', 'מוקדם יותר'].map((day) => ({ day, docs: data.filter((x) => !x.quiet && (x.pin ? 'נעוצות' : x.day) === day) })).filter((g) => g.docs.length)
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
  const alone = () => go(ws.current && !ws.current.kind && !ws.job ? 'write/' + refOf(ws.current) : lastPlace.startsWith('write') ? 'campaigns' : lastPlace)
  return (
    <div className="ways" role="group" aria-label="אופן העבודה">
      <IconButton icon="chats" label="עבודה עם לייבי" aria-pressed={!hands} onClick={() => { if (hands) { if (path !== 'write') openChat(); else go('') } }} />
      <IconButton icon="angles" label="עבודה בעצמי" aria-pressed={hands} onClick={() => { if (!hands) alone() }} />
    </div>
  )
}
const told = (to: string) => (to === 'tickets' && me()?.tickets ? `, ${me()!.tickets === 1 ? 'אחת ממתינה' : `${me()!.tickets} ממתינות`}` : '')
const Places = ({ list, compact }: { list: Place[]; compact?: boolean }) => {
  const { path } = useRoute()
  return list.filter((n) => (n.to !== 'import' && n.to !== 'domain') || can(n.to)).map((n) => <Button key={n.to} icon={n.icon} aria-label={compact ? n.label + told(n.to) : undefined} tip={compact ? n.label : undefined} aria-current={path === n.to || path === n.also ? 'page' : undefined} onClick={() => go(n.to)}>{!compact && n.label}{!!told(n.to) && <small className="waits" aria-label={compact ? undefined : told(n.to)} aria-hidden={compact || undefined}>{me()!.tickets}</small>}</Button>)
}
/** The menu's first row: fold, name, and at the far end the switch between the two ways to work. */
const Head = () => <div className="bar head1"><IconButton icon="menu" label="כיווץ סרגל הצד" onClick={toggleSide} /><Logo /><Ways /></div>
function Sidebar() {
  useRoute()
  return byLaiby() || REFERENCE ? <Conversations /> : <Desk />
}
/** With Laiby: conversations. */
function Conversations() {
  return (
    <aside aria-label="ניווט והיסטוריה">
      {REFERENCE ? <div className="bar"><Logo /><div className="row"><IconButton icon="find" label="חיפוש בשיחות" onClick={d.finder} /><IconButton icon="menu" label="כיווץ סרגל הצד" onClick={toggleSide} /></div></div> : <Head />}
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
      <Head />
      <nav className="places" aria-label="ראשי"><Places list={MAIN} /></nav>
      <nav className="places" aria-label="כלים"><Places list={TOOLS} /></nav>
      {me()?.founder && <nav className="places" aria-label="ניהול Laiby"><Places list={RUN} /></nav>}
      {!!db.studio.handle && <button type="button" className="joinTag" data-tip="העתקה" onClick={() => void copyString(address)}><small>כתובת ההצטרפות</small> <bdi dir="ltr">{address}</bdi><span className="visuallyHidden">, העתקה</span><Icon name="copy" /></button>}
      <Profile />
    </aside>
  )
}
const Help = () => <>{me()?.founder && <IconButton icon="pick" label="תיקון במסך הזה" cls="toPick" onClick={startPick} />}<IconButton icon="help" label="הודעה לתמיכה" cls="toSupport" onClick={openSupport} /></>
function Profile() {
  const { db } = useData(), who = me()
  if (REFERENCE) return <div className="profile"><div className="avatar">תא</div><div><b>תמר אביטן</b><small>סטודיו אגוז · חשבון הדגמה</small></div></div>
  if (!who) return null
  const name = who.name || who.email
  return <div className="profile"><button type="button" className="meButton" aria-haspopup="menu" aria-expanded="false" onClick={(e) => void myMenu(e.currentTarget)}><span className="avatar" aria-hidden="true">{initials(name)}</span><span className="grow"><b>{who.name || <bdi dir="ltr">{who.email}</bdi>}</b><small>{db.studio.name} · {connected ? ROLES[who.role].label : 'הדגמה'}</small></span></button><Help /></div>
}
const initials = (name: string) => (name.includes('@') ? name[0] : name.split(/\s+/).slice(0, 2).map((w) => w[0]).join(''))
/** Everything about the person and the business: account, team, another business, the way out. */
async function myMenu(el: HTMLElement) {
  const mine = connected ? await api.account().catch(() => undefined) : undefined, places = mine?.businesses ?? []
  if (!el.isConnected) return
  openMenu(el, [
    { icon: 'lock', label: 'החשבון שלי', run: () => go('account') },
    ...(mine?.invited ?? []).map((i) => ({ icon: 'envelope' as const, label: `הזמנה מ${i.name}`, run: () => go('account') })),
    ...(me()?.role === 'admin' ? [{ icon: 'team' as const, label: 'צוות והרשאות', run: () => go('team') }] : []),
    ...(mayRead(me()?.role) ? [{ icon: 'clock' as const, label: 'יומן פעילות', run: () => go('activity') }] : []),
    ...(me()?.role === 'admin' ? [{ icon: 'reports' as const, label: 'מסלול', run: () => go('plan') }] : []),
    { icon: 'trash', label: 'סל מחזור', run: () => go('trash') },
    ...(me()?.role === 'admin' ? [{ icon: 'import' as const, label: 'ייצוא כל הנתונים', run: openExport }] : []),
    ...(me()?.founder ? [{ icon: 'pick' as const, label: 'תיקונים', run: () => go('corrections') }] : []),
    ...(places.length > 1 ? [null, ...places.map((p) => ({ label: p.name, checked: p.id === place(), run: () => void api.change({ do: 'switch', tenant: p.id }).then(() => { navigate('home'); void load() }, (e: Error) => toast(e.message)) }))] : []),
    null,
    { icon: 'leave', label: 'יציאה', run: () => { if (connected) void api.leave().finally(() => location.reload()); else toast('זו הדגמה, ולכן אין ממה לצאת') } },
  ], 'context meMenu')
}
const MeSlim = () => { useData(); const w = me(); return w ? <button type="button" className="meButton" aria-label="החשבון שלי" data-tip={w.name || w.email} aria-haspopup="menu" onClick={(e) => void myMenu(e.currentTarget)}><span className="avatar" aria-hidden="true">{initials(w.name || w.email)}</span></button> : null }
function SlimSidebar() {
  useRoute()
  if (!byLaiby() && !REFERENCE) return (
    <aside className="slim desk" aria-label="ניווט">
      <IconButton icon="menu" label="הרחבת סרגל הצד" onClick={toggleSide} />
      <Ways />
      <nav className="places" aria-label="ראשי"><Places list={MAIN} compact /></nav>
      <nav className="places" aria-label="כלים"><Places list={TOOLS} compact /></nav>
      {me()?.founder && <nav className="places" aria-label="ניהול Laiby"><Places list={RUN} compact /></nav>}
      <Help />
      <MeSlim />
    </aside>
  )
  return (
    <aside className="slim" aria-label="ניווט">
      <IconButton icon="menu" label="הרחבת סרגל הצד" onClick={toggleSide} />
      <Ways />
      <nav className="actions" aria-label="ראשי"><IconButton icon="compose" label="שיחה חדשה" onClick={() => newSession()} /><IconButton icon="find" label="חיפוש בשיחות" onClick={d.finder} /></nav>
      <IconButton icon="star" label="מועדפים" onClick={d.favorites} />
      {!REFERENCE && <Help />}
      {REFERENCE ? <div className="avatar">תא</div> : <MeSlim />}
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
