/** The rules of a mail's content. Pure, and shared with the server, which applies them again before anything is sent. */
import type { Block } from '../workspace/block'

/** A scheduled mail that could not start within this time returns to draft, and the owner decides. */
export const GRACE = 36e5
/** The standard line at the end of a footer. What the studio wrote before it stays. */
const LINE = /(?:^|\s{0,4}[·|–-]\s{0,4})להסרה(?: מהרשימה)? השיבו ?["״']?הסרה["״']?\.?\s{0,4}$/
export const exitBlock = (studio: string): Block => ({ type: 'footer', text: `${studio}　·　להסרה השיבו ״הסרה״` })
/** Every mail ends with the way out (AC-B3). Its words, place and look are ours, so nothing the content says can remove, bury or restyle it. */
export function withExit(list: Block[], studio: string): Block[] {
  return [...list.flatMap((b) => {
    if (b.type !== 'footer' || !LINE.test(b.text)) return [b]
    const { rich: _, plain: _1, ...rest } = b, text = b.text.replace(LINE, '')
    return !text.trim() || text.trim() === studio ? [] : [{ ...rest, text }]
  }), exitBlock(studio)]
}

export const subjectIn = (list: Block[]) => list.find((b) => b.type === 'subject')?.text.trim() ?? ''
export const linkOk = (url?: string) => /^https?:\/\/[^\s"'<>]+$/i.test(url ?? '')
/** What Laiby leaves for the owner to fill in, such as [תאריך]. Real words belong in round brackets. */
export const holeIn = (list: Block[]) => list.filter((b) => b.type !== 'html').map((b) => [b.text, b.caption].join(' ').match(/\[[^\[\]\n]*\p{L}[^\[\]\n]*\]/u)?.[0]).find(Boolean)
export function contentError(list: Block[]): string | undefined {
  if (!subjectIn(list)) return 'חסרה שורת נושא'
  if (!list.some((b) => (b.type === 'picture' ? !!b.src : !['subject', 'footer', 'gap', 'rule'].includes(b.type) && !!b.text.trim()))) return 'הדיוור ריק'
  if (list.some((b) => b.type === 'button' && !linkOk(b.url))) return 'חסר קישור תקין בכפתור'
  if (list.some((b) => b.type === 'file' && !b.file)) return 'לא נבחר קובץ'
  const hole = holeIn(list); if (hole) return `נשאר להשלים ${hole.slice(0, 40)}`
}

/** Filter-safety check (AC-B4): links and images are what filtered connections most often block. */
export type Warning = { block: number; kind: 'link' | 'image' | 'html'; text: string }
export function filterCheck(blocks: Block[]): Warning[] {
  const out: Warning[] = [], URL = /https?:\/\/|www\./i
  blocks.forEach((b, block) => {
    if (b.type === 'html') { if (/<img|<a\s|https?:/i.test(b.text)) out.push({ block, kind: 'html', text: 'קוד HTML עם קישור או תמונה חיצונית' }) }
    else if (URL.test([b.text, b.url, b.rich].join(' '))) out.push({ block, kind: 'link', text: b.type === 'button' ? 'כפתור שמוביל לאתר חיצוני' : 'קישור לאתר חיצוני בתוך הטקסט' })
    if ((b.src?.length ?? 0) > 400_000) out.push({ block, kind: 'image', text: 'תמונה כבדה, מעל ‎300KB' })
    else if (b.src?.startsWith('/media/')) out.push({ block, kind: 'image', text: 'תמונה שנטענת מהרשת. חיבור מסונן עלול להסתיר אותה' })
  })
  return out
}
