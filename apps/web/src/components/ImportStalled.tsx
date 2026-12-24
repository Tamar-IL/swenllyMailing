import { useState } from 'react';
import * as hr from '../i18n/heImportRetry.ts';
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
      <h2>{hr.title}</h2>
      <p>{hr.body}</p>
      {error ? <p role="alert">{hr.failedAgain}</p> : null}
      <Button variant="primary" onClick={() => { if (!busy) void retry(); }}>{hr.again}</Button>
    </InfoStrip>
  );
}
