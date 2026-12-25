/**
 * apps/web/src/components/primitives.tsx — Button, CopyButton, fields, modals, empty states,
 * toast and the offline bar. Visual system §4.1, §4.2, §4.10, §4.11, §4.15, §4.16.
 *
 * Four rules from the visual system are enforced in TYPES here, not in review, because each one
 * is the kind of thing that decays:
 *
 *  - **A disabled button must state its reason** (§4.1). `disabled` alone is not accepted:
 *    `<Button disabled>` requires `disabledReason`, which renders as visible text beside it. A
 *    bare greyed-out control tells a non-technical owner nothing and is the single most common
 *    dead end in a dashboard.
 *  - **The copy button is never hover-only** (§4.2). It is always rendered and always in the
 *    layout, because half this audience is on a phone where hover does not exist.
 *  - **Copy feedback is an icon swap AND a toast** (§4.2), because the swap alone is invisible to
 *    a screen reader and easy to miss.
 *  - **An empty state is a sentence with one move** (§4.15, flows §5.1). It never says
 *    "אין נתונים", and it carries no illustration — §0 rule 3.
 */
import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes,
} from 'react';
import { IconCheck, IconCopy } from './icons.tsx';
import { useToast, useToastValue } from '../lib/hooks.tsx';
import { followErrors } from '../lib/errorFocus.ts';

// ---------------------------------------------------------------------------------------------
// Button (§4.1)
// ---------------------------------------------------------------------------------------------

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive' | 'text';
export type ButtonSize = 'sm' | 'md' | 'lg';

type BaseButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'disabled'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon: inline-start (the RIGHT edge in RTL). */
  icon?: ReactNode;
  loading?: boolean;
  className?: string;
  children: ReactNode;
};

/**
 * A button is either enabled, or disabled WITH a reason. There is no third form: §4.1 says
 * "never a bare disabled button", and the canonical case is the composer's `שליחה`, disabled
 * with `1 חסימה` printed right beside it.
 */
export type ButtonProps =
  | (BaseButtonProps & { disabled?: false; disabledReason?: never })
  | (BaseButtonProps & { disabled: true; disabledReason: string });

