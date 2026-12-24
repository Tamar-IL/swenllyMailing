/**
 * apps/web/src/pages/FileDetail.tsx — UX §2.6 and §2.7.
 *
 * Region 1 is the product's signature artifact: **the block, ready to paste.** It is the primary
 * object on the screen, rendered exactly as it will look, with one dominant action. Five rules
 * from §3.1 govern it and they are implemented in `buildPasteBlock` / `<PasteBlock>`:
 *
 *   1. the URL is printed IN FULL as visible text, never `[לחצו כאן]`;
 *   2. "השיבו להודעה הזו" is the primary email-only affordance, because Reply is the one control
 *      that exists in every client and needs no domain;
 *   3. the request address is printed as text as well as being a `mailto:`;
 *   4. the audience labels describe the person's situation, never the technology — "Zoho" and
 *      "Drive" appear nowhere, which is also what makes ADV3's lane swap a config change;
 *   5. the order is fixed: filtered-internet first, email-only second, and both always present.
 *
 * Region 3 is AC-F7's ledger, embedded as the file's own tab, with `ביטול גישה` offered ONLY on
 * a live Drive share — §8 concern 7: an attachment genuinely cannot be recalled, and an owner who
 * believes they revoked a file they in fact emailed is a trust failure waiting to happen.
 */
import { Link, useParams } from 'react-router-dom';
import { useState } from 'react';
import { Machine, UserText } from '../lib/bidi.tsx';
import {
  Button, CopyButton, EmptyState, ErrorState, Loading,
} from '../components/primitives.tsx';
import { DataTable, FilterChips, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { buildPasteBlock, PasteBlock, ReleaseVerdict, VerificationVerdict } from '../components/evidence.tsx';
import { FileWaits, WaitingChip } from '../components/fileApproval.tsx';
import { DriveSourceBadge, shouldShowDriveSourceBadge } from '../components/drive.tsx';
import { main as he } from '../i18n/index.ts';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format.ts';
import type { FileDetail, FileLedger, FileLedgerRow } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';

type LedgerFilter = 'all' | 'sent' | 'pending' | 'denied';

export function FileDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const may = useAccess();
  const [filter, setFilter] = useState<LedgerFilter>('all');

  // `driveEverConnected` mirrors `FilesListResponse`'s own additive field (UX §4.1's gating rule
  // applied to this screen too, per §4.2 "the badge from §4.1 repeats") — a sibling field on the
  // detail wrapper rather than duplicated per-row on `FileDetail`, same reasoning as the list.
  const detail = useQuery<{ file: FileDetail; summary: FileLedger['summary']; driveEverConnected: boolean }>(
    id ? `/api/files/${id}` : null);
  const ledger = useQuery<FileLedger>(
    id && may.fileLog ? `/api/files/${id}/recipients${filter === 'all' ? '' : `?decision=${filter}`}` : null);

  if (detail.loading && !detail.data) return <Loading label={he.shell.loading} />;
  if (detail.error) {
    return detail.error.isNotFound
      ? <ErrorState title={he.errors.notFound} />
      : <ErrorState title={he.errors.loadFailed} onRetry={detail.refetch} retryLabel={he.errors.retry} />;
  }
  if (!detail.data) return null;

  const file = detail.data.file;
  const blockText = buildPasteBlock({
    fileName: file.name,
    sizeBytes: file.sizeBytes,
    publicLinkUrl: file.paths.publicLink?.url ?? null,
    requestAddress: file.paths.requestAddress?.address ?? null,
  });

  const readinessCopy = {
    ready: he.files.readyReady,
    email_only: he.files.readyEmailOnly,
    link_only: he.files.readyLinkOnly,
    none: he.files.readyNone,
  }[file.readiness];

  return (
    <>
      <ScreenHeader
        title={file.name}
        chip={file.waiting ? <WaitingChip /> : shouldShowDriveSourceBadge(detail.data.driveEverConnected) && file.driveSource
          ? <DriveSourceBadge source={file.driveSource} /> : undefined}
      />
      <p className="detail-line num">
        {formatBytes(file.sizeBytes)} · {formatDateTime(file.createdAt)}
      </p>

      {/* Partial success stated as partial — never as failure and never as success (§2.6). */}
      {file.waiting ? <FileWaits file={file} onChanged={detail.refetch} />
        : <InfoStrip tone={file.readiness === 'ready' ? 'info' : 'warn'}>{readinessCopy}</InfoStrip>}

      {/* Region 1 — the block. Not there while the file waits: it would be a block with no way to get the file. */}
      {file.waiting ? null : <Section
        title={he.files.blockTitle}
        action={(
          <>
            {may.campaigns ? <Link to={`/broadcasts/new?file=${file.id}`} className="btn btn--primary btn--sm">
              {he.files.addToBroadcast}
            </Link> : null}
            <CopyButton value={blockText} label={he.files.copyBlock}
              toastMessage={he.shell.blockCopied} />
          </>
        )}
      >
        <PasteBlock
          fileName={file.name}
          sizeBytes={file.sizeBytes}
          publicLinkUrl={file.paths.publicLink?.url ?? null}
          requestAddress={file.paths.requestAddress?.address ?? null}
        />
        <p className="preview-caption">{he.files.blockCaption}</p>
        <div className="row-actions">
          {file.paths.publicLink ? (
            <span className="with-copy">
              <span className="muted">{he.files.copyLink}</span>
              <CopyButton value={file.paths.publicLink.url} label={he.files.copyLink}
                toastMessage={he.shell.linkCopied} />
            </span>
          ) : null}
          {file.paths.requestAddress ? (
            <span className="with-copy">
              <span className="muted">{he.files.copyRequestAddress}</span>
              <CopyButton value={file.paths.requestAddress.address}
                label={he.files.copyRequestAddress} toastMessage={he.shell.copied} />
            </span>
          ) : null}
        </div>
      </Section>}

      {/* Region 2 — written for the owner so they can explain it on the phone (§3.3). */}
      <Section title={he.files.howItArrives}>
        <div className="audience-columns">
          <div>
            <h4 className="audience-columns__head">{he.files.audienceFiltered}</h4>
            <p>{he.files.howFiltered}</p>
          </div>
          <div>
            <h4 className="audience-columns__head">{he.files.audienceEmailOnly}</h4>
            <p>{he.files.howEmailOnly}</p>
          </div>
        </div>
        <p className="audience-columns__both">{he.files.howBoth}</p>
      </Section>

      {/* Region 3 — AC-F7's ledger. */}
      <Section title={he.files.auditTitle}>
        <p className="report-headline">
          {he.interpolate(he.files.auditHeadline, {
            fileName: file.name,
            recipients: formatNumber(detail.data.summary.recipients),
            denied: formatNumber(detail.data.summary.denied),
          }).join('')}
        </p>

        {/* AC-F3's security property, stated as a benefit (§2.7). */}
        <InfoStrip>{he.files.auditExplainer}</InfoStrip>

        {may.fileLog ? <><FilterChips<LedgerFilter>
          ariaLabel={he.files.auditTitle}
          active={filter}
          onSelect={setFilter}
          items={[
            { key: 'all', label: he.files.auditFilters.all },
            { key: 'sent', label: he.files.auditFilters.sent },
            { key: 'pending', label: he.files.auditFilters.pending },
            { key: 'denied', label: he.files.auditFilters.denied },
          ]}
        />

        <FileLedgerTable ledger={ledger.data} loading={ledger.loading} /></> : null}
      </Section>

      <p className="detail-back">
        <Link to="/files" className="btn btn--text btn--sm">{he.files.title}</Link>
      </p>
    </>
  );
}

