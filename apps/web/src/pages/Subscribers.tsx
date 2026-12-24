/**
 * apps/web/src/pages/Subscribers.tsx — UX §2.2.
 *
 * Two things on this screen are decisions, not layout:
 *
 *  1. **`סמן כמוסר` is a visible button in the row, not a kebab item** (visual §4.9). Flows §2.2
 *     and decision F1: a broadcast's `Reply-To` is the owner's own mailbox, so when a recipient
 *     replies "הסר" it lands there, and THIS control is what turns that reply into an actual
 *     unsubscribe. It must be one click from the list and reachable by pasting an address into
 *     the search box — which is why the search placeholder says exactly that.
 *
 *  2. **The pending row shows its TTL countdown.** AC-S5 deletes unconfirmed rows after seven
 *     days; showing the deadline turns a silent data loss into a stated promise (L4).
 *
 * The tabs ARE the status filter, and their counts are part of the labels (§4.6). Everything the owner chose (tab, words,
 * order, group, field, columns) is in the URL, so a filtered list can be bookmarked, shared with a colleague and returned to.
 */
import type { BulkAction } from '../i18n/hePeople.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../components/primitives.tsx';
import { DataTable, Tabs, type Column } from '../components/data.tsx';
import { ConsentModeChip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';
import { firstHour } from '../i18n/index.ts';
import { daysUntil, formatDate, formatDateTime, plural } from '../lib/format.ts';
import { api, type GroupView, type ImportBatch, type ImportConfig, type PeopleRow, type SubscriberPage, type SubscriberStatus } from '../lib/api.ts';
import { downloadSelection, filterOf, filtersOn, listPath, peopleError, readColumns, readState, rememberColumns, writeState, type FieldList, type ListState } from '../lib/people.ts';
import { shownField } from '../lib/peopleValues.ts';
import { importText, isPasted } from '../lib/importFlow.ts';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { ManualAddDialog } from '../components/manualAdd.tsx';
import { ImportBanners } from '../components/import.tsx';
import { ColumnsDialog, ListTools } from '../components/people/ListFilters.tsx';
import { BulkDialog } from '../components/people/BulkDialog.tsx';
import { useIsOwner, useMe, useQuery, useToast } from '../lib/hooks.tsx';

type TabKey = SubscriberStatus | 'ALL';
const TAB_ORDER: TabKey[] = ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED', 'ALL'];
const GROUPS_SHOWN = 3;
/** Rows picked by hand, or everyone the filter matches less the ones unticked (`except`): the server works that one out itself. */
type Picked = { all: false; ids: ReadonlySet<string> } | { all: true; except: ReadonlySet<string> };
const NOBODY: Picked = { all: false, ids: new Set() };

export function SubscribersScreen() {
  const me = useMe();
  const owner = useIsOwner();   // adding, removing and downloading people are the owner's
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => readState(params), [params]);
  const columns = useMemo(() => readColumns(params), [params]);
  const [confirming, setConfirming] = useState<PeopleRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [picked, setPicked] = useState<Picked>(NOBODY);
  const [action, setAction] = useState<BulkAction | null>(null);
  const [exporting, setExporting] = useState(false);
  const importConfig = useQuery<ImportConfig>(owner ? '/api/imports/config' : null);
  const openImports = useQuery<{ imports: ImportBatch[] }>(owner ? '/api/imports' : null);
  const groups = useQuery<{ groups: GroupView[] }>('/api/groups');
  const fieldList = useQuery<FieldList>('/api/subscriber-fields');
  const fields = fieldList.data?.fields ?? [];
  const [deleting, setDeleting] = useState<ImportBatch | null>(null);

  const path = listPath(state);
  const page = useQuery<SubscriberPage>(path);
  /** What "load more" added, and for which list: rows of another filter are never shown under this one. */
  const [more, setMore] = useState<{ of: SubscriberPage; rows: PeopleRow[]; next: string | null } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const current = useRef(page.data);
  current.current = page.data;
  const extra = more !== null && more.of === page.data ? more : null;
  const rows = useMemo(() => [...(page.data?.rows ?? []), ...(extra?.rows ?? [])], [page.data, extra]);
  const nextCursor = extra ? extra.next : page.data?.nextCursor ?? null;
  const counts = page.data?.counts ?? null;
  const total = page.data?.total ?? 0;

  useEffect(() => { setPicked(NOBODY); setMoreError(false); }, [path]);

  const change = (patch: Partial<ListState>) => setParams(writeState({ ...state, ...patch }, params), { replace: true });
  const chooseColumns = (next: string[]) => {
    const p = writeState(state, params);
    p.set('cols', next.join(','));
    rememberColumns(next);
    setParams(p, { replace: true });
  };
  const loadMore = async () => {
    const of = page.data;
    if (!of || nextCursor === null || moreBusy) return;
    setMoreBusy(true); setMoreError(false);
    try {
      const next = await api<SubscriberPage>(listPath(state, nextCursor));
      if (current.current === of) setMore({ of, rows: [...(extra?.rows ?? []), ...next.rows], next: next.nextCursor });
    } catch { setMoreError(true); } finally { setMoreBusy(false); }
  };

  const markUnsubscribed = useCallback(async (row: PeopleRow) => {
    setBusy(true);
    try {
      const result = await api<{ kind: string }>(
        `/api/subscribers/${row.id}/unsubscribe`, { method: 'POST' });
      toast(result.kind === 'unsubscribed' ? he.subscribers.unsubscribed : he.subscribers.alreadyUnsubscribed);
      setConfirming(null);
      page.refetch();
    } catch {
      toast(he.errors.saveFailed);
    } finally { setBusy(false); }
  }, [toast, page]);

  const selected = (row: PeopleRow): boolean => (picked.all ? !picked.except.has(row.id) : picked.ids.has(row.id));
  const toggle = (some: PeopleRow[], on: boolean) => setPicked((prev) => {
    // Unticking one person of "everyone" takes out that person. It never shrinks the selection to what is on the screen.
    const next = new Set(prev.all ? prev.except : prev.ids);
    for (const r of some) if (on !== prev.all) next.add(r.id); else next.delete(r.id);
    return prev.all ? { all: true, except: next } : { all: false, ids: next };
  });
  const allShown = rows.length > 0 && rows.every(selected);
  const pickedCount = picked.all ? Math.max(total - picked.except.size, 0) : picked.ids.size;
  const selection = picked.all ? { filter: filterOf(state), except: [...picked.except] } : { ids: [...picked.ids] };
  const exportPicked = async () => {
    setExporting(true);
    try { await downloadSelection(selection); toast(t.select.exported); }
    catch (err) { toast(peopleError(err, t.select.exportFailed)); }
    finally { setExporting(false); }
  };

  const dash = <span className="muted">—</span>;
  const day = (at: string | null) => (at ? <span className="num" title={formatDateTime(at)}>{formatDate(at)}</span> : dash);
  const cells: Record<string, (row: PeopleRow) => React.ReactNode> = {
    name: (row) => <UserText value={row.name} />,
    status: (row) => (
      <span className="cell-status">
        <StatusChip status={row.status} notInvited={Boolean(row.inviteDueAt)} />
        {row.status === 'PENDING' && row.inviteDueAt ? (
          <span className="cell-ttl">{new Date(row.inviteDueAt) > new Date() ? firstHour.pace.due(formatDateTime(row.inviteDueAt)) : firstHour.pace.overdue}</span>
        ) : row.status === 'PENDING' && row.pendingExpiresAt ? (
          <span className="cell-ttl" title={formatDateTime(row.pendingExpiresAt)}>{ttlSentence(row.pendingExpiresAt)}</span>
        ) : null}
      </span>
    ),
    groups: (row) => (row.groups.length === 0 ? dash : (
      <span className="cell-groups">
        {row.groups.slice(0, GROUPS_SHOWN).map((g) => <span key={g.id} className="chip-neutral" dir="auto">{g.name}</span>)}
        {row.groups.length > GROUPS_SHOWN ? <span className="cell-sub">{t.list.moreGroups(row.groups.length - GROUPS_SHOWN)}</span> : null}
      </span>
    )),
    source: (row) => he.subscribers.source[row.source] ?? dash,
    joined: (row) => day(row.createdAt),
    confirmed: (row) => day(row.activatedAt),
    last_sent: (row) => day(row.lastSentAt),
    last_message: (row) => (row.lastMessage
      ? <span className="num" title={formatDateTime(row.lastMessage.at)}>{he.subscribers.lastMessage[row.lastMessage.status] ?? dash}</span> : dash),
  };
  const shownColumns: Column<PeopleRow>[] = [
    {
      key: 'email', header: t.list.column['email']!, primary: true, stackedAs: 'headline',
      cell: (row) => <Link to={`/subscribers/${row.id}`} className="cell-link"><Machine value={row.email} truncate /></Link>,
    },
    ...columns.flatMap((key): Column<PeopleRow>[] => {
      if (key.startsWith('f:')) {
        const f = fields.find((x) => `f:${x.id}` === key);
        return f ? [{ key, header: f.name, cell: (row) => <UserText value={shownField(f.kind, row.fields[f.id])} /> }] : [];
      }
      return [{ key, header: t.list.column[key]!, cell: cells[key]!, ...(key === 'status' ? { stackedAs: 'beneath' as const } : {}) }];
    }),
  ];
  const tab: TabKey = state.status ?? 'ALL';
  const filtered = state.q !== '' || filtersOn(state) > 0;

  return (
    <>
      <ScreenHeader
        title={he.subscribers.title}
        chip={<ConsentModeChip mode={me.tenant.consentMode} />}
        actions={owner ? (
          <>
            <Button variant="secondary" onClick={() => setManualOpen(true)}>{he.imports.manualOpen}</Button>
            <Link to="/subscribers/import" className="btn btn--primary btn--md">{he.imports.openImport}</Link>
          </>
        ) : undefined}
      />
      <SubscribersSubnav />
      <div className="list-tools">
        <Link to="/signup-kit" className="btn btn--text btn--sm">{hg.kit.link}</Link>
        {/* A plain link, so the browser saves the file itself; the server allows the owner only and logs it. */}
        {owner ? <a href="/api/subscribers/export.csv" download className="btn btn--text btn--sm">{hg.kit.download}</a> : null}
      </div>
      <ImportBanners imports={openImports.data?.imports ?? []} liveCommit={importConfig.data?.commitEnabled ?? false} onDelete={setDeleting} />
      <Modal
        open={deleting !== null} title={importText(deleting !== null && isPasted(deleting.source)).deleteConfirmTitle} onClose={() => setDeleting(null)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setDeleting(null)}>{he.imports.cancel}</Button>
            <Button
              variant="destructive"
              onClick={async () => {
                const target = deleting;
                setDeleting(null);
                if (!target) return;
                try { await api(`/api/imports/${target.id}`, { method: 'DELETE' }); openImports.refetch(); }
                catch { toast(he.imports.deleteFailed); }
              }}
            >
              {he.imports.bannerDelete}
            </Button>
          </>
        )}
      >
        <p>{he.imports.deleteConfirmBody}</p>
      </Modal>
      <ManualAddDialog
        open={manualOpen} onClose={() => setManualOpen(false)} config={importConfig.data}
        onAdded={page.refetch}
      />

      <Tabs<TabKey>
        ariaLabel={he.subscribers.title}
        active={tab}
        onSelect={(next) => change({ status: next === 'ALL' ? null : next })}
        items={TAB_ORDER.map((key) => ({
          key, label: he.subscribers.tabs[key],
          count: counts === null ? undefined : key === 'ALL' ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[key],
        }))}
      />
      <ListTools state={state} onChange={change} groups={groups.data?.groups ?? []} fields={fields} onColumns={() => setColumnsOpen(true)} />
      <ColumnsDialog open={columnsOpen} columns={columns} fields={fields} onChange={chooseColumns} onClose={() => setColumnsOpen(false)} />

      {page.loading && !page.data ? <Loading label={he.shell.loading} /> : null}
      {page.error ? (
        page.error.status === 400
          ? <ErrorState title={t.list.filterBroken} onRetry={() => change({ status: null, q: '', group: '', field: null, silent: 0 })} retryLabel={t.list.clearAll} />
          : <ErrorState title={he.errors.loadFailed} onRetry={page.refetch} retryLabel={he.errors.retry} />
      ) : null}

      {page.data && !page.error && rows.length === 0 ? (
        filtered ? (
          <EmptyState title={t.list.emptyFilter} body={t.list.emptyFilterBody}
            action={<Button variant="secondary" size="sm" onClick={() => change({ q: '', group: '', field: null, silent: 0 })}>{t.list.clearAll}</Button>} />
        ) : <SubscribersEmpty tab={tab} subscribeAddress={me.addresses.subscribe} />
      ) : null}

      {page.data && !page.error && rows.length > 0 ? (
        <div className={`people-list${page.loading ? ' is-stale' : ''}`} aria-busy={page.loading || undefined}>
          {owner && pickedCount > 0 ? (
            <div className="bulk-bar" role="region" aria-label={t.select.bar}>
              <p className="bulk-bar__count" role="status">
                <strong>{picked.all ? (picked.except.size > 0 ? t.select.allBut(pickedCount, picked.except.size) : t.select.allChosen(total)) : t.select.chosen(pickedCount)}</strong>
                {!picked.all && allShown && total > rows.length
                  ? <Button variant="text" size="sm" onClick={() => setPicked({ all: true, except: new Set() })}>{t.select.chooseAll(total)}</Button> : null}
              </p>
              <div className="bulk-bar__actions">
                <Button variant="secondary" size="sm" onClick={() => setAction('add_to_group')}>{t.select.addToGroup}</Button>
                <Button variant="secondary" size="sm" onClick={() => setAction('remove_from_group')}>{t.select.removeFromGroup}</Button>
                <Button variant="secondary" size="sm" loading={exporting} onClick={() => void exportPicked()}>{t.select.export}</Button>
                <Button variant="destructive" size="sm" onClick={() => setAction('unsubscribe')}>{t.select.unsubscribe}</Button>
                <Button variant="quiet" size="sm" onClick={() => setPicked(NOBODY)}>{t.select.clear}</Button>
              </div>
            </div>
          ) : null}
          <DataTable
            caption={he.subscribers.title}
            columns={shownColumns}
            rows={rows}
            rowKey={(row) => row.id}
            selection={owner ? {
              isSelected: selected, onToggle: (row, on) => toggle([row], on), label: (row) => t.select.one(row.name ?? row.email),
              allSelected: allShown, onToggleAll: (on) => (on ? toggle(rows, true) : setPicked(NOBODY)), allLabel: t.select.page,
            } : undefined}
            actions={(row) => (
              <div className="row-actions">
                {/* F1's third leg: promoted out of the kebab, on ACTIVE rows only. */}
                {owner && row.status === 'ACTIVE' ? (
                  <Button variant="quiet" size="sm" onClick={() => setConfirming(row)}>
                    {he.subscribers.markUnsubscribed}
                  </Button>
                ) : null}
              </div>
            )}
          />
          <div className="list-foot">
            <p className="footnote" role="status">{t.list.showing(rows.length, total)}</p>
            {nextCursor !== null ? <Button variant="secondary" loading={moreBusy} onClick={() => void loadMore()}>{t.list.loadMore}</Button> : null}
            {moreError ? <p className="field__error" role="alert">{t.list.moreFailed}</p> : null}
          </div>
        </div>
      ) : null}

      <BulkDialog
        action={action} selection={selection} groups={groups.data?.groups ?? []}
        onClose={() => { setAction(null); groups.refetch(); }}
        onDone={(message) => { setAction(null); setPicked(NOBODY); toast(message); page.refetch(); groups.refetch(); }}
      />
      <Modal
        open={confirming !== null}
        title={he.subscribers.confirmUnsubscribeTitle}
        onClose={() => setConfirming(null)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirming(null)}>
              {he.subscribers.cancel}
            </Button>
            <Button
              variant="destructive" loading={busy} data-autofocus
              onClick={() => confirming && void markUnsubscribed(confirming)}
            >
              {he.subscribers.confirmUnsubscribeAction}
            </Button>
          </>
        )}
      >
        <p>
          {he.interpolate(he.subscribers.confirmUnsubscribeBody, {
            who: <Machine key="who" value={confirming?.email} />,
          }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
        </p>
      </Modal>
    </>
  );
}

/** L4's countdown. `יימחק היום` under a day — "in 0 days" would read as broken. */
function ttlSentence(pendingExpiresAt: string): string {
  const days = daysUntil(pendingExpiresAt);
  if (days === 0) return he.subscribers.ttlToday;
  return plural(days, he.subscribers.ttl);
}

function SubscribersEmpty({ tab, subscribeAddress }: { tab: TabKey; subscribeAddress: string }) {
  if (tab === 'PENDING') {
    // A positive fact, plainly stated — no illustration needed (§2.2).
    return <EmptyState title={he.empty.subscribersPending.title} positive />;
  }
  if (tab !== 'ALL') return <EmptyState title={he.empty.subscribersTab.title} />;
  return (
    <EmptyState
      title={he.empty.subscribers.title}
      body={(
        <>
          {he.empty.subscribers.body}
          <br />
          <Machine value={subscribeAddress} />
        </>
      )}
    />
  );
}
