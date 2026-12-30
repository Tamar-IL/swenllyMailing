/** The connection to the server. It exists only when the server itself serves the page (it adds the meta tag);
    opened from anywhere else, the app runs as a demo in the browser. */
import type { Action } from './actions'
import type { Block, BlockType } from '../workspace/block'
import type { Writes } from './plans'
import type { BusinessChange, Businesses, NewBusiness, Offer } from './opening'
import type { Ticket, TicketChange, TicketLine } from './tickets'
import type { NoticeChange, Notices } from './notices'
import type { Account, Me, Team } from './roles'
import type { Log } from './activity'
import type { Correction, CorrectionChange } from './corrections'
import type { TeamChange } from './team'
import type { Campaign, Db, Made } from './types'
import type { Doc } from '../workspace/model'

export const API = globalThis.document?.querySelector<HTMLMetaElement>('meta[name=laiby-api]')?.content ?? ''
export const connected = !!API
export class ApiError extends Error { status: number; code?: string; constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code } }
/** Asks for the second step once more, before something sensitive. The screen sets it; true means it was done. */
export const proof: { ask?: () => Promise<boolean> } = {}

/** Whose page this is: the person and the business it opened with. Another tab may have signed in to another business since, and what was written here must never land there. */
export const owner = { space: '' }
let moving = false
async function call<T>(path: string, body?: unknown | Blob, again = false): Promise<T> {
  let r: Response
  try { r = await fetch(API + path, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': body instanceof Blob ? body.type : 'application/json', ...(owner.space && !path.startsWith('/auth/') ? { 'x-laiby-space': owner.space } : {}) }, body: body instanceof Blob ? body : JSON.stringify(body) }) } catch { throw new ApiError(0, 'אין חיבור לשרת. השינוי לא נשמר') }
  const data = await r.json().catch(() => ({})) as T & { error?: string; code?: string }
  if (data.code === 'again' && !r.ok && !again && proof.ask && (await proof.ask())) return call<T>(path, body, true)
  if (data.code === 'space' && !r.ok && !moving) { moving = true; location.reload() }
  if (!r.ok) throw new ApiError(r.status, data.error ?? 'השרת לא הצליח לבצע את הפעולה', data.code)
  return data
}
/** One draft as the server keeps it. */
export type Kept = { id: string; title: string; rev: number; kind?: 'flow' | 'form'; blocks: Block[]; history?: Pick<Doc, 'versions' | 'designHistory' | 'notes' | 'pending'>; updated: string; deleted?: true; names?: Record<string, string> } & Made
export type Saving = { id: string; rev: number; title: string; kind?: string; blocks: Block[]; history?: Kept['history']; audience?: string; gone?: string }
export type People = Pick<Db, 'studio' | 'held' | 'subscribers' | 'groups' | 'campaigns' | 'files' | 'requests' | 'canConnect' | 'pieces' | 'trash' | 'names'> & { owner: string; me: Me; business: string }
export type Entry = { stage: 'out' | 'second' | 'setup' | 'open' | 'ready'; email?: string; /** Anyone may open a business. */ signup?: boolean; /** Laiby really writes on this server. */ writes?: boolean; /** Ours, for the address of a new business. */ domain?: string; /** Businesses that invited this new person. */ invites?: { id: string; name: string }[]; google?: string; nonce?: string; ways?: Ways }
export type Ways = { app: boolean; passkey: boolean }
export type AccountChange = { do: 'name'; name: string } | { do: 'end' | 'dropPasskey'; id: string } | { do: 'others' | 'dropApp' | 'recovery' | 'unlinkGoogle' } | { do: 'switch' | 'join' | 'decline'; tenant: string }
type Codes = { codes?: string[] }
/** A passkey: the browser asks for the finger, the face or the device's code, and signs the server's question. */
const passkey = async (ask: string, answer: string) => {
  const lib = await import('@simplewebauthn/browser'), optionsJSON = await call<any>(ask, {}) // eslint-disable-line
  let signed: unknown
  try { signed = ask.endsWith('/new') ? await lib.startRegistration({ optionsJSON }) : await lib.startAuthentication({ optionsJSON }) } catch (e) { throw new ApiError(0, (e as Error).name === 'InvalidStateError' ? 'המכשיר הזה כבר שמור' : 'האימות לא הושלם. אפשר לנסות שוב') }
  return call<Codes>(answer, { answer: signed })
}
export const api = {
  state: () => call<People>('/state'),
  act: (a: Action) => call<{ ok: true; barred?: number }>('/act', a),
  start: (email: string) => call('/auth/start', { email }),
  verify: (email: string, code: string) => call('/auth/verify', { email, code }),
  me: () => call<Entry>('/auth/me'),
  google: (credential: string, link = false) => call('/auth/google', { credential, link }),
  second: { code: (code: string) => call('/auth/second', { code }), passkey: () => passkey('/auth/passkey/ask', '/auth/passkey'), addPasskey: () => passkey('/auth/passkey/new', '/auth/passkey/add'), startApp: () => call<{ key: string; uri: string }>('/auth/app/start', {}), addApp: (code: string) => call<Codes>('/auth/app', { code }) },
  account: () => call<Account>('/account'),
  change: (c: AccountChange) => call<Codes>('/auth/change', c),
  team: { read: () => call<Team>('/team'), change: (c: TeamChange) => call('/team', c) },
  activity: (ask: Record<string, string>) => call<Log>('/activity?' + new URLSearchParams(ask)),
  /** Asks for a permit, then the browser itself downloads the file. */
  export: async () => { const { ticket } = await call<{ ticket: string }>('/export', {}); const a = document.createElement('a'); a.href = `${API}/export?ticket=${ticket}`; a.download = ''; a.click() },
  corrections: { read: () => call<Correction[]>('/corrections'), change: (c: CorrectionChange) => call('/corrections', c) },
  leave: () => call('/auth/leave', {}),
  content: async (id: string) => (await call<{ content: Block[] }>('/campaigns/' + id)).content,
  draft: { read: (id: string) => call<Kept>('/drafts/' + id), save: (d: Saving) => call<{ rev: number }>('/drafts', d) },
  mailsTo: async (person: string) => (await call<{ mails: string[] }>('/people/' + person)).mails,
  picture: async (b: Blob) => (await call<{ src: string }>('/media', b)).src,
  /** Kept for this person, and shown once the action `face` says so. */
  face: async (person: string, b: Blob) => (await call<{ face: string }>('/faces?person=' + encodeURIComponent(person), b)).face,
  faceUrl: (id: string) => `${API}/faces/${id}`,
  file: (id: string, name: string, b: Blob) => call(`/files?id=${id}&name=${encodeURIComponent(name)}`, new Blob([b], { type: 'application/octet-stream' })),
  domain: (step: string, domain: string) => call('/domain', { do: step, domain }),
  notices: { read: () => call<Notices>('/notices'), change: (c: NoticeChange) => call('/notices', c) },
  handle: (is: string, near = false) => call<Offer>('/auth/handle?' + new URLSearchParams({ is, ...(near ? { near: '1' } : {}) })),
  open: (b: NewBusiness | { join: string }) => call('/auth/open', b),
  businesses: { read: () => call<Businesses>('/businesses'), change: (c: BusinessChange) => call('/businesses', c) },
  tickets: { read: () => call<Ticket[]>('/tickets'), lines: (id: string) => call<TicketLine[]>('/tickets?id=' + encodeURIComponent(id)), change: (c: TicketChange) => call('/tickets', c) },
  ticketFile: (name: string, b: Blob) => call<{ id: string }>('/ticket-files?name=' + encodeURIComponent(name), new Blob([b], { type: 'application/octet-stream' })),
  ticketFileUrl: (id: string) => `${API}/ticket-files?id=${encodeURIComponent(id)}`,
  laiby: (m: { request: string; mail: { type: string; text: string }[]; only?: number; talk?: { who: 'owner' | 'laiby'; text: string }[] }) => call<{ reply: string; title?: string; mail?: { type: BlockType; text: string; from?: number }[]; writes: Writes }>('/laiby', m),
  support: (m: { id: string; text: string; page: string; files?: string[] }) => call('/support', m),
  /** Calls `onChange` whenever the list changed on the server. The browser reconnects by itself after a break. After a refusal it gives up:
      then the state is read again, which shows the sign-in screen when that is the reason, and otherwise the line is opened again. */
  listen(onChange: () => void, onCount: (c: Pick<Campaign, 'id' | 'status' | 'results'>) => void, onDraft: (d: { id: string; rev: number; by: string }) => void) {
    let e: EventSource, timer = 0
    const open = () => {
      e = new EventSource(API + '/events'); e.addEventListener('change', onChange); e.addEventListener('hello', onChange); e.addEventListener('campaign', (m) => onCount(JSON.parse((m as MessageEvent<string>).data)))
      e.addEventListener('draft', (m) => onDraft(JSON.parse((m as MessageEvent<string>).data)))
      e.addEventListener('error', () => { if (e.readyState === EventSource.CLOSED) { onChange(); timer = window.setTimeout(open, 5000) } })
    }
    open()
    return () => { clearTimeout(timer); e.close() }
  },
}
