/**
 * apps/web/src/pages/Files.tsx — the file list (UX §2.6).
 *
 * Upload is Phase 5's, so this screen says so rather than showing an `[+ העלאת קובץ]` button that
 * does nothing — §4.1: "never a bare disabled button; the reason must be visible in text next to
 * it". Everything else §2.6 asks for is here, and the file DETAIL screen (the two-button block,
 * the audience explanation, the ledger) is the substantive half.
 */
import { Link } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import * as he from '../i18n/he.ts';
import { formatBytes, formatDateTime, plural } from '../lib/format.ts';
import type { FileSummary } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';

export function FilesScreen() {
  const list = useQuery<{ files: FileSummary[] }>('/api/files');

  const columns: Column<FileSummary>[] = [
    {
      key: 'name', header: he.files.columns.name, primary: true, stackedAs: 'headline',
      cell: (row) => (
        <Link to={`/files/${row.id}`} className="cell-link">
          {/* A Hebrew filename can contain a straight `"` (`מערכת שעות תשפ"ז.pdf`) and can mix
              scripts; dir="auto" resolves each one, and no smart-quote transform runs anywhere
              in this app (visual §1.6) because it would corrupt a name we print as evidence. */}
          <UserText value={row.name} />
        </Link>
      ),
    },
    {
      key: 'size', header: he.files.columns.size,
      cell: (row) => <span className="num">{formatBytes(row.sizeBytes)}</span>,
    },
    {
      key: 'uploadedAt', header: he.files.columns.uploadedAt,
      cell: (row) => <span className="num">{formatDateTime(row.createdAt)}</span>,
    },
    {
      key: 'recipients', header: he.files.columns.recipients,
      cell: (row) => (row.recipientCount > 0
        ? plural(row.recipientCount, he.files.recipientsCount)
        : <span className="muted">—</span>),
    },
  ];

  return (
    <>
      <ScreenHeader
        title={he.files.title}
        actions={<Link to="/file-log" className="btn btn--secondary btn--sm">{he.files.globalLogTitle}</Link>}
      />

      {/* The reason, in text, instead of a control that does nothing. */}
      <InfoStrip>{he.files.uploadNotBuilt}</InfoStrip>

      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? (
        <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} />
      ) : null}

      {list.data && list.data.files.length === 0 ? (
        <EmptyState title={he.empty.files.title} body={he.empty.files.body} />
      ) : null}

      {list.data && list.data.files.length > 0 ? (
        <DataTable
          caption={he.files.title}
          columns={columns}
          rows={list.data.files}
          rowKey={(row) => row.id}
        />
      ) : null}
    </>
  );
}
