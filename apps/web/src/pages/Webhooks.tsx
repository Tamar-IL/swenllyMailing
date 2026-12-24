/** apps/web/src/pages/Webhooks.tsx — `/integrations/webhooks`: the addresses we tell when something happens, and what came of each message. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Loading, Modal, TextField } from '../components/primitives.tsx';
import { DataTable, Pair, PairGrid } from '../components/data.tsx';
import { InfoStrip } from '../components/status.tsx';
import { Address, IntegrationsHeader, OwnerOnly, SecretOnce, StateMark } from '../components/integrations/shared.tsx';
import { api } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';
import { hostOf, integrationError, reasonOf, type DeliveryPage, type DeliveryView, type EndpointList, type EndpointView } from '../lib/integrations.ts';
import { main as he } from '../i18n/index.ts';
import { integrations as t } from '../i18n/index.ts';

const h = t.hooks;
type Ask = { kind: 'rotate' | 'remove'; endpoint: EndpointView } | null;

export function WebhooksScreen() { return <OwnerOnly><Hooks /></OwnerOnly>; }

function Hooks() {
  const list = useQuery<EndpointList>('/api/webhooks');
  const toast = useToast();
  const [form, setForm] = useState<EndpointView | 'new' | null>(null), [secret, setSecret] = useState<string | null>(null), [ask, setAsk] = useState<Ask>(null);
  const [error, setError] = useState<string | null>(null), [tested, setTested] = useState<Record<string, number>>({});
  const endpoints = list.data?.endpoints ?? [], full = list.data !== null && endpoints.length >= list.data.max;

  const act = async (e: EndpointView, what: 'pause' | 'resume' | 'test') => {
    setError(null);
    try {
      await api(`/api/webhooks/${e.id}/${what}`, { method: 'POST' });
      toast(what === 'pause' ? h.paused : what === 'resume' ? h.resumed : h.testSent);
      if (what === 'test') setTested((x) => ({ ...x, [e.id]: (x[e.id] ?? 0) + 1 })); else list.refetch();
    } catch (err) { setError(integrationError(err)); }
  };
  const create = <Button variant="primary" onClick={() => setForm('new')}>{h.create}</Button>;

  return (
    <>
      <IntegrationsHeader actions={endpoints.length > 0 && !full ? create : undefined} />
      <p className="lead integrations-lead">{h.lead}</p>
      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={t.common.loadFailed} onRetry={list.refetch} retryLabel={t.common.retry} /> : null}
      {error ? <ErrorState title={error} /> : null}
      {list.data && endpoints.length === 0 ? <EmptyState title={h.emptyTitle} body={h.emptyBody} action={create} /> : null}
      {endpoints.length > 0 ? (
        <>
          <ul className="hooks">
            {endpoints.map((e) => (
              <li key={e.id} className="hook">
                <div className="hook__head">
                  <h2 className="hook__title"><Address url={e.url} /></h2>
                  <StateMark tone={e.status === 'paused' ? 'off' : e.failing ? 'warn' : 'good'}>{h.status[e.status === 'paused' ? 'paused' : e.failing ? 'failing' : 'active']}</StateMark>
                </div>
                {e.status === 'paused' ? <InfoStrip tone={e.pausedReason === 'failures' ? 'warn' : 'info'}>{e.pausedReason === 'failures' ? h.pausedByFailures : h.pausedByOwner}</InfoStrip> : null}
                {e.status === 'active' && e.failing ? <InfoStrip tone="warn">{h.failingNote}</InfoStrip> : null}
                <PairGrid>
                  <Pair label={h.eventsRow}>{e.events.map((x) => h.eventShort[x]).join(' · ')}</Pair>
                  <Pair label={h.lastOk}>{e.lastSuccessAt ? <span className="num">{formatDateTime(e.lastSuccessAt)}</span> : <span className="muted">{h.never}</span>}</Pair>
                  {e.lastFailureAt && e.lastError ? <Pair label={h.lastFail}><span className="num">{formatDateTime(e.lastFailureAt)}</span> · {reasonOf({ error: e.lastError, httpStatus: null })}</Pair> : null}
                </PairGrid>
                {e.previousSecretUntil ? <p className="footnote">{h.previousSecret(formatDateTime(e.previousSecretUntil))}</p> : null}
                <div className="row-actions hook__actions">
                  <Button size="sm" aria-label={h.of(h.test, hostOf(e.url))} onClick={() => void act(e, 'test')}>{h.test}</Button>
                  {e.status === 'paused'
                    ? <Button size="sm" variant="primary" aria-label={h.of(h.resume, hostOf(e.url))} onClick={() => void act(e, 'resume')}>{h.resume}</Button>
                    : <Button size="sm" variant="quiet" aria-label={h.of(h.pause, hostOf(e.url))} onClick={() => void act(e, 'pause')}>{h.pause}</Button>}
                  <Button size="sm" variant="quiet" aria-label={h.of(h.edit, hostOf(e.url))} onClick={() => setForm(e)}>{h.edit}</Button>
                  <Button size="sm" variant="quiet" aria-label={h.of(h.secret, hostOf(e.url))} onClick={() => setAsk({ kind: 'rotate', endpoint: e })}>{h.secret}</Button>
                  <Button size="sm" variant="quiet" aria-label={h.of(h.remove, hostOf(e.url))} onClick={() => setAsk({ kind: 'remove', endpoint: e })}>{h.remove}</Button>
                </div>
                <DeliveryLog endpoint={e} poke={tested[e.id] ?? 0} />
              </li>
            ))}
          </ul>
          <p className="footnote">{full ? h.full(list.data!.max) : h.count(endpoints.length, list.data!.max)}</p>
        </>
      ) : null}

      {form ? (
        <EndpointForm key={form === 'new' ? 'new' : form.id} endpoint={form === 'new' ? null : form} events={list.data?.events ?? []} onClose={() => setForm(null)}
          onDone={(s) => { setForm(null); if (s) setSecret(s); else toast(h.saved); list.refetch(); }} />
      ) : null}
      <SecretOnce secret={secret} onClose={() => setSecret(null)} words={{ title: h.secretTitle, body: h.secretBody, label: h.secretLabel, copy: h.secretCopy, copied: h.secretCopied, done: h.secretDone, sure: h.secretSure }} />
      <AskDialog ask={ask} onClose={() => setAsk(null)} onRotated={(s) => { setAsk(null); setSecret(s); list.refetch(); }} onRemoved={() => { setAsk(null); toast(h.removed); list.refetch(); }} />
    </>
  );
}

function EndpointForm({ endpoint, events, onClose, onDone }: { endpoint: EndpointView | null; events: string[]; onClose: () => void; onDone: (secret: string | null) => void }) {
  const [url, setUrl] = useState(endpoint?.url ?? ''), [chosen, setChosen] = useState<string[]>(endpoint?.events ?? ['subscriber.joined', 'subscriber.unsubscribed']);
  const [urlError, setUrlError] = useState<string | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    setError(null);
    if (url.trim() === '') { setUrlError(t.errors['url_invalid']!); return; }
    if (chosen.length === 0) { setError(t.errors['events_invalid']!); return; }
    inFlight.current = true; setBusy(true);
    try {
      const out = await api<{ secret?: string }>(endpoint ? `/api/webhooks/${endpoint.id}` : '/api/webhooks', { method: endpoint ? 'PATCH' : 'POST', body: { url, events: events.filter((x) => chosen.includes(x)) } });
      onDone(out.secret ?? null);
    } catch (err) {
      const words = integrationError(err);
      if (Object.entries(t.errors).some(([code, w]) => code.startsWith('url_') && w === words)) setUrlError(words); else setError(words);
      inFlight.current = false; setBusy(false);
    }
  };
  return (
    <Modal open title={endpoint ? h.editTitle : h.createTitle} onClose={onClose} width={640} footer={(
      <><Button variant="secondary" onClick={onClose}>{t.common.cancel}</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>{endpoint ? t.common.save : h.createGo}</Button></>
    )}>
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={h.urlLabel} help={h.urlHelp} value={url} error={urlError} dir="ltr" type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={500} placeholder="https://" data-autofocus
          onChange={(e) => { setUrl(e.currentTarget.value); setUrlError(null); }} />
        <fieldset className="choice-set">
          <legend>{h.eventsLegend}</legend>
          {events.map((x) => (
            <label key={x} className={`choice${chosen.includes(x) ? ' is-chosen' : ''}`}>
              <input type="checkbox" checked={chosen.includes(x)} onChange={(e) => setChosen(e.currentTarget.checked ? [...chosen, x] : chosen.filter((y) => y !== x))} />
              <span>{h.event[x]}</span>
            </label>
          ))}
        </fieldset>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
      </form>
    </Modal>
  );
}

function AskDialog({ ask, onClose, onRotated, onRemoved }: { ask: Ask; onClose: () => void; onRotated: (secret: string) => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const rotate = ask?.kind === 'rotate';
  const close = () => { setError(null); onClose(); };
  const go = async () => {
    if (!ask || busy) return;
    setBusy(true); setError(null);
    try {
      if (rotate) onRotated((await api<{ secret: string }>(`/api/webhooks/${ask.endpoint.id}/secret`, { method: 'POST' })).secret);
      else { await api(`/api/webhooks/${ask.endpoint.id}`, { method: 'DELETE' }); onRemoved(); }
    } catch (err) { setError(integrationError(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={ask !== null} title={rotate ? h.rotateTitle : h.removeTitle} onClose={close} footer={(
      <><Button variant="secondary" data-autofocus onClick={close}>{t.common.cancel}</Button><Button variant={rotate ? 'primary' : 'destructive'} loading={busy} onClick={() => void go()}>{rotate ? h.rotateGo : h.removeGo}</Button></>
    )}>
      {ask ? <p><Address url={ask.endpoint.url} /></p> : null}
      <p>{rotate ? h.rotateBody : h.removeBody}</p>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </Modal>
  );
}

const TONE = { delivered: 'good', pending: 'off', failed: 'warn', skipped: 'off' } as const;

/** Loaded when opened. `poke` grows when a test was sent: the log opens, and looks again a few times until the result is in. */
function DeliveryLog({ endpoint, poke }: { endpoint: EndpointView; poke: number }) {
  const [open, setOpen] = useState(false), [page, setPage] = useState<DeliveryPage | null>(null), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const load = useCallback(async (cursor: string | null) => {
    setBusy(true); setFailed(false);
    try {
      const next = await api<DeliveryPage>(`/api/webhooks/${endpoint.id}/deliveries${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      setPage((old) => (cursor && old ? { rows: [...old.rows, ...next.rows], nextCursor: next.nextCursor } : next));
    } catch { setFailed(true); } finally { setBusy(false); }
  }, [endpoint.id]);
  useEffect(() => { if (poke > 0) setOpen(true); }, [poke]);
  useEffect(() => { if (open) void load(null); }, [open, poke, load]);
  const waiting = poke > 0 && page?.rows[0]?.test === true && page.rows[0].status === 'pending';
  const looks = useRef(0);
  useEffect(() => { looks.current = 0; }, [poke]);
  useEffect(() => {
    if (!waiting || looks.current >= 6) return;
    const timer = setTimeout(() => { looks.current++; void load(null); }, 2000);
    return () => clearTimeout(timer);
  }, [waiting, page, load]);

  return (
    <div className="disclosure">
      <button type="button" className="btn btn--text btn--sm" aria-expanded={open} aria-label={h.of(open ? h.logHide : h.log, hostOf(endpoint.url))} onClick={() => setOpen(!open)}>{open ? h.logHide : h.log}</button>
      {open ? (
        <div className="disclosure__body">
          {failed ? <ErrorState title={t.common.loadFailed} onRetry={() => void load(null)} retryLabel={t.common.retry} /> : null}
          {!page && busy ? <Loading label={he.shell.loading} /> : null}
          {page && page.rows.length === 0 ? <p className="muted">{h.logEmpty}</p> : null}
          {page && page.rows.length > 0 ? (
            <DataTable<DeliveryView> caption={h.log} rows={page.rows} rowKey={(d) => d.id} columns={[
              { key: 'event', header: h.logColumns.event, primary: true, stackedAs: 'headline', cell: (d) => <>{h.eventShort[d.event]}{d.test ? <span className="cell-sub">{h.testMark}</span> : null}</> },
              { key: 'at', header: h.logColumns.at, cell: (d) => <span className="num">{formatDateTime(d.at)}</span> },
              { key: 'result', header: h.logColumns.result, cell: (d) => (
                <><StateMark tone={TONE[d.status]}>{h.result[d.status]}</StateMark>
                  {reasonOf(d) ? <span className="cell-sub">{reasonOf(d)}</span> : null}
                  {d.nextAttemptAt ? <span className="cell-sub">{h.nextTry(formatDateTime(d.nextAttemptAt))}</span> : null}</>
              ) },
              { key: 'tries', header: h.logColumns.tries, cell: (d) => h.tries(d.attempts) },
            ]} />
          ) : null}
          <div className="row-actions">
            {page?.nextCursor ? <Button size="sm" loading={busy} onClick={() => void load(page.nextCursor)}>{t.common.more}</Button> : null}
            <Button size="sm" variant="quiet" onClick={() => void load(null)}>{h.logRefresh}</Button>
          </div>
          <p className="footnote">{h.logNote}</p>
        </div>
      ) : null}
    </div>
  );
}
