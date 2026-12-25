/** apps/web/src/pages/Forms.tsx: `/subscribers/forms`, the sign-up forms with what each one really brought in. */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CreateFormDialog, FormThumb } from '../components/forms/dialogs.tsx';
import { FormStatus } from '../components/forms/FormStatus.tsx';
import { useFormActions } from '../components/forms/useFormActions.tsx';
import { RowMenu } from '../components/campaigns/RowMenu.tsx';
import { FilterChips } from '../components/data.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { formatDateTime, formatNumber, formatRelative } from '../lib/format.ts';
import { formPath, type FormList, type FormSummary } from '../lib/forms.ts';
import { useMe, useNow, useQuery } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { forms as t } from '../i18n/index.ts';

export function FormsScreen() {
  const owner = useMe().user.role === 'owner';
  const go = useNavigate();
  const now = useNow();
  const list = useQuery<FormList>('/api/forms');
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<'current' | 'archive'>('current');
  const { menuOf, dialogs } = useFormActions({ onChanged: list.refetch, onRemoved: list.refetch, onCopied: (id) => go(formPath(id)) });

  const all = list.data?.forms ?? [], max = list.data?.max ?? 0;
  const archived = all.filter((f) => f.status === 'archived');
  const current = all.filter((f) => f.status !== 'archived');
  const rows = shown === 'archive' ? archived : current;
  const full = list.data !== null && all.length >= max;
  const create = <Button variant="primary" onClick={() => setCreating(true)}>{t.list.create}</Button>;

  return (
    <>
      <ScreenHeader title={he.subscribers.title} actions={owner && all.length > 0 && !full ? create : undefined} />
      <SubscribersSubnav />
      <div className="people-intro">
        <h2 className="page-sub">{t.list.title}</h2>
        <p className="lead">{t.list.lead}</p>
        <p className="forms-kit"><Link to="/signup-kit">{t.list.kit}</Link></p>
      </div>
      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} /> : null}
      {list.data && all.length === 0 ? <EmptyState title={t.list.emptyTitle} body={owner ? t.list.emptyBody : t.list.ownerOnly} action={owner ? create : undefined} /> : null}
      {archived.length > 0 ? (
        <FilterChips ariaLabel={t.list.which} active={shown} onSelect={setShown} items={[{ key: 'current', label: t.list.current(current.length) }, { key: 'archive', label: t.list.archive(archived.length) }]} />
      ) : null}
      {all.length > 0 && rows.length === 0 ? <p className="footnote">{shown === 'archive' ? t.list.emptyArchive : t.list.noCurrent}</p> : null}
      {rows.length > 0 ? <ul className="forms-list">{rows.map((f) => <FormCard key={f.id} form={f} owner={owner} now={now} menu={owner ? menuOf(f) : []} />)}</ul> : null}
      {full ? <p className="footnote">{t.list.limit(max)}</p> : null}
      {all.length > 0 ? <p className="footnote">{t.list.note}</p> : null}
      {!owner && all.length > 0 ? <p className="footnote">{t.list.ownerOnly}</p> : null}
      <CreateFormDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); go(formPath(id)); }} />
      {dialogs}
    </>
  );
}

function FormCard({ form: f, owner, now, menu }: { form: FormSummary; owner: boolean; now: Date; menu: ReturnType<ReturnType<typeof useFormActions>['menuOf']> }) {
  const c = f.counts;
  return (
    <li className="form-card">
      <FormThumb src={`/api/forms/${f.id}/preview?v=${encodeURIComponent(f.updatedAt)}`} title={t.list.preview(f.name)} kind={f.kind} />
      <div className="form-card__main">
        <h3 className="form-card__name"><Link to={formPath(f.id)} dir="auto">{f.name}</Link><FormStatus status={f.status} /></h3>
        <p className="form-card__meta">{t.kinds[f.kind].name}</p>
        {c.requests > 0 ? (
          <dl className="form-card__numbers">
            <div><dt>{t.list.total}</dt><dd className="num"><Link to={formPath(f.id, 'people')}>{formatNumber(c.requests)}</Link></dd></div>
            <div><dt>{t.list.confirmed}</dt><dd className="num">{formatNumber(c.confirmed)}</dd></div>
            <div><dt>{t.list.waiting}</dt><dd className="num">{formatNumber(c.waiting)}</dd></div>
          </dl>
        ) : <p className="form-card__none">{t.list.requests(0)}</p>}
        {f.lastRequestAt ? <p className="form-card__meta"><time dateTime={f.lastRequestAt} title={formatDateTime(f.lastRequestAt)}>{t.list.last(formatRelative(f.lastRequestAt, now))}</time></p> : null}
        {f.status !== 'draft' && f.unpublishedChanges ? <p className="form-card__meta">{t.list.unpublished}</p> : null}
        {f.pausedReason ? <p className="form-card__attention">{t.selfPaused.reason[f.pausedReason] ?? f.pausedReason}</p> : null}
        {f.codeOld ? <p className="form-card__attention">{t.list.codeOld} <Link to={formPath(f.id, 'share')} aria-label={t.action.of(t.list.codeOldGo, f.name)}>{t.list.codeOldGo}</Link></p> : null}
        {f.attention.map((a) => <p key={a} className="form-card__attention">{t.list.attention[a] ?? a}</p>)}
      </div>
      <div className="form-card__actions">
        {owner ? <Link className="btn btn--secondary btn--sm" to={formPath(f.id)} aria-label={t.action.of(t.action.edit, f.name)}>{t.action.edit}</Link> : null}
        {f.status === 'active' || f.status === 'paused' ? <Link className="btn btn--secondary btn--sm" to={formPath(f.id, 'share')} aria-label={t.action.of(t.action.share, f.name)}>{t.action.share}</Link> : null}
        {menu.length > 0 ? <RowMenu label={t.action.more(f.name)} items={menu} /> : null}
      </div>
    </li>
  );
}
