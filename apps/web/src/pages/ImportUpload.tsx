/**
 * apps/web/src/pages/ImportUpload.tsx — `/subscribers/import`, the upload step (doc 21 §7.1,
 * visual 23 §6.1, assumption A1). The file goes to `POST /api/imports`; the server decides
 * whether the type is accepted (the picker lists `.xlsx` regardless), and a batch it marks
 * `failed` is shown here with its sentence rather than as a screen of its own.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loading } from '../components/primitives.tsx';
import { LoadError, UploadPanel, type UploadPhase } from '../components/import.tsx';
import { ApiError, uploadImportFile, type ImportBatch, type ImportConfig } from '../lib/api.ts';
import { defaultPost, describeFailureCode, describeUploadError } from '../lib/importFlow.ts';
import { useQuery } from '../lib/hooks.tsx';
import * as he from '../i18n/he.ts';

export function ImportUploadScreen() {
  const config = useQuery<ImportConfig>('/api/imports/config');
  const navigate = useNavigate();
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);

  if (config.loading && !config.data) return <Loading label={he.shell.loading} />;
  if (!config.data) return <LoadError onRetry={config.refetch} />;
  const cfg = config.data;
  const baseCtx = { maxRows: cfg.maxRows, maxBytes: cfg.maxBytes, xlsxEnabled: cfg.xlsxEnabled };

  const onFile = async (file: File) => {
    // The size limit quoted in an error is the one for THIS file's type.
    const ctx = file.name.toLowerCase().endsWith('.xlsx') && cfg.maxBytesXlsx
      ? { ...baseCtx, maxBytes: cfg.maxBytesXlsx } : baseCtx;
    setPhase('uploading'); setErrorText(null);
    try {
      const batch = await uploadImportFile(file);
      if (batch.status === 'failed') {
        setErrorText(describeFailureCode(batch.errorCode, ctx));
        setPhase('error');
        return;
      }
      navigate(`/subscribers/import/${batch.id}`);
    } catch (err) {
      setErrorText(describeUploadError(err, ctx));
      setPhase('error');
    }
  };

  const onPaste = async (text: string) => {
    setPhase('uploading'); setErrorText(null);
    try {
      const batch = await defaultPost<ImportBatch>('/api/imports/paste', { text, source: 'paste_card' });
      if (batch.status === 'failed') {
        setErrorText(batch.errorCode === 'too_many_rows' ? he.imports.pasteTooMany : describeFailureCode(batch.errorCode, { ...baseCtx, pasted: true }));
        setPhase('error');
        return;
      }
      navigate(`/subscribers/import/${batch.id}`);
    } catch (err) {
      setErrorText(err instanceof ApiError && (err.status === 413) ? he.imports.pasteTooMany : describeUploadError(err, { ...baseCtx, pasted: true }));
      setPhase('error');
    }
  };

  return (
    <>
      <h1 className="import-title">{he.imports.title}</h1>
      <UploadPanel
        config={cfg} phase={phase} errorText={errorText}
        onFile={(f) => void onFile(f)} onPaste={(t) => void onPaste(t)} onRetry={() => { setPhase('idle'); setErrorText(null); }}
      />
    </>
  );
}
