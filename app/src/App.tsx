import { useEffect, useRef } from 'react'
import { replaceRoute, useRoute } from './shell/router'
import { connected } from './data/api'
import { can, db, onArrival, useData } from './data/db'
import { SignIn } from './screens/SignIn'
import { navigate } from './shell/router'
import { ListFrame } from './screens/frame'
import { Button, StateMessage } from './ui'
import { OverlayHost, dialogOpen, toast, toastOpen } from './ui/overlay'
import { finder } from './workspace/dialogs'
import { Workspace } from './workspace/Workspace'
import { Activity } from './screens/Activity'
import { Corrections } from './screens/Corrections'
import { Trash } from './screens/Trash'
import { PickHost } from './shell/Pick'
import { Account } from './screens/Account'
import { Businesses } from './screens/Businesses'
import { Campaigns } from './screens/Campaigns'
import { Domain } from './screens/Domain'
import { Files } from './screens/Files'
import { Groups } from './screens/Groups'
import { Home } from './screens/Home'
import { Legal } from './screens/Legal'
import { Import } from './screens/Import'
import { Plan } from './screens/Plan'
import { Welcome } from './screens/Welcome'
import { Showcase } from './showcase/Showcase'
import { Team } from './screens/Team'
import { Tickets } from './screens/Tickets'
import { Templates } from './screens/Templates'
import { Write } from './screens/Write'
import { Subscribers } from './screens/Subscribers'

const SCREENS: Record<string, () => React.JSX.Element> = { home: Home, templates: Templates, write: Write, campaigns: Campaigns, groups: Groups, files: Files, domain: Domain, team: Team, account: Account, activity: Activity, trash: Trash, corrections: Corrections, tickets: Tickets, businesses: Businesses, subscribers: Subscribers, import: Import, plan: Plan, showcase: Showcase }

export function App() {
  const { path } = useRoute(), { status } = useData()
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') { e.preventDefault(); finder() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  // After coming in, the address of the door is no longer a place.
  const inside = useRef(false); if (status === 'ready') inside.current = true
  useEffect(() => { if (path === 'enter' && status === 'ready') replaceRoute(connected ? '' : 'home') }, [path, status])
  // Someone joined: say so once, unless another message or a dialog is in the way.
  useEffect(() => onArrival((ids) => {
    if (toastOpen() || dialogOpen()) return
    const s = db().subscribers.find((x) => x.id === ids[0])
    toast(ids.length > 1 ? `${ids.length} מנויים חדשים` : `מנוי חדש: ${s?.name || s?.email}`, { label: 'הצגה', run: () => navigate(ids.length > 1 ? 'subscribers' : 'subscribers/' + ids[0]) })
  }), [])
  if (path === 'privacy' || path === 'accessibility') return <><Legal page={path} /><OverlayHost /></>
  // A visitor sees the homepage. Someone whose session ended in the middle of work goes back in, not out.
  if (path === 'welcome' || path === 'pricing' || (connected && !path && status === 'signedOut' && !inside.current)) return <><Welcome key="w" at={path} /><OverlayHost /></>
  if (connected && (status === 'idle' || status === 'signedOut')) return <SignIn />
  const Screen = SCREENS[path] ?? Workspace
  // A direct link to a screen this person has no part in says so, in place of a page where nothing works.
  if (status === 'ready' && ((path === 'import' && !can('import')) || (path === 'domain' && !can('domain')) || (path === 'write' && !can('write')))) return <><ListFrame title={path === 'import' ? 'ייבוא רשימה' : path === 'write' ? 'כתיבה' : 'דומיין'}><StateMessage icon="lock" title="המסך הזה לא פתוח לך" action={<Button cls="line" onClick={() => navigate('home')}>לסקירה</Button>}>אפשר לבקש הרשאה ממי שבניהול מלא.</StateMessage></ListFrame><OverlayHost /></>
  return <><Screen /><PickHost /><OverlayHost /></>
}
