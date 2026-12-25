/** Starts the server from environment variables. See server/README.md. */
import { existsSync } from 'node:fs'
import { openDatabase } from './db.ts'
import { serve } from './http.ts'
import { tidy } from './inbound.ts'
import { brevo, flush, printer } from './mail.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const env = process.env, live = env.NODE_ENV === 'production', need = (k: string) => { const v = env[k]; if (!v && live) { console.error(`Missing ${k}`); process.exit(1) } return v ?? '' }
const db = await openDatabase(need('DATABASE_URL') || env.DATA_DIR || './data')
const send = need('BREVO_KEY') ? brevo(env.BREVO_KEY!) : printer
let busy = false, again = false
async function work() { if (busy) { again = true; return } busy = true; try { do { again = false; while (await flush(db, send) === 20); } while (again) } catch (e) { console.error('mail queue:', (e as Error).message) } finally { busy = false } }
const port = Number(env.PORT || 8787), { server, close } = serve({ db, domain: need('MAIL_DOMAIN') || 'laiby.example' }, { mailgunKey: need('MAILGUN_SIGNING_KEY'), brevoHook: env.BREVO_HOOK_TOKEN ?? '', publicUrl: need('PUBLIC_URL'), app: new URL('../../app/dist', import.meta.url).pathname, proxies: Number(env.PROXIES || 0), kick: () => void work() })
const timers = [setInterval(work, 5000), setInterval(() => void tidy(db).catch((e) => console.error('tidy:', e.message)), 36e5)]
server.listen(port, () => console.log(`Laiby is running on http://localhost:${port}${env.BREVO_KEY ? '' : '  (mail is printed here, not sent)'}`))
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { timers.forEach(clearInterval); void close().then(() => db.close()).then(() => process.exit(0)) })
