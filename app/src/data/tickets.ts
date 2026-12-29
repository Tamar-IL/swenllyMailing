/** Tickets: questions to the people who run Laiby. The words and the changes here are shared with the server. */
import { FILE_KINDS, kindOf } from './files.ts'

export type TicketStatus = 'open' | 'answered' | 'closed' | 'spam'
export type Ticket = { id: string; email: string; name: string; subject: string; status: TicketStatus; at: string; updated: string; /** The screen it was written from. */ page?: string; business?: string; /** Came by mail, and nothing proves that it came from this address. */ unproven?: true }
export type TicketFile = { id: string; name: string; size: number; /** Deleted, ninety days after the ticket was closed. */ gone?: true }
export type TicketLine = { id: string; at: string; /** Written by whoever runs Laiby. */ ours: boolean; text: string; files?: TicketFile[]; /** Whether an answer left. */ mail?: 'waiting' | 'sent' | 'failed' }
export type TicketChange = { do: 'answer'; id: string; key: string; text: string; files?: string[] } | { do: 'close' | 'open'; id: string }
/** Files that go with a question. Wider than what a mail may carry: a phone's own pictures and short recordings of a screen come in too. */
export const ANSWER_FILE_KINDS = FILE_KINDS, TICKET_FILE_KINDS = [...FILE_KINDS, 'webp', 'heic', 'mp4', 'mov', 'webm']
export const ASK_FILES = 5, ASK_FILE_MAX = 10_000_000, ASK_FILE_BIG = 'הקובץ גדול מדי. אפשר לצרף קובץ עד 10MB. לסרטון ארוך מתאים קישור ל־Loom'
export const askFileError = (name: string, size: number, kinds = TICKET_FILE_KINDS) => (!kinds.includes(kindOf(name)) ? 'אי אפשר לצרף קובץ מהסוג הזה. מתאימים תמונות, PDF, Word, Excel, הקלטות ו־ZIP' : !size ? 'הקובץ ריק' : size > ASK_FILE_MAX ? ASK_FILE_BIG : undefined)
const LOOM = /^https:\/\/(?:www\.)?loom\.com\/(?:share|embed)\/(?:[\w-]*-)?[0-9a-f]{32}(?:[?#]\S*)?$/i
export const isLoom = (url: string) => LOOM.test(url)
/** People copy the address with or without its beginning. */
export const loomLink = (raw: string) => { const s = raw.trim(), url = /^(www\.)?loom\.com\//i.test(s) ? 'https://' + s : s; return isLoom(url) ? url : undefined }
/** Splits words from links, so that links can be opened. The end of a sentence is not part of its link. */
export const pieces = (text: string): { text: string; url?: string }[] => text.split(/(https?:\/\/[^\s<>"״]+)/).flatMap((s, i) => {
  if (i % 2 === 0) return s ? [{ text: s }] : []
  const url = s.replace(/[.,;:!?)\]}'"׳]+$/, ''), rest = s.slice(url.length)
  return [{ text: url, ...(URL.canParse(url) ? { url } : {}) }, ...(rest ? [{ text: rest }] : [])]
})
export const ANSWER_MAX = 8000
export const TABS: Record<TicketStatus, string> = { open: 'ממתינות', answered: 'נענו', closed: 'סגורות', spam: 'חשד לספאם' }
export const answerError = (text: string) => (!text.trim() ? 'כתבו כאן את התשובה' : text.trim().length > ANSWER_MAX ? `התשובה ארוכה מדי. אפשר עד ${ANSWER_MAX.toLocaleString('he-IL')} תווים` : undefined)
/** What a change does to the list on the screen. The server decides; this only shows it at once. */
export const changed = (list: Ticket[], c: TicketChange, now: string): Ticket[] => list.map((t) => (t.id !== c.id ? t : c.do === 'answer' ? { ...t, status: 'answered', updated: now } : { ...t, status: c.do === 'close' ? 'closed' : 'open' }))