export function FileLedgerTable({
  ledger, loading, showFileName,
}: { ledger: FileLedger | null; loading: boolean; showFileName?: boolean }) {
  const columns: Column<FileLedgerRow>[] = [
    {
      key: 'at', header: he.files.auditColumns.at,
      // Absolute, always — the audit trail is one of the two screens a third party may read.
      cell: (row) => <span className="num">{formatDateTime(row.at)}</span>,
    },
    ...(showFileName ? [{
      key: 'file', header: he.files.columns.name,
      cell: (row: FileLedgerRow) => (
        <Link to={`/files/${row.fileId}`} className="cell-link"><UserText value={row.fileName} /></Link>
      ),
    }] : []),
    {
      key: 'requester', header: he.files.auditColumns.requester, primary: true, stackedAs: 'headline',
      cell: (row) => <Machine value={row.requesterEmail} truncate />,
    },
    {
      key: 'identity', header: he.files.auditColumns.identity,
      // Release-UI gap list item 3: `dmarc` alone is not enough — the fail-closed interlock
      // quarantines a message regardless of its real verdict, so an `operator_release` row's REAL
      // `dmarc` can legitimately read `pass`. `authTrustBasis` is what tells the two apart; an
      // `operator_release` row NEVER gets the green verified badge, same rule as the certificate.
      cell: (row) => (row.authTrustBasis === 'operator_release'
        ? <ReleaseVerdict verdict={row.dmarc} />
        : <VerificationVerdict verdict={row.dmarc} />),
    },
    {
      key: 'decision', header: he.files.auditColumns.decision, stackedAs: 'beneath',
      cell: (row) => (
        <span
          className={`decision decision--${row.decision}`}
          title={row.decision === 'shared_drive' ? he.files.driveShareHover : undefined}
        >
          {he.files.decisions[row.decision] ?? row.decision}
        </span>
      ),
    },
    {
      key: 'note', header: he.files.auditColumns.note,
      cell: (row) => (row.note?.startsWith('copy:')
        // AC-F5's rotation, surfaced as the `עותק 2` note §2.7 asks for.
        ? he.interpolate(he.files.copyNote, { n: row.note.slice(5) }).join('')
        // Drive connection tier, UX §4.3: the fallback-delivery note — a request that was
        // fulfilled from Swenlly's Drive because the tenant's own connection was dead/paused at
        // that moment. FD-1's "never a silent failure" clause, made into a ledger row.
        : row.note === 'drive_fallback'
          ? he.drive.fallbackNote
          : <span className="muted">—</span>),
    },
  ];

  if (loading && !ledger) return <Loading label={he.shell.loading} />;
  if (!ledger) return null;
  if (ledger.rows.length === 0) {
    return <EmptyState title={he.empty.fileAudit.title} body={he.empty.fileAudit.body} />;
  }

  return (
    <DataTable
      caption={he.files.auditTitle}
      columns={columns}
      rows={ledger.rows}
      rowKey={(row) => row.id}
      actions={(row) => (
        // Offered ONLY on a live Drive share. Absent, not disabled, on an attachment row:
        // an attachment cannot be recalled and a control implying otherwise would be a lie.
        row.revocable
          ? <Button variant="quiet" size="sm" disabled disabledReason={he.files.revokeNotBuilt}>
            {he.files.revokeAccess}
          </Button>
          : null
      )}
    />
  );
}
