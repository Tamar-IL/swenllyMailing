/** The connection to the server. It exists only when the server itself serves the page (it adds the meta tag);
    opened from anywhere else, the app runs as a demo in the browser. */
import type { Action } from './actions'
import type { Db } from './types'

export const API = document.querySelector<HTMLMetaElement>('meta[name=laiby-api]')?.content ?? ''
export const connected = !!API
export class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status } }

async function call<T>(path: string, body?: unknown): Promise<T> {
  let r: Response
  try { r = await fetch(API + path, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) } catch { throw new ApiError(0, 'אין חיבור לשרת. השינוי לא נשמר') }
  const data = await r.json().catch(() => ({})) as T & { error?: string }
  if (!r.ok) throw new ApiError(r.status, data.error ?? 'השרת לא הצליח לבצע את הפעולה')
  return data
}
export type People = Pick<Db, 'studio' | 'held' | 'subscribers' | 'groups'> & { owner: string }
export const api = {
  state: () => call<People>('/state'),
  act: (a: Action) => call<{ ok: true }>('/act', a),
  start: (email: string) => call('/auth/start', { email }),
  verify: (email: string, code: string) => call('/auth/verify', { email, code }),
  leave: () => call('/auth/leave', {}),
  /** Calls `onChange` whenever the list changed on the server. The browser reconnects by itself. */
  listen(onChange: () => void) { const e = new EventSource(API + '/events'); e.addEventListener('change', onChange); e.addEventListener('hello', onChange); return () => e.close() },
}
