import { useLayoutEffect, useRef } from 'react'
import { Button, Icon } from '../ui/core'
import { refreshSoon } from '../ui/behaviors'
import { copyString, toast } from '../ui/overlay'
import { linkPreview, settings } from './dialogs'
import { Attached, FileHint, showAsk } from './files'
import { esc, isRich, previewDocument, type Block, type DocKind } from './model'
import { blocks, endTyping, pick, record, richValue, save, saveRich, typeIn, writeMarkup, ws, emit } from './store'

/** Uncontrolled editable text: the DOM is only rewritten when the value changed elsewhere (undo, dialogs, versions). */
function Editable({ value, html, prop, n, cls = '', rich, live, streaming }: { value: string; html?: string | null; prop: 'text' | 'caption'; n: number; cls?: string; rich?: boolean; live: boolean; streaming?: boolean }) {
  const ref = useRef<HTMLElement>(null), last = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    if (last.current === value && last.current != null) return
    if (rich) el.innerHTML = html ?? esc(value).split('\n').join('<br>'); else el.textContent = value
    last.current = value
  })
  const common = { className: `fieldText ${cls}${rich ? ' rich' : ''}${streaming ? ' streaming' : ''}`.replace('  ', ' ').trim(), 'data-prop': prop, suppressContentEditableWarning: true }
  const onInput = () => {
    const el = ref.current!
    if (rich) { last.current = el.innerText; saveRich(el, n) } else { last.current = el.innerText.replace(/\n$/, ''); typeIn(n, prop, el.innerText) }
  }
  const events = live ? { contentEditable: (rich ? 'true' : 'plaintext-only') as never, onInput, onFocus: () => pick(n, prop), onBlur: endTyping, ...(rich ? { onPaste: (e: React.ClipboardEvent) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')) } } : { spellCheck: false }) } : {}
  return rich ? <div ref={ref as never} {...common} {...events} /> : <span ref={ref} {...common} {...events} />
}

function HtmlFrame({ code }: { code: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const f = ref.current!
    let ob: ResizeObserver | null = null
    const ready = () => {
      const body = f.contentDocument?.body
      if (!body) return
      const size = () => { if (!f.isConnected) return; const h = String(Math.min(12000, Math.max(38, Math.ceil(body.getBoundingClientRect().height)))); if (f.height !== h) { f.height = h; refreshSoon() } }
      ob = new ResizeObserver(size); ob.observe(body); size()
    }
    f.addEventListener('load', ready)
    return () => { f.removeEventListener('load', ready); ob?.disconnect() }
  }, [])
  return <iframe ref={ref} tabIndex={-1} title="תצוגת HTML" sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={previewDocument(code)} />
}
function CodePanel({ b, n }: { b: Block; n: number }) {
  const file = useRef<HTMLInputElement>(null)
  const load = async (f?: File) => {
    if (!f) return
    if (f.size > 2_000_000) return toast('בחרי קובץ HTML עד 2MB')
    try { const s = await f.text(); endTyping(); writeMarkup(n, s); endTyping() } catch { toast('הקובץ לא נקרא') }
    if (file.current) file.current.value = ''
  }
  return (
    <div className="codePanel">
      <div className="codeHead"><b><Icon name="code" /> HTML</b><Button tip="ייבוא קובץ HTML" onClick={() => file.current!.click()}>ייבוא</Button><input ref={file} type="file" hidden accept=".html,.htm,text/html" onChange={(e) => load(e.target.files?.[0])} /><Button tip="העתקת הקוד" onClick={() => copyString(b.text)}>העתקה</Button></div>
      <textarea className="htmlInput" aria-label="קוד HTML" dir="ltr" wrap="soft" spellCheck={false} value={b.text} onChange={(e) => writeMarkup(n, e.target.value)} onBlur={endTyping} />
      <small>לחצי שוב על סמל הקוד כדי לראות את התוצאה</small>
    </div>
  )
}

/** Image with symmetric width handles. The width is committed once, on release. */
function Photo({ b, live }: { b: Block; live: boolean }) {
  const ref = useRef<HTMLSpanElement>(null), w = b.width || 100
  const adjust = (v: number) => {
    v = Math.max(10, Math.min(100, Math.round(v)))
    const f = ref.current!
    f.style.width = v + '%'; f.querySelector('output')!.textContent = v + '%'
    f.querySelectorAll('.photoGrip').forEach((el) => el.setAttribute('aria-valuenow', String(v)))
    refreshSoon(); return v
  }
  const finish = (v: number) => { const cur = blocks()[ws.ix]; if (cur?.type !== 'picture' || v === (cur.width || 100)) return; record(); blocks()[ws.ix].width = v; save(); emit() }
  const down = (e: React.PointerEvent<HTMLSpanElement>, side: number) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    const f = ref.current!, h = e.currentTarget, from = parseFloat(f.style.width), x = e.clientX
    let now = from, ratio = side * from / f.getBoundingClientRect().width
    if (getComputedStyle(f.parentElement!).textAlign === 'center') ratio *= 2
    h.setPointerCapture(e.pointerId); f.classList.add('sizing')
    h.onpointermove = (m) => { now = adjust(from + (m.clientX - x) * ratio) }
    h.onpointercancel = () => { now = adjust(from) }
    h.onlostpointercapture = () => { h.onpointermove = h.onpointercancel = h.onlostpointercapture = null; f.classList.remove('sizing'); finish(now) }
  }
  const key = (e: React.KeyboardEvent) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
    e.preventDefault(); e.stopPropagation()
    const v = parseFloat(ref.current!.style.width)
    finish(adjust(e.key === 'Home' ? 10 : e.key === 'End' ? 100 : v + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1)))
  }
  return (
    <span className="photoFrame" ref={ref} style={{ width: w + '%' }}><img draggable={false} src={b.src} alt={b.text} />
      {live && <>{[-1, 1].map((s) => <span key={s} className="photoGrip" data-side={s} role="slider" tabIndex={0} aria-label="רוחב התמונה באחוזים" aria-valuemin={10} aria-valuemax={100} aria-valuenow={w} onPointerDown={(e) => down(e, s)} onKeyDown={key} />)}<output dir="ltr">{w}%</output></>}
    </span>
  )
}

