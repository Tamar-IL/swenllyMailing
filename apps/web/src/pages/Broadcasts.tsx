/**
 * apps/web/src/pages/Broadcasts.tsx — the campaigns screen: sent, drafts, on the way out, archive.
 *
 * What it promises: every mailing is in one tab; a draft opens in the composer with one click; one that is paused says so from
 * every tab, with the reason and the way on; nothing that was sent can be deleted, only put away; and a list that has more
 * says how much more. The view lives in the address. Numbers are the ones we really have (`noOpens` says which we do not).
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { Tabs } from '../components/data.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import { IconPlus } from '../components/icons.tsx';
import { canResend, useCopies } from '../components/automationCopies.tsx';
import { TestSendDialog } from '../components/testSend.tsx';
import { SaveAsTemplateDialog } from '../components/saveAsTemplate.tsx';
import { CampaignCard, hrefOf } from '../components/campaigns/Card.tsx';
import { Toolbar } from '../components/campaigns/Toolbar.tsx';
import type { MenuItem } from '../components/campaigns/RowMenu.tsx';
import {
  bulkRequest, campaignError, CancelDialog, DeleteDialog, FoldersDialog, MoveDialog, PreviewDialog, RefusedLines, RenameDialog, useReviewOf,
} from '../components/campaigns/dialogs.tsx';
import * as hc from '../i18n/heCampaigns.ts';
import * as hw from '../i18n/heWriting.ts';
import * as hg from '../i18n/heGrowth.ts';
import * as he from '../i18n/he.ts';
import type { GroupView } from '../lib/api.ts';
import {
  defaultSort, firstTab, isNarrowed, readView, TABS, useCampaigns, viewQuery,
  type BulkResult, type CampaignRow, type CampaignTab, type CampaignView,
} from '../lib/campaigns.ts';
import { stripSubjectLabel } from '../lib/ft2.ts';
import { useAuth, useNow, useQuery, useToast } from '../lib/hooks.tsx';

type Dialog =
  | { kind: 'rename' | 'cancel' | 'preview' | 'test' | 'template'; row: CampaignRow }
  | { kind: 'move'; ids: string[]; current: string | null }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'folders' };

const NONE: ReadonlySet<string> = new Set();

export function BroadcastsScreen() {
  const auth = useAuth();
  // The server decides; this only leaves out what a member would be refused.
  const owner = auth.state.status !== 'signedIn' || auth.state.me.user.role === 'owner';
  const navigate = useNavigate();
  const toast = useToast();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const view = readView(params);
  const tab: CampaignTab = view.tab ?? 'sent';
  const query = viewQuery({ ...view, tab, sort: view.sort ?? defaultSort(tab) });
  // Something in the outbox changes by itself; the other tabs change only when somebody acts.
  const list = useCampaigns(query, tab === 'outbox' ? 15_000 : undefined);
  const groups = useQuery<{ groups: GroupView[] }>('/api/groups?archived=1');
  const copies = useCopies();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [refused, setRefused] = useState<BulkResult['refused']>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(NONE);
  const close = () => setDialog(null);

  const page = list.page;
  const rows = page?.rows ?? [];
  const change = (next: Partial<CampaignView>, how: { replace?: boolean } = {}) => setParams(viewQuery({ ...view, tab, ...next }), how);
  // Order belongs to a tab ("next to leave" makes no sense for drafts); the search and the filters follow the owner across tabs.
  const openTab = (to: CampaignTab) => change({ tab: to, sort: null, ...(view.audience === 'unchosen' && to !== 'drafts' ? { audience: '' } : {}) });

  // An address with no tab opens where there is something to see. Decided once, on the first answer.
  const placed = useRef(view.tab !== null);
  const counts = page?.counts;
  useEffect(() => {
    if (placed.current || !counts) return;
    placed.current = true;
    const to = firstTab(counts);
    if (to !== tab) change({ tab: to }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts]);

  // Ticks belong to the list they were made on, and only to rows that are still on it.
  useEffect(() => { setTicked(NONE); setRefused([]); setProblem(null); }, [query]);
  const chosen = rows.filter((r) => ticked.has(r.id));
  const tick = (ids: string[], on: boolean) => setTicked((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });

  const settle = (r: BulkResult, said: string) => {
    setDialog(null); setTicked(NONE); setRefused(r.refused);
    if (r.done.length > 0) toast(said);
    list.reload();
  };
  const put = async (action: 'archive' | 'unarchive', ids: string[]) => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try { const r = await bulkRequest(action, ids); settle(r, action === 'archive' ? hc.archive.done(r.done.length) : hc.archive.undone(r.done.length)); } catch (err) { setProblem(campaignError(err)); } finally { setBusy(false); }
  };

  const toTemplate = dialog?.kind === 'template' ? dialog.row : null;
  const template = useReviewOf(toTemplate?.id ?? null, (message) => { setDialog(null); setProblem(message); });

  const menuOf = (row: CampaignRow): MenuItem[] => {
    const act = (key: keyof typeof hc.menu & string, onSelect: () => void, danger = false): MenuItem => ({ key, label: hc.menu[key] as string, onSelect, danger });
    const draft = row.status === 'draft';
    const items: (MenuItem | false)[] = [
      draft && owner ? act('edit', () => navigate(hrefOf(row))) : !draft && act('report', () => navigate(hrefOf(row))),
      act('preview', () => setDialog({ kind: 'preview', row })),
      draft && owner && act('test', () => setDialog({ kind: 'test', row })),
      owner && { key: 'duplicate', label: hg.copies.duplicate, onSelect: () => copies.duplicate(row.id) },
      owner && canResend(row.status) && row.startedAt !== null && { key: 'resend', label: hg.copies.resend, onSelect: () => copies.askResend(row.id) },
      owner && act('rename', () => setDialog({ kind: 'rename', row })),
      owner && act('move', () => setDialog({ kind: 'move', ids: [row.id], current: row.folderId })),
      owner && act('template', () => setDialog({ kind: 'template', row })),
      owner && row.tab === 'sent' && act('archive', () => void put('archive', [row.id])),
      owner && row.archivedAt !== null && act('unarchive', () => void put('unarchive', [row.id])),
      row.tab === 'outbox' && act('cancel', () => setDialog({ kind: 'cancel', row }), true),
      draft && owner && act('delete', () => setDialog({ kind: 'delete', ids: [row.id] }), true),
    ];
    return items.filter((x): x is MenuItem => x !== false);
  };

  const narrowed = isNarrowed(view);
  const matching = page?.matching[tab] ?? 0;
  const hidden = matching - rows.length;
  const elsewhere = page ? TABS.filter((t) => t !== tab && page.matching[t] > 0) : [];
  const putBack = chosen.filter((r) => r.archivedAt !== null).map((r) => r.id);
  const nothingYet = page !== null && TABS.every((t) => page.counts[t] === 0);
  const write = <Link to="/broadcasts/new" className="btn btn--primary btn--md"><IconPlus size={18} />{nothingYet ? he.broadcasts.writeFirst : he.broadcasts.newBroadcast}</Link>;

  return (
    <>
      <ScreenHeader title={he.broadcasts.title} actions={write} />
      <BroadcastsSubnav />
      {copies.dialogs}

      {/* A paused mailing waits for the owner, so it is said wherever they are. In its own tab its card says why. */}
      {page && page.paused > 0 && tab !== 'outbox' ? (
        <InfoStrip tone="warn">
          <p role="status" className="campaign-strip"><strong>{hc.paused.elsewhere(page.paused)}</strong>{' '}
            <Link to={`/broadcasts?${viewQuery({ ...readView(new URLSearchParams()), tab: 'outbox' })}`}>{hc.paused.show}</Link></p>
        </InfoStrip>
      ) : null}

      <div className="campaign-tabs"><Tabs<CampaignTab> ariaLabel={hc.tabs.label} active={tab} onSelect={openTab}
        items={TABS.map((key) => ({ key, label: hc.tabs[key], count: page?.counts[key] }))} /></div>

      {page && (page.counts[tab] > 0 || narrowed) ? (
        <Toolbar view={view} tab={tab} groups={groups.data?.groups ?? []} folders={page.folders}
          onChange={(next) => change(next, { replace: next.q !== undefined })} onManageFolders={owner ? () => setDialog({ kind: 'folders' }) : null} />
      ) : null}

      {problem ? <InfoStrip tone="warn"><p role="alert">{problem}</p></InfoStrip> : null}
      {refused.length > 0 ? (
        <InfoStrip tone="warn">
          <div role="alert"><p><strong>{hc.refusals.title}</strong></p><RefusedLines refused={refused} /></div>
          {refused.some((r) => r.reason === 'not_a_draft') ? <p>{hc.archive.why}</p> : null}
        </InfoStrip>
      ) : null}

      {list.loading && rows.length === 0 && !list.error ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={he.errors.loadFailed} onRetry={list.reload} retryLabel={he.errors.retry} /> : null}

      {page && !list.loading && !list.error && rows.length === 0 ? (
        narrowed ? (
          <EmptyState title={hc.empty.filtered}
            body={elsewhere.length > 0 ? hc.empty.elsewhere : undefined}
            action={(
              <span className="campaign-jumps">
                {elsewhere.map((t) => <Button key={t} variant="secondary" size="sm" onClick={() => openTab(t)}>{hc.empty.jump(hc.tabs[t], page.matching[t])}</Button>)}
                <Button variant="text" size="sm" onClick={() => change({ q: '', audience: '', folder: '', from: '', to: '' })}>{hc.toolbar.clear}</Button>
              </span>
            )} />
        ) : tab === 'sent' && page.counts.archive > 0 ? (
          <EmptyState title={hw.sentArchived.title} body={hw.sentArchived.body(page.counts.archive)}
            action={<Button variant="secondary" size="sm" onClick={() => openTab('archive')}>{hw.sentArchived.open}</Button>} />
        ) : <EmptyState title={hc.empty[tab].title} body={hc.empty[tab].body} {...(tab === 'archive' ? {} : { action: write })} />
      ) : null}

      {rows.length > 0 && !list.error ? (
        <div className="campaign-results">
          {owner ? (
            <div className={`campaign-select${chosen.length > 0 ? ' is-active' : ''}`} role="group" aria-label={hc.bulk.label}>
              <label className="check-line">
                <input type="checkbox" checked={chosen.length === rows.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < rows.length; }}
                  onChange={(e) => tick(rows.map((r) => r.id), e.currentTarget.checked)} />
                <span>{hc.list.selectAll(rows.length)}</span>
              </label>
              <strong role="status">{chosen.length > 0 ? hc.bulk.selected(chosen.length) : null}</strong>
              {chosen.length > 0 ? (
                <span className="campaign-select__actions">
                  {tab === 'drafts' ? <Button variant="destructive" size="sm" onClick={() => setDialog({ kind: 'delete', ids: chosen.map((r) => r.id) })}>{hc.menu.delete}</Button> : null}
                  {tab === 'sent' ? <Button variant="secondary" size="sm" loading={busy} onClick={() => void put('archive', chosen.map((r) => r.id))}>{hc.menu.archive}</Button> : null}
                  {tab === 'archive' ? putBack.length > 0
                    ? <Button variant="secondary" size="sm" loading={busy} onClick={() => void put('unarchive', putBack)}>{hc.menu.unarchive}</Button>
                    : <Button variant="secondary" size="sm" disabled disabledReason={hc.archive.nothing}>{hc.menu.unarchive}</Button> : null}
                  <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'move', ids: chosen.map((r) => r.id), current: null })}>{hc.menu.move}</Button>
                  <Button variant="quiet" size="sm" onClick={() => setTicked(NONE)}>{hc.bulk.clear}</Button>
                </span>
              ) : null}
              {chosen.length === rows.length && hidden > 0 ? <span className="campaign-select__note">{hc.list.notShown(hidden)}</span> : null}
            </div>
          ) : null}
          <ul className={`campaigns${list.stale ? ' is-stale' : ''}`} aria-label={hc.list.label(hc.tabs[tab])} aria-busy={list.stale || undefined}>
            {rows.map((row) => (
              <CampaignCard key={row.id} row={row} now={now} menu={menuOf(row)} folderName={page!.folders.find((f) => f.id === row.folderId)?.name ?? null}
                ticked={owner ? ticked.has(row.id) : null} onTick={(on) => tick([row.id], on)}
                onPreview={() => setDialog({ kind: 'preview', row })} onCancel={() => setDialog({ kind: 'cancel', row })} />
            ))}
          </ul>
          <div className="campaign-more">
            <p className="muted" role="status">{hc.list.shown(rows.length, matching)}</p>
            {page!.nextCursor !== null ? <Button variant="secondary" loading={list.loadingMore} onClick={list.more}>{hc.list.more}</Button> : null}
            {list.moreFailed ? <p role="alert">{hc.list.moreFailed}</p> : null}
          </div>
          {tab === 'sent' ? <p className="footnote">{hc.numbers.note} {he.broadcasts.noOpens}</p> : null}
        </div>
      ) : null}

      {dialog?.kind === 'rename' ? <RenameDialog row={dialog.row} onClose={close} onDone={() => { close(); list.reload(); }} /> : null}
      {dialog?.kind === 'move' ? <MoveDialog ids={dialog.ids} current={dialog.current} folders={page?.folders ?? []} onClose={close} onDone={(r) => settle(r, hc.folders.moved(r.done.length))} /> : null}
      {dialog?.kind === 'delete' ? <DeleteDialog ids={dialog.ids} onClose={close} onDone={(r) => settle(r, hc.remove.done(r.done.length))} /> : null}
      {dialog?.kind === 'cancel' ? <CancelDialog row={dialog.row} canCopy={owner} onClose={close} onChanged={list.reload} onReopen={() => { const { id } = dialog.row; close(); copies.duplicate(id); }} /> : null}
      {dialog?.kind === 'preview' ? <PreviewDialog row={dialog.row} onClose={close} /> : null}
      {dialog?.kind === 'folders' ? <FoldersDialog folders={page?.folders ?? []} onClose={close} onChanged={list.reload} /> : null}
      <TestSendDialog open={dialog?.kind === 'test'} source="draft" sourceId={dialog?.kind === 'test' ? dialog.row.id : null} onClose={close} />
      <SaveAsTemplateDialog open={template !== null} subject={template ? stripSubjectLabel(template.subject) : ''} body={template && !template.design ? template.bodyText : ''} design={template?.design ?? null} onClose={close} />
    </>
  );
}
