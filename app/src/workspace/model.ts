import type { IconName } from '../ui/icons'

import type { Block, BlockType } from './block'
export type { Block, BlockType }
/** undefined = email, talk = conversation without an artifact yet */
export type DocKind = undefined | 'flow' | 'form' | 'talk'
export type Doc = {
  id: number; day: string; title: string; kind?: DocKind; versions: string[][]; msgs: string[]; pin?: boolean; unread?: boolean
  blocks?: Block[]; pending?: Block[]; designHistory?: Record<number, Block[]>; notes?: Record<number, { title: string; at: number }>
  /** With a server: its name there, the save this copy started from, who began it, and when it was last saved. */
  key?: string; rev?: number; by?: string; edited?: { at: string; by?: string }
  /** Only what a list shows has arrived; its versions come when it is opened. */ partial?: true
  /** Written by someone else and never opened here, so it is not in this person's conversations. */ quiet?: true
  /** Only in the browser's own store: the page that still has to save these words. */ tab?: string
  quotes?: Record<number, string>; replay?: boolean; undoStack?: { n: number; at: number; limit: number }
  /** The version Laiby's last answer made, so asking again begins before it. */ answered?: number
}
export type Favorite = { origin: number; title: string; kind?: DocKind; blocks: Block[]; v: string[]; num: number }

export const SAMPLES: string[][] = [
  ['השקת סדנת צילום', 'כתבי הזמנה לסדנת צילום בסמארטפון למנויי הסטודיו.', 'נפתחה ההרשמה לסדנת הצילום שלנו', 'לראות את האור מחדש.', 'היי,\n\nאיך מצלמים מוצר כך שירגיש ממש כאן, גם דרך המסך? בסדנה הקרובה נלמד לעבוד עם אור טבעי, למצוא זווית מחמיאה ולבנות רקע פשוט בבית. כל מה שצריך הוא טלפון ומוצר אחד שאוהבים.', 'רוצים להצטרף? השיבו ״סדנה״ ואשלח את הפרטים.'],
  ['ברוכים הבאים לסטודיו', 'הכיני מייל היכרות קצר למנויים החדשים.', 'איזה כיף שהצטרפתם לסטודיו', 'נעים להכיר.', 'שלום וברוכים הבאים,\n\nבכל יום ראשון תקבלו כאן רעיון קטן לצילום שתוכלו לנסות עוד באותו יום. נתחיל ליד החלון, עם חפץ אהוב ואור רך של בוקר.', 'על מה תרצו לקרוא? כתבו לנו במייל חוזר.'],
  ['ניוזלטר דצמבר', 'כתבי ניוזלטר עם טיפ מעשי לצילום בחורף.', 'טיפ של חורף לצילום בבית', 'יום אפור, אור נהדר.', 'היי,\n\nדווקא כשמעונן, אור החלון רך ונעים. הניחו את המוצר לצד החלון, כבו את התאורה בחדר והציבו דף לבן מצדו השני. הדף יחזיר מעט אור אל הצללים.', 'ניסיתם? נשמח לראות את התמונה שלכם.'],
  ['תזכורת לנרשמים', 'נסחי תזכורת לקראת הסדנה מחר.', 'מחר נפגשים בסטודיו', 'המצלמה מוכנה?', 'היי,\n\nמחר בשעה 10:00 נפגשים לסדנת הצילום בסטודיו. הביאו טלפון טעון ומוצר קטן לצילום. אנחנו נדאג לרקעים ולקפה.', 'לכל שאלה אפשר להשיב ישירות למייל הזה.'],
  ['המדריך לצילום מוצרים', 'הציעי לקוראים לקבל את המדריך במייל.', 'מדריך חדש לצילום מוצרים בבית', 'הסטודיו שלכם בבית.', 'שלום,\n\nריכזנו במדריך קצר שלוש דרכים להעמיד פינת צילום ביתית, כולל דוגמאות למיקום האור והרקע.', 'לקבלת המדריך השיבו ״מדריך״.'],
  ['עדכון שעות הפעילות', 'עדכני את הקהל בשעות הפתיחה החדשות.', 'השעות החדשות של הסטודיו', 'יש יותר זמן ליצור.', 'שלום,\n\nהחל מהשבוע נפתח את הסטודיו גם בימי שלישי אחר הצהריים, בין 16:00 ל־19:00.', 'לתיאום ביקור השיבו עם השעה הנוחה לכם.'],
]
export const SAMPLE_PATTERNS = [/סדנ|הזמנ|השק/, /ברוכ|הצטרפ|חדשים|היכרות/, /ניוז|טיפ|חורף/, /תזכור/, /מדריך/, /שעות/]
export const matchSample = (t: string) => SAMPLE_PATTERNS.findIndex((r) => r.test(t))

