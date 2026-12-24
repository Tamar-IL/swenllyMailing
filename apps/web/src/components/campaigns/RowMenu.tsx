/**
 * apps/web/src/components/campaigns/RowMenu.tsx — the "more" button of a card. A menu by the book: arrows, Home and End move,
 * Escape and Tab close, and the focus goes back to the button.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { IconKebab } from '../icons.tsx';

export type MenuItem = { key: string; label: string; onSelect: () => void; danger?: boolean };

export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const start = useRef<'first' | 'last'>('first');
  const id = useId();
  const entries = (): HTMLElement[] => [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    const all = entries();
    all[start.current === 'last' ? all.length - 1 : 0]?.focus({ preventScroll: true });
    list.current?.scrollIntoView?.({ block: 'nearest' });
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const close = () => { setOpen(false); button.current?.focus(); };
  const show = (at: 'first' | 'last') => { start.current = at; setOpen(true); };
  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(e.key === 'ArrowUp' ? 'last' : 'first'); }
      return;
    }
    const all = entries(); const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (to !== null) { e.preventDefault(); all[to]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={box} className="row-menu" onKeyDown={onKey}>
      <button ref={button} type="button" className="row-menu__button" aria-label={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={() => (open ? setOpen(false) : show('first'))}>
        <IconKebab size={20} />
      </button>
      {open ? (
        <div ref={list} id={id} role="menu" aria-label={label} className="row-menu__list">
          {items.map((item) => (
            <button key={item.key} type="button" role="menuitem" tabIndex={-1} className={`row-menu__item${item.danger ? ' row-menu__item--danger' : ''}`}
              // Focus returns to the button first, so a dialog that opens gives it back there when it closes.
              onClick={() => { close(); item.onSelect(); }}>{item.label}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
