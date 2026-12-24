/**
 * apps/web/src/pages/ImportBatch.tsx — `/subscribers/import/:importId`: one screen that renders
 * whichever step the batch is in (mapping, review, saved/held, progress, halted, expired).
 *
 * The server's `status` is the only source of truth for the step (`phaseOf`); the screen keeps
 * no copy of it beyond the last response, and refetches after every action so a second tab or a
 * background job (parse finished, halt, expiry) is picked up. Two clicks exist, as the API has
 * them: `ready` (records the owner's attestation) then `commit`; they are one button while commit
 * is on, and the same button saves the list while it is off (doc 21 §7.7).
 */
import { ImportStalled } from '../components/ImportStalled.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../components/primitives.tsx';
import { InfoStrip } from '../components/status.tsx';
import {
  ApprovalWaitView, CancelledView, ExpiredView, FailedBatch, GroupsPanel, HeldView, JumpBar, LoadError, MappingTable, Pager,
  PermissionBlock, ProcessingView, ProgressView, ReviewSummary, RowsSearch, RowsTable, RowsTabs, type RowsTabKey,
} from '../components/import.tsx';
import { api, ApiError, type GroupEntry, type ImportBatch, type ImportConfig, type ImportRow, type ImportRowsPage } from '../lib/api.ts';
import {
  ALL_NOT_IMPORTED, DEFAULT_PENDING_TTL_DAYS, EMPTY_ATTESTATION, commitReady, defaultPost, describeFailureCode,
  describeImportError, fill, heldText, importedCount, importText, isPasted, inviteGraceMinutes,
  mappingFromRoles, notImportedChips, notImportedCount, phaseOf, pollMsFor, rolesFromMapping,
  submitReview, type Attestation, type HeldCause, type MappingError, type Role, type SubmitOutcome,
} from '../lib/importFlow.ts';
import { formatDateTime } from '../lib/format.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { people as hp } from '../i18n/index.ts';
import { CreateFieldDialog } from '../components/people/FieldDialogs.tsx';
import { ImportFieldsPanel } from '../components/people/ImportFieldsPanel.tsx';
import type { FieldList } from '../lib/people.ts';

export function ImportBatchScreen() {
  const { importId = '' } = useParams();
  const config = useQuery<ImportConfig>('/api/imports/config');
  const [phaseForPoll, setPhaseForPoll] = useState<number | undefined>(undefined);
  const query = useQuery<ImportBatch>(`/api/imports/${importId}`, phaseForPoll ? { pollMs: phaseForPoll } : {});
  const [local, setLocal] = useState<ImportBatch | null>(null);
  // Why a saved list was not sent: the server's refusal, kept across the step change.
  const [held, setHeld] = useState<{ cause: HeldCause; detail: Record<string, unknown> } | null>(null);

  // The query is the baseline; an action's response replaces it at once, and the next fetch wins.
  const [sample, setSample] = useState<string[][] | undefined>(undefined);
  useEffect(() => {
    if (query.data) { setLocal(query.data); if (query.data.sample) setSample(query.data.sample); }
  }, [query.data]);
  const localRef = useRef<ImportBatch | null>(null);
  localRef.current = local;
  const batch = local ?? query.data;
  // An action's answer is the newest state there is: it replaces the local copy, drops any poll
  // still in flight (CR-3), and carries its own sample so a re-decoded file never shows the old
  // columns (QA F-1). A new encoding with no sample in the answer clears it until the poll brings one.
  const { supersede } = query;
  const applyBatch = useCallback((b: ImportBatch) => {
    supersede();
    const prev = localRef.current;
    if (b.sample) setSample(b.sample);
    else if (prev && prev.encodingOverride !== b.encodingOverride) setSample(undefined);
    setLocal(b);
  }, [supersede]);
  const phase = batch ? phaseOf(batch) : null;
  const waiting = Boolean(batch?.waitingForApprovalSince);
  useEffect(() => { setPhaseForPoll(phase ? pollMsFor(phase, waiting) : undefined); }, [phase, waiting]);

  if (query.loading && !batch) return <Loading label={he.shell.loading} />;
  if (!batch) {
    if (query.error?.isNotFound) {
      return <ErrorState title={he.errors.notFound} />;
    }
    return <LoadError onRetry={query.refetch} />;
  }
  const cfg = config.data;
  const ctx = { maxRows: cfg?.maxRows ?? 0, maxBytes: cfg?.maxBytes ?? 0, xlsxEnabled: cfg?.xlsxEnabled ?? false };

  if (batch.stalled) return <ImportStalled batch={batch} onBatch={applyBatch} />;
  switch (phaseOf(batch)) {
    case 'processing': return <ProcessingView pasted={isPasted(batch.source)} />;
    case 'failed': return <FailedAgain code={batch.errorCode} ctx={{ ...ctx, pasted: isPasted(batch.source) }} pasted={isPasted(batch.source)} />;
    case 'mapping': return <MappingStep key={`${batch.id}:${batch.encodingOverride}`} batch={batch} sample={sample} onBatch={applyBatch} />;
    case 'review': return <ReviewStep batch={batch} config={cfg ?? null} sample={sample} onBatch={applyBatch} onReload={query.refetch} onHeld={(cause, detail) => setHeld({ cause, detail })} />;
    case 'ready': return <ReadyStep batch={batch} held={held} onHeld={(cause, detail) => setHeld({ cause, detail })} onBatch={applyBatch} onReload={query.refetch} />;
    case 'progress': case 'halted':
      return (
        <ProgressView
          batch={batch} stagedTtlDays={cfg?.pendingTtlDays ?? DEFAULT_PENDING_TTL_DAYS}
          lastLoadFailed={Boolean(query.error && query.data)}
        />
      );
    case 'expired': return <ExpiredView stagedTtlHours={cfg?.stagedTtlHours ?? null} />;
    case 'cancelled': return <CancelledView pasted={isPasted(batch.source)} />;
  }
}

