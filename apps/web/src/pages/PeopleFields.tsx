/** apps/web/src/pages/PeopleFields.tsx — `/subscribers/fields`: the details an owner keeps about people. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, CopyButton, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { DataTable, type Column } from '../components/data.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { CreateFieldDialog, DeleteFieldDialog, RenameFieldDialog } from '../components/people/FieldDialogs.tsx';
import { fieldToken } from '../lib/design.ts';
import type { FieldList, FieldView } from '../lib/people.ts';
import { useMe, useQuery, useToast } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';

export function PeopleFieldsScreen() {
  const owner = useMe().user.role === 'owner';
  const toast = useToast();
  const list = useQuery<FieldList>('/api/subscriber-fields');
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<FieldView | null>(null);
  const [deleting, setDeleting] = useState<FieldView | null>(null);
  const fields = list.data?.fields ?? [], max = list.data?.max ?? 0;
  const full = list.data !== null && fields.length >= max;

  const token = (f: FieldView) => fieldToken(f.name, t.fields.fallbackSample);
  const columns: Column<FieldView>[] = [
    { key: 'name', header: t.fields.columns.name, primary: true, stackedAs: 'headline', cell: (f) => <strong dir="auto">{f.name}</strong> },
    { key: 'kind', header: t.fields.columns.kind, cell: (f) => t.fields.kinds[f.kind] },
    {
      key: 'values', header: t.fields.columns.values,
      cell: (f) => (f.values === 0 ? <span className="muted">{t.fields.values(0)}</span> : <Link to={`/subscribers?field=${f.id}&op=not_empty`}>{t.fields.values(f.values)}</Link>),
    },
    {
      key: 'token', header: t.fields.columns.token,
      cell: (f) => <span className="field-token"><code dir="auto">{token(f)}</code><CopyButton value={token(f)} label={t.fields.copyToken} toastMessage={t.fields.copied} /></span>,
    },
  ];
  const create = <Button variant="primary" onClick={() => setCreating(true)}>{t.fields.create}</Button>;

  return (
    <>
      <ScreenHeader title={he.subscribers.title} actions={owner && list.data && fields.length > 0 && !full ? create : undefined} />
      <SubscribersSubnav />
      <div className="people-intro">
        <h2 className="page-sub">{t.fields.title}</h2>
        <p className="lead">{t.fields.lead}</p>
      </div>
      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={t.loadFailed} onRetry={list.refetch} retryLabel={t.retry} /> : null}
      {list.data && fields.length === 0 ? <EmptyState title={t.fields.empty} body={t.fields.emptyBody} action={owner ? create : undefined} /> : null}
      {fields.length > 0 ? (
        <>
          <DataTable
            caption={t.fields.title} columns={columns} rows={fields} rowKey={(f) => f.id}
            {...(owner ? {
              actions: (f: FieldView) => (
                <div className="row-actions">
                  <Button variant="quiet" size="sm" aria-label={t.fields.renameOf(f.name)} onClick={() => setRenaming(f)}>{t.fields.rename}</Button>
                  <Button variant="quiet" size="sm" aria-label={t.fields.deleteOf(f.name)} onClick={() => setDeleting(f)}>{t.fields.delete}</Button>
                </div>
              ),
            } : {})}
          />
          <p className="footnote">{full ? t.fields.limitReached(max) : t.fields.limit(fields.length, max)} · {t.fields.whereNote}</p>
          <p className="footnote">{t.fields.linkNote}</p>
        </>
      ) : null}
      {!owner && list.data ? <p className="footnote">{t.fields.ownerOnly}</p> : null}

      <CreateFieldDialog open={creating} onClose={() => setCreating(false)} onCreated={(f) => { setCreating(false); toast(t.fields.created(f.name)); list.refetch(); }} />
      <RenameFieldDialog field={renaming} onClose={() => setRenaming(null)} onDone={() => { setRenaming(null); toast(t.fields.renamed); list.refetch(); }} />
      <DeleteFieldDialog field={deleting} onClose={() => setDeleting(null)} onDone={(name) => { setDeleting(null); toast(t.fields.deleted(name)); list.refetch(); }} />
    </>
  );
}