export const NAMES: Record<BlockType, string> = { subject: 'שורת נושא', cover: 'כותרת עם רקע', heading: 'כותרת', text: 'טקסט', cta: 'הנעה לפעולה', button: 'כפתור', file: 'קובץ מצורף', picture: 'תמונה', rule: 'קו מפריד', gap: 'מרווח', footer: 'חתימה', field: 'שדה', submit: 'כפתור הרשמה', trigger: 'תחילת התהליך', send: 'שליחת מייל', pause: 'המתנה', tag: 'הוספה לקבוצה', notify: 'התראה למנהל', end: 'סיום', html: 'HTML' }
export const GLYPH: Partial<Record<BlockType, IconName>> = { text: 'type', picture: 'image', button: 'link', file: 'attachment', rule: 'line', send: 'mail', pause: 'clock', trigger: 'person', tag: 'tag', notify: 'bubble', end: 'check' }

export const makeDoc = (s: string[], id: number, day: string): Doc => ({ id, day, pin: id === 0, title: s[0], versions: [s.slice(2)], msgs: [s[1], 'הכנתי טיוטה עם שורת נושא והזמנה לתגובה במייל. אפשר לערוך אותה כאן לפני שממשיכים.'] })
export const kindIcon = (k: DocKind): IconName => (k === 'flow' ? 'branch' : k ? 'template' : 'mail')
export const labelFor = (k: DocKind) => (k === 'form' ? 'טופס הרשמה' : k === 'flow' ? 'תרשים זרימה' : 'טיוטת מייל')
export const isRich = (b: Block) => ['text', 'heading', 'cta', 'footer'].includes(b.type)
export const esc = (s: unknown) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** Whose name new mail carries. The demo studio, until a signed-in studio is loaded. */
export const brand = { name: 'סטודיו אגוז', mark: 'EGOZ　/　STUDIO' }
export function initBlocks(kind: DocKind, v: string[]): Block[] {
  const b = (type: BlockType, slot: number, other: Partial<Block> = {}): Block => ({ type, slot, text: v[slot], ...other })
  const banner = (slot: number) => b('cover', slot, { caption: brand.mark, photo: true })
  if (kind === 'flow') return [b('trigger', 0, { caption: 'תחילת התהליך' }), b('send', 1, { caption: 'מייל קבלת פנים' }), b('pause', 2, { caption: 'המתנה של' }), b('send', 3, { caption: 'מייל המשך' }), { type: 'end', text: 'סיום' }]
  if (kind === 'form') return [banner(0), b('text', 1), b('field', 2, { fieldType: 'email', required: true, placeholder: 'you@example.com' }), b('submit', 3)]
  return [b('subject', 0), banner(1), b('text', 2), b('cta', 3), { type: 'footer', text: `${brand.name}　·　להסרה השיבו ״הסרה״` }]
}

const RICH_TAGS = ['STRONG', 'B', 'I', 'EM', 'U', 'BR', 'UL', 'OL', 'LI', 'DIV', 'P', 'SPAN', 'A', 'H1', 'H2', 'H3', 'H4', 'S']
/** Allow-list sanitiser for inline rich text. Everything outside the list becomes plain text. */
export function cleaned(html: string) {
  const t = document.createElement('template')
  t.innerHTML = html
  for (const el of [...t.content.querySelectorAll<HTMLElement>('*')]) {
    if (!RICH_TAGS.includes(el.tagName)) { el.replaceWith(document.createTextNode(el.textContent ?? '')); continue }
    const href = el.getAttribute('href') ?? '', align = el.style.textAlign
    for (const a of [...el.attributes]) el.removeAttribute(a.name)
    if (el.tagName === 'A' && /^https?:\/\//i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer') }
    if (['left', 'center', 'right'].includes(align)) el.style.textAlign = align
  }
  return t.innerHTML
}
/** True when HTML can round-trip through the rich text editor without losing markup. */
export function isSimpleHtml(html: string) {
  const t = document.createElement('template')
  t.innerHTML = html
  return ![...t.content.querySelectorAll('*')].some((el) => !RICH_TAGS.includes(el.tagName) || [...el.attributes].some((a) => !['href', 'target', 'rel'].includes(a.name) && !(a.name === 'style' && /^text-align:\s*(left|center|right);?$/i.test(a.value))))
}
/** Sandboxed preview document for custom HTML: no scripts, no network, no navigation. */
export function previewDocument(code: string) {
  const tpl = document.createElement('template')
  tpl.innerHTML = code
  tpl.content.querySelectorAll('script,iframe,frame,object,embed,link,base,meta,noscript,portal,template,svg,math').forEach((el) => el.remove())
  tpl.content.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) if (/^on|^(href|action|formaction|srcdoc|autofocus|srcset|target|ping|poster|background)$/i.test(a.name) || (a.name === 'src' && !/^data:image\/(png|gif|jpe?g|webp);base64,|^\/media\/[\w-]+$/i.test(a.value))) el.removeAttribute(a.name)
  })
  return `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: ${location.origin}/media/; base-uri 'none'; form-action 'none'"><style>body{margin:0;display:flow-root;overflow-wrap:anywhere;font:16px/1.5 Arial;color:#003e35}img,table{max-width:100%}</style></head><body>${tpl.innerHTML}</body></html>`
}
export async function readImage(f: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type) || f.size > 4_500_000) throw new Error('type')
  const src = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = no; r.readAsDataURL(f) })
  const img = new Image(); img.src = src; await img.decode()
  return src
}
