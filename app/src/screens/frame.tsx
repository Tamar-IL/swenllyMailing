/** The frame every list screen shares: header, body, and a detail panel in the workspace's split pane. */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { AppShell, DemoBadge, Divider, MenuButton } from '../shell/AppShell'
import { connected } from '../data/api'
import { resetDemo } from '../data/db'
import { Button, closeDialog, confirmDialog, IconButton, StateMessage, toast } from '../ui'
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
          <header><div className="row"><MenuButton /><b role="heading" aria-level={1}>{title}</b>{!connected ? <MockBadge /> : title === 'דיוורים' && <LocalBadge />}</div><div className="row">{actions}</div></header>
          {children}
        </section>
        {detail && <><Divider />{detail}</>}
      </div>
    </AppShell>
  )
}
/** Signed in, but campaigns are not on the server yet: say so instead of letting samples look real. */
const LocalBadge = () => <DemoBadge text="דוגמאות"><p>רשימת הדיוורים עוד לא מחוברת לשרת. הדיוורים כאן הם דוגמאות וטיוטות שנשמרות בדפדפן הזה בלבד, ושום דיוור לא נשלח.</p></DemoBadge>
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
export const LoadError = ({ retry }: { retry: () => void }) => <StateMessage icon="alert" title="הרשימה לא נטענה" action={<Button cls="line" icon="repeat" onClick={retry}>ניסיון נוסף</Button>}>הנתונים שלך לא השתנו. אפשר לנסות שוב.</StateMessage>

/** Up and Down move between the main buttons of a list, as they do in menus. */
export function rowKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || (e.target as Element).matches('input:not([type=checkbox]),textarea')) return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.rowMain, .foldHead')], at = all.findIndex((x) => (x.closest('.tr') ?? x).contains(e.target as Node))
  if (!all.length) return
  e.preventDefault()
  all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))].focus()
}
