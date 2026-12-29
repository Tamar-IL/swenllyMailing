/** Tickets: questions to the people who run Laiby. The words and the changes here are shared with the server. */
export type TicketStatus = 'open' | 'answered' | 'closed' | 'spam'
export type Ticket = { id: string; email: string; name: string; subject: string; status: TicketStatus; at: string; updated: string; /** The screen it was written from. */ page?: string; business?: string; /** Came by mail, and nothing proves that it came from this address. */ unproven?: true }
export type TicketLine = { id: string; at: string; /** Written by whoever runs Laiby. */ ours: boolean; text: string; /** Whether an answer left. */ mail?: 'waiting' | 'sent' | 'failed' }
export type TicketChange = { do: 'answer'; id: string; key: string; text: string } | { do: 'close' | 'open'; id: string }
export const ANSWER_MAX = 8000
export const TABS: Record<TicketStatus, string> = { open: 'ממתינות', answered: 'נענו', closed: 'סגורות', spam: 'חשד לספאם' }
export const answerError = (text: string) => (!text.trim() ? 'כתבו כאן את התשובה' : text.trim().length > ANSWER_MAX ? `התשובה ארוכה מדי. אפשר עד ${ANSWER_MAX.toLocaleString('he-IL')} תווים` : undefined)
/** What a change does to the list on the screen. The server decides; this only shows it at once. */
export const changed = (list: Ticket[], c: TicketChange, now: string): Ticket[] => list.map((t) => (t.id !== c.id ? t : c.do === 'answer' ? { ...t, status: 'answered', updated: now } : { ...t, status: c.do === 'close' ? 'closed' : 'open' }))
