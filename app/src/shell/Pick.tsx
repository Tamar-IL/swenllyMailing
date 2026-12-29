/** "Send to Claude": point at a place on any screen and write what should change. The note waits in the list; nothing is sent by itself. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { newId, me } from '../data/db'
import { NOTE_MAX, type Place } from '../data/corrections'
import { fix } from '../data/fixes'
import { scrub } from '../monitor'
import { Button, closeDialog, closePop, Field, openDialog, toast } from '../ui'
import { emit, ws } from '../workspace/store'
import { navigate } from './router'

let on = false
const listeners = new Set<() => void>(), set = (v: boolean) => { on = v; listeners.forEach((l) => l()) }
export const startPick = () => { closePop(); if (ws.overlay) { ws.overlay = false; emit() } set(true) }

/** Places that hold what people wrote or who they are. Their position is kept, their words are not. */
const PRIVATE = '.tr:not(.head), .who, .hist, .logList, .setList, .trail, .mail, .messages, .plain, .meButton, .joinTag, iframe, input, textarea'
const step = (e: Element) => { const cls = [...e.classList].filter((c) => /^[a-zA-Z][\w-]*$/.test(c)).slice(0, 3); return e.tagName.toLowerCase() + cls.map((c) => '.' + c).join('') }
export function describe(el: Element): Place {
  const target = el.closest('button, a, [role=switch], [role=tab], label') ?? el.closest('h1, h2, h3, [role=heading], li, p, svg') ?? el, way: string[] = []
  for (let e: Element | null = target; e && e !== document.body && way.length < 5; e = e.parentElement) way.unshift(step(e))
  const words = target.closest(PRIVATE) ? '' : scrub((target.getAttribute('aria-label') ?? target.textContent ?? '').replace(/\s+/g, ' ').trim()).slice(0, 80)
  return { path: way.join(' > ').slice(0, 400), kind: target.getAttribute('role') ?? target.tagName.toLowerCase(), ...(words ? { label: words } : {}) }
}
const around = (): Place => ({ size: `${innerWidth}×${innerHeight}`, menu: document.querySelector('aside.desk') ? 'desk' : 'conversations', role: me()?.role, ...(document.querySelector<HTMLElement>('meta[name=laiby-monitor]')?.dataset.release ? { version: document.querySelector<HTMLElement>('meta[name=laiby-monitor]')!.dataset.release } : {}) })
const here = () => location.hash.replace(/^#\/?/, '').split('?')[0]

function Note({ place, page }: { place: Place; page: string }) {
  const [text, setText] = useState(''), [error, setError] = useState<string>(), [busy, setBusy] = useState(false), id = useRef(newId('n'))
  const save = async () => { if (!text.trim()) return setError('כתבו כאן מה לתקן'); setBusy(true); const bad = await fix({ do: 'add', id: id.current, page, place, note: text }); if (bad) { setError(bad); setBusy(false); return } closeDialog(); toast('התיקון נשמר', { label: 'לכל התיקונים', run: () => navigate('corrections') }) }
  return (
    <form className="support" onSubmit={(e) => { e.preventDefault(); if (!busy) void save() }}>
      <p className="quiet">{place.path ? place.label ? <>המקום שנבחר: ״{place.label}״</> : 'נשמר המקום שנבחר, בלי התוכן שכתוב בו.' : 'התיקון נוגע לכל המסך.'}</p>
      <Field label="מה לתקן?" error={error}>{(f, d) => <textarea id={f} data-autofocus="" maxLength={NOTE_MAX} value={text} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setText(e.target.value); setError(undefined) }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!busy) void save() } }} />}</Field>
      <div className="row"><Button type="submit" cls="dark" disabled={busy}>{busy ? 'שומרים' : 'שמירה'}</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
const write = (place: Place) => { const page = here(), all = { ...place, ...around() }; set(false); openDialog({ title: 'תיקון חדש', body: <Note place={all} page={page} /> }) }

export function PickHost() { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => on) ? <Picker /> : null }
/** While choosing, a click names the place and does nothing else. */
function Picker() {
  const bar = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null; bar.current!.querySelector('button')!.focus()
    const mine = (e: Event) => bar.current!.contains(e.target as Node), stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation() }
    const show = (el: Element | null) => { const f = frame.current!, b = el?.getBoundingClientRect(); f.hidden = !b; if (b) Object.assign(f.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' }) }
    const over = (e: PointerEvent) => show(mine(e) ? null : (e.target as Element)), click = (e: MouseEvent) => { if (mine(e)) return; stop(e); if (e.detail || e.target !== document.body) write(describe(e.target as Element)) }
    const hush = (e: Event) => { if (!mine(e)) stop(e) }, key = (e: KeyboardEvent) => { if (e.key === 'Escape') { stop(e); set(false); was?.focus() } }, focus = (e: FocusEvent) => show(mine(e) ? null : (e.target as Element)), leave = () => set(false)
    const o = { capture: true }
    document.addEventListener('pointermove', over, o); document.addEventListener('click', click, o); document.addEventListener('focusin', focus, o); document.addEventListener('keydown', key, o); window.addEventListener('hashchange', leave)
    for (const t of ['pointerdown', 'mousedown', 'dblclick', 'contextmenu'] as const) document.addEventListener(t, hush, o)
    return () => { document.removeEventListener('pointermove', over, o); document.removeEventListener('click', click, o); document.removeEventListener('focusin', focus, o); document.removeEventListener('keydown', key, o); window.removeEventListener('hashchange', leave); for (const t of ['pointerdown', 'mousedown', 'dblclick', 'contextmenu'] as const) document.removeEventListener(t, hush, o) }
  }, [])
  return <><div ref={frame} className="pickFrame" hidden aria-hidden="true" /><div ref={bar} className="pickBar" role="toolbar" aria-label="בחירת מקום לתיקון"><span role="status">לחיצה על המקום שצריך לתקן</span><Button onClick={() => write({})}>כל המסך</Button><Button onClick={() => set(false)}>ביטול</Button></div></>
}
