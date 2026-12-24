/**
 * apps/web/src/components/shell/Popover.tsx — a button and the panel it opens. A panel, not an ARIA menu: it holds text, a copy
 * button and radios as well as actions, which `role="menu"` may not. The focus goes to the panel; Escape closes and gives it
 * back to the button; leaving with Tab or clicking elsewhere closes.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

export function Popover({ label, button, className, align = 'end', onOpen, children }: {
  label: string; button: ReactNode; className: string;
  /** Which edge of the button the panel lines up with. */
  align?: 'start' | 'end';
  onOpen?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  // Open for the address it was opened at: going anywhere else is closed, with no effect that could run late and undo a click.
  const [openAt, setOpenAt] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const { pathname } = useLocation();
  const open = openAt === pathname;
  const setOpen = (on: boolean) => setOpenAt(on ? pathname : null);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };

  return (
    <div
      ref={box} className={`popover ${className}`}
      onKeyDown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}
      onBlur={(e) => { if (open && e.relatedTarget !== null && !box.current?.contains(e.relatedTarget as Node)) setOpen(false); }}
    >
      <button
        ref={trigger} type="button" className="popover__button" aria-label={label} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
        onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}
      >
        {button}
      </button>
      {open ? (
        <div ref={panel} id={id} role="dialog" aria-label={label} tabIndex={-1} className={`popover__panel popover__panel--${align}`}>{children(close)}</div>
      ) : null}
    </div>
  );
}
