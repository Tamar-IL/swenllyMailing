/** Form controls and data-display patterns shared by all screens. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Count, Icon, IconButton, Signature } from './core'
import type { IconName } from './icons'
import { closePop, openPop } from './overlay'

export type Option = { value: string; label: string; hint?: string; icon?: IconName; disabled?: boolean }
type SelectProps = { value: string; onChange: (v: string) => void; options: Option[]; placeholder?: string; id?: string; labelledBy?: string; label?: string; disabled?: boolean; ltr?: boolean; search?: string; invalid?: boolean; footer?: ReactNode }

function Listbox({ options, value, choose, search, ltr, footer }: Pick<SelectProps, 'options' | 'value' | 'search' | 'ltr' | 'footer'> & { choose: (v: string) => void }) {
  const [q, setQ] = useState(''), list = options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase()))
  const [pos, setPos] = useState(() => Math.max(0, options.findIndex((o) => o.value === value))), box = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { const el = root.current!; (el.querySelector<HTMLElement>('input') ?? el).focus({ preventScroll: true }) }, [])
  useEffect(() => { box.current?.children[pos]?.scrollIntoView({ block: 'nearest' }) }, [pos])
  const step = (from: number, d: number) => { for (let i = 1; i <= list.length; i++) { const k = (from + d * i + list.length * i) % list.length; if (!list[k].disabled) return k } return from }
  return (
    <div ref={root} tabIndex={-1} className="listbox" onKeyDown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (list.length) setPos(step(pos, e.key === 'ArrowDown' ? 1 : -1)) }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); setPos(e.key === 'Home' ? 0 : list.length - 1) }
      else if (e.key === 'Enter' || (e.key === ' ' && !search)) { e.preventDefault(); if (list[pos] && !list[pos].disabled) choose(list[pos].value) }
      else if (e.key === 'Tab') closePop()
      else if (!search && e.key.length === 1) { const k = list.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase())); if (k >= 0) setPos(k) }
    }}>
      {search && <div className="searchline"><Icon name="find" /><input type="search" placeholder={search} aria-label={search} value={q} onChange={(e) => { setQ(e.target.value); setPos(0) }} /></div>}
      <div role="listbox" ref={box} data-scroll="" className="options">
        {list.map((o, i) => (
          <button type="button" role="option" tabIndex={-1} key={o.value} aria-selected={o.value === value} disabled={o.disabled} className={i === pos ? 'on' : undefined} onPointerMove={() => setPos(i)} onClick={() => choose(o.value)}>
            {o.icon && <Icon name={o.icon} />}<span className="grow" dir={ltr ? 'ltr' : undefined}>{o.label}</span>{o.hint && <small>{o.hint}</small>}{o.value === value && <Icon name="check" />}
          </button>
        ))}
        {!list.length && <p className="none">לא נמצאו תוצאות</p>}
      </div>
      {footer}
    </div>
  )
}
/** Select and searchable select. Pass `search` (the field's placeholder) once the list exceeds about eight options. */
export function Select({ value, onChange, options, placeholder, id, labelledBy, label, disabled, ltr, search, invalid, footer }: SelectProps) {
  const ref = useRef<HTMLButtonElement>(null), current = options.find((o) => o.value === value)
  const open = () => {
    if (ref.current!.getAttribute('aria-expanded') === 'true') return closePop()
    openPop({ anchor: ref.current!, owner: ref.current!, cls: 'menuSelect', body: <Listbox {...{ options, value, search, ltr, footer }} choose={(v) => { closePop(); ref.current?.focus({ preventScroll: true }); onChange(v) }} /> })
    const pop = document.querySelector<HTMLElement>('.menuSelect')
    if (pop) { const r = ref.current!.getBoundingClientRect(); pop.style.minWidth = r.width + 'px'; pop.style.left = Math.max(7, Math.min(innerWidth - pop.offsetWidth - 7, r.right - pop.offsetWidth)) + 'px' }
  }
  return (
    <button type="button" ref={ref} id={id} className="select" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="" aria-label={label} aria-labelledby={labelledBy ? `${labelledBy} ${id ?? ''}`.trim() : undefined} aria-invalid={invalid || undefined} disabled={disabled} onClick={open}
      onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open() } }}>
      <span className={current ? 'grow' : 'grow placeholder'} dir={current && ltr ? 'ltr' : undefined}>{current?.label ?? placeholder ?? ''}</span><Icon name="chevDown" />
    </button>
  )
}

export function Checkbox({ checked, mixed, onChange, label, children, disabled }: { checked: boolean; mixed?: boolean; onChange: (v: boolean, e: React.ChangeEvent<HTMLInputElement>) => void; label?: string; children?: ReactNode; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { ref.current!.indeterminate = !!mixed }, [mixed])
  return <label className="check"><input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked, e)} /><i aria-hidden="true"><Icon name={mixed ? 'minus' : 'check'} /></i>{children && <span>{children}</span>}</label>
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <label className="sw"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />{label}</label>
}
export function Radio({ checked, onChange, name, children }: { checked: boolean; onChange: () => void; name: string; children: ReactNode }) {
  return <label className="radio"><input type="radio" name={name} checked={checked} onChange={onChange} /><i aria-hidden="true" /><span>{children}</span></label>
}

