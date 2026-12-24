/**
 * apps/web/src/components/automationCopies.tsx — "duplicate" and "send to whoever did not get it", for the
 * broadcast list and the report. Both only make a DRAFT and open it. What could not be copied is told first.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { useStable } from './automation.tsx';
import { growth as hg } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import { api, type CopyOutcome } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { plural } from '../lib/format.ts';
import { useToast } from '../lib/hooks.tsx';

export const copyMessage = (err: unknown): string => {
  const code = codeOf(err);
  return (code && hg.copies.errors[code]) || fallbackMessage(err, he.errors.saveFailed);
};

/** What the server left out of the copy, one sentence per kind. */
export function droppedSentences(out: Pick<CopyOutcome, 'droppedFiles' | 'droppedConditions'>): string[] {
  return [
    ...(out.droppedFiles > 0 ? [plural(out.droppedFiles, hg.copies.droppedFiles)] : []),
    ...(out.droppedConditions > 0 ? [plural(out.droppedConditions, hg.copies.droppedConditions)] : []),
  ];
}

export function useCopies() {
  const navigate = useNavigate();
  const toast = useToast();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [dropped, setDropped] = useState<{ id: string; lines: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inFlight = useRef(false);
  const close = useStable(() => { setConfirm(null); setError(null); });
  const closeDropped = useStable(() => setDropped(null));
  const open = (id: string) => navigate(`/broadcasts/new?draft=${id}`);

  const run = async (id: string, action: 'duplicate' | 'resend-missed') => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(`${action}:${id}`); setError(null);
    try {
      const out = await api<CopyOutcome>(`/api/broadcasts/${id}/${action}`, { method: 'POST' });
      setConfirm(null);
      const lines = droppedSentences(out);
      if (lines.length > 0) { setDropped({ id: out.broadcast.id, lines }); return; }
      toast(hg.copies.duplicated); open(out.broadcast.id);
    } catch (err) { setError(copyMessage(err)); }
    finally { inFlight.current = false; setBusy(null); }
  };

  const dialogs = (
    <>
      <Modal
        open={confirm !== null} title={hg.copies.resendTitle} onClose={close}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{hg.copies.cancel}</Button>
            <Button variant="primary" loading={busy !== null} onClick={() => { if (confirm) void run(confirm, 'resend-missed'); }}>{hg.copies.resendGo}</Button>
          </>
        )}
      >
        <p>{hg.copies.resendBody}</p>
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>
      <Modal
        open={dropped !== null} title={hg.copies.droppedTitle} onClose={closeDropped}
        footer={<Button variant="primary" onClick={() => { if (dropped) open(dropped.id); }}>{hg.copies.openDraft}</Button>}
      >
        {dropped?.lines.map((l) => <p key={l}>{l}</p>)}
      </Modal>
      {error && confirm === null ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </>
  );

  return {
    busy,
    duplicate: (id: string) => void run(id, 'duplicate'),
    askResend: (id: string) => { setError(null); setConfirm(id); },
    dialogs,
  };
}

export const canResend = (status: string): boolean => status === 'sent' || status === 'cancelled';
