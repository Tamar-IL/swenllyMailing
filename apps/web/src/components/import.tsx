/**
 * apps/web/src/components/import.tsx — the presentational pieces of the FT-2 import flow
 * (doc 21 §7, visual 23 §6). Every component here takes data and callbacks and fetches nothing,
 * which is what lets the test lane render each state (it has no fetch mock; see
 * `components.test.tsx`'s header). The screens that fetch are `pages/ImportUpload.tsx`,
 * `pages/ImportBatch.tsx` and `components/manualAdd.tsx`.
 *
 * Three rules the markup keeps:
 *  - **Recipient text is isolated.** Addresses go through `<Machine>` (LTR isolate), names and
 *    file headers through `<UserText>` (`dir=auto`), so a Hebrew name beside an address cannot
 *    reorder either.
 *  - **A disabled primary says why, in text** (15 §4.1), and the reason is `aria-describedby`.
 *  - **Nothing names a person who objected or a reason an address is blocked.** The merged R1
 *    class renders one neutral sentence (`reasonText`), and the halted strip carries no names.
 */
import { sending } from '../i18n/index.ts';
import { useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { Link, Outlet } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import { Button, Checkbox, ErrorState, Field, OfflineBar, TextArea, Toast } from './primitives.tsx';
import { DataTable, FilterChips, Pair, PairGrid, Tabs, type Column } from './data.tsx';
import { InfoStrip } from './status.tsx';
import { ManualSetupButton } from './setup.tsx';
import { AssistantSlot } from './assistantSlot.tsx';
import { AssistantSkipLink } from './assistant.tsx';
import { IconChevron, IconUpload } from './icons.tsx';
import { StepNarration, type NarrationStep } from './narration.tsx';
import { main as he } from '../i18n/index.ts';
import { people as hp } from '../i18n/index.ts';
import { firstHour } from '../i18n/index.ts';
import { formatDateTime, formatNumber, formatTime, plural } from '../lib/format.ts';
import { useOnline } from '../lib/hooks.tsx';
import type { ConsentBasis, GroupEntry, ImportBatch, ImportConfig, ImportRow } from '../lib/api.ts';
import {
  attestationReason, excludedCount, fill, haltCopy, importButtonLabel, importedCount, mappingErrorText,
  importText, isPasted, notImportedChips, notImportedCount, pageCount, progressNumbers, reasonText, ttlLabel,
  type Attestation, type MappingError, type Role,
} from '../lib/importFlow.ts';

// ---------------------------------------------------------------------------------------------
// Shell: no sidebar (visual 23 §6), a top bar with the back link, and the same toast and
// offline bar the main shell has.
// ---------------------------------------------------------------------------------------------

export function ImportShell() {
  const online = useOnline();
  return (
    <div className="import-shell">
      <a className="skip-link" href="#import-main">{he.shell.skipToContent}</a>
      <AssistantSkipLink />
      <header className="import-shell__bar">
        {/* A back arrow: in RTL the unmirrored chevron points right, toward where "back" is. */}
        <Link to="/subscribers" className="btn btn--quiet btn--md">
          <IconChevron size={16} className="icon-back" />
          <span className="btn__label">{he.imports.back}</span>
        </Link>
        {/* P3-M1: "on every screen" includes the screen where an owner is most likely to be stuck. */}
        <ManualSetupButton />
      </header>
      {!online ? <OfflineBar message={he.shell.offline} /> : null}
      <main className="import-shell__main" id="import-main"><Outlet /></main>
      <AssistantSlot />
      <Toast />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Upload (visual 23 §6.1)
// ---------------------------------------------------------------------------------------------

export function limitsSentence(config: Pick<ImportConfig, 'xlsxEnabled' | 'maxRows' | 'stagedTtlHours'>): string {
  return fill(he.imports.limits, {
    fileKinds: config.xlsxEnabled ? he.imports.fileKindsCsvXlsx : he.imports.fileKindsCsv,
    maxRows: formatNumber(config.maxRows),
    ttl: ttlLabel(config.stagedTtlHours),
  });
}

export type UploadPhase = 'idle' | 'uploading' | 'error';

export function PasteForm({ text, setText, busy, onPaste, error }: { text: string; setText: (t: string) => void; busy: boolean; onPaste: (text: string) => void; error: string | null }) {
  const [empty, setEmpty] = useState(false);
  return (
    <form
      className="section import-paste"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() === '') { setEmpty(true); return; }
        onPaste(text);
      }}
    >
      <TextArea
        label={he.imports.pasteLabel} rows={8} value={text} dir="ltr" spellCheck={false} autoComplete="off"
        error={empty ? he.imports.pasteEmpty : error}
        onChange={(e) => { setText(e.currentTarget.value); setEmpty(false); }}
      />
      <p className="footnote">{he.imports.pasteNote}</p>
      <div><Button type="submit" variant="primary" size="lg" loading={busy}>{he.imports.pasteContinue}</Button></div>
    </form>
  );
}