type Tab = { value: string; label: string; count?: number }
/** `sTabs` is the segmented control (a few equal modes). `views` is the underlined tab row above a list. */
export function Tabs({ items, value, onChange, cls = 'views', label }: { items: Tab[]; value: string; onChange: (v: string) => void; cls?: 'views' | 'sTabs'; label: string }) {
  return (
    <div className={cls} role="group" aria-label={label} onKeyDown={(e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
      e.preventDefault()
      const a = [...e.currentTarget.querySelectorAll('button')], i = a.indexOf(document.activeElement as HTMLButtonElement), n = a[(i + (e.key === 'ArrowLeft' ? 1 : -1) + a.length) % a.length]
      n.focus(); n.click()
    }}>
      {items.map((t) => <button type="button" key={t.value} aria-pressed={t.value === value} onClick={() => onChange(t.value)}>{t.label}{t.count != null && <small><Count n={t.count} /></small>}</button>)}
    </div>
  )
}

export function SearchField({ value, onChange, placeholder, label = placeholder }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="search"><Icon name="find" /><input ref={ref} type="search" value={value} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.stopPropagation(); onChange('') } }} />
      {value && <IconButton icon="x" label="ניקוי החיפוש" onClick={() => { onChange(''); ref.current!.focus() }} />}</div>
  )
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId(), note = error || hint ? id + 'n' : undefined
  return <div className="field"><label htmlFor={id} id={id + 'l'}>{label}</label>{children(id, note)}{note && <small id={note} className={error ? 'error' : undefined} role={error ? 'alert' : undefined}>{error || hint}</small>}</div>
}

export type Tone = 'live' | 'wait' | 'off' | 'bad' | 'busy'
/** Status is a shape plus a word. Colour never carries it alone. */
export const Status = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={'status is-' + tone}><i aria-hidden="true" />{children}</span>
export const Chip = ({ children, onRemove, label }: { children: ReactNode; onRemove?: () => void; label?: string }) => <span className="chip">{children}{onRemove && <IconButton icon="x" label={label ?? 'הסרה'} onClick={onRemove} />}</span>

export function InlineEdit({ value, onSave, label, placeholder, ltr, validate, cls = '', fixed }: { value: string; /** Shown, not editable. */ fixed?: boolean; onSave: (v: string) => void; label: string; placeholder?: string; ltr?: boolean; validate?: (v: string) => string | undefined; cls?: string }) {
  const [draft, setDraft] = useState<string | null>(null), [error, setError] = useState<string>(), ref = useRef<HTMLInputElement>(null), trigger = useRef<HTMLButtonElement>(null), back = useRef(false)
  const open = draft != null
  useLayoutEffect(() => { if (open) { ref.current!.focus(); ref.current!.select() } else if (back.current) { back.current = false; trigger.current?.focus() } }, [open])
  const commit = () => { if (draft == null) return; const v = draft.trim(), bad = validate?.(v); if (bad) { setError(bad); return ref.current?.focus() } setDraft(null); setError(undefined); if (v !== value) onSave(v) }
  if (fixed) return <span className={'inline fixed ' + cls}><span dir={ltr && value ? 'ltr' : undefined} className={value ? undefined : 'placeholder'}>{value || placeholder}</span></span>
  if (!open) return <button type="button" ref={trigger} className={'inline ' + cls} aria-label={`${value || placeholder || ''}, עריכת ${label}`} data-tip={`עריכת ${label}`} onClick={() => setDraft(value)}><span dir={ltr && value ? 'ltr' : undefined} className={value ? undefined : 'placeholder'}>{value || placeholder}</span><Icon name="pencil" /></button>
  return <span className={'inlineBox ' + cls}><input ref={ref} value={draft} aria-label={label} aria-invalid={!!error} dir={ltr ? 'ltr' : undefined} onChange={(e) => { setDraft(e.target.value); setError(undefined) }} onBlur={commit}
    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); back.current = true; commit() } if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); back.current = true; setDraft(null); setError(undefined) } }} />{error && <small className="error" role="alert">{error}</small>}</span>
}

