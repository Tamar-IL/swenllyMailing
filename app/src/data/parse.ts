/** Reads a contact list from CSV, TSV, text or XLSX into rows of strings. Runs entirely in the browser. */
import { isHeader } from './importer'

export const LIMITS = { bytes: 10_000_000, rows: 50_000, cols: 60 }
export class FileProblem extends Error {}
export type Sheet = { rows: string[][]; name: string; /** Title lines above the table that were skipped. */ top?: number }

/** UTF-8 first; Hebrew files saved by older Excel versions are windows-1255. */
export function decode(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { return new TextDecoder('windows-1255').decode(buf) }
}
export function delimiter(text: string) {
  // The one that cuts most of the first lines into the same number of columns.
  const lines = text.split(/\r?\n/, 40).filter((l) => l.trim()).slice(0, 20).map((l) => l.replace(/"[^"]*"/g, ''))
  return [',', '\t', ';', '|'].map((d) => {
    const n = new Map<number, number>()
    for (const l of lines) { const c = l.split(d).length; if (c > 1) n.set(c, (n.get(c) ?? 0) + 1) }
    const [cols, hits] = [...n].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [1, 0]
    return { d, cols, hits }
  }).sort((a, b) => b.hits - a.hits || b.cols - a.cols)[0].d
}
/** RFC 4180: quoted fields may hold delimiters, line breaks and doubled quotes.
    A quote that never closes properly is ordinary text, so one stray mark cannot swallow the people after it. */
export function parseText(raw: string, d = delimiter(raw)): string[][] {
  const text = raw.replace(/^\ufeff/, ''), rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false, open = 0, breaks = 0
  const endCell = () => { row.push(cell.trim()); cell = '' }, endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = [] }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"' && /^[ ]*$/.test(text.slice(i + 1, i + 40).split(/[\r\n]/)[0].split(d)[0])) quoted = false
      else if (c === '"' || i === text.length - 1 || (c === '\n' && ++breaks > 20)) { quoted = false; cell = '"'; i = open }
      else cell += c
    }
    else if (c === '"' && !cell.trim()) { quoted = true; open = i; breaks = 0; cell = '' }
    else if (c === d) endCell()
    else if (c === '\n') endRow()
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) endRow()
  return rows
}
/** A pasted list: spreadsheet cells, `Name <address>` lines, or addresses separated by commas, semicolons or spaces. */
export function parsePaste(text: string): string[][] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.some((l) => l.includes('\t'))) return parseText(text, '\t')
  const cut = (l: string, d: string) => l.split(new RegExp(`[${d}](?=(?:[^"]*"[^"]*")*[^"]*$)`))
  // Copied CSV: the same three or more columns in every line, one address in each.
  if (lines.length > 1) { const rows = parseText(text); if (rows[0].length > 2 && rows.every((r) => r.length === rows[0].length && r.filter((c) => c.includes('@')).length <= 1)) return rows }
  return lines.flatMap((l) => {
    const bySemi = cut(l, ';'), parts = (bySemi.length > 1 && bySemi.every((p) => p.split('@').length <= 2) ? bySemi : cut(l, ',;')).map((s) => s.trim()).filter(Boolean)
    const pair = (s: string) => { const m = s.match(/^"?(.*?)"?\s*<([^<>]+)>$/); return m ? [m[1], m[2]] : null }
    if (parts.every((p) => pair(p))) return parts.map((p) => pair(p)!)
    if (parts.length === 2 && parts.filter((p) => p.includes('@')).length === 1) return [parts[0].includes('@') ? [parts[1], parts[0]] : parts]
    if (parts.length === 1) { const words = l.split(/\s+/); if (words.length > 1 && words.every((w) => w.includes('@'))) return words.map((w) => ['', w]); const i = words.findIndex((w) => w.includes('@')); return i > 0 && words.length > 1 ? [[words.filter((_, k) => k !== i).join(' '), words[i]]] : [['', l]] }
    return parts.map((p) => ['', p])
  })
}

