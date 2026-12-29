/** What goes along with a message: files, which go up as soon as they are chosen, and a link to a video. It outlives the window it was chosen in. */
import { api, connected } from './api'
import { MAIL_MAX } from './files'
import { ANSWER_FILE_KINDS, ASK_FILES, askFileError, loomLink, TICKET_FILE_KINDS } from './tickets'

export type Attached = { key: number; name: string; size: number; /** Given by the server once it has the file. */ id?: string; error?: string }
export type Box = { files: Attached[]; /** Undefined: no video was asked for. */ video?: string; tell?: () => void }
export type Rule = 'ask' | 'answer'
let count = 0
export function add(box: Box, list: { name: string; size: number }[], rule: Rule, up: (f: any) => Promise<{ id: string }> = (f: File) => (connected ? api.ticketFile(f.name, f) : Promise.resolve({ id: 'demo' }))) {
  for (const f of list) {
    const good = box.files.filter((x) => !x.error), one: Attached = { key: ++count, name: f.name, size: f.size }
    one.error = askFileError(f.name, f.size, rule === 'answer' ? ANSWER_FILE_KINDS : TICKET_FILE_KINDS) ?? (good.length >= ASK_FILES ? `אפשר לצרף עד ${ASK_FILES} קבצים` : rule === 'answer' && good.reduce((n, x) => n + x.size, f.size) > MAIL_MAX ? 'הקבצים גדולים מדי יחד. אפשר לצרף לתשובה עד 7MB' : undefined)
    box.files.push(one)
    if (!one.error) up(f).then((r) => { one.id = r.id }, (e: Error) => { one.error = e.message }).finally(() => box.tell?.())
  }
  box.tell?.()
}
export function drop(box: Box, key: number) { box.files = box.files.filter((f) => f.key !== key); box.tell?.() }
/** Why the message cannot leave yet. */
export const waitsFor = (box: Box) => (box.files.some((f) => f.error) ? 'יש קובץ שלא צורף. אפשר להסיר אותו ולנסות שוב' : box.files.some((f) => !f.id) ? 'הקבצים עוד עולים. רק רגע' : box.video?.trim() && !loomLink(box.video) ? 'הקישור לא נראה כמו סרטון ב־Loom. מעתיקים אותו מהכפתור Share' : undefined)
export const idsOf = (box: Box) => box.files.flatMap((f) => (f.id ? [f.id] : []))
export const withVideo = (text: string, box: Box) => { const v = loomLink(box.video ?? ''); return v ? `${text.trim()}\n\nסרטון: ${v}` : text }
export const empty = (box: Box) => { box.files = []; delete box.video; box.tell?.() }