export function Button(props: ButtonProps) {
  const {
    variant = 'secondary', size = 'md', icon, loading, className, children,
    disabled, disabledReason, ...rest
  } = props as BaseButtonProps & { disabled?: boolean; disabledReason?: string };
  const reasonId = useId();

  const button = (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-describedby={disabled && disabledReason ? reasonId : undefined}
      aria-busy={loading || undefined}
      className={['btn', `btn--${variant}`, `btn--${size}`, loading ? 'is-loading' : null, className]
        .filter(Boolean).join(' ')}
    >
      {/* The width is frozen while loading (§4.1) so a row of buttons does not jump. */}
      {loading ? <span className="btn__spinner" aria-hidden /> : icon}
      <span className="btn__label">{children}</span>
    </button>
  );

  if (!disabled || !disabledReason) return button;
  return (
    <span className="btn-with-reason">
      {button}
      <span id={reasonId} className="btn__reason">{disabledReason}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// CopyButton (§4.2) — used about twenty times, specified once
// ---------------------------------------------------------------------------------------------

export function CopyButton({
  value, label, toastMessage, size = 28, onCopied,
}: { value: string; label: string; toastMessage: string; size?: number; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const copy = useCallback(async () => {
    try {
      // `text/plain` only. Visual §5.1: writing `text/html` too would inject markup into the
      // composer's editor on paste, which the lint then has to catch.
      await navigator.clipboard.writeText(value);
    } catch {
      // An older browser or a denied permission. The fallback keeps the promise of the control.
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.insetBlockStart = '-1000px';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch { /* nothing else to try */ }
      document.body.removeChild(area);
    }
    setCopied(true);
    // Both signals, per §4.2: the icon swap for the eye, the toast for the screen reader.
    toast(toastMessage);
    onCopied?.();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }, [value, toast, toastMessage, onCopied]);

  return (
    <button
      type="button"
      className={`copy-btn${copied ? ' is-copied' : ''}`}
      style={{ width: size, height: size }}
      onClick={() => void copy()}
      aria-label={label}
      title={label}
    >
      {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// Fields (§4.11)
// ---------------------------------------------------------------------------------------------

export type FieldProps = {
  label: string;
  /** Below the field, `--fs-200 --text-muted`. Never the only label (§4.11). */
  help?: ReactNode;
  error?: string | null;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
};

export function Field({ label, help, error, children }: FieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field${error ? ' field--error' : ''}`}>
      <label className="field__label" htmlFor={id}>{label}</label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {help ? <p id={helpId} className="field__help">{help}</p> : null}
      {error ? (
        // Never colour alone: a triangle glyph leads the message (§4.11).
        <p id={errorId} className="field__error" role="alert">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden focusable="false">
            <path d="M7 1.4 13 12.6H1L7 1.4Z" fill="currentColor" />
          </svg>
          {error}
        </p>
      ) : null}
    </div>
  );
}

type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> & { label: string; help?: ReactNode; error?: string | null };

export function TextField({ label, help, error, ...rest }: TextInputProps) {
  return (
    <Field label={label} help={help} error={error ?? null}>
      {({ id, describedBy, invalid }) => (
        <input
          {...rest} id={id} className="input"
          // Flows §6.5: every text input defaults to dir="auto" — a field that will hold Hebrew
          // and a field that will hold an address must not be forced to the same direction.
          dir={rest.dir ?? 'auto'}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
        />
      )}
    </Field>
  );
}

/**
 * The email field, forced LTR (flows §6.5).
 *
 * `dir="ltr"` + `text-align: start` puts the caret where an address BEGINS. `autocapitalize`,
 * `autocorrect` and `spellcheck` are off because a Hebrew keyboard's autocorrect mangling an
 * email address is a real support cost, not a hypothetical one.
 */
export function EmailField({ label, help, error, ...rest }: TextInputProps) {
  return (
    <Field label={label} help={help} error={error ?? null}>
      {({ id, describedBy, invalid }) => (
        <input
          {...rest} id={id} type="email" className="input input--ltr"
          dir="ltr" inputMode="email"
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
        />
      )}
    </Field>
  );
}

/** The 6-digit code field. Same LTR treatment; `inputMode="numeric"` gets the number pad. */
export function CodeField({ label, help, error, ...rest }: TextInputProps) {
  return (
    <Field label={label} help={help} error={error ?? null}>
      {({ id, describedBy, invalid }) => (
        <input
          {...rest} id={id} className="input input--ltr input--code"
          dir="ltr" inputMode="numeric" pattern="[0-9]*" maxLength={6}
          autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="one-time-code"
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
        />
      )}
    </Field>
  );
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'> & { label: string; help?: ReactNode; error?: string | null };

export function TextArea({ label, help, error, ...rest }: TextAreaProps) {
  return (
    <Field label={label} help={help} error={error ?? null}>
      {({ id, describedBy, invalid }) => (
        <textarea
          {...rest} id={id} className="input textarea" dir={rest.dir ?? 'auto'}
          aria-describedby={describedBy} aria-invalid={invalid || undefined}
        />
      )}
    </Field>
  );
}

export function Checkbox({
  label, checked, onChange, id: providedId,
}: { label: ReactNode; checked: boolean; onChange: (next: boolean) => void; id?: string }) {
  const generated = useId();
  const id = providedId ?? generated;
  return (
    <div className="checkbox">
      <input id={id} type="checkbox" checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Modal (§4.10)
// ---------------------------------------------------------------------------------------------

export type ModalProps = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  /** 520px for a confirm, 640px for the send confirmation, 920px or 1040px for choosing among many pictures. */
  width?: 520 | 640 | 920 | 1040;
  /** A panel at the side, a sheet from the bottom on a phone: for editing something on a drawing that should stay in view. */
  side?: boolean;
};

/**
 * Focus is trapped, Esc closes, and focus returns to whatever opened it (§4.10).
 *
 * The dialog does not animate in from an EDGE: the inline axis is the one that mirrors under
 * RTL, and it is where RTL motion bugs live (§8). Fade plus a 4px rise on the block axis only.
 */
/**
 * How many dialogs are open now. A dialog counts itself in and out before the browser paints, so whatever hides behind one
 * (the assistant's button) comes back in the same picture the dialog leaves in. Watching the page for it was up to 0.8 s late
 * on a slow computer.
 */
let openModals = 0;
const modalWatchers = new Set<() => void>();
const countModal = (by: 1 | -1) => { openModals += by; for (const tell of [...modalWatchers]) tell(); };
const watchModals = (tell: () => void) => { modalWatchers.add(tell); return () => { modalWatchers.delete(tell); }; };
export const useModalOpen = (): boolean => useSyncExternalStore(watchModals, () => openModals > 0, () => false);

/** The open dialogs, newest last. Only the newest answers the keyboard: Escape on a question must not also close the form under it. */
const stack: object[] = [];

export function Modal({ open, title, onClose, children, footer, width = 520, side = false }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const invoker = useRef<Element | null>(null);
  const titleId = useId();
  // Read through a ref: an inline `onClose` is a new function on every render, and re-running the effect would move the
  // focus to the first field while the owner types in another.
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useLayoutEffect(() => { if (!open) return undefined; countModal(1); return () => countModal(-1); }, [open]);

  useEffect(() => {
    if (!open) return;
    invoker.current = document.activeElement;
    const node = dialogRef.current;
    node?.querySelector<HTMLElement>('[data-autofocus], button, input, textarea, a[href]')?.focus();

    const me = {};
    stack.push(me);
    const onKey = (event: KeyboardEvent) => {
      if (stack.at(-1) !== me) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      if (event.key !== 'Tab' || !node) return;
      const focusable = node.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };

    const unfollow = node ? followErrors(node) : undefined;
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      unfollow?.();
      stack.splice(stack.indexOf(me), 1);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      (invoker.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className={`modal-backdrop${side ? ' modal-backdrop--side' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={`modal${side ? ' modal--side' : ''}`} {...(side ? {} : { style: { width } })}
      >
        <h3 id={titleId} className="modal__title">{title}</h3>
        <div className="modal__body">{children}</div>
        {/* DOM order [secondary, primary] so the primary lands at the inline-end (§4.10). */}
        <div className="modal__footer">{footer}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Empty state (§4.15) — a fact, whether it is good or bad, and one move
// ---------------------------------------------------------------------------------------------

export function EmptyState({
  title, body, action, positive,
}: { title: string; body?: ReactNode; action?: ReactNode; positive?: boolean }) {
  return (
    <div className="empty">
      <h2 className="empty__title">
        {/* A POSITIVE empty state (`לא נחסמה שום הודעה. זה המצב הרצוי.`) gets a success check;
            a neutral one gets nothing. There is no negative empty state in this product. */}
        {positive ? <span className="empty__check"><IconCheck size={16} /></span> : null}
        {title}
      </h2>
      {body ? <p className="empty__body">{body}</p> : null}
      {action ? <div className="empty__action">{action}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Toast + offline bar (§4.16)
// ---------------------------------------------------------------------------------------------

export function Toast() {
  const toast = useToastValue();
  // `role="status"` is `aria-live="polite"`: the announcement is what makes the copy button's
  // feedback exist for a screen reader at all (§4.2).
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {toast ? <div className="toast" key={toast.id}>{toast.message}</div> : null}
    </div>
  );
}

/** Never red: offline is not an error, it is a condition (§4.16). */
export function OfflineBar({ message }: { message: string }) {
  return <div className="offline-bar" role="status">{message}</div>;
}

/**
 * Loading. Visual §8 forbids skeleton shimmer outright — "a shimmering placeholder simulates
 * content that does not exist yet" — so loading is a static sunken block and the word `טוען…`.
 */
export function Loading({ label }: { label: string }) {
  return <div className="loading" role="status">{label}</div>;
}

/** §5.2: every error names its cause, its blast radius and its remedy. */
export function ErrorState({
  title, body, onRetry, retryLabel,
}: { title: string; body?: ReactNode; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div className="error-state" role="alert">
      <h2 className="error-state__title">{title}</h2>
      {body ? <p className="error-state__body">{body}</p> : null}
      {onRetry && retryLabel
        ? <Button variant="secondary" size="sm" onClick={onRetry}>{retryLabel}</Button>
        : null}
    </div>
  );
}
