/** apps/web/src/pages/Integrations.tsx — `/integrations`: the keys the owner gave to other systems. A key is shown once, and stops working the moment it is revoked. */
import { useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Loading, Modal, TextField } from '../components/primitives.tsx';
import { DataTable, Disclosure, type Column } from '../components/data.tsx';
import { IntegrationsHeader, OwnerOnly, SecretOnce, StateMark } from '../components/integrations/shared.tsx';
import { InfoStrip } from '../components/status.tsx';
import { Machine } from '../lib/bidi.tsx';
import { api } from '../lib/api.ts';
import { formatDate, formatDateTime } from '../lib/format.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';
import { integrationError, type KeyList, type KeyView } from '../lib/integrations.ts';
import { main as he } from '../i18n/index.ts';
import { integrations as t } from '../i18n/index.ts';
import type { Scope } from '../i18n/heIntegrations.ts';

const SCOPES: Scope[] = ['read', 'subscribers', 'drafts'];

export function IntegrationsScreen() { return <OwnerOnly><Keys /></OwnerOnly>; }

function Keys() {
  const list = useQuery<KeyList>('/api/api-keys');
  const toast = useToast();
  const [creating, setCreating] = useState(false), [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<KeyView | null>(null), [ended, setEnded] = useState(false);
  const [resuming, setResuming] = useState(false);
  const resume = async () => {
    if (resuming) return;
    setResuming(true);
    try { await api('/api/api-keys/invites/resume', { method: 'POST' }); toast(t.keys.invitesResumed); } catch (err) { toast(integrationError(err)); } finally { setResuming(false); list.refetch(); }
  };
  const all = list.data?.keys ?? [], live = all.filter((k) => k.state === 'active'), old = all.filter((k) => k.state !== 'active');
  const full = list.data !== null && live.length >= list.data.max;

  const name: Column<KeyView> = {
    key: 'name', header: t.keys.columns.name, primary: true, stackedAs: 'headline',
    cell: (k) => <><strong dir="auto">{k.name}</strong><span className="cell-sub"><Machine value={k.hint} /></span><span className="cell-sub">{t.keys.made(k.createdBy, formatDate(k.createdAt))}</span></>,
  };
  const scopes: Column<KeyView> = { key: 'scopes', header: t.keys.columns.scopes, cell: (k) => SCOPES.filter((s) => k.scopes.includes(s)).map((s) => t.keys.scope[s]).join(' · ') };
  const used: Column<KeyView> = { key: 'used', header: t.keys.columns.used, cell: (k) => (k.lastUsedAt ? <span className="num">{formatDateTime(k.lastUsedAt)}</span> : <span className="muted">{t.keys.neverUsed}</span>) };
  const expires: Column<KeyView> = { key: 'expires', header: t.keys.columns.expires, cell: (k) => (k.expiresAt ? <span className="num">{formatDate(k.expiresAt)}</span> : t.keys.noExpiry) };
  const state: Column<KeyView> = { key: 'state', header: t.keys.columns.state, cell: (k) => <><StateMark tone="off">{t.keys.state[k.state]}</StateMark>{t.keys.stateHelp[k.state] ? <span className="cell-sub">{t.keys.stateHelp[k.state]}</span> : null}</> };
  const create = <Button variant="primary" onClick={() => setCreating(true)}>{t.keys.create}</Button>;

  return (
    <>
      <IntegrationsHeader actions={live.length > 0 && !full ? create : undefined} />
      <p className="lead integrations-lead">{t.keys.lead}</p>
      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={t.common.loadFailed} onRetry={list.refetch} retryLabel={t.common.retry} /> : null}
      {list.data?.invites.pausedAt ? (
        <InfoStrip tone="warn">
          <p>{t.keys.invitesPaused(t.keys.invitesWhy[list.data.invites.pausedReason ?? ''] ?? t.keys.invitesWhyOther)} {t.keys.invitesCheck}</p>
          <Button variant="secondary" size="sm" loading={resuming} onClick={() => void resume()}>{t.keys.invitesResume}</Button>
        </InfoStrip>
      ) : null}
      {list.data && live.length === 0 ? <EmptyState title={t.keys.emptyTitle} body={t.keys.emptyBody} action={create} /> : null}
      {list.data && live.length > 0 ? (
        <>
          <DataTable
            caption={t.keys.listTitle} rows={live} rowKey={(k) => k.id} columns={[name, scopes, used, expires]}
            actions={(k) => <Button variant="quiet" size="sm" aria-label={t.keys.revokeOf(k.name)} onClick={() => setRevoking(k)}>{t.keys.revoke}</Button>}
          />
          <p className="footnote">{full ? t.keys.full(list.data.max) : t.keys.count(live.length, list.data.max)}</p>
          {live.some((k) => k.scopes.includes('subscribers')) ? <p className="footnote">{t.keys.invitesToday(list.data.invites.usedToday, list.data.invites.roomToday)}</p> : null}
        </>
      ) : null}
      {old.length > 0 ? (
        <Disclosure open={ended} onToggle={() => setEnded(!ended)} label={t.keys.endedShow(old.length)} closeLabel={t.keys.endedHide}>
          <DataTable caption={t.keys.endedTitle} rows={old} rowKey={(k) => k.id} columns={[name, state, used]} />
        </Disclosure>
      ) : null}

      <CreateKeyDialog open={creating} days={list.data?.expiryDays ?? []} onClose={() => setCreating(false)}
        onCreated={(s) => { setCreating(false); setSecret(s); list.refetch(); }} />
      <SecretOnce secret={secret} onClose={() => setSecret(null)} words={{
        title: t.keys.secretTitle, body: t.keys.secretBody, label: t.keys.secretLabel, copy: t.keys.secretCopy, copied: t.keys.secretCopied, done: t.keys.secretDone, sure: t.keys.secretSure, warn: t.keys.secretWarn }} />
      <RevokeDialog target={revoking} onClose={() => setRevoking(null)} onDone={(n) => { setRevoking(null); toast(t.keys.revoked(n)); list.refetch(); }} />
    </>
  );
}

