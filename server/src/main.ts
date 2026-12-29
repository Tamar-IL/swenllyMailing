/** Starts the server from environment variables. See server/README.md. */
import { existsSync } from 'node:fs'
import { sendSome, startDue, tally } from './campaigns.ts'
import { settings, type Settings } from './config.ts'
import { openDatabase } from './db.ts'
import { carriers, recheck } from './domains.ts'
import { serve } from './http.ts'
import { tidy } from './inbound.ts'
import { brevo, printer } from './mail.ts'
import { guard, letters as post } from './rest.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
let set: Settings
try { set = settings(process.env) } catch (e) { console.error((e as Error).message); process.exit(1) }
const { domain, base, port } = set, db = await openDatabase(set.database), send = set.brevoKey ? brevo(set.brevoKey) : printer

/** A job that never runs twice at the same time. A call during a run makes it go once more. */
let closing = false
const running = new Set<Promise<void>>()
function job(name: string, f: () => Promise<void>) {
  let busy = false, again = false
  const go = async () => { do { again = false; try { await f() } catch (e) { console.error(`${name}:`, (e as Error).message) } } while (again && !closing); busy = false }
  return () => { if (closing) return; if (busy) { again = true; return } busy = true; const p = go(); running.add(p); void p.finally(() => running.delete(p)) }
}
// Two queues: a sign-in code must not wait behind a mail to ten thousand people.
const may = guard(), letters = job('mail queue', () => post(db, send, may, undefined, () => closing))
let quietUntil = 0
const mailing = job('campaigns', async () => {
  for (;;) {
    for (const t of await startDue(db, domain, new Date())) { web.tell(t, 'change'); letters() }
    const state = Date.now() < quietUntil ? 'done' : await sendSome(db, { domain, base }, send)
    if (state === 'rest') { quietUntil = Date.now() + 6e4; console.error('campaigns: the mail provider asked to wait; trying again in a minute') }
    for (const c of await tally(db)) web.counted(c)
    if (state !== 'more' || closing) return
  }
})
let soon: NodeJS.Timeout | undefined
/** Reports arrive in bursts, so the counting waits a moment and does them together. */
const kick = () => { letters(); soon ??= setTimeout(() => { soon = undefined; mailing() }, 300) }
const own = set.mailgunApi && set.brevoKey ? carriers({ brevoKey: set.brevoKey, mailgunKey: set.mailgunApi, region: set.region, base }) : undefined
const domains = job('domains', async () => { if (own) for (const t of await recheck({ db, home: domain, carriers: own }, new Date())) { web.tell(t, 'change'); letters() } })
const web = serve({ db, domain }, { mailgunKey: set.mailgunKey, brevoHook: set.brevoHook, carriers: own, support: set.support, may, publicUrl: base, app: new URL('../../app/dist', import.meta.url).pathname, proxies: set.proxies, kick })
const timers = [setInterval(letters, 5000), setInterval(mailing, 5000), setInterval(domains, 9e5), setInterval(() => void tidy(db).catch((e) => console.error('tidy:', e.message)), 36e5)]
web.server.listen(port, () => console.log(`Laiby is running on ${base}, mail at @${domain}${set.brevoKey ? '' : '  (mail is printed here, not sent)'}`))
// Mail that is on its way is finished before the process ends, so its outcome is known.
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { closing = true; timers.forEach(clearInterval); clearTimeout(soon); void web.close().then(() => Promise.all(running)).then(() => db.close()).then(() => process.exit(0)) })
