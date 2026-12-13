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
import { uploadImportFile, type ImportConfig } from '../lib/api.ts';
import { describeFailureCode, describeUploadError } from '../lib/importFlow.ts';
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

  return (
    <>
      <h2 className="import-title">{he.imports.title}</h2>
      <UploadPanel
        config={cfg} phase={phase} errorText={errorText}
        onFile={(f) => void onFile(f)} onRetry={() => { setPhase('idle'); setErrorText(null); }}
      />
    </>
  );
}