function FailedAgain({ code, ctx, pasted }: { code: string | null; ctx: { maxRows: number; maxBytes: number; xlsxEnabled: boolean; pasted?: boolean }; pasted: boolean }) {
  const navigate = useNavigate();
  return <FailedBatch pasted={pasted} message={describeFailureCode(code, ctx)} onAgain={() => navigate('/subscribers/import')} />;
}

// ---------------------------------------------------------------------------------------------
// Step 2: mapping
// ---------------------------------------------------------------------------------------------

function MappingStep({ batch, sample, onBatch }: { batch: ImportBatch; sample: string[][] | undefined; onBatch: (b: ImportBatch) => void }) {
  const toast = useToast();
  const [encBusy, setEncBusy] = useState(false);
  const encInFlight = useRef(false);
  const mapInFlight = useRef(false);
  const [encError, setEncError] = useState<string | null>(null);
  const headers = useMemo(() => batch.headers ?? [], [batch.headers]);
  const initial = batch.mapping ?? batch.suggestedMapping;
  const [roles, setRoles] = useState<Role[]>(() => rolesFromMapping(headers.length, initial, batch.mapping ? [] : batch.suggestedFields));
  const [edited, setEdited] = useState(false);
  const [groupName, setGroupName] = useState(batch.mapping?.groupName ?? '');
  const [error, setError] = useState<MappingError | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = useMe().user.role === 'owner';
  const fieldList = useQuery<FieldList>('/api/subscriber-fields');
  const [newFieldFor, setNewFieldFor] = useState<number | null>(null);

  const submit = async () => {
    const result = mappingFromRoles(roles, groupName);
    if (!result.ok) { setError(result.error); return; }
    if (mapInFlight.current) return;
    mapInFlight.current = true;
    setError(null); setServerError(null); setBusy(true);
    try {
      onBatch(await api<ImportBatch>(`/api/imports/${batch.id}/mapping`, { method: 'POST', body: result.mapping }));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'field_not_found') { fieldList.refetch(); setServerError(hp.importing.mappingGone); return; }
      setServerError(err instanceof ApiError && err.status === 400 ? he.imports.mappingFailed : describeImportError(err));
    } finally { mapInFlight.current = false; setBusy(false); }
  };

  // A pasted list has no header row to interpret: when the server's own suggestion fits, take it
  // and go straight to review (doc 21 §5.5). A failure falls back to the table below.
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || batch.source === 'file_csv' || batch.source === 'file_xlsx' || batch.mapping || !batch.suggestedMapping) return;
    auto.current = true;
    void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (busy && auto.current && !serverError) return <Loading label={he.shell.loading} />;

  const setRole = (i: number, role: Role) => { setEdited(true); setError(null); setRoles((prev) => prev.map((r, idx) => (idx === i ? role : r))); };
  return (
    <>
    <MappingTable
      fields={fieldList.data?.fields} onNewField={owner && fieldList.data && fieldList.data.fields.length < fieldList.data.max ? setNewFieldFor : undefined}
      pasted={isPasted(batch.source)}
      headers={headers} roles={roles} autoDetected={!edited && !batch.mapping && Boolean(batch.suggestedMapping)}
      error={error}
      onRole={setRole}
      groupName={groupName} onGroupName={(v) => { setGroupName(v); setError(null); }}
      hasGroupColumn={roles.includes('group')}
      busy={busy} serverError={serverError} onContinue={() => void submit()}
      sample={sample} sheetCount={batch.sheetCount}
      encoding={batch.source === 'file_csv' && (batch.detectedEncoding === 'utf-8' || batch.detectedEncoding === 'windows-1255') ? {
        value: batch.encodingOverride ?? batch.detectedEncoding, busy: encBusy, error: encError,
        onChange: (value) => {
          if (encInFlight.current) return;
          encInFlight.current = true;
          setEncBusy(true); setEncError(null);
          api<ImportBatch>(`/api/imports/${batch.id}/encoding`, { method: 'POST', body: { encoding: value } })
            .then((b) => { toast(he.imports.encodingChanged); onBatch(b); })
            .catch((err) => setEncError(describeImportError(err)))
            .finally(() => { encInFlight.current = false; setEncBusy(false); });
        },
      } : undefined}
    />
    <CreateFieldDialog
      open={newFieldFor !== null} suggested={newFieldFor === null ? '' : (headers[newFieldFor] ?? '').slice(0, 30)} onClose={() => setNewFieldFor(null)}
      onCreated={(f) => { if (newFieldFor !== null) setRole(newFieldFor, `field:${f.id}`); setNewFieldFor(null); toast(hp.fields.created(f.name)); fieldList.refetch(); }}
    />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 3: review + permission
// ---------------------------------------------------------------------------------------------

function ReviewStep({
  batch, config, sample, onBatch, onReload, onHeld,
}: {
  batch: ImportBatch; config: ImportConfig | null; sample: string[][] | undefined; onBatch: (b: ImportBatch) => void; onReload: () => void;
  onHeld: (cause: HeldCause, detail: Record<string, unknown>) => void;
}) {
  const me = useMe();
  const toast = useToast();
  const navigate = useNavigate();
  const pasted = isPasted(batch.source);
  const t = importText(pasted);
  const imported = importedCount(batch.counts);
  const chips = notImportedChips(batch.counts, pasted);
  const [tab, setTab] = useState<RowsTabKey>(imported === 0 && chips.length > 0 ? 'notImported' : 'imported');
  const [cls, setCls] = useState<string>(chips[0]?.key ?? ALL_NOT_IMPORTED);
  const [page, setPage] = useState(1);
  const [searchText, setSearchText] = useState('');
  const [q, setQ] = useState('');
  const [busyRows, setBusyRows] = useState<ReadonlySet<number>>(new Set());
  const inFlight = useRef(new Set<string>());
  // Row toggles run one after another (Critic 71 m-4): each answer carries the digest after ITS change, so two in flight
  // could land out of order and leave a stale digest (and an attestation reset the owner cannot explain).
  const rowQueue = useRef<Promise<void>>(Promise.resolve());
  const [rowError, setRowError] = useState<string | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [attestation, setAttestation] = useState<Attestation>(EMPTY_ATTESTATION);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [remap, setRemap] = useState(false);
  const blockRef = useRef<HTMLDivElement | null>(null);

  const activeClass = tab === 'imported' ? 'new' : (cls || chips[0]?.key || '');
  const rowsPath = activeClass
    ? `/api/imports/${batch.id}/rows?class=${encodeURIComponent(activeClass)}&page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`
    : null;
  const rows = useQuery<ImportRowsPage>(rowsPath);
  // The digest moves with every exclusion and group change, so the groups are read per digest.
  const hasGroupColumn = batch.mapping?.group !== null && batch.mapping?.group !== undefined;
  const groups = useQuery<{ groups: GroupEntry[] }>(hasGroupColumn ? `/api/imports/${batch.id}/groups?d=${batch.reviewDigest ?? ''}` : null);

  if (remap) return <MappingStep batch={{ ...batch, status: 'staged' }} sample={sample} onBatch={(b) => { setRemap(false); onBatch(b); }} />;

  const toggleRow = (row: ImportRow): Promise<void> => {
    const key = `row:${row.rowNo}`;
    if (inFlight.current.has(key)) return Promise.resolve();
    inFlight.current.add(key);
    setBusyRows((prev) => new Set(prev).add(row.rowNo)); setRowError(null);
    const run = async () => {
      try {
        onBatch(await api<ImportBatch>(`/api/imports/${batch.id}/exclude`, { method: 'POST', body: { rowNo: row.rowNo, excluded: !row.excluded } }));
        rows.refetch();
      } catch (err) {
        const stale = err instanceof ApiError && err.status === 409;
        setRowError(stale ? he.imports.excludeStale : he.imports.excludeFailed);
        if (stale) onReload();
      } finally {
        inFlight.current.delete(key);
        setBusyRows((prev) => { const next = new Set(prev); next.delete(row.rowNo); return next; });
      }
    };
    const next = rowQueue.current.then(run);
    rowQueue.current = next;
    return next;
  };

  const toggleGroup = async (value: string, include: boolean) => {
    if (inFlight.current.has('groups')) return;
    inFlight.current.add('groups');
    setGroupBusy(true); setGroupError(null);
    const skip = (groups.data?.groups ?? []).filter((g) => (g.value === value ? !include : g.skipped)).map((g) => g.value);
    try {
      onBatch(await api<ImportBatch>(`/api/imports/${batch.id}/groups`, { method: 'POST', body: { skip } }));
      groups.refetch();
    } catch { setGroupError(he.imports.groupsFailed); }
    finally { inFlight.current.delete('groups'); setGroupBusy(false); }
  };

  const applySearch = () => { setQ(searchText.trim()); setPage(1); };

  const held = !batch.commitEnabled;
  const submit = async () => {
    if (inFlight.current.has('submit')) return;
    inFlight.current.add('submit');
    setBusy(true); setFailure(null); setChanged(false);
    const outcome = await submitReview(defaultPost, { batch, attestation, commitEnabled: batch.commitEnabled });
    inFlight.current.delete('submit');
    setBusy(false);
    applyOutcome(outcome);
  };
  const applyOutcome = (outcome: SubmitOutcome) => {
    switch (outcome.kind) {
      case 'imported': onBatch(outcome.batch); break;
      case 'saved_held': onHeld(outcome.cause, outcome.detail); onBatch(outcome.batch); break;
      case 'review_changed':
        if (outcome.batch) onBatch(outcome.batch);
        setChanged(true); setAttestation(EMPTY_ATTESTATION);
        break;
      case 'failed': setFailure(outcome.message); onReload(); break;
    }
  };

  const remove = async () => {
    setDeleteError(null);
    try {
      await api(`/api/imports/${batch.id}`, { method: 'DELETE' });
      toast(t.cancelledTitle);
      navigate('/subscribers');
    } catch { setDeleteError(he.imports.deleteFailed); }
  };

  return (
    <div className="section import-review">
      <div className="screen-head">
        <div className="screen-head__titles"><h1 className="import-title">{he.imports.reviewTitle}</h1></div>
        <div className="screen-head__actions">
          <Button variant="secondary" size="md" onClick={() => setRemap(true)}>{he.imports.changeMapping}</Button>
          <Button variant="destructive" size="md" onClick={() => setConfirmDelete(true)}>{t.deleteFile}</Button>
        </div>
      </div>
      <p className="footnote">
        {batch.filename ? <><bdi className="fname">{batch.filename}</bdi>{' · '}</> : null}
        {fill(t.uploadedAt, { when: formatDateTime(batch.createdAt) })}
      </p>

      <ReviewSummary batch={batch} />
      <ImportFieldsPanel batch={batch} onBatch={onReload} />
      {imported === 0 ? <InfoStrip tone="warn"><p role="status">{t.everythingExcluded}</p></InfoStrip> : null}

      <RowsTabs
        pasted={pasted}
        counts={batch.counts} rowCount={batch.rowCount} tab={tab} cls={activeClass}
        onTab={(t) => { setTab(t); setPage(1); if (t === 'notImported' && !cls) setCls(ALL_NOT_IMPORTED); }} onCls={(c) => { setCls(c); setPage(1); }}
      />
      <RowsSearch value={searchText} onChange={setSearchText} onSubmit={applySearch} active={q !== ''}
        onClear={() => { setSearchText(''); setQ(''); setPage(1); }} />
      {rowError ? <p className="field__error" role="alert">{rowError}</p> : null}
      {tab === 'notImported' && notImportedCount(batch) === 0 ? (
        <EmptyState positive title={t.allNotImportedOk} />
      ) : rows.loading && !rows.data ? <Loading label={he.imports.rowsLoading} />
        : rows.error ? (
          <ErrorState
            title={rows.error.code === 'invalid_query' ? he.imports.searchTooLong : he.imports.rowsFailed}
            onRetry={rows.refetch} retryLabel={he.errors.retry} />
        )
          : rows.data && rows.data.rows.length === 0 && q ? <EmptyState title={he.imports.searchNone} />
            : rows.data ? <RowsTable rows={rows.data.rows} mode={tab} onToggle={(r) => void toggleRow(r)} busyRows={busyRows} pasted={isPasted(batch.source)} /> : null}
      <Pager page={page} total={rows.data?.total ?? 0} onPage={setPage} pasted={pasted} />
      {tab === 'notImported' && activeClass === 'not_invitable' ? <p className="footnote">{t.notInvitableFootnote}</p> : null}

      {hasGroupColumn && groups.data ? <GroupsPanel pasted={pasted} groups={groups.data.groups} busy={groupBusy} error={groupError} onToggle={(v, on) => void toggleGroup(v, on)} /> : null}

      {changed ? (
        <InfoStrip tone="warn">
          <p role="alert" className="import-strip__title">{he.imports.reviewChanged}</p>
          <Button variant="secondary" size="sm" onClick={() => { setChanged(false); onReload(); }}>{he.imports.recheck}</Button>
        </InfoStrip>
      ) : null}

      <PermissionBlock
        pasted={pasted}
        count={imported} held={held} attestation={attestation} onChange={setAttestation}
        busy={busy} failure={failure} onSubmit={() => void submit()} onCancel={() => navigate('/subscribers')}
        displayName={me.tenant.displayName} fullDeclaration={config?.attestationText ?? ''}
        graceMinutes={inviteGraceMinutes(config)} plan={batch.invites?.plan ?? null} blockRef={blockRef}
      />
      <JumpBar imported={imported} notImported={notImportedCount(batch)} target={blockRef} />

      <Modal
        open={confirmDelete} title={t.deleteConfirmTitle} onClose={() => setConfirmDelete(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>{he.imports.cancel}</Button>
            <Button variant="destructive" onClick={() => void remove()}>{t.deleteFile}</Button>
          </>
        )}
      >
        <p>{he.imports.deleteConfirmBody}</p>
        {deleteError ? <p className="field__error" role="alert">{deleteError}</p> : null}
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// status `ready`: the list is saved; either awaiting the second click, or held
// ---------------------------------------------------------------------------------------------

function ReadyStep({
  batch, held, onHeld, onBatch, onReload,
}: {
  batch: ImportBatch; held: { cause: HeldCause; detail: Record<string, unknown> } | null;
  onHeld: (cause: HeldCause, detail: Record<string, unknown>) => void;
  onBatch: (b: ImportBatch) => void; onReload: () => void;
}) {
  // Waiting for our approval is the server's to say (`waitingForApprovalSince`). Any other refusal is lost on a reload; with the flag off the cause is known, otherwise the list is
  // simply waiting for its second click.
  const cause: HeldCause | null = (held && held.cause !== 'trial' ? held.cause : null) ?? (batch.commitEnabled ? null : 'flag_off');
  const detail = held?.detail ?? {};
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const commitInFlight = useRef(false);
  const commit = useCallback(async () => {
    if (commitInFlight.current) return;
    commitInFlight.current = true;
    setBusy(true); setFailure(null);
    const outcome = await commitReady(defaultPost, batch);
    commitInFlight.current = false;
    setBusy(false);
    if (outcome.kind === 'imported') onBatch(outcome.batch);
    else if (outcome.kind === 'saved_held') { onHeld(outcome.cause, outcome.detail); onBatch(outcome.batch); }
    else if (outcome.kind === 'review_changed') { setFailure(he.imports.reviewChanged); onReload(); }
    else { setFailure(outcome.message); onReload(); }
  }, [batch, onBatch, onHeld, onReload]);

  if (batch.waitingForApprovalSince) return <ApprovalWaitView batch={batch} />;
  const text = cause ? heldText(cause, detail, importedCount(batch.counts), isPasted(batch.source)) : he.imports.listSavedAwaitingCommit;
  return (
    <HeldView
      batch={batch} text={text} canCommit={batch.commitEnabled && cause === null}
      busy={busy} failure={failure} onCommit={() => void commit()}
    />
  );
}
