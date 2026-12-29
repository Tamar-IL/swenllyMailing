import { createRoot } from 'react-dom/client'
import './design/tokens.css'
import './design/fonts.css'
import './design/base.css'
import './design/shell.css'
import './design/desk.css'
import './design/overlays.css'
import './design/components.css'
import './design/charts.css'
import './workspace/workspace.css'
import './screens/screens.css'
import './showcase/showcase.css'
import { App } from './App'
import { startDrafts } from './data/drafts'
import { startMonitor } from './monitor'
import { installScrollThumbs, installTooltip } from './ui/behaviors'

startMonitor()
startDrafts()
createRoot(document.getElementById('root')!).render(<App />)
installTooltip()
installScrollThumbs()
