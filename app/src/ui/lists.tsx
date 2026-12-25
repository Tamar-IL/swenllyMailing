/** Collapsible groups and the quiet icon tools that sit above a list. */
import { useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { SearchField } from './controls'
import { Icon } from './core'
import type { IconName } from './icons'

/** A tool shown as an icon only. The dot says that it currently changes what the list shows. */
export function ToolButton({ icon, label, on, className = '', ...rest }: ComponentProps<'button'> & { icon: IconName; label: string; on?: boolean }) {
  return <button type="button" className={`tool ${on ? 'on' : ''} ${className}`} aria-label={on ? `${label}, פעיל` : label} data-tip={label} {...rest}><Icon name={icon} /></button>
}

/** Search starts as an icon, opens into a field, and folds back when it is left empty. */
export function SearchTool({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  if (!open && !value) return <ToolButton ref={button} icon="find" label="חיפוש" aria-expanded={false} onClick={() => { setOpen(true); requestAnimationFrame(() => box.current?.querySelector('input')?.focus()) }} />
  return (
    <div ref={box} className="searchTool" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !value) { e.stopPropagation(); e.preventDefault(); setOpen(false); requestAnimationFrame(() => button.current?.focus()) } }}>
      <SearchField value={value} placeholder={placeholder} onChange={(v) => { setOpen(true); onChange(v) }} />
    </div>
  )
}

export type FoldGroup<T> = { key: string; label: string; rows: T[] }
/** Splits sorted rows into groups, in the order the groups first appear. */
export function groupBy<T>(rows: T[], of: (row: T) => { key: string; label: string }): FoldGroup<T>[] {
  const m = new Map<string, FoldGroup<T>>()
  for (const r of rows) { const g = of(r), have = m.get(g.key); if (have) have.rows.push(r); else m.set(g.key, { ...g, rows: [r] }) }
  return [...m.values()]
}
/** Which groups start open: from the top, until there is enough to fill a screen. */
export function openAtFirst(groups: { key: string; rows: unknown[] }[], enough = 12) {
  const out = new Set<string>()
  let n = 0
  for (const g of groups) { if (n >= enough) break; out.add(g.key); n += g.rows.length }
  return out
}
/** Open and closed groups. `kept` is the screen's own record, so its choices survive leaving the screen.
    `all` opens everything, for search and filter results that must not hide behind a closed group. */
export function useFolds(kept: Record<string, boolean>, groups: { key: string; rows: unknown[] }[], all = false, enough?: number) {
  const [, redraw] = useState(0), first = openAtFirst(groups, enough), [shut, setShut] = useState<ReadonlySet<string>>(new Set())
  const isOpen = (key: string) => (all ? !shut.has(key) : kept[key] ?? first.has(key))
  const set = (keys: string[], open: boolean) => {
    if (all) { const s = new Set(shut); for (const k of keys) if (open) s.delete(k); else s.add(k); setShut(s) } else { for (const k of keys) kept[k] = open; redraw((n) => n + 1) }
  }
  const any = groups.some((g) => isOpen(g.key))
  return { isOpen, toggle: (key: string) => set([key], !isOpen(key)), any, toggleAll: () => set(groups.map((g) => g.key), !any) }
}
export const FoldAll = ({ any, onClick }: { any: boolean; onClick: () => void }) => <ToolButton icon={any ? 'foldIn' : 'foldOut'} label={any ? 'כיווץ הכול' : 'הרחבת הכול'} onClick={onClick} />

/** One group: chevron, name, count, and its rows while it is open. `plain` is for the sections of a detail panel. */
export function Fold({ label, count, open, onToggle, plain, children }: { label: string; count?: number; open: boolean; onToggle: () => void; plain?: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <section className={(plain ? 'fold plainFold' : 'fold') + (open ? ' open' : '')}>
      <h3><button type="button" className="foldHead" aria-expanded={open} aria-controls={id} onClick={onToggle}><Icon name={open ? 'chevDown' : 'chev'} /><span>{label}</span>{count != null && <small>{count.toLocaleString('he-IL')}</small>}</button></h3>
      <div id={id} className="foldBody" hidden={!open}>{open && children}</div>
    </section>
  )
}
