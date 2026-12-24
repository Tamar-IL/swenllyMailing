/**
 * apps/web/src/lib/useImportIntake.ts — upload a file or a pasted list to the import pipeline and say
 * what happened. Shared by `/subscribers/import` and the assistant's add-recipients card, so the two
 * doors cannot drift. Pasted text goes to `POST /api/imports/paste` ONLY, never to the chat endpoint.
 */
import { useState } from 'react';
import { ApiError, uploadImportFile, type ImportBatch, type ImportConfig } from './api.ts';
import { defaultPost, describeFailureCode, describeUploadError } from './importFlow.ts';
import { main as he } from '../i18n/index.ts';

export type IntakePhase = 'idle' | 'uploading' | 'error';

export function useImportIntake(cfg: ImportConfig | null, onBatch: (id: string) => void) {
  const [phase, setPhase] = useState<IntakePhase>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);

  const onFile = async (file: File) => {
    if (!cfg) return;
    const baseCtx = { maxRows: cfg.maxRows, maxBytes: cfg.maxBytes, xlsxEnabled: cfg.xlsxEnabled };
    // The size limit quoted in an error is the one for THIS file's type.
    const ctx = file.name.toLowerCase().endsWith('.xlsx') && cfg.maxBytesXlsx ? { ...baseCtx, maxBytes: cfg.maxBytesXlsx } : baseCtx;
    setPhase('uploading'); setErrorText(null);
    try {
      const batch = await uploadImportFile(file);
      if (batch.status === 'failed') { setErrorText(describeFailureCode(batch.errorCode, ctx)); setPhase('error'); return; }
      setPhase('idle');
      onBatch(batch.id);
    } catch (err) { setErrorText(describeUploadError(err, ctx)); setPhase('error'); }
  };

  const onPaste = async (text: string) => {
    if (!cfg) return;
    const baseCtx = { maxRows: cfg.maxRows, maxBytes: cfg.maxBytes, xlsxEnabled: cfg.xlsxEnabled };
    setPhase('uploading'); setErrorText(null);
    try {
      const batch = await defaultPost<ImportBatch>('/api/imports/paste', { text, source: 'paste_card' });
      if (batch.status === 'failed') {
        setErrorText(batch.errorCode === 'too_many_rows' ? he.imports.pasteTooMany : describeFailureCode(batch.errorCode, { ...baseCtx, pasted: true }));
        setPhase('error'); return;
      }
      setPhase('idle');
      onBatch(batch.id);
    } catch (err) {
      setErrorText(err instanceof ApiError && err.status === 413 ? he.imports.pasteTooMany : describeUploadError(err, { ...baseCtx, pasted: true }));
      setPhase('error');
    }
  };

  const retry = () => { setPhase('idle'); setErrorText(null); };
  return { phase, errorText, onFile, onPaste, retry };
}
