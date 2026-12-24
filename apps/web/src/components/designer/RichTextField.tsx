/**
 * A textarea with the four marks the mail renderer knows and the recipient's name. The buttons only
 * insert the same characters the owner could type, so the field stays a plain, accessible textarea.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Modal, TextArea, TextField } from '../primitives.tsx';
import { designer as he } from '../../i18n/index.ts';
import { SelectField } from '../automation.tsx';
import { people as hp } from '../../i18n/index.ts';
import { useQuery } from '../../lib/hooks.tsx';
import type { FieldList } from '../../lib/people.ts';
import { fieldToken, insertAt, nameToken, toggleMark, type Edit, type Mark } from '../../lib/design.ts';

const SHORTCUT: Record<string, Mark> = { b: 'bold', u: 'underline', i: 'italic' };

export function NameDialog({ open, onClose, onInsert }: { open: boolean; onClose: () => void; onInsert: (token: string) => void }) {
  const [kind, setKind] = useState<'full' | 'first'>('full');
  const [fallback, setFallback] = useState(he.rich.fallbackDefault);
  /** The name of one of the owner's own fields; empty = the reader's name, by `kind`. */
  const [field, setField] = useState('');
  const own = useQuery<FieldList>(open ? '/api/subscriber-fields' : null).data?.fields ?? [];
  useEffect(() => { if (open) { setField(''); setFallback(he.rich.fallbackDefault); } }, [open]);
  const submit = () => onInsert(field ? fieldToken(field, fallback) : nameToken(kind, fallback));
  return (
    <Modal
      open={open} title={own.length > 0 ? hp.insert.title : he.rich.nameTitle} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{he.rich.cancel}</Button>
          <Button variant="primary" onClick={submit}>{he.rich.insert}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <fieldset className="segmented">
          <legend>{he.rich.nameKind}</legend>
          {(['full', 'first'] as const).map((k) => (
            <label key={k} className="segmented__opt">
              <input type="radio" name="name-kind" checked={field === '' && kind === k} onChange={() => { setKind(k); setField(''); if (field) setFallback(he.rich.fallbackDefault); }} />
              <span>{k === 'full' ? he.rich.nameFull : he.rich.nameFirst}</span>
            </label>
          ))}
        </fieldset>
        {own.length > 0 ? (
          <SelectField label={hp.insert.orField} placeholder={hp.insert.noField} value={field} options={own.map((f) => ({ value: f.name, label: f.name }))}
            onChange={(v) => { setField(v); setFallback(v ? '' : he.rich.fallbackDefault); }} />
        ) : null}
        <TextField label={field ? hp.insert.fallbackField : he.rich.fallback} help={field && fallback.trim() === '' ? hp.insert.noFallback : undefined} value={fallback} maxLength={60} data-autofocus onChange={(e) => setFallback(e.currentTarget.value)} />
      </form>
    </Modal>
  );
}

export function RichTextField({
  label, value, onChange, error, help, rows = 4, maxLength, marks = true, onBlur,
}: {
  label: string; value: string; onChange: (next: string) => void; error?: string | null; help?: string | undefined;
  rows?: number; maxLength?: number; marks?: boolean; onBlur?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const area = () => box.current!.querySelector('textarea')!;
  const pending = useRef<Edit | null>(null);
  const spot = useRef({ start: value.length, end: value.length });
  const [naming, setNaming] = useState(false);

  // The selection is restored after the new value has been rendered, or the caret jumps to the end.
  useEffect(() => {
    const next = pending.current;
    if (!next || next.value !== value) return;
    pending.current = null;
    area().focus();
    area().setSelectionRange(next.start, next.end);
  }, [value]);

  const apply = (edit: Edit) => { pending.current = edit; onChange(edit.value); };
  const mark = (m: Mark) => apply(toggleMark(value, area().selectionStart, area().selectionEnd, m));
  const onKeyDown = (e: KeyboardEvent) => {
    const m = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey ? SHORTCUT[e.key.toLowerCase()] : undefined;
    if (m && marks) { e.preventDefault(); mark(m); }
  };
  const openName = () => { spot.current = { start: area().selectionStart, end: area().selectionEnd }; setNaming(true); };
  const closeName = useCallback(() => setNaming(false), []);

  return (
    <div className="rich" ref={box}>
      <div className="rich__bar" role="group" aria-label={`${he.rich.toolbar}: ${label}`}>
        {marks ? (['bold', 'underline', 'italic', 'accent'] as const).map((m) => (
          <button key={m} type="button" className={`rich__btn rich__btn--${m}`} onMouseDown={(e) => e.preventDefault()} onClick={() => mark(m)}>
            {he.rich[m]}
          </button>
        )) : null}
        <button type="button" className="rich__btn rich__btn--name" onMouseDown={(e) => e.preventDefault()} onClick={openName}>{he.rich.name}</button>
      </div>
      <TextArea
        label={label} rows={rows} value={value} help={help} error={error ?? null} maxLength={maxLength}
        onKeyDown={onKeyDown} onBlur={onBlur} onChange={(e) => onChange(e.currentTarget.value)}
      />
      <NameDialog
        open={naming} onClose={closeName}
        onInsert={(token) => { setNaming(false); apply(insertAt(value, spot.current.start, spot.current.end, token)); }}
      />
    </div>
  );
}
