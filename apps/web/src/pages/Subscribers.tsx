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
 * The status tabs ARE the filter — there is no separate status column filter — and the counts
 * are part of the tab labels, because `פעילים (128)` reads as one thing (§4.6).
 */
import { useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Machine, UserText } from '../lib/bidi.tsx';
import {
  Button, EmptyState, ErrorState, Loading, Modal, TextField,
} from '../components/primitives.tsx';
import { DataTable, Tabs, type Column } from '../components/data.tsx';
import { ConsentModeChip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { IconSearch } from '../components/icons.tsx';
import * as he from '../i18n/he.ts';
import * as hg from '../i18n/heGrowth.ts';
import { daysUntil, formatDateTime, plural } from '../lib/format.ts';
import { api, type ImportBatch, type ImportConfig, type SubscriberPage, type SubscriberRow, type SubscriberStatus } from '../lib/api.ts';
import { importText, isPasted } from '../lib/importFlow.ts';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { ManualAddDialog } from '../components/manualAdd.tsx';
import { ImportBanners } from '../components/import.tsx';
import { useIsOwner, useMe, useQuery, useToast } from '../lib/hooks.tsx';

type TabKey = SubscriberStatus | 'ALL';
const TAB_ORDER: TabKey[] = ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED', 'ALL'];

export function SubscribersScreen() {
  const me = useMe();
  const owner = useIsOwner();   // adding, removing and downloading people are the owner's
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [confirming, setConfirming] = useState<SubscriberRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const importConfig = useQuery<ImportConfig>(owner ? '/api/imports/config' : null);
  const openImports = useQuery<{ imports: ImportBatch[] }>(owner ? '/api/imports' : null);
  const [deleting, setDeleting] = useState<ImportBatch | null>(null);

  const tab = (params.get('status') as TabKey | null) ?? 'ALL';
  const query = params.get('q') ?? '';

  const path = useMemo(() => {
    const search = new URLSearchParams();
    if (tab !== 'ALL') search.set('status', tab);
    if (query) search.set('q', query);
    const qs = search.toString();
    return `/api/subscribers${qs ? `?${qs}` : ''}`;
  }, [tab, query]);

  const page = useQuery<SubscriberPage>(path);
  // The tab counts have to agree with the rows behind them, so they come from the same endpoint
  // rather than from the Home counters, which exclude test rows on a different basis.
  const counts = useQuery<SubscriberPage>('/api/subscribers?limit=1');

  const setTab = (next: TabKey) => {
    const updated = new URLSearchParams(params);
    if (next === 'ALL') updated.delete('status'); else updated.set('status', next);
    setParams(updated, { replace: true });
  };

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const updated = new URLSearchParams(params);
    if (search.trim()) updated.set('q', search.trim()); else updated.delete('q');
    setParams(updated, { replace: true });
  };

  const clearSearch = () => {
    setSearch('');
    const updated = new URLSearchParams(params);
    updated.delete('q');
    setParams(updated, { replace: true });
  };

  const markUnsubscribed = useCallback(async (row: SubscriberRow) => {
    setBusy(true);
    try {
      const result = await api<{ kind: string }>(
        `/api/subscribers/${row.id}/unsubscribe`, { method: 'POST' });
      toast(result.kind === 'unsubscribed' ? he.subscribers.unsubscribed : he.subscribers.alreadyUnsubscribed);
      setConfirming(null);
      page.refetch();
      counts.refetch();
    } catch {
      toast(he.errors.saveFailed);
    } finally { setBusy(false); }
  }, [toast, page, counts]);

  const columns: Column<SubscriberRow>[] = [
    {
      key: 'email', header: he.subscribers.columns.email, primary: true, stackedAs: 'headline',
      cell: (row) => (
        <Link to={`/subscribers/${row.id}`} className="cell-link">
          <Machine value={row.email} truncate />
        </Link>
      ),
    },
    {
      key: 'name', header: he.subscribers.columns.name,
      // Always `—`: we never invent a name from an attacker-controllable display name (§8 c11).
      cell: (row) => <UserText value={row.name} />,
    },
    {
      key: 'status', header: he.subscribers.columns.status, stackedAs: 'beneath',
      cell: (row) => (
        <span className="cell-status">
          <StatusChip status={row.status} />
          {row.status === 'PENDING' && row.pendingExpiresAt ? (
            <span className="cell-ttl" title={formatDateTime(row.pendingExpiresAt)}>
              {ttlSentence(row.pendingExpiresAt)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'source', header: he.subscribers.columns.source,
      cell: (row) => he.subscribers.source[row.source] ?? row.source,
    },
    {
      key: 'activatedAt', header: he.subscribers.columns.activatedAt,
      cell: (row) => (row.activatedAt
        ? <span className="num">{formatDateTime(row.activatedAt)}</span>
        : <span className="muted">—</span>),
    },
    {
      key: 'lastMessage', header: he.subscribers.columns.lastMessage,
      cell: (row) => (row.lastMessage
        ? (
          <span className="num" title={formatDateTime(row.lastMessage.at)}>
            {he.subscribers.lastMessage[row.lastMessage.status] ?? row.lastMessage.status}
          </span>
        )
        : <span className="muted">—</span>),
    },
  ];

  const totals = counts.data?.total ?? 0;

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
        onAdded={() => { page.refetch(); counts.refetch(); }}
      />

      <Tabs<TabKey>
        ariaLabel={he.subscribers.title}
        active={tab}
        onSelect={setTab}
        items={TAB_ORDER.map((key) => ({
          key,
          label: he.subscribers.tabs[key],
          // Only the active tab's count is known without four more round-trips; the "all" count
          // is always shown. Showing a stale number on the others would be worse than none.
          ...(key === 'ALL' ? { count: totals } : key === tab ? { count: page.data?.total } : {}),
        }))}
      />

      <form className="search" onSubmit={submitSearch} role="search">
        <TextField
          label={he.subscribers.searchLabel}
          placeholder={he.subscribers.searchPlaceholder}
          value={search}
          dir="ltr"
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
        <Button type="submit" variant="secondary" icon={<IconSearch size={18} />}>
          {he.subscribers.searchLabel}
        </Button>
        {query ? (
          <Button variant="quiet" size="sm" onClick={clearSearch}>{he.subscribers.clearSearch}</Button>
        ) : null}
      </form>

      {page.loading && !page.data ? <Loading label={he.shell.loading} /> : null}
      {page.error ? (
        <ErrorState title={he.errors.loadFailed} onRetry={page.refetch} retryLabel={he.errors.retry} />
      ) : null}

      {page.data && page.data.rows.length === 0 ? (
        <SubscribersEmpty tab={tab} query={query} subscribeAddress={me.addresses.subscribe}
          onClear={clearSearch} />
      ) : null}

      {page.data && page.data.rows.length > 0 ? (
        <DataTable
          caption={he.subscribers.title}
          columns={columns}
          rows={page.data.rows}
          rowKey={(row) => row.id}
          actions={(row) => (
            <div className="row-actions">
              <Link to={`/subscribers/${row.id}`} className="btn btn--quiet btn--sm">
                {he.subscribers.viewDetails}
              </Link>
              {/* F1's third leg: promoted out of the kebab, on ACTIVE rows only. */}
              {owner && row.status === 'ACTIVE' ? (
                <Button variant="quiet" size="sm" onClick={() => setConfirming(row)}>
                  {he.subscribers.markUnsubscribed}
                </Button>
              ) : null}
            </div>
          )}
        />
      ) : null}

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

function SubscribersEmpty({
  tab, query, subscribeAddress, onClear,
}: { tab: TabKey; query: string; subscribeAddress: string; onClear: () => void }) {
  if (query) {
    return (
      <EmptyState
        title={he.interpolate(he.empty.search.title, { q: query }).join('')}
        action={<Button variant="secondary" size="sm" onClick={onClear}>{he.subscribers.clearSearch}</Button>}
      />
    );
  }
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
