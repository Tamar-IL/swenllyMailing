/**
 * apps/web/src/pages/GroupDetail.tsx — `/subscribers/groups/:id` (doc 21 §8.4, visual 23 §7.3).
 *
 * Three destructive-ish actions, each with its own honest state:
 *  - archive and delete: `components/groupUses.tsx` shows what uses the group and what will happen to each first; a group
 *    that cannot be deleted says why and offers the archive (the history keeps the group's name);
 *  - remove a member: leaves the group only, never unsubscribes (doc 21 §8.4).
 * Membership changes go through the preview -> commit dialog in `components/groups.tsx`.
 */
import { preferences as hp } from '../i18n/index.ts';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { GroupEndDialog, type GroupEnd } from '../components/groupUses.tsx';
import { GroupNameDialog, MembershipDialog } from '../components/groups.tsx';
import { SmartGroupPanel } from '../components/smartGroup.tsx';
import { growth as hg } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import {
  api, type GroupMemberRow, type GroupMembersPage, type GroupView, type SubscriberStatus,
} from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatDate, formatNumber } from '../lib/format.ts';
import { OwnerOnly, useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';
import { ScreenLink } from '../components/refused.tsx';

export function GroupDetailScreen() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const owner = useIsOwner();   // who is in a group is the owner's: a running automation writes to them the moment they join
  const group = useQuery<{ group: GroupView }>(`/api/groups/${id}`);
  const [pages, setPages] = useState<GroupMembersPage[]>([]);
  const [membersError, setMembersError] = useState(false);
  const [membersLoading, setMembersLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [renaming, setRenaming] = useState(false);
  const [ending, setEnding] = useState<GroupEnd | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<GroupMemberRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const g = group.data?.group ?? null;

  const loadPage = async (page: number, replace: boolean) => {
    setMembersLoading(true); setMembersError(false);
    try {
      const out = await api<GroupMembersPage>(`/api/groups/${id}/members?page=${page}`);
      setPages((prev) => (replace ? [out] : [...prev, out]));
    } catch { setMembersError(true); }
    finally { setMembersLoading(false); }
  };
  useEffect(() => { void loadPage(1, true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id, reloadKey]);

  const refresh = () => { group.refetch(); setReloadKey((k) => k + 1); };

  /** One guard for every action button: a second click while one is in flight is nothing. */
  const run = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { await fn(); }
    catch (err) { setError(fallbackMessage(err, he.errors.saveFailed)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const rename = async (name: string) => {
    await api(`/api/groups/${id}`, { method: 'PATCH', body: { name } });
    setRenaming(false); toast(he.groups.renamed); group.refetch();
  };

  const saveProposal = () => run(async () => {
    if (!g?.contentDigest) return;
    try { await api(`/api/groups/${id}/save`, { method: 'POST', body: { contentDigest: g.contentDigest } }); }
    catch (err) {
      if (codeOf(err) === 'content_changed') { toast(he.groups.contentChanged); refresh(); return; }
      throw err;
    }
    toast(he.groups.saved); refresh();
  });

  if (group.loading && !g) return <Loading label={he.shell.loading} />;
  if (group.error?.isNotFound) {
    return <EmptyState title={he.groups.notFound} action={<Link to="/subscribers/groups" className="btn btn--secondary btn--sm">{he.groups.back}</Link>} />;
  }
  if (group.error || !g) return <ErrorState title={he.errors.loadFailed} onRetry={group.refetch} retryLabel={he.errors.retry} />;

  const rows = pages.flatMap((p) => p.rows);
  const total = pages[0]?.total ?? g.members;
  const lastPage = pages[pages.length - 1];
  const hasMore = rows.length < total && lastPage !== undefined;
  const archived = g.archivedAt !== null;

  const columns: Column<GroupMemberRow>[] = [
    { key: 'email', header: he.groups.memberColumns.email, primary: true, stackedAs: 'headline', cell: (r) => (
      <Link to={`/subscribers/${r.subscriberId}`} className="cell-link"><Machine value={r.email} truncate /></Link>
    ) },
    { key: 'status', header: he.groups.memberColumns.status, stackedAs: 'beneath', cell: (r) => <StatusChip status={r.status as SubscriberStatus} /> },
    { key: 'source', header: he.groups.memberColumns.source, cell: (r) => (r.source === 'rule' ? hg.rules.badge : r.source === 'preference' ? hp.held.memberSource : he.groups.memberSource[r.source] ?? r.source) },
    { key: 'added', header: he.groups.memberColumns.added, cell: (r) => <span className="num">{formatDate(r.addedAt)}</span> },
  ];

  return (
    <>
      <p><Link to="/subscribers/groups" className="btn btn--text btn--sm">{he.groups.back}</Link></p>
      <ScreenHeader
        title={g.name}
        chip={(
          <>
            {g.createdByAssistant ? <span className="chip-neutral">{he.groups.assistantChip}</span> : null}
            {archived ? <span className="chip-neutral">{he.groups.archivedChip}</span> : null}
            {g.rule ? <span className="chip-neutral chip-neutral--smart">{hg.rules.badge}</span> : null}
          </>
        )}
      />
      <p className="counts-line">
        {he.interpolate(he.groups.counts, { n: formatNumber(g.members), a: formatNumber(g.active), p: formatNumber(g.pending) }).join('')}
      </p>
      <p className="footnote">{he.groups.standing}</p>

      {!g.ownerSaved ? (
        <InfoStrip tone="warn">
          <p>{he.groups.unsavedNote}</p>
          <div className="strip-actions">
            <OwnerOnly><Button variant="primary" loading={busy} onClick={() => void saveProposal()}>{he.groups.save}</Button></OwnerOnly>
          </div>
        </InfoStrip>
      ) : null}
      {archived ? <InfoStrip><p>{he.groups.archivedNote}</p></InfoStrip> : null}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}

      {owner && !archived && g.ownerSaved ? <SmartGroupPanel group={g} onChanged={refresh} /> : null}

      <div className="head-actions">
        {!archived && g.ownerSaved ? (
          <>
            {g.rule || !owner ? null : <Button variant="secondary" onClick={() => setAdding(true)}>{he.groups.addMembers}</Button>}
            <ScreenLink to={`/broadcasts/new?group=${g.id}`} className="btn btn--secondary btn--md">{he.groups.writeToGroup}</ScreenLink>
          </>
        ) : null}
        <OwnerOnly><Button variant="quiet" onClick={() => setRenaming(true)}>{he.groups.rename}</Button>
        {!archived ? <Button variant="quiet" onClick={() => setEnding('archive')}>{he.groups.archive}</Button> : null}
        <Button variant="destructive" onClick={() => setEnding('delete')}>{he.groups.delete}</Button></OwnerOnly>
      </div>

      <h2 className="section__title">{he.groups.membersTitle}</h2>
      {membersLoading && rows.length === 0 ? <Loading label={he.shell.loading} /> : null}
      {membersError ? <ErrorState title={he.errors.loadFailed} onRetry={() => setReloadKey((k) => k + 1)} retryLabel={he.errors.retry} /> : null}
      {!membersLoading && !membersError && rows.length === 0 ? (
        <EmptyState
          title={he.groups.membersEmpty}
          action={owner && !archived && g.ownerSaved && !g.rule ? <Button variant="secondary" onClick={() => setAdding(true)}>{he.groups.addMembers}</Button> : undefined}
        />
      ) : null}
      {rows.length > 0 ? (
        <>
          <DataTable
            caption={he.groups.membersTitle} columns={columns} rows={rows} rowKey={(r) => r.subscriberId}
            {...(archived || g.rule || !owner ? {} : {
              actions: (r: GroupMemberRow) => (
                <Button variant="quiet" size="sm" onClick={() => setRemoving(r)}>{he.groups.removeFromGroup}</Button>
              ),
            })}
          />
          <p className="footnote">{he.interpolate(he.groups.memberCount, { shown: formatNumber(rows.length), total: formatNumber(total) }).join('')}</p>
          {hasMore ? (
            <Button variant="secondary" size="sm" loading={membersLoading} onClick={() => void loadPage(lastPage.page + 1, false)}>{he.groups.loadMore}</Button>
          ) : null}
        </>
      ) : null}

      <GroupNameDialog
        open={renaming} title={he.groups.renameTitle} submitLabel={he.groups.renameSave} initial={g.name}
        onSubmit={rename} onClose={() => setRenaming(false)}
      />

      <GroupEndDialog
        end={ending} group={g} onClose={() => setEnding(null)}
        onDone={(end, cleared) => {
          setEnding(null);
          if (end === 'archive') { toast(he.groups.archived); refresh(); return; }
          toast(cleared > 0 ? he.interpolate(he.groups.deletedWithDrafts, { n: cleared }).join('') : he.groups.deleted);
          navigate('/subscribers/groups');
        }}
      />

      <MembershipDialog
        open={adding} mode="add" groupId={g.id} groupName={g.name}
        onClose={() => setAdding(false)}
        onDone={(m) => { setAdding(false); toast(m); refresh(); }}
      />
      <MembershipDialog
        open={removing !== null} mode="remove" groupId={g.id} groupName={g.name}
        removeIds={removing ? [removing.subscriberId] : []}
        onClose={() => setRemoving(null)}
        onDone={(m) => { setRemoving(null); toast(m); refresh(); }}
      />
    </>
  );
}
