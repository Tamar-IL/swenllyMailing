/** Reports errors of the screens, when the server says where to. Nothing the owner or a reader wrote is sent: no addresses, no clicks, no page content.
    It loads after the page, and goes through our own server, because a filter may block the service itself. */
import { API } from './data/api'
import { me } from './data/db'

const ADDRESS = /[^\s@"'<>(),;:\\]+(?:@|%40)[^\s@"'<>(),;:\\]+/g
export const scrub = (s: string) => s.replace(ADDRESS, '[address]').replace(/[A-Za-z0-9_-]{40,}/g, '[token]')
type Event = { message?: string; request?: { url?: string }; breadcrumbs?: unknown; extra?: unknown; user?: object; exception?: { values?: { value?: string }[] } }
export function clean<T extends Event>(e: T, id?: string): T {
  delete e.breadcrumbs; delete e.extra; e.request = { url: scrub((e.request?.url ?? '').replace(/\?.*$/, '')) }; e.user = id ? { id } : undefined
  if (e.message) e.message = scrub(e.message)
  for (const x of e.exception?.values ?? []) if (x.value) x.value = scrub(x.value).slice(0, 500)
  return e
}
export function startMonitor() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name=laiby-monitor]')
  if (!meta) return
  const early: unknown[] = [], keep = (e: ErrorEvent | PromiseRejectionEvent) => { early.push('reason' in e ? e.reason : e.error) }
  window.addEventListener('error', keep); window.addEventListener('unhandledrejection', keep)
  const start = () => void import('@sentry/browser').then((S) => {
    S.init({ dsn: meta.content, tunnel: API.replace(/\/api$/, '') + '/monitor', release: meta.dataset.release, environment: 'production', sendDefaultPii: false, tracesSampleRate: 0, initialScope: { tags: { side: 'screen' } }, defaultIntegrations: false, integrations: [S.globalHandlersIntegration(), S.browserApiErrorsIntegration(), S.linkedErrorsIntegration(), S.dedupeIntegration(), S.httpContextIntegration()], beforeSend: (e) => clean(e as Event, me()?.id) as typeof e } as Parameters<typeof S.init>[0])
    window.removeEventListener('error', keep); window.removeEventListener('unhandledrejection', keep); early.filter(Boolean).forEach((x) => S.captureException(x))
  }).catch(() => {})
  if (document.readyState === 'complete') setTimeout(start, 1000); else window.addEventListener('load', () => setTimeout(start, 1000))
}