/** Empty, no-result and error states share one shape: a short fact and one way forward. */
export function StateMessage({ icon, title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="state">{icon && <Icon name={icon} />}<b>{title}</b>{children && <p>{children}</p>}{action}</div>
}
export function SkeletonRows({ rows = 9 }: { rows?: number }) {
  return <div className="skeleton" role="status" aria-label="טעינה">{Array.from({ length: rows }, (_, i) => <div key={i} style={{ '--w': `${46 - (i * 7) % 19}%` } as never}><i /><i /><i /></div>)}</div>
}
/** One observation from Laiby with one action. At most one per screen, and it can be dismissed. */
export function LaibyNote({ children, action, onAction, onDismiss }: { children: ReactNode; action?: string; onAction?: () => void; onDismiss?: () => void }) {
  return <div className="note" role="note"><Signature /><span className="grow">{children}</span>{action && <Button cls="link" onClick={onAction}>{action}</Button>}{onDismiss && <IconButton icon="x" label="הסתרה" onClick={onDismiss} />}</div>
}
/** A size chosen from a few steps. The steps are words, so a screen reader hears what the eye sees. */
export function Range({ label, value, max, text, onChange }: { label: string; value: number; max: number; text: string; onChange: (n: number) => void }) {
  return <label className="range"><span className="row"><span className="grow">{label}</span><output>{text}</output></span><input type="range" min={0} max={max} step={1} value={value} aria-label={label} aria-valuetext={text} style={{ '--at': max ? value / max : 0 } as never} onChange={(e) => onChange(Number(e.target.value))} /></label>
}

export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  return <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}><i style={{ width: (max ? value / max * 100 : 0) + '%' }} /></div>
}

export function Dropzone({ accept, onFile, title, hint, error }: { accept: string; onFile: (f: File) => void; title: string; hint: string; error?: ReactNode }) {
  const [over, setOver] = useState(false), input = useRef<HTMLInputElement>(null), depth = useRef(0)
  const files = (l: FileList | null) => { if (l?.[0]) onFile(l[0]); if (input.current) input.current.value = '' }
  return (
    <div className={'drop' + (over ? ' over' : '') + (error ? ' bad' : '')}
      onDragEnter={(e) => { e.preventDefault(); depth.current++; setOver(true) }} onDragLeave={() => { if (--depth.current <= 0) { depth.current = 0; setOver(false) } }} onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); depth.current = 0; setOver(false); files(e.dataTransfer.files) }}>
      <Icon name="import" /><b>{over ? 'אפשר לשחרר כאן' : title}</b><small>{hint}</small>
      <Button cls="dark" onClick={() => input.current!.click()}>בחירת קובץ</Button>
      <input ref={input} type="file" hidden accept={accept} onChange={(e) => files(e.target.files)} />
      {error && <div className="dropError" role="alert"><Icon name="alert" /><span>{error}</span></div>}
    </div>
  )
}

const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'], sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
/** Month grid. `blocked` returns the reason a day is unavailable; `mark` adds a small line, and the name of a special day. */
export function Calendar({ value, onChange, min, blocked, mark, caption }: { mark?: (d: Date) => { text: string; name?: string }; caption?: (month: Date) => string; value: Date; onChange: (d: Date) => void; min: Date; blocked?: (d: Date) => string | undefined }) {
  const [month, setMonth] = useState(() => new Date(value.getFullYear(), value.getMonth(), 1)), grid = useRef<HTMLDivElement>(null)
  const start = new Date(min.getFullYear(), min.getMonth(), min.getDate()), count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const move = (d: Date, n: number) => { const t = new Date(d); do t.setDate(t.getDate() + n); while (blocked?.(t)); if (t < start) return; onChange(t); setMonth(new Date(t.getFullYear(), t.getMonth(), 1)); requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.focus()) }
  return (
    <div className="calendar">
      <div className="bar"><IconButton icon="chevBack" label="החודש הקודם" disabled={month <= start} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} /><b>{month.toLocaleDateString('he-IL', { month: 'long', year: 'numeric' })}{caption && <small>{caption(month)}</small>}</b><IconButton icon="chev" label="החודש הבא" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} /></div>
      <div className="days" ref={grid} onKeyDown={(e) => { const n = { ArrowLeft: 1, ArrowRight: -1, ArrowDown: 7, ArrowUp: -7 }[e.key]; if (n) { e.preventDefault(); move(value, n) } }}>
        {DAYS.map((d) => <small key={d} aria-hidden="true">{d}</small>)}
        {Array.from({ length: count }, (_, i) => {
          const d = new Date(month.getFullYear(), month.getMonth(), i + 1), why = d < start ? 'התאריך עבר' : blocked?.(d), on = sameDay(d, value), m = mark?.(d)
          return <button type="button" key={i} style={i ? undefined : { gridColumnStart: d.getDay() + 1 }} disabled={!!why} aria-pressed={on} tabIndex={on ? 0 : -1} className={[sameDay(d, min) && 'today', m?.name && 'special'].filter(Boolean).join(' ') || undefined} data-tip={m?.name} aria-label={d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' }) + (m ? `, ${m.text}${m.name ? `, ${m.name}` : ''}` : '') + (why ? `, ${why}` : '')} onClick={() => onChange(d)}>{i + 1}{m && <small aria-hidden="true">{m.text}</small>}</button>
        })}
      </div>
    </div>
  )
}