/* XLSX: a zip of XML parts. Only the first sheet's text is read; formulas and macros are ignored. */
async function inflate(data: Uint8Array, cap: number) {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts: BlobPart[] = []
  for (let size = 0; ;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > cap) { void reader.cancel(); throw new FileProblem('הקובץ גדול מדי לאחר פתיחה') } parts.push(value as BlobPart) }
  return new Blob(parts).text()
}
async function unzip(buf: ArrayBuffer, want: (name: string) => boolean) {
  const v = new DataView(buf), out: Record<string, string> = {}
  let end = buf.byteLength - 22
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw new FileProblem('קובץ ה־Excel פגום או מוגן בסיסמה')
  let p = v.getUint32(end + 16, true)
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new FileProblem('קובץ ה־Excel פגום')
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), n = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true)
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, n))
    if (want(name)) {
      const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), data = new Uint8Array(buf, start, size)
      out[name] = method === 0 ? new TextDecoder().decode(data) : await inflate(data, 60_000_000)
    }
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
  }
  return out
}
const entity = (s: string) => s.replace(/&(#x?[\da-f]+|lt|gt|quot|apos|amp);/gi, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e.toLowerCase()] ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))))
const texts = (xml: string) => entity([...xml.replace(/<(\w+:)?rPh\b[\s\S]*?<\/(\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join(''))
const column = (ref: string) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
export async function parseXlsx(buf: ArrayBuffer): Promise<string[][]> {
  const parts = await unzip(buf, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
  const first = Object.keys(parts).filter((n) => n.includes('worksheets')).sort((a, b) => parseInt(a.match(/\d+/)![0]) - parseInt(b.match(/\d+/)![0]))[0]
  if (!first) throw new FileProblem('לא נמצא גיליון בקובץ')
  const shared = [...(parts['xl/sharedStrings.xml'] ?? '').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]))
  const rows: string[][] = []
  for (const r of parts[first].matchAll(/<(?:\w+:)?row\b[^>]*?(?<!\/)>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const row: string[] = []
    for (const c of r[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = c[1].match(/\br="([A-Z]+)\d+"/)?.[1], type = c[1].match(/\bt="(\w+)"/)?.[1], at = ref ? column(ref) : row.length
      if (at >= LIMITS.cols) continue
      const value = c[2]?.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? ''
      row[at] = (type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? texts(c[2] ?? '') : entity(value)).trim()
    }
    const full = Array.from(row, (x) => x ?? '')
    if (full.some(Boolean)) rows.push(full)
    if (rows.length > LIMITS.rows + 1) break
  }
  return rows
}

export async function readFile(file: File): Promise<Sheet> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (!file.size) throw new FileProblem('הקובץ ריק')
  if (file.size > LIMITS.bytes) throw new FileProblem('הקובץ גדול מ־10MB. אפשר לחלק אותו לכמה קבצים')
  if (ext === 'xls') throw new FileProblem('קובץ ‎.xls ישן אינו נתמך. יש לשמור אותו ב־Excel בתור ‎.xlsx או ‎.csv')
  if (!['csv', 'tsv', 'txt', 'xlsx'].includes(ext)) throw new FileProblem('סוג הקובץ אינו נתמך. אפשר לבחור CSV, ‏TSV, ‏TXT או XLSX')
  const buf = await file.arrayBuffer(), head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength)), zip = head[0] === 0x50 && head[1] === 0x4b
  if (ext === 'xlsx' && !zip) throw new FileProblem('קובץ ה־Excel פגום או מוגן בסיסמה')
  let rows: string[][]
  if (zip) rows = await parseXlsx(buf).catch((e) => { throw e instanceof FileProblem ? e : new FileProblem('קובץ ה־Excel פגום או מוגן בסיסמה') })
  else {
    const text = decode(buf)
    if (text.includes('\u0000')) throw new FileProblem('הקובץ אינו קובץ טקסט')
    rows = parseText(text)
  }
  return check({ rows, name: file.name })
}
export function check(s: Sheet): Sheet {
  if (!s.rows.length) throw new FileProblem('לא נמצאו שורות')
  if (s.rows.length > LIMITS.rows + 1) throw new FileProblem('יש בקובץ יותר מ־50,000 שורות. אפשר לחלק אותו לכמה קבצים')
  if (!s.rows.some((r) => r.some((c) => c.includes('@')))) throw new FileProblem('לא נמצאו כתובות מייל')
  // A title such as "רשימת לקוחות" above the table.
  // Skipped only when a row of column titles follows, so a person without an address is never mistaken for a title.
  const titles = s.rows.slice(0, 6).findIndex(isHeader), top = titles > 0 && s.rows.slice(0, titles).every((r) => r.filter(Boolean).length <= 2 && !r.some((c) => c.includes('@'))) && s.rows[titles].filter(Boolean).length > 1 ? titles : 0
  s = { ...s, rows: s.rows.slice(top), top }
  const cols = Math.min(LIMITS.cols, s.rows.reduce((m, r) => Math.max(m, r.length), 0))
  return { ...s, rows: s.rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? '')) }
}
