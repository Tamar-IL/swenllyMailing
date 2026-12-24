import { useState } from 'react';
import { sending } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import type { ImportBatch } from '../lib/api.ts';
import { Button, InfoStrip } from './status.tsx';

/** The batch says "working" but nothing is working on it: say so, and offer to run it again. */
export function ImportStalled({ batch, onBatch }: { batch: ImportBatch; onBatch: (b: ImportBatch) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const retry = async () => {
    setBusy(true); setError(false);
    try { onBatch(await api<ImportBatch>(`/api/imports/${batch.id}/retry`, { method: 'POST', body: {} })); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  return (
    <InfoStrip tone="warn">
      <h2>{sending.stalled.title}</h2>
      <p>{sending.stalled.body}</p>
      {error ? <p role="alert">{sending.stalled.failedAgain}</p> : null}
      <Button variant="primary" onClick={() => { if (!busy) void retry(); }}>{sending.stalled.again}</Button>
    </InfoStrip>
  );
}