function testAction(b: Block, el: HTMLElement) {
  if (b.type === 'submit') {
    for (const input of el.closest('article')!.querySelectorAll<HTMLInputElement>('.formInput')) if (!input.reportValidity()) return
    toast('בדיקת הטופס הצליחה · לא נשלחו נתונים')
  } else if (b.type === 'file') showAsk(b.file)
  else if (b.url) linkPreview(b.url)
  else toast('להוספת קישור, לחצי על העיפרון ובחרי בכפתור')
}

type Props = { b: Block; n: number; kind: DocKind; live?: boolean; picked?: boolean; cls?: string; body?: string; streaming?: boolean; hidden?: boolean }
/** One block. `live` turns on in-place editing; previews and history render the same component read-only. */
export function BlockView({ b, n, kind, live = false, picked, cls = '', body, streaming, hidden }: Props) {
  const t = b.type
  const text = (prop: 'text' | 'caption' = 'text', extra = '') => <Editable key={prop + live} value={b[prop] ?? ''} prop={prop} n={n} cls={extra} live={live} />
  let inner: React.ReactNode
  if (t === 'html') inner = live && picked && ws.codeBlock === b ? <CodePanel b={b} n={n} /> : <HtmlFrame code={b.text || ''} />
  else if (isRich(b)) inner = <Editable key={String(live)} rich value={body ?? b.text} html={body == null ? richValue(b) : null} prop="text" n={n} live={live} streaming={streaming} />
  else if (t === 'cover') inner = <div className={'poster ' + (b.photo ? '' : 'plain')} style={b.src ? { backgroundImage: `url(${b.src})` } : undefined}><small>{text('caption', 'caption')}</small><h2>{text()}</h2></div>
  else if (t === 'subject') inner = <><small>נושא　</small>{text()}</>
  else if (t === 'picture') inner = b.src ? <Photo b={b} live={live} /> : live ? <Button cls="line" onClick={settings}>בחירת תמונה</Button> : null
  else if (t === 'rule') inner = <hr />
  else if (t === 'gap') inner = <div style={{ height: (b.height || 24) + 'px' }} />
  else if (t === 'field') inner = <label>{text()}{b.required ? ' *' : ''}<input className="formInput" type={b.fieldType || 'text'} placeholder={b.placeholder || ''} required={b.required} disabled={live} /></label>
  else if (t === 'file' && !b.ask) inner = <Attached id={b.file} />
  else if (t === 'button' || t === 'submit' || t === 'file') inner = <><span className="actionFace" {...(live ? {} : { tabIndex: 0, role: 'button', onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter') e.currentTarget.click() }, onClick: (e: React.MouseEvent<HTMLElement>) => { e.stopPropagation(); testAction(b, e.currentTarget) } })}>{text()}</span>{t === 'file' && <FileHint id={b.file} />}</>
  else if (t === 'pause') inner = <div className="wait"><Icon name="clock" />{text('caption', 'caption')} {text()}</div>
  else if (t === 'end') inner = <div className="finish">{text()}</div>
  else if (kind === 'flow') inner = <div className={'stage ' + (t === 'trigger' ? 'n0' : '')}><span className="badge"><Icon name={t === 'trigger' ? 'person' : t === 'tag' ? 'tag' : t === 'notify' ? 'bubble' : 'envelope'} /></span><span className="stageText"><small>{text('caption', 'caption')}</small><b>{text()}</b></span><Icon name="chev" /></div>
  else inner = text()
  const vars: Record<string, string> = {}
  if (b.fg) vars['--fg'] = b.fg
  if (b.bg) vars['--bg'] = b.bg
  if (b.size) vars['--sz'] = Number(b.size) + 'px'
  if (b.bold != null) vars['--wt'] = b.bold ? '700' : '400'
  if (b.align) vars['--al'] = b.align
  if (b.pad != null) vars['--pad'] = Number(b.pad) + 'px'
  if (b.radius != null) vars['--rad'] = Number(b.radius) + 'px'
  return <div className={`unit u-${t}${picked ? ' picked' : ''}${cls ? ' ' + cls : ''}`} data-index={n} style={{ ...vars, ...(hidden ? { visibility: 'hidden' } : {}) } as never} onClick={n < 0 ? undefined : (e) => pick(n, (e.target as Element).closest<HTMLElement>('[data-prop]')?.dataset.prop)}>{inner}</div>
}
