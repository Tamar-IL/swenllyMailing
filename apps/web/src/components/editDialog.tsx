/** The frame the automation editing dialogs share: one request per click, and a refusal said inside the dialog. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { autoMessage } from './automation.tsx';
import { LeaveGuard } from './LeaveGuard.tsx';
import { growth as hg, writing as hw } from '../i18n/index.ts';
import { api, type AutomationView } from '../lib/api.ts';

export function EditDialog({ open, title, submitLabel, onClose, onSubmit, children, width, side = false, more, unsaved = false }: {
  open: boolean; title: string; submitLabel: string; onClose: () => void; width?: 520 | 640; side?: boolean;
  /** What stands outside the form: things that are done at once, not saved with it. */
  more?: ReactNode;
  /** Something was typed that is not saved: every way out asks first. */
  unsaved?: boolean;
  /** Returns a sentence when the input is not ready; otherwise does the write. */
  onSubmit: () => Promise<string | void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => { if (open) { setError(null); setAsking(false); } }, [open]);
  const stay = useRef<HTMLDivElement>(null);
  useEffect(() => { if (asking) stay.current?.querySelector('button')?.focus(); }, [asking]);
  /** Escape, the backdrop and Cancel. The question stands in this dialog, not over it, and a second Escape goes back to the words. */
  const leave = () => {
    if (document.querySelectorAll('[role="dialog"]').length > 1) return;   // the question about a link stands over this one: Escape is its
    if (unsaved && !busy) setAsking((x) => !x); else onClose();
  };
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { const refusal = await onSubmit(); if (refusal) setError(refusal); }
    catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal
      open={open} title={title} onClose={leave} side={side} {...(width ? { width } : {})}
      footer={asking ? (
        <div className="import-actions" role="alertdialog" aria-label={hw.leave.title} ref={stay}>
          <p><strong>{hw.leave.title}</strong> {hw.leave.lost}</p>
          <Button variant="secondary" onClick={() => setAsking(false)}>{hw.leave.stay}</Button>
          <Button variant="destructive" onClick={onClose}>{hw.leave.go}</Button>
        </div>
      ) : (
        <>
          <Button variant="secondary" onClick={leave}>{hg.auto.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{submitLabel}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>{children}</form>
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      {/* What leads away from the form (moving, copying, removing) would lose the words too. */}
      {more ? <div onClickCapture={(e) => { if (unsaved && (e.target as Element).closest('[data-leaves] button')) { e.stopPropagation(); e.preventDefault(); setAsking(true); } }}>{more}</div> : null}
      <LeaveGuard active={open && unsaved} kept={false} />
    </Modal>
  );
}

export type FlowDialogProps = { a: AutomationView; onClose: () => void; onSaved: (next: AutomationView) => void };
/** Every write to an automation answers with the whole automation. */
export const saveAutomation = async (path: string, body: unknown, method: 'PATCH' | 'POST' = 'PATCH'): Promise<AutomationView> =>
  (await api<{ automation: AutomationView }>(path, { method, body })).automation;
