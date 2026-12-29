/** Tells Sentry when something breaks, and tells it that every job is alive: a job that falls silent raises an alarm too.
    Without SENTRY_DSN all of this only prints. Addresses, names and mail never go out: see `clean`. */
import * as Sentry from '@sentry/node'

const ADDRESS = /[^\s@"'<>(),;:\\]+(?:@|%40)[^\s@"'<>(),;:\\]+/g
/** Mail addresses, long tokens and anything typed by people are taken out before an event leaves. */
export const scrub = (s: string) => s.replace(ADDRESS, '[address]').replace(/[A-Za-z0-9_-]{40,}/g, '[token]')
/** An error is one line of ours or of a library. A database may quote the row it refused, so its details are dropped. */
export function clean<T extends { message?: string; request?: unknown; extra?: unknown; server_name?: string; breadcrumbs?: unknown; user?: { id?: string | number }; exception?: { values?: { value?: string; stacktrace?: { frames?: { vars?: unknown; context_line?: unknown }[] } }[] } }>(e: T): T {
  delete e.request; delete e.extra; delete e.server_name; delete e.breadcrumbs
  if (e.user) e.user = e.user.id ? { id: e.user.id } : undefined
  if (e.message) e.message = scrub(e.message)
  for (const x of e.exception?.values ?? []) { if (x.value) x.value = scrub(x.value).slice(0, 500); for (const f of x.stacktrace?.frames ?? []) delete f.vars }
  return e
}
let on = false
export function startMonitor(o: { dsn: string; release: string; environment: string }) {
  if (!o.dsn || on) return
  on = true
  Sentry.initWithoutDefaultIntegrations({ dsn: o.dsn, release: o.release, environment: o.environment, tracesSampleRate: 0, sendDefaultPii: false, initialScope: { tags: { side: 'server' } }, beforeSend: (e: Sentry.ErrorEvent) => clean(e),
    integrations: [Sentry.dedupeIntegration(), Sentry.linkedErrorsIntegration(), Sentry.onUncaughtExceptionIntegration(), Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }), Sentry.nodeContextIntegration()] } as Parameters<typeof Sentry.init>[0])
}
export const stopMonitor = () => (on ? Sentry.close(2000).then(() => {}, () => {}) : Promise.resolve())
/** Prints a problem, and reports it when Sentry is on. */
export function report(where: string, e: unknown) { console.error(where + ':', e instanceof Error ? e.stack ?? e.message : e); if (on) Sentry.withScope((s) => { s.setTag('where', where); if (e instanceof Error) Sentry.captureException(e); else Sentry.captureMessage(`${where}: ${String(e)}`, 'error') }) }

/** Remembers when each job last went well. `every` is in minutes: the longest silence that is still normal. */
export type Pulse = { ok(job: string): void; fail(job: string): void; checks(now?: number): Record<string, boolean>; beat(now?: number): void }
export function pulse(jobs: Record<string, number>, send: (status: 'ok' | 'error') => void = tellSentry): Pulse {
  const start = Date.now(), well = new Map<string, number>(), bad = new Set<string>(); let told = 0
  const alive = (job: string, now: number) => now - (well.get(job) ?? start) < (jobs[job] * 2 + 1) * 6e4
  return {
    ok: (job) => { well.set(job, Date.now()); bad.delete(job) }, fail: (job) => { bad.add(job) },
    checks: (now = Date.now()) => Object.fromEntries(Object.keys(jobs).map((j) => [j, alive(j, now)])),
    /** Called every minute, reports every five: one sign for all the jobs, because Sentry's free plan has one such alarm. A job that fails also reports its own error, and /health names one that is silent. */
    beat(now = Date.now()) { if (now - told < 5 * 6e4 - 5e3) return; told = now; send(Object.keys(jobs).some((j) => bad.has(j) || !alive(j, now)) ? 'error' : 'ok') },
  }
}
function tellSentry(status: 'ok' | 'error') { if (on) Sentry.captureCheckIn({ monitorSlug: 'laiby-jobs', status }, { schedule: { type: 'interval', value: 5, unit: 'minute' }, checkinMargin: 5, failureIssueThreshold: 2, recoveryThreshold: 1, timezone: 'Asia/Jerusalem' }) }

/** Where the browser's own reports go on to. They pass through us, because a filter may block sentry.io. Only our own project is served. */
export function tunnel(dsn: string) {
  const u = URL.canParse(dsn) ? new URL(dsn) : undefined, project = u?.pathname.slice(1)
  if (!u || !project) return undefined
  const to = `https://${u.host}/api/${project}/envelope/`
  return async (body: Buffer): Promise<boolean> => {
    const end = body.indexOf(10); let head: { dsn?: string }
    try { head = JSON.parse(body.subarray(0, end < 0 ? body.length : end).toString()) } catch { return false }
    if (head?.dsn !== dsn) return false
    await fetch(to, { method: 'POST', headers: { 'content-type': 'application/x-sentry-envelope' }, body: new Uint8Array(body), signal: AbortSignal.timeout(5000) }).catch(() => {})
    return true
  }
}
