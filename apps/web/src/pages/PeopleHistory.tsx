/** apps/web/src/pages/PeopleHistory.tsx — `/subscribers/history`: what happened to the list as a whole, and by whom. */
import type { HistoryKey } from '../i18n/hePeople.ts';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, EmptyState, ErrorState, Loading } from '../components/primitives.tsx';
import { FilterChips } from '../components/data.tsx';
import { ScreenHeader } from '../components/status.tsx';
import { SubscribersSubnav } from '../components/subnav.tsx';
import { api } from '../lib/api.ts';
import type { HistoryItem } from '../lib/people.ts';
import { formatDateTime } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import { main as he } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';
import { ScreenLink } from '../components/refused.tsx';

type Page = { items: HistoryItem[]; nextCursor: string | null };
const KEYS: HistoryKey[] = ['all', 'imports', 'exports', 'bulk', 'fields'];

export function PeopleHistoryScreen() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('kind') as HistoryKey | null;
  const kind: HistoryKey = asked !== null && KEYS.includes(asked) ? asked : 'all';
  const path = `/api/subscribers/history${kind === 'all' ? '' : `?kind=${kind}`}`;
  const page = useQuery<Page>(path);
  const [more, setMore] = useState<{ of: Page; items: HistoryItem[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef(page.data); current.current = page.data;
  const extra = more !== null && more.of === page.data ? more : null;
  const items = [...(page.data?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.next : page.data?.nextCursor ?? null;
  const loadMore = async () => {
    const of = page.data;
    if (!of || next === null || busy) return;
    setBusy(true); setFailed(false);
    try {
      const p = await api<Page>(`${path}${kind === 'all' ? '?' : '&'}cursor=${encodeURIComponent(next)}`);
      if (current.current === of) setMore({ of, items: [...(extra?.items ?? []), ...p.items], next: p.nextCursor });
    } catch { setFailed(true); } finally { setBusy(false); }
  };

  return (
    <>
      <ScreenHeader title={he.subscribers.title} />
      <SubscribersSubnav />
      <div className="people-intro">
        <h2 className="page-sub">{t.history.title}</h2>
        <p className="lead">{t.history.lead}</p>
      </div>
      <FilterChips<HistoryKey> ariaLabel={t.history.title} active={kind} items={KEYS.map((key) => ({ key, label: t.history.tabs[key] }))}
        onSelect={(k) => setParams(k === 'all' ? {} : { kind: k }, { replace: true })} />
      {page.loading && !page.data ? <Loading label={he.shell.loading} /> : null}
      {page.error ? <ErrorState title={t.loadFailed} onRetry={page.refetch} retryLabel={t.retry} /> : null}
      {page.data && items.length === 0 ? <EmptyState title={t.history.empty} body={t.history.emptyBody} /> : null}
      {items.length > 0 ? (
        <ol className="history-list">
          {items.map((i) => (
            <li key={i.id} className="history-row">
              <div className="history-row__when"><time dateTime={i.at} className="num">{formatDateTime(i.at)}</time><span className="muted" dir="auto">{i.who ?? t.history.system}</span></div>
              <div className="history-row__what">{i.type === 'import' ? <ImportLine i={i} /> : <p>{sentence(i)}</p>}</div>
            </li>
          ))}
        </ol>
      ) : null}
      {next !== null ? <div className="list-foot"><Button variant="secondary" loading={busy} onClick={() => void loadMore()}>{t.history.loadMore}</Button></div> : null}
      {failed ? <p className="field__error" role="alert">{t.list.moreFailed}</p> : null}
    </>
  );
}

const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
export function sentence(i: HistoryItem): string {
  const d = i.detail ?? {};
  switch (i.type) {
    case 'subscribers.exported': return t.history.exported(n(d['rows']), d['all'] !== false);
    case 'subscribers.bulk_action': return t.history.bulk(s(d['kind']), n(d['changed']), i.groupName ?? null, n(d['remaining']));
    case 'subscriber_field.created': return t.history.fieldCreated(s(d['name']));
    case 'subscriber_field.renamed': return t.history.fieldRenamed(s(d['was']), s(d['name']));
    case 'subscriber_field.deleted': return t.history.fieldDeleted(s(d['name']), n(d['people']));
    case 'import.fields_updated': return t.history.importFields(n(d['people']));
    default: return '';
  }
}

function ImportLine({ i }: { i: HistoryItem }) {
  const f = t.history.facts;
  const committed = i.status === 'committing' || i.status === 'committed' || i.status === 'halted';
  const waiting = Math.max(0, n(i.invited) - n(i.confirmed) - n(i.bounced) - n(i.declined));
  const facts = committed ? [
    [n(i.invited), f.invited], [n(i.confirmed), f.confirmed], [waiting, f.waiting], [n(i.bounced), f.bounced], [n(i.declined), f.declined],
  ] as const : [];
  const skipped = Object.entries(i.counts ?? {}).filter(([k, v]) => k !== 'new' && v > 0);
  const skippedRows = skipped.reduce((sum, [, v]) => sum + v, 0);
  return (
    <>
      <p>
        <strong>{t.history.importTitle(i.source ?? '')}</strong>
        {i.filename ? <> <UserText value={i.filename} className="muted" /></> : null}
        <span className={`chip-neutral${i.status === 'failed' || i.status === 'halted' ? ' chip-neutral--warn' : ''}`}>{t.history.importStatus[i.status ?? ''] ?? ''}</span>
      </p>
      <p className="history-facts">
        {n(i.rows) > 0 && i.source !== 'manual_one' ? <span>{t.history.rows(n(i.rows))}</span> : null}
        {facts.filter(([v]) => v > 0).map(([v, say]) => <span key={say(3)}>{say(v)}</span>)}
      </p>
      {skippedRows > 0 ? (
        <details className="history-why">
          <summary>{committed ? t.history.skippedTitle(skippedRows) : t.history.skippedLater(skippedRows)}</summary>
          <ul>{skipped.map(([k, v]) => <li key={k}>{t.history.skipped[k] ?? t.history.skippedOther}: <span className="num">{v}</span></li>)}</ul>
        </details>
      ) : null}
      {i.openable && i.batchId ? <ScreenLink to={`/subscribers/import/${i.batchId}`} className="btn btn--text btn--sm">{t.history.open}</ScreenLink> : null}
    </>
  );
}
