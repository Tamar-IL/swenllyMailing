/** Files people get by mail: attached to the mail itself, or by a button that opens a ready mail and brings the file back as the answer. Pure, and shared with the server. */

import type { Made } from './types'

/** `code` is a random part of the address. It alone says which file is meant; the subject is there for people. */
export type SharedFile = { id: string; title: string; name: string; size: number; code: string; updated: string; /** How many people received it, counted by the server. */ got?: number } & Made
/** One request. `asked`: not on the list, so the person was asked to answer once. */
export type FileRequest = { id: string; file: string; email: string; name: string; at: string; outcome: 'sent' | 'asked' | 'refused' | 'failed'; reason?: string }

/** Under 4 MB: some mailboxes refuse heavy mail, and Brevo takes no more. */
export const FILE_MAX = 4_000_000
/** All files attached to one mail. Many mailboxes refuse a mail of more than 10 MB, and packing adds a third. */
export const MAIL_MAX = 7_000_000
/** Kinds of file that mail services carry. Programs and web pages are left out on purpose. */
export const FILE_KINDS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt', 'rtf', 'odt', 'ods', 'jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'zip', 'mp3', 'm4a', 'wav', 'ics']
export const kindOf = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase() ?? ''
export const cleanName = (raw: string) => raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, ' ').replace(/\s+/g, ' ').trim().slice(-120).trim()
export const cleanTitle = (raw: string) => raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}{}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
export const titleOf = (name: string) => cleanTitle(name.replace(/\.[^.]*$/, '').replace(/_/g, ' ')) || 'קובץ'
export const fileError = (name: string, size: number) => (!FILE_KINDS.includes(kindOf(name)) ? 'אי אפשר לשלוח קובץ מהסוג הזה במייל. מתאימים PDF, Word, Excel, תמונות, הקלטות ו־ZIP' : !size ? 'הקובץ ריק' : size >= FILE_MAX ? 'הקובץ גדול מדי. אפשר לשלוח במייל קובץ עד 4MB' : undefined)
export const sizeText = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))}KB` : `${(n / 1e6).toFixed(1)}MB`)

/** A handle never holds "+", so a file address cannot collide with a join address. */
export const fileAddress = (s: { handle: string; domain: string }, code: string) => `${s.handle}+${code}@${s.domain}`
export const askSubject = (title: string) => `שלחו לי את ״${title}״`
export const attachedText = (title: string) => `הקובץ ״${title}״ מצורף למייל הזה`
export const askText = 'אפשר לשלוח את המייל הזה כמו שהוא. הקובץ יחזור בתשובה.'
/** What the button opens: a mail that is already written. */
export const askLink = (address: string, title: string) => `mailto:${address}?subject=${encodeURIComponent(askSubject(title))}&body=${encodeURIComponent(askText)}`
