/** Turns the owner's blocks into a mail. Everything is written for old mail programs: tables, inline styles, no scripts and no remote parts except the owner's own pictures. */
import sanitize from 'sanitize-html'
import { linkOk, subjectIn, withExit } from '../../app/src/data/campaign.ts'
import { askLink, attachedText } from '../../app/src/data/files.ts'
import { fill } from '../../app/src/data/join.ts'
import { attachedIn, type Files } from './files.ts'
import type { Block } from '../../app/src/workspace/block.ts'
import { words } from './words.ts'
import { orTo, type Mail } from './mail.ts'

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const PINE = '#003e35', LIME = '#dcfa47', MEDIA = /^\/media\/[\w-]{10,60}$/
const COLOR = [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]{5,40}\)$/i, /^[a-z]{3,20}$/i], SIZE = [/^(\d{1,3}(\.\d{1,3})?(px|pt|%)?|\d{1,2}(\.\d{1,3})?(em|rem))$/], ONE = '(?:\\d{1,3}(?:\\.\\d{1,3})?(?:px|pt|%)?|\\d{1,2}(?:\\.\\d{1,3})?(?:em|rem)|auto)', SIZES = [new RegExp(`^${ONE}(?: ${ONE}){0,3}$`)]
const ALIGN = [/^(left|right|center|justify|start|end)$/], BORDER = [/^[\w\s#.(),%-]{1,60}$/]
const inline = ['strong', 'b', 'i', 'em', 'u', 's', 'br', 'ul', 'ol', 'li', 'div', 'p', 'span', 'a', 'h1', 'h2', 'h3', 'h4']
const links = { allowedSchemes: ['http', 'https', 'mailto'], allowProtocolRelative: false }
/** Text formatted in the editor: the same short list of tags the editor itself keeps. */
const rich = (html: string) => sanitize(html, { ...links, allowedTags: inline, allowedAttributes: { a: ['href'], '*': ['style'] }, allowedStyles: { '*': { 'text-align': ALIGN } } })
/** The owner's own HTML. Known tags and styles stay; anything that runs, loads or covers the page goes. */
const custom = (html: string, base: string) => sanitize(html, { ...links, allowedTags: [...inline, 'h5', 'h6', 'hr', 'blockquote', 'pre', 'code', 'small', 'sub', 'sup', 'font', 'center', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'img'],
  allowedAttributes: { a: ['href'], img: ['src', 'alt', 'width', 'height'], '*': ['style', 'align', 'dir', 'lang'], table: ['width', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'role'], td: ['width', 'height', 'colspan', 'rowspan', 'valign', 'bgcolor'], th: ['width', 'height', 'colspan', 'rowspan', 'valign', 'bgcolor'], tr: ['bgcolor', 'valign'], font: ['color', 'size', 'face'] },
  allowedStyles: { '*': { color: COLOR, 'background-color': COLOR, background: COLOR, 'text-align': ALIGN, 'font-size': SIZE, 'font-weight': [/^(\d{3}|bold|normal)$/], 'font-style': [/^(italic|normal)$/], 'font-family': [/^[\w\s"',-]{1,100}$/], 'line-height': SIZE, 'letter-spacing': SIZE, 'text-decoration': [/^(underline|none|line-through)$/], direction: [/^(rtl|ltr)$/],
    ...Object.fromEntries(['padding', 'margin'].flatMap((p) => [p, ...['top', 'right', 'bottom', 'left'].map((x) => `${p}-${x}`)]).map((p) => [p, SIZES])),
    width: SIZE, 'max-width': SIZE, height: SIZE, 'border-radius': SIZES, 'border-collapse': [/^(collapse|separate)$/], 'vertical-align': [/^(top|middle|bottom|baseline)$/], display: [/^(block|inline-block|inline|table|table-cell)$/], ...Object.fromEntries(['border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color'].map((p) => [p, BORDER])) } },
  transformTags: { img: (tagName, a) => ({ tagName, attribs: { ...a, src: MEDIA.test(a.src ?? '') ? base + a.src : '' } }) }, exclusiveFilter: (f) => f.tag === 'img' && !f.attribs.src })

type Look = { pad?: string; size?: number; bold?: boolean; align?: string; more?: string }
const style = (b: Block, o: Look = {}) => [`padding:${b.pad == null ? o.pad ?? '14px' : b.pad + 'px'} 6%`, `text-align:${b.align ?? o.align ?? 'right'}`, `font-size:${b.size ?? o.size ?? 16}px`, `font-weight:${b.bold ?? o.bold ? 700 : 400}`, `color:${b.fg ?? PINE}`, b.bg && `background-color:${b.bg}`, b.radius != null && `border-radius:${b.radius}px`, o.more].filter(Boolean).join(';')
const row = (css: string, inner: string, extra = '') => `<tr><td${extra} style="${css}">${inner}</td></tr>`

/** One block, as HTML and as plain text. `{שם}` is still inside; it is filled per person. */
function draw(b: Block, base: string, files?: Files): { html: string; text: string } {
  const t = (b.text ?? '').replace(/\n{5,}/g, '\n\n\n\n'), formatted = b.rich && b.plain === b.text ? rich(b.rich) : '', body = formatted || esc(t).replace(/\n/g, '<br>'), text = formatted ? words(formatted).trim() : t.trim()
  switch (b.type) {
    case 'subject': return { html: '', text: '' }
    case 'cover': {
      const picture = MEDIA.test(b.src ?? '') ? `;background-image:url(${base}${b.src});background-size:cover;background-position:center` : b.photo ? ';background-image:linear-gradient(135deg,#07594c,#003e35 55%,#002f2b)' : ''
      const caption = b.caption?.trim() ? `<div style="font-size:11px;letter-spacing:2px;color:${b.fg ?? LIME}">${esc(b.caption.trim())}</div>` : ''
      return { html: row(`padding:${b.pad ?? 34}px 7%;background-color:${b.bg ?? PINE}${picture};text-align:${b.align ?? 'right'};color:${b.fg ?? '#ffffff'};border-radius:${b.radius ?? 0}px`, `${caption}<h1 style="margin:${caption ? 24 : 0}px 0 0;font-size:${b.size ?? 30}px;line-height:1.2;font-weight:${b.bold === false ? 400 : 700};color:${b.fg ?? '#ffffff'}">${esc(t).replace(/\n/g, '<br>')}</h1>`, ` bgcolor="${b.bg ?? PINE}"`), text: [b.caption?.trim(), t].filter(Boolean).join('\n') }
    }
    case 'heading': return { html: row(style(b, { size: 25, bold: true, more: 'line-height:1.3' }), body), text }
    case 'text': return { html: row(style(b, { pad: '22px', more: 'line-height:1.8' }), body), text }
    case 'cta': return { html: row(style(b, { pad: '16px', bold: true, more: 'line-height:1.8' }), body), text }
    case 'footer': return { html: row(style(b, { size: 13, more: 'line-height:1.7;border-top:1px solid #dce6df' }), body), text }
    case 'rule': return { html: row(`padding:${b.pad ?? 14}px 6%`, `<div style="border-top:1px solid ${b.fg ?? '#b9cbc2'};font-size:1px;line-height:1px">&nbsp;</div>`), text: '---' }
    case 'gap': return { html: row(`height:${b.height ?? 24}px;font-size:1px;line-height:1px`, '&nbsp;', ` height="${b.height ?? 24}"`), text: '' }
    case 'button': {
      const face = `display:inline-block;padding:11px 24px;background-color:${b.bg ?? PINE};color:${b.fg ?? '#ffffff'};border-radius:${b.radius ?? 9}px;font-size:${b.size ?? 16}px;font-weight:${b.bold === false ? 400 : 700};text-decoration:none`
      return linkOk(b.url) ? { html: row(`padding:${b.pad ?? 14}px 6%;text-align:${b.align ?? 'center'}`, `<a href="${esc(b.url!)}" style="${face}">${esc(t)}</a>`), text: `${t}: ${b.url}` } : { html: '', text: '' }
    }
    case 'file': {
      const f = files?.get(b.file ?? '')
      if (!f) return { html: '', text: '' }
      // Some mail programs and filters drop attachments, so there is always a way to ask for the file again.
      if (!b.ask) return { html: row(`padding:${b.pad ?? 14}px 6%;text-align:${b.align ?? 'right'}`, `<div style="padding:13px 16px;border:1px solid #dce6df;border-radius:${b.radius ?? 9}px;font-size:${b.size ?? 16}px;line-height:1.5;color:${b.fg ?? PINE}"><b>${esc(attachedText(f.title))}</b><div style="margin-top:4px;font-size:13px;line-height:1.6;color:#536b64">הקובץ לא הגיע? שלחו מייל אל<br><a href="${esc(askLink(f.address, f.title))}" style="color:#536b64"><span dir="ltr">${f.address}</span></a></div></div>`), text: `${attachedText(f.title)}\nהקובץ לא הגיע? שלחו מייל אל ${f.address}` }
      const face = `display:inline-block;padding:11px 24px;background-color:${b.bg ?? PINE};color:${b.fg ?? '#ffffff'};border-radius:${b.radius ?? 9}px;font-size:${b.size ?? 16}px;font-weight:${b.bold === false ? 400 : 700};text-decoration:none`
      // Not every device opens a mail from a button, so the address is also there to read and copy.
      return { html: row(`padding:${b.pad ?? 14}px 6%;text-align:${b.align ?? 'center'}`, `<a href="${esc(askLink(f.address, f.title))}" style="${face}">${esc(t)}</a><div style="margin-top:8px;font-size:13px;line-height:1.6;color:#536b64">הכפתור לא נפתח? שלחו מייל אל<br><span dir="ltr">${f.address}</span></div>`), text: `${t}: שלחו מייל אל ${f.address}` }
    }
    case 'picture': {
      if (!MEDIA.test(b.src ?? '')) return { html: '', text: '' }
      const w = b.width ?? 100
      return { html: row(`padding:${b.pad ?? 14}px 6%;text-align:${b.align ?? 'center'}`, `<img src="${base}${b.src}" alt="${esc(t)}" width="${Math.round(w * 5.28)}" style="width:${w}%;max-width:100%;height:auto;border:0;border-radius:${b.radius ?? 0}px">`), text: t ? `[${t}]` : '' }
    }
    case 'html': { const safe = custom(t, base).replace(/(?:<br \/>\s{0,20}){5,}/g, '<br /><br /><br /><br />'); return { html: safe.trim() ? row('padding:0', safe) : '', text: words(safe).trim() } }
    default: return { html: '', text: '' }
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
/** Prepares a mail once and returns the version for each person. The way out is added here too, whatever was stored. */
export function letterOf(m: { studio: string; address: string; content: Block[]; base: string; files?: Files; /** Where the mail program's own "unsubscribe" writes: our own domain, which keeps working when a studio loses its own. */ exit?: string }) {
  const list = withExit(m.content, m.studio), parts = list.map((b) => draw(b, m.base.replace(/\/$/, ''), m.files)), also = orTo(m.exit, m.address).trim(), subject = subjectIn(list), along = attachedIn(list, m.files).map(({ id, name }) => ({ id, name }))
  if (also) parts.push({ html: row('padding:0 6% 14px;text-align:right;font-size:13px;color:#536b64', esc(also)), text: also })
  const html = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(oneLine(subject))}</title></head><body style="margin:0;padding:0;background-color:#f4f7f5"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="rtl" style="background-color:#f4f7f5"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="rtl" style="max-width:600px;background-color:#ffffff;font-family:Arial,sans-serif;color:${PINE};word-break:break-word">${parts.map((p) => p.html).join('')}</table></td></tr></table></body></html>`
  const text = parts.map((p) => p.text).filter(Boolean).join('\n\n'), from = { name: oneLine(m.studio), email: m.address }
  return (p: { to: string; name: string }): Mail => ({
    from, to: p.to, replyTo: from, subject: oneLine(fill(subject, p.name)).slice(0, 250), text: fill(text, p.name), html: fill(html, esc(p.name)), ...(along.length ? { files: along } : {}),
    headers: { 'List-Unsubscribe': `<mailto:${m.exit ?? m.address}?subject=${encodeURIComponent('הסרה')}>`, Precedence: 'bulk' },
  })
}
