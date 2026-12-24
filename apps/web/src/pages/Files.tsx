/**
 * apps/web/src/pages/Files.tsx — the file list and upload (UX §2.6, visual §4.18).
 *
 * Upload is a single request (`POST /api/files`, `lib/api.ts`'s `uploadFile`) — the server does
 * not stream per-step progress — so the three-step narration is rendered honestly rather than
 * staged: step 1 shows `running` while the request is in flight, and all three steps land at
 * once, with their REAL final state, the moment the response arrives. No `setTimeout` sequence
 * pretends steps 2 and 3 happened one after another; that would be exactly the "faked rhythm of a
 * pipeline the owner is being asked to trust" §4.13/§4.18 rule out for the self-test narration.
 *
 * Partial success (`steps.publicLink !== 'ok'`) is rendered as a MIXED list — two checks and one
 * warning triangle — never collapsed into a single failure or success (§2.6). Two shapes of
 * "not ok", read from the upload response and never guessed:
 *   - `skipped_disabled` — the filtered-internet lane is switched off for this tenant. Not a
 *     transient error, so no promise of a retry.
 *   - `failed` — a transient error preparing the lane. The file and Button B are unaffected.
 *
 * The file DETAIL screen (the two-button block, the audience explanation, the ledger) is the
 * substantive half of §2.6 and lives in `FileDetail.tsx`.
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { FilesSubnav } from '../components/subnav.tsx';
import { ApproveFile, WaitingChip } from '../components/fileApproval.tsx';
import { FileListTools, FileRowActions } from '../components/fileActions.tsx';
import { StepNarration, type NarrationStep } from '../components/narration.tsx';
import { DriveSourceBadge, shouldShowDriveSourceBadge } from '../components/drive.tsx';
import { IconUpload } from '../components/icons.tsx';
import { main as he } from '../i18n/index.ts';
import { pictures as picturesWords_ } from '../i18n/index.ts';
const { files: hf } = picturesWords_;
import { account as accountWords_ } from '../i18n/index.ts';
const { fileWaiting } = accountWords_;
import { formatBytes, formatDateTime, plural } from '../lib/format.ts';
import { api, uploadFile, type FilesListResponse, type FileSummary, type UploadResult } from '../lib/api.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';

type UploadState =
  | { phase: 'idle' }
  | { phase: 'uploading' }
  | { phase: 'done'; result: UploadResult }
  | { phase: 'error' };

export function FilesScreen() {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [hidden, setHidden] = useState(false);
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 250); return () => clearTimeout(t); }, [typed]);
  const query = new URLSearchParams({ ...(q ? { q } : {}), ...(hidden ? { hidden: '1' } : {}) }).toString();
  const may = useAccess();
  const list = useQuery<FilesListResponse>(`/api/files${query ? `?${query}` : ''}`);
  const [extra, setExtra] = useState<FileSummary[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  useEffect(() => { setExtra([]); }, [list.data]);
  const rows = [...new Map([...(list.data?.files ?? []), ...extra].map((f) => [f.id, f])).values()];
  const total = list.data?.total ?? rows.length;
  const loadMore = async () => {
    setMoreBusy(true); setMoreFailed(false);
    try { const next = await api<FilesListResponse>(`/api/files?${query ? `${query}&` : ''}offset=${rows.length}`); setExtra((x) => [...x, ...next.files]); }
    catch { setMoreFailed(true); } finally { setMoreBusy(false); }
  };
  const [upload, setUpload] = useState<UploadState>({ phase: 'idle' });
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const startUpload = async (file: File) => {
    setUpload({ phase: 'uploading' });
    try {
      const result = await uploadFile(file);
      setUpload({ phase: 'done', result });
      list.refetch();
    } catch {
      setUpload({ phase: 'error' });
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) void startUpload(file);
  };

  // UX §4.1's whole gating rule: the badge column exists at all only for a tenant that has ever
  // connected a Drive account — a tenant who has never touched the feature sees no new column.
  const showDriveBadge = shouldShowDriveSourceBadge(list.data?.driveEverConnected);

  const columns: Column<FileSummary>[] = [
    {
      key: 'name', header: he.files.columns.name, primary: true, stackedAs: 'headline',
      cell: (row) => (
        <><Link to={`/files/${row.id}`} className="cell-link">
          {/* A Hebrew filename can contain a straight `"` (`מערכת שעות תשפ"ז.pdf`) and can mix
              scripts; dir="auto" resolves each one, and no smart-quote transform runs anywhere
              in this app (visual §1.6) because it would corrupt a name we print as evidence. */}
          <UserText value={row.name} />
        </Link>{row.waiting ? <> <WaitingChip /></> : null}</>
      ),
    },
    ...(showDriveBadge ? [{
      // Same shape as `Subscribers.tsx`'s status column: a real header on desktop, `beneath` the
      // filename headline on the phone stacked list (UX §7 note 2) — never a truncated column,
      // per the badge's own closed-set rule ("the word is never omitted").
      key: 'driveSource', header: he.files.columns.driveSource, stackedAs: 'beneath' as const,
      cell: (row: FileSummary) => (row.driveSource ? <DriveSourceBadge source={row.driveSource} /> : null),
    }] : []),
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

  const uploadSteps = (result: UploadResult): NarrationStep[] => (result.steps.requestAddress === 'waiting' ? [
    { key: 'stored', label: he.files.uploadStep1, state: 'done' },
    { key: 'publicLink', label: fileWaiting.link, state: 'pending', note: fileWaiting.later },
    { key: 'requestAddress', label: fileWaiting.address, state: 'pending', note: fileWaiting.later },
  ] : [
    { key: 'stored', label: he.files.uploadStep1, state: 'done' },
    {
      key: 'publicLink', label: he.files.uploadStep2,
      state: result.steps.publicLink === 'ok' ? 'done' : 'failed',
      ...(result.steps.publicLink === 'ok' ? {} : {
        note: result.steps.publicLink === 'skipped_disabled' ? he.files.publicLinkOff : he.files.readyEmailOnly,
      }),
    },
    { key: 'requestAddress', label: he.files.uploadStep3, state: 'done' },
  ]);

  return (
    <>
      <ScreenHeader
        title={he.files.title}
        actions={may.fileLog ? <Link to="/file-log" className="btn btn--secondary btn--sm">{he.files.globalLogTitle}</Link> : undefined}
      />

      <FilesSubnav />

      {upload.phase === 'idle' ? (
        <div
          className={`dropzone${dragOver ? ' is-active' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        >
          <IconUpload size={24} />
          <p className="dropzone__hint">
            {he.files.uploadDropHint} <span className="muted">{he.files.uploadOr}</span>
          </p>
          <Button variant="secondary" onClick={() => inputRef.current?.click()}>
            {he.files.uploadPick}
          </Button>
          <input
            ref={inputRef} type="file" className="visually-hidden" aria-label={he.files.upload}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void startUpload(file);
            }}
          />
        </div>
      ) : null}

      {upload.phase === 'uploading' ? (
        <StepNarration steps={[
          { key: 'stored', label: he.files.uploadStep1, state: 'running' },
          { key: 'publicLink', label: he.files.uploadStep2, state: 'pending' },
          { key: 'requestAddress', label: he.files.uploadStep3, state: 'pending' },
        ]}
        />
      ) : null}

      {upload.phase === 'done' ? (
        <div className="card">
          <StepNarration steps={uploadSteps(upload.result)} />
          <p className="narration__done">{upload.result.steps.requestAddress === 'waiting' ? fileWaiting.uploaded : he.files.uploadDone}</p>
          <div className="row-actions">
            <Link to={`/files/${upload.result.file.id}`} className="btn btn--primary btn--sm">
              {he.files.viewFile}
            </Link>
            <Button variant="secondary" size="sm" onClick={() => setUpload({ phase: 'idle' })}>
              {he.files.uploadAnother}
            </Button>
          </div>
        </div>
      ) : null}

      {upload.phase === 'error' ? (
        <ErrorState
          title={he.files.uploadFailed}
          onRetry={() => setUpload({ phase: 'idle' })}
          retryLabel={he.errors.retry}
        />
      ) : null}

      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? (
        <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} />
      ) : null}

      {list.data && (total > 0 || q !== '' || hidden) ? <FileListTools typed={typed} onTyped={setTyped} hidden={hidden} onHidden={setHidden} /> : null}

      {list.data && rows.length === 0 ? (
        q !== '' ? <EmptyState title={hf.noMatch} /> : hidden ? <EmptyState title={hf.hiddenEmpty} />
          : (
            <EmptyState
              title={he.empty.files.title} body={he.empty.files.body}
              action={<Button variant="quiet" size="sm" onClick={() => setHidden(true)}>{hf.hidden}</Button>}
            />
          )
      ) : null}

      {rows.length > 0 ? (
        <DataTable
          caption={he.files.title}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          actions={(row) => <><ApproveFile file={row} onChanged={list.refetch} /><FileRowActions file={row} onChanged={list.refetch} /></>}
        />
      ) : null}
      {rows.length < total ? <Button variant="secondary" loading={moreBusy} onClick={() => void loadMore()}>{hf.more}</Button> : null}
      {moreFailed ? <p role="alert" className="field__error">{he.errors.loadFailed}</p> : null}
    </>
  );
}
