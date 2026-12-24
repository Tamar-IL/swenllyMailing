/**
 * apps/web/src/pages/Groups.tsx — `/subscribers/groups` (doc 21 §8.2, §8.3, visual 23 §7.2).
 *
 * A group is a fixed set the owner chose, and the list says what it means in numbers that cannot
 * be misread: members, active (who would really receive) and pending (who would not) are three
 * columns, never one.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { CreateGroupDialog } from '../components/groups.tsx';
import { growth as hg } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import { type GroupView } from '../lib/api.ts';
import { formatDate, formatNumber } from '../lib/format.ts';
import { OwnerOnly, useQuery, useToast } from '../lib/hooks.tsx';

export function GroupsScreen() {
  const navigate = useNavigate();
  const toast = useToast();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const list = useQuery<{ groups: GroupView[] }>(archived ? '/api/groups?archived=1' : '/api/groups');

  const columns: Column<GroupView>[] = [
    {
      key: 'name', header: he.groups.columns.name, primary: true, stackedAs: 'headline',
      cell: (g) => (
        <>
          <Link to={`/subscribers/groups/${g.id}`} className="cell-link"><UserText value={g.name} /></Link>
          {g.rule ? <span className="chip-neutral chip-neutral--smart">{hg.rules.badge}</span> : null}
          {g.createdByAssistant ? <span className="chip-neutral">{he.groups.assistantChip}</span> : null}
          {g.archivedAt ? <span className="chip-neutral">{he.groups.archivedChip}</span> : null}
          {!g.ownerSaved ? <span className="chip-neutral">{he.groups.unsavedChip}</span> : null}
        </>
      ),
    },
    { key: 'members', header: he.groups.columns.members, cell: (g) => <span className="num">{formatNumber(g.members)}</span> },
    { key: 'active', header: he.groups.columns.active, cell: (g) => <span className="num">{formatNumber(g.active)}</span> },
    { key: 'pending', header: he.groups.columns.pending, cell: (g) => <span className="num">{formatNumber(g.pending)}</span> },
    { key: 'created', header: he.groups.columns.created, cell: (g) => <span className="num">{formatDate(g.createdAt)}</span> },
  ];

  const created = (name: string, id: string) => {
    setCreating(false);
    toast(he.interpolate(he.groups.created, { name }).join(''));
    navigate(`/subscribers/groups/${id}`);
  };

  // Smart groups have their own tab; an archived one is looked for here, with the rest of the archive.
  const groups = (list.data?.groups ?? []).filter((g) => archived || !g.rule);
  return (
    <>
      <ScreenHeader
        title={he.subscribers.title}
        actions={<OwnerOnly><Button variant="primary" onClick={() => setCreating(true)}>{he.groups.newGroup}</Button></OwnerOnly>}
      />
      <SubscribersSubnav />

      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} /> : null}

      {list.data && groups.length === 0 ? (
        <EmptyState
          title={he.groups.emptyTitle} body={he.groups.mentalModel}
          action={<OwnerOnly><Button variant="primary" onClick={() => setCreating(true)}>{he.groups.newGroup}</Button></OwnerOnly>}
        />
      ) : null}

      {groups.length > 0 ? (
        <>
          <DataTable caption={he.groups.title} columns={columns} rows={groups} rowKey={(g) => g.id} />
          <p className="footnote">{he.groups.standing}</p>
        </>
      ) : null}

      {list.data ? (
        <div className="head-actions">
          <Button variant="quiet" size="sm" onClick={() => setArchived((v) => !v)}>
            {archived ? he.groups.hideArchived : he.groups.showArchived}
          </Button>
        </div>
      ) : null}

      <CreateGroupDialog open={creating} onCreated={created} onClose={() => setCreating(false)} />
    </>
  );
}
