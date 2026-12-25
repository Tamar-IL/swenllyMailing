import { useEffect } from 'react'
import { useRoute } from './shell/router'
import { OverlayHost } from './ui/overlay'
import { finder } from './workspace/dialogs'
import { Workspace } from './workspace/Workspace'
import { Campaigns } from './screens/Campaigns'
import { Import } from './screens/Import'
import { Showcase } from './showcase/Showcase'
import { Subscribers } from './screens/Subscribers'

const SCREENS: Record<string, () => React.JSX.Element> = { campaigns: Campaigns, subscribers: Subscribers, import: Import, showcase: Showcase }

export function App() {
  const { path } = useRoute()
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') { e.preventDefault(); finder() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  const Screen = SCREENS[path] ?? Workspace
  return <><Screen /><OverlayHost /></>
}
