/**
 * apps/web/src/pages/FileLog.tsx — §2.7's global `יומן קבצים`.
 *
 * The same ledger as the file's own tab, across every file. It is reachable two ways because the
 * question it answers ("did this reach only the people I meant?") gets asked both about one file
 * and about the whole account.
 */
import { useState } from 'react';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { FilterChips } from '../components/data.tsx';
import { ErrorState } from '../components/primitives.tsx';
import { FileLedgerTable } from './FileDetail.tsx';
import { main as he } from '../i18n/index.ts';
import { formatNumber } from '../lib/format.ts';
import type { FileLedger } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';

type LedgerFilter = 'all' | 'sent' | 'pending' | 'denied';

export function FileLogScreen() {
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const ledger = useQuery<FileLedger>(
    `/api/file-log${filter === 'all' ? '' : `?decision=${filter}`}`);

  return (
    <>
      <ScreenHeader title={he.files.globalLogTitle} />

      {ledger.data ? (
        <p className="report-headline">
          {he.interpolate(he.files.auditHeadline, {
            fileName: he.files.globalLogTitle,
            recipients: formatNumber(ledger.data.summary.recipients),
            denied: formatNumber(ledger.data.summary.denied),
          }).join('')}
        </p>
      ) : null}

      <InfoStrip>{he.files.auditExplainer}</InfoStrip>

      <FilterChips<LedgerFilter>
        ariaLabel={he.files.globalLogTitle}
        active={filter}
        onSelect={setFilter}
        items={[
          { key: 'all', label: he.files.auditFilters.all },
          { key: 'sent', label: he.files.auditFilters.sent },
          { key: 'pending', label: he.files.auditFilters.pending },
          { key: 'denied', label: he.files.auditFilters.denied },
        ]}
      />

      {ledger.error ? (
        <ErrorState title={he.errors.loadFailed} onRetry={ledger.refetch} retryLabel={he.errors.retry} />
      ) : null}

      <FileLedgerTable ledger={ledger.data} loading={ledger.loading} showFileName />
    </>
  );
}
