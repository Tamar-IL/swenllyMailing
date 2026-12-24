/** Who signed up through this form, and what became of each request. */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../../lib/bidi.tsx';
import { DataTable, FilterChips, type Column } from '../data.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../primitives.tsx';
import { api } from '../../lib/api.ts';
import { formatDateTime } from '../../lib/format.ts';
import { formPath, type FormView, type Signup } from '../../lib/forms.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { forms as t } from '../../i18n/index.ts';

type Page = { rows: Signup[]; next: string | null };
type State = 'all' | Signup['state'];

export function SignupsPanel({ form }: { form: FormView }) {
  const [state, setState] = useState<State>('all');
  const base = `/api/forms/${form.id}/signups`;
  const q = state === 'all' ? '' : `state=${state}`;
  const first = useQuery<Page>(q ? `${base}?${q}` : base);
  const [more, setMore] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);
  useEffect(() => { turn.current += 1; setMore(null); setFailed(false); setBusy(false); }, [first.data]);
  const rows = [...(first.data?.rows ?? []), ...(more?.rows ?? [])];
  const next = more ? more.next : first.data?.next ?? null;
  const load = async () => {
    if (!next || busy) return;
    const mine = turn.current;
    setBusy(true); setFailed(false);
    try {
      const page = await api<Page>(`${base}?${q ? `${q}&` : ''}after=${encodeURIComponent(next)}`);
      // Another filter was chosen while this was on its way: its rows are not this list's rows.
      if (mine === turn.current) setMore((m) => ({ rows: [...(m?.rows ?? []), ...page.rows], next: page.next }));
    } catch { if (mine === turn.current) setFailed(true); } finally { if (mine === turn.current) setBusy(false); }
  };
  const columns: Column<Signup>[] = [
    {
      key: 'who', header: t.people.columns.who, primary: true, stackedAs: 'headline',
      cell: (r) => (
        <span className="form-who">
          {r.name ? <strong dir="auto">{r.name}</strong> : null}
          {r.subscriberId ? <Link to={`/subscribers/${r.subscriberId}`}><Machine value={r.email} /></Link> : <Machine value={r.email} />}
        </span>
      ),
    },
    { key: 'state', header: t.people.columns.state, stackedAs: 'beneath', cell: (r) => <>{t.people.state[r.state]}{r.waitingGroups > 0 ? <span className="form-who__note">{t.people.waitsForMailing}</span> : null}</> },
    { key: 'at', header: t.people.columns.at, cell: (r) => <time dateTime={r.submittedAt}>{formatDateTime(r.submittedAt)}</time> },
    { key: 'decided', header: t.people.columns.decided, cell: (r) => (r.decidedAt ? <time dateTime={r.decidedAt}>{formatDateTime(r.decidedAt)}</time> : '–') },
  ];
  const c = form.counts;
  if (c.requests === 0) return <EmptyState title={t.people.empty} body={t.people.emptyBody} action={form.status === 'active' ? <Link className="btn btn--primary btn--md" to={formPath(form.id, 'share')}>{t.action.share}</Link> : undefined} />;
  return (
    <div className="form-people">
      <FilterChips
        ariaLabel={t.people.filtersLabel} active={state} onSelect={setState}
        items={(['all', 'waiting', 'confirmed', 'declined'] as const).map((k) => ({ key: k, label: t.people.filters[k] }))}
      />
      {first.loading && !first.data ? <Loading label={t.editor.loading} /> : null}
      {first.error ? <ErrorState title={t.editor.loadFailed} onRetry={first.refetch} retryLabel={t.editor.reload} /> : null}
      {first.data && rows.length === 0 ? <p className="footnote">{t.people.emptyFilter}</p> : null}
      {rows.length > 0 ? <DataTable caption={t.people.caption} columns={columns} rows={rows} rowKey={(r) => r.id} /> : null}
      {next ? <p><Button variant="secondary" loading={busy} onClick={() => void load()}>{t.people.more}</Button></p> : null}
      {failed ? <p className="field__error" role="alert">{t.people.moreFailed}</p> : null}
      {c.waiting > 0 ? <p className="footnote">{t.people.waitingNote}</p> : null}
      {c.expired > 0 ? <p className="footnote">{t.people.expired(c.expired)}</p> : null}
      {c.existing ? <p className="footnote">{t.people.existing(c.existing)}</p> : null}
      {c.notSent > 0 ? <p className="footnote">{t.people.notSent(c.notSent)}</p> : null}
    </div>
  );
}
