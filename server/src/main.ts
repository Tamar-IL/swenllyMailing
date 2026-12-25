/** Starts the server from environment variables. See server/README.md. */
import { existsSync } from 'node:fs'
import { sendSome, startDue, tally } from './campaigns.ts'
import { openDatabase } from './db.ts'
import { serve } from './http.ts'
import { tidy } from './inbound.ts'
import { brevo, flush, printer } from './mail.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const env = process.env, live = env.NODE_ENV === 'production', need = (k: string) => { const v = env[k]; if (!v && live) { console.error(`Missing ${k}`); process.exit(1) } return v ?? '' }
const db = await openDatabase(need('DATABASE_URL') || env.DATA_DIR || './data')
const send = need('BREVO_KEY') ? brevo(env.BREVO_KEY!) : printer, port = Number(env.PORT || 8787), domain = need('MAIL_DOMAIN') || 'laiby.example', base = need('PUBLIC_URL') || `http://localhost:${port}`

/** A job that never runs twice at the same time. A call during a run makes it go once more. */
let closing = false
const running = new Set<Promise<void>>()
function job(name: string, f: () => Promise<void>) {
  let busy = false, again = false
  const go = async () => { do { again = false; try { await f() } catch (e) { console.error(`${name}:`, (e as Error).message) } } while (again && !closing); busy = false }
  return () => { if (closing) return; if (busy) { again = true; return } busy = true; const p = go(); running.add(p); void p.finally(() => running.delete(p)) }
}
// Two queues: a sign-in code must not wait behind a mail to ten thousand people.
const letters = job('mail queue', async () => { while (await flush(db, send) === 20 && !closing); })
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
const web = serve({ db, domain }, { mailgunKey: need('MAILGUN_SIGNING_KEY'), brevoHook: env.BREVO_HOOK_TOKEN ?? '', publicUrl: base, app: new URL('../../app/dist', import.meta.url).pathname, proxies: Number(env.PROXIES || 0), kick })
const timers = [setInterval(letters, 5000), setInterval(mailing, 5000), setInterval(() => void tidy(db).catch((e) => console.error('tidy:', e.message)), 36e5)]
web.server.listen(port, () => console.log(`Laiby is running on http://localhost:${port}${env.BREVO_KEY ? '' : '  (mail is printed here, not sent)'}`))
// Mail that is on its way is finished before the process ends, so its outcome is known.
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { closing = true; timers.forEach(clearInterval); clearTimeout(soon); void web.close().then(() => Promise.all(running)).then(() => db.close()).then(() => process.exit(0)) })
