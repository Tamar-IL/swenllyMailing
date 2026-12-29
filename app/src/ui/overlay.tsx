/** Overlay services shared by every screen: one dialog, one floating menu, one toast. */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Button, Icon, IconButton } from './core'
import type { IconName } from './icons'

type DialogSpec = { title?: ReactNode; label?: string; cls?: string; body: ReactNode; bare?: boolean; /** Called when it goes away, for whatever reason. */ gone?: () => void }
type PopSpec = { anchor: Element | Range; body: ReactNode; cls: string; owner?: HTMLElement; focus?: boolean }
type ToastSpec = { text: string; action?: { label: string; run: () => void } }

const state: { dialog: DialogSpec | null; pop: PopSpec | null; toast: ToastSpec | null; n: number } = { dialog: null, pop: null, toast: null, n: 0 }
const listeners = new Set<() => void>()
const emit = () => { state.n++; flushSync(() => listeners.forEach((l) => l())) }
const useOverlay = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state.n)

const dialogListeners = new Set<() => void>()
export const onDialogOpen = (f: () => void) => { dialogListeners.add(f); return () => { dialogListeners.delete(f) } }
let returnFocus: HTMLElement | null = null
export function openDialog(spec: DialogSpec) {
  if (!state.dialog) returnFocus = state.pop?.owner ?? (document.activeElement as HTMLElement | null)
  closePop()
  const last = state.dialog; state.dialog = null; emit(); last?.gone?.()
  state.dialog = spec; emit()
  dialogListeners.forEach((f) => f())
}
export function closeDialog() {
  if (!state.dialog) return
  const last = state.dialog; state.dialog = null; emit(); last.gone?.()
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  returnFocus = null
}
export const dialogOpen = () => !!state.dialog

export function openPop(spec: PopSpec) { closePop(); state.pop = spec; spec.owner?.setAttribute('aria-expanded', 'true'); emit() }
export function closePop() {
  if (!state.pop) return
  state.pop.owner?.setAttribute('aria-expanded', 'false')
  state.pop = null; emit()
}
export const popOpen = () => state.pop

export type MenuItem = { icon?: IconName; label: string; run: () => void; danger?: boolean; checked?: boolean; hint?: string } | null
/** Contextual menu. Opening it from the same trigger again closes it. */
export function openMenu(owner: HTMLElement, items: MenuItem[], cls = 'context') {
  if (state.pop?.owner === owner) return closePop()
  openPop({
    anchor: owner, owner, cls, focus: true,
    body: items.map((it, i) => it
      ? <button key={i} type="button" role="menuitem" className={it.danger ? 'danger' : undefined} onClick={() => { closePop(); if (owner.isConnected) owner.focus({ preventScroll: true }); it.run() }}>
          {it.icon ? <Icon name={it.icon} /> : null}<span className="grow">{it.label}</span>{it.hint && <small>{it.hint}</small>}{it.checked && <Icon name="check" />}
        </button>
      : <hr key={i} />),
  })
}
let timer = 0
export function toast(text: string, action?: ToastSpec['action']) {
  clearTimeout(timer)
  state.toast = { text, action }; emit()
  timer = window.setTimeout(dismissToast, action ? 6000 : 2500)
}
export const toastOpen = () => !!state.toast
export function dismissToast() { clearTimeout(timer); if (state.toast) { state.toast = null; emit() } }

/** Confirmation for actions that cannot be undone. Anything reversible gets a toast with "ביטול" instead. */
export function confirmDialog(o: { title: string; text: ReactNode; action: string; tone?: 'red' | 'dark'; run: () => void }) {
  openDialog({
    title: o.title,
    body: <><p>{o.text}</p><div className="row"><Button cls={o.tone ?? 'red'} onClick={() => { closeDialog(); o.run() }}>{o.action}</Button><Button onClick={closeDialog}>ביטול</Button></div></>,
  })
}

export async function copyString(text: string) {
  try { await navigator.clipboard.writeText(text); toast('הועתק') }
  catch {
    const a = document.createElement('textarea')
    a.value = text; a.style.cssText = 'position:fixed;top:-2000px'
    document.body.append(a); a.select()
    const ok = document.execCommand('copy'); a.remove()
    if (ok) toast('הועתק')
    else openDialog({ title: 'העתקה ידנית', body: <textarea readOnly defaultValue={text} /> })
  }
}

