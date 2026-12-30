/** Starts the server from environment variables. See server/README.md. */
import { existsSync } from 'node:fs'
import { sendSome, startDue, tally } from './campaigns.ts'
import { amazonCarriers, mailbox, sender } from './amazon.ts'
import { settings, type Settings } from './config.ts'
import { openDatabase } from './db.ts'
import { carriers, recheck } from './domains.ts'
import { google } from './google.ts'
import { pulse, report, startMonitor, stopMonitor, tunnel } from './monitor.ts'
import { serve } from './http.ts'
import { tidy } from './inbound.ts'
import { brevo, printer } from './mail.ts'
import { watch } from './opening.ts'
import { guard, letters as post } from './rest.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
let set: Settings
try { set = settings(process.env) } catch (e) { console.error((e as Error).message); process.exit(1) }
startMonitor({ dsn: set.sentry, release: set.release, environment: set.live ? 'production' : 'development' })
/** The longest quiet, in minutes, that is normal for each job. */
const life = pulse({ letters: 1, campaigns: 1, domains: 15, tidy: 60, ...(set.amazon ? { inbox: 5 } : {}) }), relay = tunnel(set.sentry)
const { domain, base, port } = set, db = await openDatabase(set.database), send = set.amazon ? sender(set.amazon, domain) : set.brevoKey ? brevo(set.brevoKey) : printer

/** A job that never runs twice at the same time. A call during a run makes it go once more. */
let closing = false
const running = new Set<Promise<void>>()
function job(name: string, f: () => Promise<void>) {
  let busy = false, again = false
  const go = async () => { do { again = false; try { await f(); life.ok(name) } catch (e) { life.fail(name); report(name, e) } } while (again && !closing); busy = false }
  return () => { if (closing) return; if (busy) { again = true; return } busy = true; const p = go(); running.add(p); void p.finally(() => running.delete(p)) }
}
// Two queues: a sign-in code must not wait behind a mail to ten thousand people.
const may = guard(), letters = job('letters', () => post(db, send, may, undefined, () => { life.ok('letters'); return closing }))
let quietUntil = 0
const mailing = job('campaigns', async () => {
  for (;;) {
    for (const t of await startDue(db, domain, new Date())) { web.tell(t, 'change'); letters() }
    const state = Date.now() < quietUntil ? 'done' : await sendSome(db, { domain, base }, send)
    if (state === 'rest') { quietUntil = Date.now() + 6e4; console.error('campaigns: the mail provider asked to wait; trying again in a minute') }
    const counts = await tally(db); for (const c of counts) web.counted(c)
    for (const t of new Set(counts.map((c) => c.tenant))) if (await watch(db, domain, t, new Date())) { web.tell(t, 'change'); web.asked(); letters() }
    life.ok('campaigns') // a long send is work, not silence
    if (state !== 'more' || closing) return
  }
})
let soon: NodeJS.Timeout | undefined
/** Reports arrive in bursts, so the counting waits a moment and does them together. */
const kick = () => { letters(); soon ??= setTimeout(() => { soon = undefined; mailing() }, 300) }
const own = set.amazon ? amazonCarriers(set.amazon) : set.mailgunApi && set.brevoKey ? carriers({ brevoKey: set.brevoKey, mailgunKey: set.mailgunApi, region: set.region, base }) : undefined
const domains = job('domains', async () => { if (own) for (const t of await recheck({ db, home: domain, carriers: own }, new Date())) { web.tell(t, 'change'); letters() } })
const amazon = set.amazon && mailbox(set.amazon), inbox = job('inbox', async () => { await amazon?.sweep(web.listener) })
const tidying = job('tidy', () => tidy(db).then(() => {}))
const web = serve({ db, domain }, { ...(amazon ? { amazon } : {}), ...(set.writer ? { writer: set.writer } : {}), mailgunKey: set.mailgunKey, brevoHook: set.brevoHook, carriers: own, may, secret: set.secret, founder: set.founder, release: set.release, checks: () => life.checks(), ...(set.google ? { google: { client: set.google, read: google(set.google) } } : {}), ...(relay ? { sentry: { dsn: set.sentry, pass: relay } } : {}), publicUrl: base, app: new URL('../../app/dist', import.meta.url).pathname, proxies: set.proxies, kick })
const timers = [setInterval(letters, 5000), setInterval(mailing, 5000), setInterval(domains, 9e5), setInterval(tidying, 36e5), ...(amazon ? [setInterval(inbox, 3e5)] : []), setInterval(() => life.beat(), 6e4)]
domains(); tidying(); if (amazon) inbox()
web.server.listen(port, () => console.log(`Laiby is running on ${base}, mail at @${domain}${set.amazon || set.brevoKey ? '' : '  (mail is printed here, not sent)'}`))
// Mail that is on its way is finished before the process ends, so its outcome is known.
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { closing = true; timers.forEach(clearInterval); clearTimeout(soon); void web.close().then(() => Promise.all(running)).then(() => db.close()).then(stopMonitor).then(() => process.exit(0)) })
