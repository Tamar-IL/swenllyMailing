/** No mail of any kind leaves on Shabbat or a festival. Campaigns stop earlier, by the calendar in the app (see campaigns.ts).
    This guard is for the rest: replies, files, sign-in codes, notices and messages to support. */
import { resumesAt } from '../../app/src/data/calendar.ts'
import type { Database } from './db.ts'
import { flush, type Provider } from './mail.ts'

const JERUSALEM = 281184, FIVE = 3e5
export type Guard = (now: Date) => Promise<boolean>
/** Asks hebcal.com whether work is forbidden in Jerusalem at this moment. Only the time is sent. */
export const hebcal: Guard = async (now) => {
  const r = await fetch(`https://www.hebcal.com/zmanim?${new URLSearchParams({ cfg: 'json', im: '1', geonameid: String(JERUSALEM), dt: now.toISOString() })}`, { signal: AbortSignal.timeout(5000) })
  return r.ok && ((await r.json()) as { status?: { isAssurBemlacha?: unknown } }).status?.isAssurBemlacha === false
}
/** Our own calendar closes from 14:00 on the eve until 8:00 after, wider than the day itself. Outside that time mail is free to go.
    Inside it the exact hours decide, and any doubt means no. So a fault at Hebcal never stops the mail of an ordinary day. */
export function guard(ask: Guard = hebcal): Guard {
  let last: { at: number; free: Promise<boolean> } | undefined
  return async (now) => {
    if (!resumesAt(now)) return true
    const at = Math.floor(now.getTime() / FIVE)
    if (last?.at !== at) last = { at, free: ask(now).catch((e) => { console.error('hebcal:', (e as Error).message); return false }) }
    return last.free
  }
}
/** Sends everything that is due, asking again before every round. A sign-in code that waited too long is worth nothing, so it is dropped. */
export async function letters(db: Database, send: Provider, may: Guard, clock: () => Date = () => new Date(), stop: () => boolean = () => false): Promise<void> {
  do {
    const now = clock()
    if (!(await may(now))) return
    await db.system((q) => q("update outbox set status = 'cancelled' where kind = 'login' and status = 'queued' and created_at < $1", [new Date(now.getTime() - 15 * 6e4)]))
    if (await flush(db, send, now) < 20) return
  } while (!stop())
}
