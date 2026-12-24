/**
 * apps/web/src/pages/ImportUpload.tsx — `/subscribers/import`, the upload step (doc 21 §7.1,
 * visual 23 §6.1, assumption A1). The file goes to `POST /api/imports`; the server decides
 * whether the type is accepted (the picker lists `.xlsx` regardless), and a batch it marks
 * `failed` is shown here with its sentence rather than as a screen of its own.
 */
import { useNavigate } from 'react-router-dom';
import { Loading } from '../components/primitives.tsx';
import { LoadError, UploadPanel } from '../components/import.tsx';
import type { ImportConfig } from '../lib/api.ts';
import { useImportIntake } from '../lib/useImportIntake.ts';
import { useQuery } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';

export function ImportUploadScreen() {
  const config = useQuery<ImportConfig>('/api/imports/config');
  const navigate = useNavigate();
  const intake = useImportIntake(config.data, (id) => navigate(`/subscribers/import/${id}`));

  if (config.loading && !config.data) return <Loading label={he.shell.loading} />;
  if (!config.data) return <LoadError onRetry={config.refetch} />;

  return (
    <>
      <h1 className="import-title">{he.imports.title}</h1>
      <UploadPanel
        config={config.data} phase={intake.phase} errorText={intake.errorText}
        onFile={(f) => void intake.onFile(f)} onPaste={(t) => void intake.onPaste(t)} onRetry={intake.retry}
      />
    </>
  );
}
