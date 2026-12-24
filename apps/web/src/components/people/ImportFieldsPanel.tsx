/** apps/web/src/components/people/ImportFieldsPanel.tsx — in the import review: cells that could not be read, and a separate click that updates people already on the list. */
import { useRef, useState } from 'react';
import { Button } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { api, type ImportBatch } from '../../lib/api.ts';
import { peopleError, type FieldList } from '../../lib/people.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useMe, useQuery, useToast } from '../../lib/hooks.tsx';
import { people as t } from '../../i18n/index.ts';

export function ImportFieldsPanel({ batch, onBatch }: { batch: ImportBatch; onBatch: () => void }) {
  const owner = useMe().user.role === 'owner';
  const toast = useToast();
  const mapped = (batch.mapping?.fields ?? []).length > 0;
  const fields = useQuery<FieldList>(mapped ? '/api/subscriber-fields' : null).data?.fields ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const issues = Object.entries(batch.fieldIssues ?? {}).filter(([, n]) => n > 0);
  const existing = batch.counts['already_on_list'] ?? 0;
  if (!mapped) return null;
  const update = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await api<{ people: number }>(`/api/imports/${batch.id}/update-existing`, { method: 'POST', body: { reviewDigest: batch.reviewDigest } });
      toast(t.importing.existingDone(out.people)); onBatch();
    } catch (err) { setError(peopleError(err)); onBatch(); } finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <>
      {issues.length > 0 ? (
        <InfoStrip tone="warn">
          {issues.map(([id, n]) => <p key={id}>{t.importing.issues(fields.find((f) => f.id === id)?.name ?? t.missingField, n)}</p>)}
          <p>{t.importing.issuesHelp}</p>
        </InfoStrip>
      ) : null}
      {owner && existing > 0 ? (
        <section className="import-existing" aria-labelledby="existing-h">
          <h2 id="existing-h">{t.importing.existingTitle(existing)}</h2>
          <p>{batch.fieldsUpdatedAt ? t.importing.existingWas(formatDateTime(batch.fieldsUpdatedAt)) : t.importing.existingBody}</p>
          {batch.fieldsUpdatedAt ? null : <Button variant="secondary" size="sm" loading={busy} onClick={() => void update()}>{t.importing.existingAction}</Button>}
          {error ? <p className="field__error" role="alert">{error}</p> : null}
        </section>
      ) : null}
    </>
  );
}
