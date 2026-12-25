import { useEffect } from 'react'
import { useRoute } from './shell/router'
import { OverlayHost } from './ui/overlay'
import { finder } from './workspace/dialogs'
import { Workspace } from './workspace/Workspace'

export function App() {
  const { path } = useRoute()
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') { e.preventDefault(); finder() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  void path
  return <><Workspace /><OverlayHost /></>
}
