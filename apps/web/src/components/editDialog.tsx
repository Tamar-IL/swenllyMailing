/** The frame the automation editing dialogs share: one request per click, and a refusal said inside the dialog. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { autoMessage } from './automation.tsx';
import { growth as hg } from '../i18n/index.ts';
import { api, type AutomationView } from '../lib/api.ts';

export function EditDialog({ open, title, submitLabel, onClose, onSubmit, children, width, side = false, more }: {
  open: boolean; title: string; submitLabel: string; onClose: () => void; width?: 520 | 640; side?: boolean;
  /** What stands outside the form: things that are done at once, not saved with it. */
  more?: ReactNode;
  /** Returns a sentence when the input is not ready; otherwise does the write. */
  onSubmit: () => Promise<string | void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => { if (open) setError(null); }, [open]);
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { const refusal = await onSubmit(); if (refusal) setError(refusal); }
    catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal
      open={open} title={title} onClose={onClose} side={side} {...(width ? { width } : {})}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{hg.auto.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{submitLabel}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>{children}</form>
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      {more}
    </Modal>
  );
}

export type FlowDialogProps = { a: AutomationView; onClose: () => void; onSaved: (next: AutomationView) => void };
/** Every write to an automation answers with the whole automation. */
export const saveAutomation = async (path: string, body: unknown, method: 'PATCH' | 'POST' = 'PATCH'): Promise<AutomationView> =>
  (await api<{ automation: AutomationView }>(path, { method, body })).automation;
