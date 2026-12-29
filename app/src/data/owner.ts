/** What the owner does that needs more than one small action: uploading a file, and connecting a domain. Without a server both are simulated, and labelled so by the demo badge. */
import { api, connected } from './api'
import { commit, db, load, newId } from './db'
import { cleanDomain, domainError, type Line, type OwnDomain } from './domain'
import { cleanName, fileError, titleOf, type SharedFile } from './files'

const why = (e: unknown) => ({ error: (e as Error).message || 'הפעולה לא הצליחה' })
export async function uploadFile(f: File, id = newId('f-')): Promise<SharedFile | { error: string }> {
  const name = cleanName(f.name), bad = fileError(name, f.size)
  if (bad) return { error: bad }
  if (connected) {
    try { await api.file(id, name, f); await load(true) } catch (e) { return why(e) }
    return db().files.find((x) => x.id === id) ?? { error: 'הקובץ הועלה. אפשר לרענן את העמוד כדי לראות אותו' }
  }
  const old = db().files.find((x) => x.id === id), code = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')
  const next: SharedFile = { id, title: old?.title ?? titleOf(name), name, size: f.size, code: old?.code ?? code, updated: new Date().toISOString() }
  commit({ ...db(), files: old ? db().files.map((x) => (x.id === id ? next : x)) : [next, ...db().files] })
  return next
}

const setOwn = (own?: OwnDomain) => { const s = db().studio, home = s.home ?? s.domain; commit({ ...db(), studio: { ...s, home, own, domain: own?.status === 'active' ? own.domain : home } }) }
const sample = (d: string, ok: boolean): Line[] => [
  { type: 'TXT', name: '_laiby.' + d, value: 'laiby=0f3c9a71demo', ok }, { type: 'MX', name: d, value: 'mxa.eu.mailgun.org', priority: 10, ok }, { type: 'MX', name: d, value: 'mxb.eu.mailgun.org', priority: 10, ok },
  { type: 'TXT', name: d, value: 'v=spf1 include:eu.mailgun.org ~all', ok }, { type: 'TXT', name: 'mta._domainkey.' + d, value: 'k=rsa; p=DEMO', ok }, { type: 'CNAME', name: 'brevo1._domainkey.' + d, value: 'b1.demo.dkim.brevo.com', ok }, { type: 'TXT', name: '_dmarc.' + d, value: 'v=DMARC1; p=none', ok },
]
/** Returns the reason when it did not work. */
export async function domainStep(step: 'connect' | 'check' | 'off', raw = ''): Promise<string | undefined> {
  const domain = cleanDomain(raw), s = db().studio, bad = step === 'connect' ? domainError(domain, s.home ?? s.domain) : undefined
  if (bad) return bad
  if (connected) { try { await api.domain(step, domain); await load(true); return } catch (e) { return why(e).error } }
  await new Promise((r) => setTimeout(r, 350))
  if (step === 'off') return void setOwn()
  const d = step === 'connect' ? domain : s.own!.domain
  setOwn({ domain: d, status: step === 'connect' ? 'waiting' : 'active', lines: sample(d, step === 'check'), ...(step === 'check' ? { checked: new Date().toISOString() } : {}) })
}