function place(el: HTMLElement, spec: PopSpec) {
  const r = spec.anchor.getBoundingClientRect(), h = el.offsetHeight, w = el.offsetWidth, sel = spec.cls === 'selection'
  let y = sel ? r.top - h - 8 : r.bottom + 5
  if (y < 6) y = r.bottom + 8
  if (y + h > innerHeight - 8) y = r.top - h - 5
  el.style.top = Math.max(6, y) + 'px'
  el.style.left = Math.max(7, Math.min(innerWidth - w - 7, sel ? r.left + r.width / 2 - w / 2 : r.right - w)) + 'px'
}

export function OverlayHost() {
  useOverlay()
  const dlg = useRef<HTMLDialogElement>(null), pop = useRef<HTMLDivElement>(null)
  const { dialog, pop: spec, toast: note } = state
  useLayoutEffect(() => {
    const d = dlg.current!
    if (dialog && !d.open) {
      d.showModal() // moves focus to the first control, so the intended one is focused after it
      const el = d.querySelector<HTMLElement>('[data-autofocus]')
      el?.focus(); if (el instanceof HTMLInputElement) el.select()
    }
    if (!dialog && d.open) d.close()
  }, [dialog])
  useLayoutEffect(() => {
    if (!spec || !pop.current) return
    place(pop.current, spec)
    if (spec.focus) pop.current.querySelector<HTMLElement>('input,button')?.focus({ preventScroll: true })
  }, [spec])
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const s = state.pop
      if (s && !pop.current?.contains(e.target as Node) && !s.owner?.contains(e.target as Node)) closePop()
      if ((e.target as Element).closest?.('.selection')) e.preventDefault()
    }
    const key = (e: KeyboardEvent) => {
      if (!state.pop) return
      if (e.key === 'Escape') {
        e.stopImmediatePropagation(); e.preventDefault()
        const owner = state.pop.owner; closePop(); owner?.focus({ preventScroll: true }); getSelection()?.removeAllRanges()
      } else if (['ArrowDown', 'ArrowUp'].includes(e.key) && pop.current) {
        const a = [...pop.current.querySelectorAll<HTMLElement>('button:not(:disabled),input')], i = a.indexOf(document.activeElement as HTMLElement)
        if (!a.length || !state.pop.focus) return
        e.preventDefault(); a[(i + (e.key === 'ArrowDown' ? 1 : -1) + a.length) % a.length].focus()
      } else if (e.key === 'Tab' && state.pop.cls.includes('context')) closePop()
    }
    const scroll = (e: Event) => { if (state.pop && !pop.current?.contains(e.target as Node)) closePop() }
    document.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', closePop)
    const leave = () => { closePop(); closeDialog() } // a layer belongs to the screen it was opened on
    window.addEventListener('hashchange', leave)
    return () => { document.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); document.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', closePop); window.removeEventListener('hashchange', leave) }
  }, [])
  const floating = spec && <div ref={pop} className={'float ' + spec.cls} role={spec.cls.includes('context') ? 'menu' : undefined}>{spec.body}</div>
  const noteEl = note && <div className="toast" role="status">{note.text}{note.action && <button type="button" onClick={() => { const run = note.action!.run; dismissToast(); run() }}>{note.action.label}</button>}</div>
  return (
    <>
      <dialog
        ref={dlg} className={dialog?.cls ?? ''} aria-label={dialog?.label ?? (typeof dialog?.title === 'string' ? dialog.title : undefined)}
        onCancel={(e) => { e.preventDefault(); closeDialog() }}
        onMouseDown={(e) => {
          if (e.target !== dlg.current) return
          const r = dlg.current!.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDialog()
        }}
      >
        {dialog && <>
          {!dialog.bare && <div className="bar"><h2>{dialog.title}</h2><IconButton icon="x" label="סגירה" onClick={closeDialog} /></div>}
          {dialog.body}
          {floating}
          {noteEl}
        </>}
      </dialog>
      {!dialog && floating}
      {!dialog && noteEl}
    </>
  )
}