function CreateKeyDialog({ open, days, onClose, onCreated }: { open: boolean; days: number[]; onClose: () => void; onCreated: (secret: string) => void }) {
  return open ? <CreateKeyForm days={days} onClose={onClose} onCreated={onCreated} /> : null;
}
function CreateKeyForm({ days, onClose, onCreated }: { days: number[]; onClose: () => void; onCreated: (secret: string) => void }) {
  const [name, setName] = useState(''), [scopes, setScopes] = useState<Scope[]>(['read']), [expires, setExpires] = useState<number | null>(365);
  const [nameError, setNameError] = useState<string | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    if (name.trim() === '') { setNameError(t.errors['name_required']!); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try { onCreated((await api<{ secret: string }>('/api/api-keys', { method: 'POST', body: { name, scopes, expiresInDays: expires } })).secret); }
    catch (err) { setError(integrationError(err)); inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal open title={t.keys.createTitle} onClose={onClose} width={640} footer={(
      <><Button variant="secondary" onClick={onClose}>{t.common.cancel}</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>{t.keys.createGo}</Button></>
    )}>
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={t.keys.nameLabel} help={t.keys.nameHelp} value={name} error={nameError} maxLength={60} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setNameError(null); }} />
        <fieldset className="choice-set">
          <legend>{t.keys.scopesLegend}</legend>
          {SCOPES.map((s) => {
            const on = s === 'read' || scopes.includes(s);
            return (
              <label key={s} className={`choice${on ? ' is-chosen' : ''}`}>
                {/* Every key reads: said in its help line, so the ticked and fixed box explains itself. */}
                <input type="checkbox" checked={on} disabled={s === 'read'} onChange={(e) => setScopes(e.currentTarget.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />
                <span>{t.keys.scope[s]}<span className="choice__help">{t.keys.scopeHelp[s]}</span></span>
              </label>
            );
          })}
        </fieldset>
        <fieldset className="choice-set choice-set--row">
          <legend>{t.keys.expiryLabel}</legend>
          {[...days, null].map((d) => (
            <label key={String(d)} className={`choice${expires === d ? ' is-chosen' : ''}`}>
              <input type="radio" name="key-expiry" checked={expires === d} onChange={() => setExpires(d)} /><span>{t.keys.expiry(d)}</span>
            </label>
          ))}
        </fieldset>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
      </form>
    </Modal>
  );
}

function RevokeDialog({ target, onClose, onDone }: { target: KeyView | null; onClose: () => void; onDone: (name: string) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const close = () => { setError(null); onClose(); };
  const go = async () => {
    if (!target || busy) return;
    setBusy(true); setError(null);
    try { await api(`/api/api-keys/${target.id}/revoke`, { method: 'POST' }); onDone(target.name); } catch (err) { setError(integrationError(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={target !== null} title={target ? t.keys.revokeTitle(target.name) : ''} onClose={close} footer={(
      <><Button variant="secondary" data-autofocus onClick={close}>{t.keys.revokeCancel}</Button><Button variant="destructive" loading={busy} onClick={() => void go()}>{t.keys.revokeGo}</Button></>
    )}>
      <p>{t.keys.revokeBody}</p>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </Modal>
  );
}
