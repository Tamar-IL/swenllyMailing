import { useEffect } from 'react'
import { useRoute } from './shell/router'
import { connected } from './data/api'
import { db, onArrival, useData } from './data/db'
import { SignIn } from './screens/SignIn'
import { navigate } from './shell/router'
import { OverlayHost, dialogOpen, toast, toastOpen } from './ui/overlay'
import { finder } from './workspace/dialogs'
import { Workspace } from './workspace/Workspace'
import { Campaigns } from './screens/Campaigns'
import { Domain } from './screens/Domain'
import { Files } from './screens/Files'
import { Groups } from './screens/Groups'
import { Home } from './screens/Home'
import { Import } from './screens/Import'
import { Showcase } from './showcase/Showcase'
import { Templates } from './screens/Templates'
import { Write } from './screens/Write'
import { Subscribers } from './screens/Subscribers'

const SCREENS: Record<string, () => React.JSX.Element> = { home: Home, templates: Templates, write: Write, campaigns: Campaigns, groups: Groups, files: Files, domain: Domain, subscribers: Subscribers, import: Import, showcase: Showcase }

export function App() {
  const { path } = useRoute(), { status } = useData()
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') { e.preventDefault(); finder() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  // Someone joined: say so once, unless another message or a dialog is in the way.
  useEffect(() => onArrival((ids) => {
    if (toastOpen() || dialogOpen()) return
    const s = db().subscribers.find((x) => x.id === ids[0])
    toast(ids.length > 1 ? `${ids.length} מנויים חדשים` : `מנוי חדש: ${s?.name || s?.email}`, { label: 'הצגה', run: () => navigate(ids.length > 1 ? 'subscribers' : 'subscribers/' + ids[0]) })
  }), [])
  if (connected && (status === 'idle' || status === 'signedOut')) return <SignIn />
  const Screen = SCREENS[path] ?? Workspace
  return <><Screen /><OverlayHost /></>
}
