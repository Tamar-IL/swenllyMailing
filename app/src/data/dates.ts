/** How dates are shown on this device: both calendars, or one of them. */
import { useSyncExternalStore } from 'react'

export const DATES = { both: 'שני הלוחות', hebrew: 'עברי בלבד', plain: 'לועזי בלבד' } as const
export type DateStyle = keyof typeof DATES
const KEY = 'laiby.dates', listeners = new Set<() => void>()
const read = (): DateStyle => { try { const v = localStorage.getItem(KEY); return v && Object.hasOwn(DATES, v) ? (v as DateStyle) : 'both' } catch { return 'both' } }
let style: DateStyle = globalThis.localStorage ? read() : 'both'
export const dateStyle = () => style
export function setDateStyle(v: DateStyle) { style = v; try { localStorage.setItem(KEY, v) } catch { /* it holds until the page closes */ } listeners.forEach((l) => l()) }
export const useDates = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, dateStyle)
/** Two ways to say one date, joined by the choice of this device. */
export const pair = (plain: string, hebrew: string) => (style === 'both' ? `${plain} · ${hebrew}` : style === 'hebrew' ? hebrew : plain)
