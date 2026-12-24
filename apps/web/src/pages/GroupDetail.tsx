/**
 * apps/web/src/pages/GroupDetail.tsx — `/subscribers/groups/:id` (doc 21 §8.4, visual 23 §7.3).
 *
 * Three destructive-ish actions, each with its own honest state:
 *  - delete: a group a sent/scheduled broadcast used answers 409 `group_in_use`; the dialog then
 *    says why and offers the archive instead (the history keeps the group's name);
 *  - archive: hides it from the audience choice, members stay on the list;
 *  - remove a member: leaves the group only, never unsubscribes (doc 21 §8.4).
 * Membership changes go through the preview -> commit dialog in `components/groups.tsx`.
 */
import { preferences as hp } from '../i18n/index.ts';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, StatusChip } from '../components/status.tsx';
import { GroupNameDialog, MembershipDialog } from '../components/groups.tsx';
import { SmartGroupPanel } from '../components/smartGroup.tsx';
import { growth as hg } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import {
  api, ApiError, type GroupMemberRow, type GroupMembersPage, type GroupView, type SubscriberStatus,
} from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatDate, formatNumber } from '../lib/format.ts';
import { OwnerOnly, useIsOwner, useQuery, useToast } from '../lib/hooks.tsx';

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
  const [deleting, setDeleting] = useState<'confirm' | 'in_use' | null>(null);
  const [usedBy, setUsedBy] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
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

  const archive = () => run(async () => {
    try { await api(`/api/groups/${id}/archive`, { method: 'POST' }); }
    catch (err) { setArchiving(false); setDeleting(null); throw err; }
    setArchiving(false); setDeleting(null); toast(he.groups.archived); refresh();
  });

  const remove = () => run(async () => {
    let cleared = 0;
    try {
      const out = await api<{ deleted: true; draftsCleared?: number }>(`/api/groups/${id}`, { method: 'DELETE' });
      cleared = out?.draftsCleared ?? 0;
    } catch (err) {
      if (codeOf(err) === 'group_in_use') {
        setUsedBy(err instanceof ApiError ? String(err.detail['by'] ?? '') : '');
        setDeleting('in_use'); return;
      }
      setDeleting(null);
      throw err;
    }
    toast(cleared > 0 ? he.interpolate(he.groups.deletedWithDrafts, { n: cleared }).join('') : he.groups.deleted);
    navigate('/subscribers/groups');
  });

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
            <Link to={`/broadcasts/new?group=${g.id}`} className="btn btn--secondary btn--md">{he.groups.writeToGroup}</Link>
          </>
        ) : null}
        <OwnerOnly><Button variant="quiet" onClick={() => setRenaming(true)}>{he.groups.rename}</Button>
        {!archived ? <Button variant="quiet" onClick={() => setArchiving(true)}>{he.groups.archive}</Button> : null}
        <Button variant="destructive" onClick={() => setDeleting('confirm')}>{he.groups.delete}</Button></OwnerOnly>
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

      <Modal
        open={archiving} title={he.groups.archive} onClose={() => setArchiving(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setArchiving(false)}>{he.groups.cancel}</Button>
            <Button variant="primary" loading={busy} onClick={() => void archive()}>{he.groups.archive}</Button>
          </>
        )}
      >
        <p>{he.interpolate(he.groups.archiveConfirm, { name: g.name }).join('')}</p>
      </Modal>

      <Modal
        open={deleting !== null}
        title={deleting === 'in_use' ? he.groups.inUseTitle : he.groups.deleteTitle}
        onClose={() => setDeleting(null)}
        footer={deleting === 'in_use' ? (
          <>
            <Button variant="secondary" onClick={() => setDeleting(null)}>{he.groups.cancel}</Button>
            {archived ? null : <Button variant="primary" loading={busy} onClick={() => void archive()}>{he.groups.archive}</Button>}
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setDeleting(null)}>{he.groups.cancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => void remove()}>{he.groups.deleteAction}</Button>
          </>
        )}
      >
        {deleting === 'in_use'
          ? <InfoStrip tone="warn"><p role="alert">{(usedBy && hg.rules.inUse[usedBy]) || he.interpolate(he.groups.inUseBody, { name: g.name }).join('')}</p></InfoStrip>
          : (
            <>
              <p>{he.interpolate(he.groups.deleteConfirm, { name: g.name }).join('')}</p>
              <p>
                {g.draftsTargeting !== undefined && g.draftsTargeting > 0
                  ? he.interpolate(he.groups.deleteDrafts, { n: g.draftsTargeting }).join('')
                  : he.groups.deleteDraftsGeneric}
              </p>
            </>
          )}
      </Modal>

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
