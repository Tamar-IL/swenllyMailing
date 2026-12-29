/** Conversations with Laiby, and words that were not saved yet, live in this browser; the drafts themselves are on the server (drafts.ts). Each person in each business has a space of their own, so two people at one computer,
    or one person with two businesses, never see each other's words. */
import { connected } from './api'

const MARK = 'laiby.space'
type Mark = { now: string; /** The first space keeps the names from before there were spaces. */ first: string }
const read = (): Mark | null => { try { return JSON.parse(localStorage.getItem(MARK) ?? 'null') as Mark | null } catch { return null } }
export const suffix = (m: { now: string; first: string } | null) => (!m || m.now === m.first ? '' : '.' + m.now)
const end = connected ? suffix(read()) : ''
export const spaced = (key: string) => key + end
/** The mark after `id` arrived, and whether a page that opened with `end` must load again. Another tab may have moved on already: this one still
    holds the words of the space it opened with, so its own suffix decides, not the mark. */
export function move(m: Mark | null, id: string, end: string): { next: Mark; reload: boolean } { const next = { now: id, first: m?.first ?? id }; return { next, reload: suffix(next) !== end } }
/** Says whose data just arrived. True when the page must load again to open their space. */
export function enterSpace(id: string): boolean {
  const { next, reload } = move(read(), id, end)
  try { localStorage.setItem(MARK, JSON.stringify(next)) } catch { return false }
  return reload
}
