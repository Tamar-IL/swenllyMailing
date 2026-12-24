/** apps/web/src/pages/SmartGroups.tsx — `/subscribers/smart`: ready-made groups with live counts, then the owner's own. */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { CreateGroupDialog } from '../components/groups.tsx';
import { Suggestions } from '../components/people/Suggestions.tsx';
import type { GroupRule, GroupView } from '../lib/api.ts';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';

export function SmartGroupsScreen() {
  const owner = useMe().user.role === 'owner';
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery<{ groups: GroupView[] }>('/api/groups');
  const [creating, setCreating] = useState(false);
  const [start, setStart] = useState<{ name: string; rule: GroupRule } | null>(null);
  const open = (from: typeof start) => { setStart(from); setCreating(true); };
  const groups = (list.data?.groups ?? []).filter((g) => g.rule);
  const columns: Column<GroupView>[] = [
    { key: 'name', header: he.groups.columns.name, primary: true, stackedAs: 'headline', cell: (g) => <Link to={`/subscribers/groups/${g.id}`} className="cell-link"><UserText value={g.name} /></Link> },
    { key: 'active', header: he.groups.columns.active, cell: (g) => <span className="num">{formatNumber(g.active)}</span> },
    { key: 'synced', header: t.smart.synced, cell: (g) => (g.ruleSyncedAt ? <span className="num">{formatDateTime(g.ruleSyncedAt)}</span> : <span className="muted">—</span>) },
  ];
  return (
    <>
      <ScreenHeader title={he.subscribers.title} actions={owner ? <Button variant="primary" onClick={() => open(null)}>{t.smart.newSmart}</Button> : undefined} />
      <SubscribersSubnav />
      <p className="lead">{t.smart.lead}</p>
      <Suggestions onCreated={list.refetch} onAdapt={open} />
      <section aria-labelledby="my-smart">
        <h2 id="my-smart" className="page-sub">{t.smart.mine}</h2>
        {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
        {list.error ? <ErrorState title={t.loadFailed} onRetry={list.refetch} retryLabel={t.retry} /> : null}
        {list.data && groups.length === 0 ? <EmptyState title={t.smart.none} body={t.smart.noneBody} /> : null}
        {groups.length > 0 ? <DataTable caption={t.smart.mine} columns={columns} rows={groups} rowKey={(g) => g.id} /> : null}
      </section>
      <CreateGroupDialog open={creating} startWith="smart" start={start} onClose={() => setCreating(false)}
        onCreated={(name, id) => { setCreating(false); toast(t.smart.created(name)); navigate(`/subscribers/groups/${id}`); }} />
    </>
  );
}
