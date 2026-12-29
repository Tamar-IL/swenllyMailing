/** The frame every list screen shares: header, body, and a detail panel in the workspace's split pane. */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Bell } from '../shell/Bell'
import { AppShell, DemoBadge, Divider, MenuButton } from '../shell/AppShell'
import { connected } from '../data/api'
import { db, me, resetDemo } from '../data/db'
import { hebrewDate, when, whenHebrew } from '../data/calendar'
import { useDates } from '../data/dates'
import { again, missing } from '../data/drafts'
import type { Made } from '../data/types'
import type { Doc } from '../workspace/model'
import { Button, closeDialog, confirmDialog, IconButton, SkeletonRows, StateMessage, toast } from '../ui'
import { dialogOpen, popOpen } from '../ui/overlay'
import { shell, type SPLIT } from '../workspace/store'

type FrameProps = { title: string; actions?: ReactNode; children: ReactNode; detail?: ReactNode; pane?: keyof typeof SPLIT; onClose?: () => void }
export function ListFrame({ title, actions, children, detail, pane = 'detail', onClose }: FrameProps) {
  shell.split = !!detail; shell.key = detail ? pane : 'workspace' // read by the shell below, in this same render
  useEffect(() => () => { shell.split = false; shell.key = 'workspace' }, [])
  // Focus follows the panel: into it when it covers the list, and back to the row when it closes.
  const frame = useRef<HTMLDivElement>(null), row = useRef<HTMLElement | null>(null), open = !!detail
  useLayoutEffect(() => {
    if (open) { row.current = frame.current!.querySelector('.tr.selected .rowMain'); if (innerWidth <= 850) frame.current!.querySelector<HTMLElement>('.detail header .mini')?.focus() }
    else if (row.current) { if (document.activeElement === document.body && row.current.isConnected) row.current.focus({ preventScroll: true }); row.current = null }
  }, [open])
  useEffect(() => {
    if (!detail) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !popOpen()) onClose?.() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  return (
    <AppShell cls={detail ? 'split view' : 'solo'}>
      <div className="pair" ref={frame}>
        <section className="chat page" aria-label={title}>
          <header><div className="row"><MenuButton /><b role="heading" aria-level={1}>{title}</b>{!connected && <MockBadge />}{me()?.role === 'viewer' && !me()?.can && <span className="viewOnly">צפייה בלבד</span>}</div><div className="row">{actions}<Bell /></div></header>
          {children}
        </section>
        {detail && <><Divider />{detail}</>}
      </div>
    </AppShell>
  )
}
export const MockBadge = () => (
  <DemoBadge>
    <p>האנשים, הדיוורים והמספרים במסכים האלה הם נתוני דוגמה. הם נשמרים בדפדפן הזה בלבד, ולא נשלח שום מייל.</p>
    <p><Button cls="link" onClick={() => confirmDialog({ title: 'לאפס את נתוני ההדגמה?', text: 'כל השינויים במנויים ובדיוורים יחזרו למצב ההתחלתי. השיחות עם לייבי לא ישתנו.', action: 'איפוס הנתונים', run: () => { resetDemo(); toast('נתוני ההדגמה אופסו') } })}>איפוס נתוני ההדגמה</Button></p>
  </DemoBadge>
)
export { closeDialog }

/** Panel header: back on small screens, close on large ones. */
export function PanelHead({ title, meta, children, onClose }: { title: ReactNode; meta?: ReactNode; children?: ReactNode; onClose: () => void }) {
  return <header><div className="row"><IconButton icon="back" label="חזרה לרשימה" cls="mini" onClick={onClose} /><div className="caption8"><b>{title}</b>{meta}</div></div><div className="row act">{children}<IconButton icon="x" label="סגירת הפרטים" cls="wide" onClick={onClose} /></div></header>
}
/** A date in a list or a panel, by the calendars this person chose. */
export function When({ at, time }: { at: string; time?: boolean }) {
  const style = useDates()
  return <time className="when" dateTime={at}>{style === 'hebrew' ? whenHebrew(at, time) : when(at, time)}{style === 'both' && <small>{hebrewDate(new Date(at))}</small>}</time>
}
/** Who added this, and who changed it last. Says nothing when nobody is known, as for people who joined by mail. */
/** A draft that is on its way from the server, or did not arrive. */
export function Arriving({ doc }: { doc: Doc }) { const why = missing(doc); return why ? <StateMessage icon="alert" title="הטיוטה לא נפתחה" action={<Button cls="line" onClick={() => again(doc)}>ניסיון נוסף</Button>}>{why}</StateMessage> : <SkeletonRows rows={6} /> }
export function MadeBy({ of }: { of: Made }) {
  const names = db().names ?? {}, by = of.by && names[of.by], last = of.edited, who = last?.by && names[last.by]
  if (!by && !last) return null
  return <p className="madeBy">{by && <span>הוספה: {by}</span>}{last && <span>עדכון אחרון: {when(last.at, true)}{who && `, ${who}`}</span>}</p>
}
/** Asks for more rows a little before the end of the list is reached. */
export function More({ onSeen }: { onSeen: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { const o = new IntersectionObserver((e) => { if (e[0].isIntersecting) onSeen() }, { rootMargin: '500px' }); o.observe(ref.current!); return () => o.disconnect() }, [])
  return <div ref={ref} style={{ height: 1 }} />
}
export const LoadError = ({ retry }: { retry: () => void }) => <StateMessage icon="alert" title="הרשימה לא נטענה" action={<Button cls="line" icon="repeat" onClick={retry}>ניסיון נוסף</Button>}>הנתונים שלך לא השתנו. אפשר לנסות שוב.</StateMessage>

/** Up and Down move between the main buttons of a list, as they do in menus. */
export function rowKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || (e.target as Element).matches('input:not([type=checkbox]),textarea')) return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.rowMain, .foldHead')], at = all.findIndex((x) => (x.closest('.tr') ?? x).contains(e.target as Node))
  if (!all.length) return
  e.preventDefault()
  all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))].focus()
}
