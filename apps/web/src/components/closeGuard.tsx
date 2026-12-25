/**
 * apps/web/src/components/closeGuard.tsx — a dialog that holds work asks before it throws the work away: Escape, a click
 * beside it and "Cancel" all go through `ask`. With nothing changed it closes at once. The question is a dialog over the
 * dialog, so what was typed stays where it is until somebody answers.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Modal } from './primitives.tsx';
import { useStable } from './automation.tsx';
import { account as ac } from '../i18n/index.ts';

export function useCloseGuard(dirty: boolean, close: () => void): { ask: () => void; question: ReactNode } {
  const [asking, setAsking] = useState(false);
  // While it asks, Escape reaches both dialogs. Both mean "stay".
  const ask = useStable(() => { if (dirty && !asking) setAsking(true); else if (asking) setAsking(false); else close(); });
  const stay = useStable(() => setAsking(false));
  useEffect(() => { if (!dirty) setAsking(false); }, [dirty]);
  useEffect(() => {
    if (!dirty) return undefined;
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);
  return {
    ask,
    question: (
      <Modal
        open={asking} title={ac.save.leaveTitle} onClose={stay}
        footer={<><Button variant="secondary" data-autofocus onClick={stay}>{ac.save.stay}</Button><Button variant="primary" onClick={() => { setAsking(false); close(); }}>{ac.save.leave}</Button></>}
      >
        <p>{ac.save.leaveBody}</p>
      </Modal>
    ),
  };
}