export function UploadPanel({
  config, phase, errorText, onFile, onRetry, onPaste,
}: {
  config: Pick<ImportConfig, 'xlsxEnabled' | 'maxRows' | 'stagedTtlHours'>;
  phase: UploadPhase;
  errorText: string | null;
  onFile: (file: File) => void;
  onRetry: () => void;
  onPaste?: (text: string) => void;
}) {
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [pasteText, setPasteText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  if (phase === 'uploading') {
    return (
      <StepNarration steps={[
        { key: 'up', label: importText(mode === 'paste').step1, state: 'running' },
        { key: 'scan', label: he.imports.step2, state: 'pending' },
        { key: 'read', label: he.imports.step3, state: 'pending' },
      ]}
      />
    );
  }

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (file) onFile(file);
  };

  return (
    <div className="section">
      {phase === 'error' && errorText ? (
        <InfoStrip tone="warn">
          <p role="alert" className="import-strip__title">{errorText}</p>
          <Button variant="secondary" size="sm" onClick={onRetry}>{he.imports.tryAgain}</Button>
        </InfoStrip>
      ) : null}
      {onPaste ? (
        <Tabs<'file' | 'paste'>
          ariaLabel={he.imports.modeTabs} active={mode} onSelect={setMode}
          items={[{ key: 'file', label: he.imports.tabFile }, { key: 'paste', label: he.imports.tabPaste }]}
        />
      ) : null}
      {mode === 'paste' && onPaste ? <PasteForm text={pasteText} setText={setPasteText} busy={false} onPaste={onPaste} error={null} /> : (
      <div
        className={`dropzone import-dropzone${dragOver ? ' is-active' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setDragOver(false);
          const file = e.dataTransfer.files[0];
          if (file) onFile(file);
        }}
      >
        <IconUpload size={24} />
        <p className="dropzone__hint">
          {he.imports.uploadDropHint} <span className="muted">{he.imports.uploadOr}</span>
        </p>
        <Button variant="primary" onClick={() => inputRef.current?.click()}>{he.imports.uploadPick}</Button>
        {/* The picker accepts .xlsx whatever the flag says: the server decides (and says so). */}
        <input
          ref={inputRef} type="file" className="visually-hidden" tabIndex={-1}
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-label={he.imports.uploadPick} onChange={pick}
        />
      </div>
      )}
      {mode === 'file' ? <p className="section__description">{limitsSentence(config)}</p> : null}
    </div>
  );
}

/** A batch the server rejected or could not read (status `failed`). */
export function FailedBatch({ message, onAgain, pasted = false }: { message: string; onAgain: () => void; pasted?: boolean }) {
  return (
    <div className="section">
      <InfoStrip tone="warn">
        <p role="alert" className="import-strip__title">{message}</p>
      </InfoStrip>
      <div><Button variant="primary" onClick={onAgain}>{importText(pasted).uploadAgain}</Button></div>
    </div>
  );
}

/** `uploaded` / `parsing`: the server is reading the file in the background. */
export function ProcessingView({ pasted = false }: { pasted?: boolean }) {
  const steps: NarrationStep[] = [
    { key: 'up', label: importText(pasted).step1, state: 'done' },
    { key: 'scan', label: he.imports.step2, state: 'done' },
    { key: 'read', label: he.imports.step3, state: 'running' },
  ];
  return (
    <div className="section">
      <StepNarration steps={steps} />
      <p className="footnote">{he.imports.processingNote}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Column mapping (doc 21 §7.2, visual 23 §6.2)
// ---------------------------------------------------------------------------------------------

const ROLE_ORDER = ['email', 'name', 'group', 'skip'] as const;
const NEW_FIELD = 'new-field';

export function MappingTable({
  headers, roles, autoDetected, error, onRole, groupName, onGroupName, hasGroupColumn,
  busy, serverError, onContinue, sample, sheetCount, encoding, pasted = false, fields = [], onNewField,
}: {
  /** The owner's own fields, as more places a column can go. */
  fields?: readonly { id: string; name: string }[] | undefined;
  /** Offered to the owner only: makes a field for this column without leaving the import. */
  onNewField?: ((column: number) => void) | undefined;
  headers: readonly string[];
  roles: readonly Role[];
  /** Roles the app chose from the header names: shown, never silent. */
  autoDetected: boolean;
  error: MappingError | null;
  onRole: (index: number, role: Role) => void;
  groupName: string;
  onGroupName: (value: string) => void;
  hasGroupColumn: boolean;
  busy: boolean;
  serverError: string | null;
  onContinue: () => void;
  /** First rows of the file, from the server; absent after a remap round-trip. */
  sample?: string[][] | undefined;
  sheetCount?: number | null | undefined;
  pasted?: boolean | undefined;
  /** CSV only: the owner's way out of a mangled Hebrew file (Windows-1255 is common). */
  encoding?: { value: 'utf-8' | 'windows-1255'; onChange: (v: 'utf-8' | 'windows-1255') => void; busy: boolean; error: string | null } | undefined;
}) {
  const roleError = error && error !== 'group_name_too_long' ? mappingErrorText(error) : null;
  return (
    <div className="section">
      <h1 className="import-title">{he.imports.mappingTitle}</h1>
      <p className="section__description">{fill(he.imports.mappingIntro, { n: formatNumber(headers.length) })}</p>

      {roleError ? <p className="field__error import-error" role="alert">{roleError}</p> : null}

      <table className="import-mapping">
        <caption className="visually-hidden">{he.imports.mappingTitle}</caption>
        <thead>
          <tr>
            <th scope="col">{he.imports.columnHeader}</th>
            {sample && sample.length > 0 ? <th scope="col">{importText(pasted).sampleHeader}</th> : null}
            <th scope="col">{he.imports.roleHeader}</th>
          </tr>
        </thead>
        <tbody>
          {headers.map((header, i) => (
            <tr key={i}>
              <td><bdi dir="auto" className="import-mapping__name"><UserText value={header} /></bdi></td>
              {sample && sample.length > 0 ? (
                <td className="import-mapping__sample">
                  {sample.map((cells, r) => (
                    <div key={r} className="import-mapping__cell">
                      {(cells[i] ?? '').includes('@') ? <Machine value={cells[i]} truncate /> : <UserText value={cells[i] ?? ''} />}
                    </div>
                  ))}
                </td>
              ) : null}
              <td>
                <select
                  className="input import-mapping__select"
                  aria-label={fill(he.imports.roleLabel, { name: header })}
                  aria-required={roles[i] === 'email' || undefined}
                  aria-invalid={(error === 'no_email' || error === 'two_email') && roles[i] === 'email' ? true : undefined}
                  value={roles[i] ?? 'skip'}
                  onChange={(e) => (e.currentTarget.value === NEW_FIELD ? onNewField?.(i) : onRole(i, e.currentTarget.value as Role))}
                >
                  {ROLE_ORDER.map((role) => <option key={role} value={role}>{he.imports.roles[role]}</option>)}
                  {fields.length > 0 || onNewField ? (
                    <optgroup label={hp.importing.fieldsGroup}>
                      {fields.map((f) => <option key={f.id} value={`field:${f.id}`}>{f.name}</option>)}
                      {onNewField ? <option value={NEW_FIELD}>{hp.importing.newField}</option> : null}
                    </optgroup>
                  ) : null}
                </select>
                {autoDetected && roles[i] !== 'skip'
                  ? <span className="import-mapping__auto">{he.imports.autoDetected}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Stacked below 768px by CSS; the same selects, no second copy. */}
      {sheetCount && sheetCount > 1 ? <p className="footnote">{fill(he.imports.sheetNote, { n: sheetCount })}</p> : null}
      {encoding ? (
        <div className="import-encoding">
          <label className="field__label" htmlFor="import-encoding">{he.imports.encodingQuestion} {he.imports.encodingLabel}:</label>
          <select
            id="import-encoding" className="input" value={encoding.value} disabled={encoding.busy}
            onChange={(e) => encoding.onChange(e.currentTarget.value as 'utf-8' | 'windows-1255')}
          >
            {(['utf-8', 'windows-1255'] as const).map((k) => <option key={k} value={k}>{he.imports.encodingOptions[k]}</option>)}
          </select>
          {encoding.error ? <p className="field__error" role="alert">{encoding.error}</p> : null}
        </div>
      ) : null}
      <p className="footnote">{he.imports.discardedNote}</p>

      {!hasGroupColumn ? (
        <div className="import-groupname">
          <Field
            label={he.imports.addToGroup}
            help={he.imports.addToGroupHelp}
            error={error === 'group_name_too_long' ? he.imports.groupNameTooLong : null}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id} className="input" dir="auto" maxLength={80}
                value={groupName} onChange={(e) => onGroupName(e.currentTarget.value)}
                aria-describedby={describedBy} aria-invalid={invalid || undefined}
              />
            )}
          </Field>
        </div>
      ) : null}

      {serverError ? <p className="field__error import-error" role="alert">{serverError}</p> : null}

      <div className="import-actions">
        <Button variant="primary" size="lg" loading={busy} onClick={onContinue}>{he.imports.continueToReview}</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Review (doc 21 §7.3, visual 23 §6.3)
// ---------------------------------------------------------------------------------------------

export function ReviewSummary({ batch }: { batch: Pick<ImportBatch, 'rowCount' | 'counts'> }) {
  const yes = importedCount(batch.counts);
  const no = notImportedCount(batch);
  const out = excludedCount(batch.counts);
  return (
    <div>
      <p className="import-fromrows">{fill(he.imports.fromRows, { n: formatNumber(batch.rowCount) })}</p>
      <div className="import-tiles">
        <div className="tile tile--static">
          <span className="tile__value num">{formatNumber(yes)}</span>
          <span className="tile__label">{he.imports.importedTab}</span>
          <span className="tile__meaning">{he.imports.willReceive}</span>
        </div>
        <div className="tile tile--static">
          <span className="tile__value num">{formatNumber(no)}</span>
          <span className="tile__label">{he.imports.notImportedTab}</span>
          <span className="tile__meaning">{he.imports.willNotReceive}</span>
        </div>
      </div>
      {out > 0 ? <p className="footnote">{fill(he.imports.excludedByYou, { n: formatNumber(out) })}</p> : null}
      {/* Announced when an exclusion changes the number the primary button carries. */}
      <p className="visually-hidden" role="status" aria-live="polite">{fill(he.imports.remaining, { n: formatNumber(yes) })}</p>
    </div>
  );
}

export type RowsTabKey = 'imported' | 'notImported';

export function RowsTabs({
  counts, rowCount, tab, onTab, cls, onCls, pasted = false,
}: {
  pasted?: boolean;
  counts: Record<string, number>; rowCount: number;
  tab: RowsTabKey; onTab: (t: RowsTabKey) => void;
  cls: string; onCls: (c: string) => void;
}) {
  const chips = notImportedChips(counts, pasted);
  return (
    <div className="import-tabs">
      <Tabs
        ariaLabel={he.imports.tabsLabel} active={tab} onSelect={onTab}
        items={[
          { key: 'imported', label: he.imports.importedTab, count: importedCount(counts) },
          { key: 'notImported', label: he.imports.notImportedTab, count: notImportedCount({ rowCount, counts }) },
        ]}
      />
      {tab === 'notImported' && chips.length > 0 ? (
        <FilterChips
          ariaLabel={he.imports.chipsLabel} active={cls} onSelect={onCls}
          items={chips.map((c) => ({ key: c.key, label: `${c.label} (${c.count})` }))}
        />
      ) : null}
    </div>
  );
}

export function RowsTable({
  rows, mode, onToggle, busyRows, pasted = false,
}: { rows: ImportRow[]; mode: RowsTabKey; onToggle?: ((row: ImportRow) => void) | undefined; busyRows?: ReadonlySet<number> | undefined; pasted?: boolean }) {
  const base: Column<ImportRow>[] = [
    { key: 'row', header: he.imports.columns.row, stackedAs: 'pair', cell: (r) => <span className="num muted">{r.rowNo}</span> },
    {
      key: 'email', header: he.imports.columns.address, primary: true, stackedAs: 'headline',
      cell: (r) => <span className={r.excluded ? 'import-row--out' : undefined}><Machine value={r.email} truncate /></span>,
    },
  ];
  const columns: Column<ImportRow>[] = mode === 'imported'
    ? [
      ...base,
      {
        key: 'name', header: he.imports.columns.name,
        cell: (r) => (r.excluded
          ? <span className="import-row--out"><strong>{he.imports.excludedPrefix}</strong> <UserText value={r.name} /></span>
          : <UserText value={r.name} />),
      },
      { key: 'group', header: he.imports.columns.group, cell: (r) => <span className={r.excluded ? 'import-row--out' : undefined}><UserText value={r.group} /></span> },
    ]
    : [
      ...base,
      { key: 'reason', header: he.imports.columns.reason, stackedAs: 'beneath',
        cell: (r) => <span className="import-reason">{reasonText(r.class, r.duplicateOfRow, pasted)}</span> },
    ];
  return (
    <DataTable
      columns={columns} rows={rows} rowKey={(r) => String(r.rowNo)}
      caption={importText(pasted).rowsCaption}
      {...(mode === 'imported' && onToggle ? {
        // Visible text, labelled with the ROW NUMBER (never the address) for a screen reader (doc 21 §12).
        actions: (r: ImportRow) => (
          <button
            type="button" className="btn btn--quiet btn--sm" disabled={busyRows?.has(r.rowNo) ?? false}
            aria-label={fill(r.excluded ? he.imports.restoreRowAria : he.imports.excludeRowAria, { n: r.rowNo })}
            onClick={() => onToggle(r)}
          >
            {r.excluded ? he.imports.restoreRow : he.imports.excludeRow}
          </button>
        ),
      } : {})}
    />
  );
}

/** Search by address or name; the server limits the term to 100 characters. */
export function RowsSearch({
  value, onChange, onSubmit, onClear, active,
}: { value: string; onChange: (v: string) => void; onSubmit: () => void; onClear: () => void; active: boolean }) {
  return (
    <form className="search import-search" role="search" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <div className="field">
        <label className="field__label" htmlFor="import-search">{he.imports.searchLabel}</label>
        <input
          id="import-search" className="input input--ltr" dir="ltr" maxLength={100} value={value}
          placeholder={he.imports.searchPlaceholder} autoComplete="off" spellCheck={false}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </div>
      <Button type="submit" variant="secondary">{he.imports.searchLabel}</Button>
      {active ? <Button variant="quiet" onClick={onClear}>{he.imports.searchClear}</Button> : null}
    </form>
  );
}

/** The file's own groups: ticked = those people join that group (visual 23 §6.3). */
export function GroupsPanel({
  groups, busy, error, onToggle, pasted = false,
}: { groups: GroupEntry[]; busy: boolean; error: string | null; onToggle: (value: string, include: boolean) => void; pasted?: boolean }) {
  if (groups.length === 0) return null;
  return (
    <div className="card import-groups">
      <h2 className="card__title">{he.imports.groupsTitle}</h2>
      <p className="section__description">{fill(importText(pasted).groupsIntro, { n: formatNumber(groups.length) })}</p>
      <ul className="import-groups__list">
        {groups.map((g) => (
          <li key={g.value} className="import-groups__item">
            <Checkbox
              label={<><bdi dir="auto">{g.value}</bdi> <span className="num muted">({formatNumber(g.count)})</span></>}
              checked={!g.skipped} onChange={(on) => { if (!busy) onToggle(g.value, on); }}
            />
            {g.closed ? <p className="field__help">{he.imports.groupsClosed[g.closed]}</p> : g.existing ? <p className="field__help">{he.imports.groupsExisting}</p> : null}
            {g.reserved ? <p className="field__help">{importText(pasted).groupsReserved}</p> : null}
          </li>
        ))}
      </ul>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </div>
  );
}

/** Subscribers screen: lists that are waiting, with the two moves that matter (doc 21 §7.6/§7.7). */
export function ImportBanners({
  imports, liveCommit, onDelete,
}: { imports: ImportBatch[]; liveCommit: boolean; onDelete: (b: ImportBatch) => void }) {
  if (imports.length === 0) return null;
  return (
    <div className="import-banners">
      {imports.map((b) => {
        const n = formatNumber(b.counts['new'] ?? b.rowCount);
        const text = b.stalled ? sending.stalled.title
          : b.waitingForApprovalSince ? firstHour.approval.banner(b.counts['new'] ?? b.rowCount)
          : b.status === 'committing' ? fill(he.imports.bannerSending, { n })
          : b.status === 'ready'
            ? fill(liveCommit ? he.imports.bannerSavedLive : he.imports.bannerSaved, { n, when: b.readyExpiresAt ? formatDateTime(b.readyExpiresAt) : '' })
            : fill(he.imports.bannerWaiting, { n });
        return (
          <InfoStrip key={b.id}>
            <p>{text}</p>
            <div className="import-actions">
              <Link to={`/subscribers/import/${b.id}`} className="btn btn--secondary btn--sm">
                {b.status === 'committing' || b.waitingForApprovalSince ? he.imports.bannerView : he.imports.bannerContinue}
              </Link>
              {b.status !== 'committing' ? <Button variant="destructive" size="sm" onClick={() => onDelete(b)}>{he.imports.bannerDelete}</Button> : null}
            </div>
          </InfoStrip>
        );
      })}
    </div>
  );
}

export function Pager({
  page, total, onPage, pasted = false,
}: { page: number; total: number; onPage: (p: number) => void; pasted?: boolean }) {
  const pages = pageCount(total);
  if (pages <= 1) return null;
  // The page label is always visible, so a disabled end needs no separate reason sentence.
  return (
    <nav className="import-pager" aria-label={importText(pasted).rowsCaption}>
      <button type="button" className="btn btn--secondary btn--sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {he.imports.prev}
      </button>
      <span className="import-pager__label num">{fill(he.imports.pageOf, { k: page, n: pages })}</span>
      <button type="button" className="btn btn--secondary btn--sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {he.imports.next}
      </button>
    </nav>
  );
}

/** The verbatim `import_invite` mail (doc 21 §7.5), in the existing quote frame. */
export function InviteQuote({ displayName }: { displayName: string }) {
  return (
    <div className="quote-frame">
      <div className="quote-frame__subject">
        {fill(he.imports.invite.subject, { displayName })}
      </div>
      <div className="quote-frame__body font-mail" dir="rtl" lang="he">
        {he.imports.invite.body.map((para, i) => (
          <p key={i} className="import-invite__p">{fill(para, { displayName })}</p>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The permission block (decisions B2/F-A; 15 §4.10 high-friction)
// ---------------------------------------------------------------------------------------------

const BASIS_ORDER: ConsentBasis[] = ['paper_form', 'existing_customers', 'event_signup', 'other'];

export function BasisHelp({ basis }: { basis: ConsentBasis | '' }) {
  if (basis === '') return null;
  if (basis === 'existing_customers') {
    return (
      <div className="field__help import-basis-help">
        <p>{he.imports.existingIntro}</p>
        <ol>{he.imports.existingConditions.map((c) => <li key={c}>{c}</li>)}</ol>
      </div>
    );
  }
  return <p className="field__help import-basis-help">{he.imports.basisHelp[basis]}</p>;
}

/** The tick, the closed list of bases, the note and the fixed "verbal is not enough" line. */
export function AttestationFields({
  attestation, onChange, fullDeclaration, pasted = false,
}: { attestation: Attestation; onChange: (next: Attestation) => void; fullDeclaration: string; pasted?: boolean }) {
  const [showFull, setShowFull] = useState(false);
  return (
    <>
      <div className="permission__declare">
        {/* The declaration is consent wording: it is recorded in Hebrew whatever language the screens are in. */}
        <Checkbox
          label={<span dir="rtl" lang="he">{importText(pasted).declare}</span>}
          checked={attestation.attest}
          onChange={(attest) => onChange({ ...attestation, attest })}
        />
        {importText(pasted).declareMeaning ? <p className="field__help">{importText(pasted).declareMeaning}</p> : null}
      </div>
      <div>
        <button type="button" className="btn btn--text btn--sm" aria-expanded={showFull} onClick={() => setShowFull((v) => !v)}>
          {showFull ? he.imports.hideFullDeclaration : he.imports.showFullDeclaration}
        </button>
        {showFull ? <p className="permission__full" dir="rtl" lang="he">{fullDeclaration}</p> : null}
      </div>

      <div className="permission__how">
        <Field label={`${he.imports.howLabel}`} help={null}>
          {({ id }) => (
            <>
              <select
                id={id} className="input" required aria-required
                value={attestation.basis}
                onChange={(e) => onChange({ ...attestation, basis: e.currentTarget.value as ConsentBasis | '' })}
              >
                <option value="">{he.imports.choose}</option>
                {BASIS_ORDER.map((b) => <option key={b} value={b}>{he.imports.basis[b]}</option>)}
              </select>
              <span className="field__help">{he.imports.required}</span>
            </>
          )}
        </Field>
        <BasisHelp basis={attestation.basis} />
      </div>

      <div className="permission__how">
        <TextArea
          label={attestation.basis === 'other' ? `${he.imports.noteLabel} (${he.imports.required})` : he.imports.noteLabel}
          help={he.imports.noteHelp}
          rows={3}
          value={attestation.note}
          aria-required={attestation.basis === 'other' || undefined}
          onChange={(e) => onChange({ ...attestation, note: e.currentTarget.value })}
        />
      </div>

      <p className="permission__verbal">{he.imports.verbalNotEnough}</p>
    </>
  );
}

export function PermissionBlock({
  count, held, attestation, onChange, busy, failure, onSubmit, onCancel, onRetry,
  displayName, fullDeclaration, graceMinutes, plan, readyExpiresAt, blockRef, submitLabel, pasted = false,
}: {
  pasted?: boolean;
  count: number;
  /** Commit is off (or a trial is under review): the button saves the list instead. */
  held: boolean;
  attestation: Attestation;
  onChange: (next: Attestation) => void;
  busy: boolean;
  failure: string | null;
  onSubmit: () => void;
  onCancel: () => void;
  onRetry?: (() => void) | undefined;
  displayName: string;
  /** The versioned text the server stores verbatim with the attestation. */
  fullDeclaration: string;
  graceMinutes: number;
  plan?: { first: number; later: number; laterAfterHours: number } | null;
  readyExpiresAt?: string | null;
  blockRef?: RefObject<HTMLDivElement | null>;
  submitLabel?: string;
}) {
  const [showInvite, setShowInvite] = useState(false);
  const reason = attestationReason(attestation);
  const label = busy ? (held ? he.imports.saving : he.imports.importing) : (submitLabel ?? importButtonLabel(count, held));

  if (count === 0) {
    return (
      <div className="permission" ref={blockRef}>
        <p className="permission__what">{importText(pasted).noRowsToImport}</p>
        <div><Link to="/subscribers/import" className="btn btn--primary btn--md">{importText(pasted).uploadAgain}</Link></div>
      </div>
    );
  }

  return (
    <div className="permission" ref={blockRef} id="permission">
      <h2 className="visually-hidden">{he.imports.permissionTitle}</h2>

      <AttestationFields attestation={attestation} onChange={onChange} fullDeclaration={fullDeclaration} pasted={pasted} />

      {held ? (
        <div className="permission__what">
          <p>{he.imports.heldBelow}</p>
          {readyExpiresAt ? <p>{fill(he.imports.heldRetention, { when: formatDateTime(readyExpiresAt) })}</p> : null}
        </div>
      ) : (
        <div className="permission__what">
          <p className="permission__what-title">{he.imports.whatHappens}</p>
          <ul>
            {importText(pasted).whatHappensList.map((item) => (
              <li key={item}>{fill(item, { n: formatNumber(count) })}</li>
            ))}
            <li>{graceMinutes === 1 ? he.imports.inviteGraceOne : fill(he.imports.inviteGrace, { n: graceMinutes })}</li>
            {plan && plan.later > 0 ? <li>{firstHour.pace.before(plan.first, plan.later, plan.laterAfterHours)}</li> : null}
          </ul>
          <button type="button" className="btn btn--text btn--sm" aria-expanded={showInvite} onClick={() => setShowInvite((v) => !v)}>
            {showInvite ? he.imports.hideInvite : he.imports.showInvite}
          </button>
          {showInvite ? <InviteQuote displayName={displayName} /> : null}
        </div>
      )}

      {failure ? (
        <InfoStrip tone="warn">
          <p role="alert" className="import-strip__title">{failure}</p>
          {onRetry ? <Button variant="secondary" size="sm" onClick={onRetry}>{he.imports.tryAgain}</Button> : null}
        </InfoStrip>
      ) : null}

      <div className="permission__foot">
        <span className="permission__spacer" />
        <Button variant="secondary" size="lg" onClick={onCancel}>{he.imports.cancel}</Button>
        {reason ? (
          <Button variant="primary" size="lg" disabled disabledReason={reason}>{label}</Button>
        ) : (
          <Button variant="primary" size="lg" loading={busy} onClick={onSubmit}>{label}</Button>
        )}
      </div>
    </div>
  );
}

/** Fixed to the block-end while the permission block is out of view (visual 23 §6.3). */
export function JumpBar({ imported, notImported, target }: { imported: number; notImported: number; target: RefObject<HTMLDivElement | null> }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = target.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!(entry?.isIntersecting ?? true)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [target]);
  if (!visible) return null;
  return (
    <div className="import-jump">
      <span className="num">{fill(he.imports.jumpSummary, { a: formatNumber(imported), b: formatNumber(notImported) })}</span>
      <a
        href="#permission" className="btn btn--text btn--sm"
        onClick={(e) => {
          e.preventDefault();
          target.current?.scrollIntoView?.({ block: 'center' });
          target.current?.querySelector<HTMLElement>('input[type="checkbox"]')?.focus();
        }}
      >
        {he.imports.jumpLink}
      </a>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Progress, held, halted, expired (doc 21 §7.4, §7.7, §7.8, §7.6)
// ---------------------------------------------------------------------------------------------

export function HaltedStrip({ reason, pasted = false }: { reason: ImportBatch['haltReason']; pasted?: boolean }) {
  const copy = haltCopy(reason, pasted);
  // Warning tint, never red; no individual is ever named (doc 21 §7.8).
  return (
    <InfoStrip tone="warn">
      <p className="import-strip__title" role="status">{copy.title}</p>
      <p>{copy.body}</p>
    </InfoStrip>
  );
}

export function ProgressView({
  batch, stagedTtlDays, lastLoadFailed,
}: { batch: ImportBatch; stagedTtlDays: number; lastLoadFailed: boolean }) {
  const n = progressNumbers(batch);
  const halted = batch.status === 'halted';
  const committing = batch.status === 'committing';
  const notInvited = committing ? 0 : batch.invites?.notInvited ?? 0;
  const when = batch.committedAt ? formatTime(batch.committedAt) : '';
  const lines: NarrationStep[] = [
    committing
      ? { key: 'adding', label: he.imports.committingLine, state: 'running' }
      : { key: 'added', label: plural(n.added, he.imports.addedLine), state: 'done', ...(when ? { note: when } : {}) },
    ...(!committing && n.notAdded > 0
      ? [{ key: 'notAdded', label: plural(n.notAdded, he.imports.notAddedLine), state: 'done' as const }] : []),
    ...(!committing && !halted
      ? [{ key: 'sending', label: firstHour.pace.sending, state: 'done' as const }] : []),
  ];
  return (
    <div className="section">
      <h1 className="import-title">{he.imports.progressTitle}</h1>
      {halted ? <HaltedStrip reason={batch.haltReason} pasted={isPasted(batch.source)} /> : null}
      <StepNarration steps={lines} />

      <PairGrid>
        <Pair label={he.imports.sentOf}>
          <span className="num">{fill(he.imports.sentOfValue, { a: formatNumber(n.sent), b: formatNumber(Math.max(n.scheduled, n.added)) })}</span>
        </Pair>
        <Pair label={he.imports.confirmedLabel}><span className="num">{formatNumber(n.confirmed)}</span></Pair>
        {(batch.invites?.notInvited ?? 0) > 0 ? <Pair label={firstHour.pace.notInvitedLabel}><span className="num">{formatNumber(batch.invites!.notInvited)}</span></Pair> : null}
        <Pair label={he.imports.waitingLabel}><span className="num">{formatNumber(n.waiting)}</span></Pair>
        <Pair label={he.imports.objectionsLabel}><span className="num">{formatNumber(n.objections)}</span></Pair>
        <Pair label={he.imports.bouncesLabel}><span className="num">{formatNumber(n.bounces)}</span></Pair>
      </PairGrid>
      <div
        className="import-bar" role="progressbar" aria-label={he.imports.progressBar}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={n.percent}
      >
        <div className="import-bar__fill" style={{ inlineSize: `${n.percent}%` }} />
      </div>
      {batch.progress.estimatedFinishAt && !halted ? <p className="footnote">{fill(he.imports.eta, { when: formatDateTime(batch.progress.estimatedFinishAt) })}</p> : null}
      {lastLoadFailed ? <p className="footnote" role="status">{he.imports.lastLoadFailed}</p> : null}

      {!halted ? (
        <InfoStrip>
          <p className="import-strip__title">{he.imports.nowWhat}</p>
          {notInvited > 0 ? <p>{batch.invites?.nextInviteAt ? firstHour.pace.next(notInvited, formatDateTime(batch.invites.nextInviteAt)) : firstHour.pace.late(notInvited)}</p> : null}
          <p>{fill(he.imports.nowWhatBody, { ttl: stagedTtlDays })}</p>
          <p>{he.imports.canClose}</p>
        </InfoStrip>
      ) : null}

      <div className="import-actions">
        <Link to="/subscribers" className="btn btn--primary btn--md">{he.imports.toSubscribers}</Link>
        <Button variant="secondary" disabled disabledReason={he.imports.composeDisabled}>{he.imports.toCompose}</Button>
      </div>
    </div>
  );
}

/** The owner did their part. Who has to do theirs, by when, why, and that nothing more is asked of the owner. */
export function ApprovalWaitView({ batch }: { batch: ImportBatch }) {
  return (
    <div className="section">
      <h1 className="import-title">{firstHour.approval.title}</h1>
      <InfoStrip>
        <p>{firstHour.approval.counts(importedCount(batch.counts), notImportedCount(batch))}{batch.waitingForApprovalSince ? ` ${firstHour.approval.asked(formatDateTime(batch.waitingForApprovalSince))}` : ''}</p>
        <p>{firstHour.approval.who}</p>
        <p role="status">{firstHour.approval.then}</p>
        {batch.readyExpiresAt ? <p>{fill(he.imports.heldRetention, { when: formatDateTime(batch.readyExpiresAt) })}</p> : null}
      </InfoStrip>
      <div className="import-actions">
        <Link to="/broadcasts/new" className="btn btn--primary btn--md">{he.imports.toCompose}</Link>
        <Link to="/subscribers" className="btn btn--secondary btn--md">{he.imports.toSubscribers}</Link>
      </div>
    </div>
  );
}

/** Saved (status `ready`) but not sent: commit off, a trial under review, or capacity. */
export function HeldView({
  batch, text, canCommit, busy, failure, onCommit,
}: {
  batch: ImportBatch; text: string; canCommit: boolean; busy: boolean; failure: string | null; onCommit: () => void;
}) {
  const n = importedCount(batch.counts);
  return (
    <div className="section">
      <h1 className="import-title">{he.imports.heldTitle}</h1>
      <InfoStrip>
        <p>{fill(he.imports.heldBody, { n: formatNumber(n), m: formatNumber(notImportedCount(batch)) })}</p>
        {text !== he.imports.heldBody && text !== he.imports.heldBelow ? <p role="status">{text}</p> : null}
        {batch.readyExpiresAt ? <p>{fill(he.imports.heldRetention, { when: formatDateTime(batch.readyExpiresAt) })}</p> : null}
      </InfoStrip>
      {failure ? <InfoStrip tone="warn"><p role="alert" className="import-strip__title">{failure}</p></InfoStrip> : null}
      <div className="import-actions">
        {canCommit
          ? <Button variant="primary" size="lg" loading={busy} onClick={onCommit}>{fill(he.imports.commitNow, { n: formatNumber(n) })}</Button>
          : null}
        <Link to="/subscribers" className="btn btn--secondary btn--md">{he.imports.toSubscribers}</Link>
        <Button variant="secondary" disabled disabledReason={he.imports.composeDisabled}>{he.imports.toCompose}</Button>
      </div>
    </div>
  );
}

export function ExpiredView({ stagedTtlHours }: { stagedTtlHours: number | null }) {
  return (
    <div className="section">
      <h1 className="import-title">{he.imports.expiredTitle}</h1>
      <InfoStrip>
        <p>{stagedTtlHours === null ? he.imports.expiredBodyNoTtl : fill(he.imports.expiredBody, { ttl: ttlLabel(stagedTtlHours) })}</p>
      </InfoStrip>
      <div className="import-actions">
        <Link to="/subscribers/import" className="btn btn--primary btn--md">{he.imports.uploadList}</Link>
        <Link to="/subscribers" className="btn btn--secondary btn--md">{he.imports.toSubscribers}</Link>
      </div>
    </div>
  );
}

export function CancelledView({ pasted = false }: { pasted?: boolean }) {
  return (
    <div className="section">
      <h1 className="import-title">{importText(pasted).cancelledTitle}</h1>
      <InfoStrip><p>{he.imports.cancelledBody}</p></InfoStrip>
      <div className="import-actions">
        <Link to="/subscribers/import" className="btn btn--primary btn--md">{importText(pasted).uploadAgain}</Link>
        <Link to="/subscribers" className="btn btn--secondary btn--md">{he.imports.toSubscribers}</Link>
      </div>
    </div>
  );
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return <ErrorState title={he.errors.loadFailed} body={he.imports.loadFailed} onRetry={onRetry} retryLabel={he.errors.retry} />;
}

