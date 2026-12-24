/**
 * apps/web/src/components/campaigns/dialogs.tsx — everything that asks or shows before it acts: rename, folders, delete,
 * cancel, preview. Each one says what will happen in its own words and stays open, with the reason, when the server refuses.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button, ErrorState, Loading, Modal, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { MailPreview } from '../evidence.tsx';
import { campaigns as hc } from '../../i18n/index.ts';
import { main as he } from '../../i18n/index.ts';
import { api, type BroadcastReview, type CancelOutcome } from '../../lib/api.ts';
import { rowName, type BulkResult, type CampaignFolder, type CampaignRow } from '../../lib/campaigns.ts';
import { codeOf, fallbackMessage } from '../../lib/ft2.ts';
import { useQuery, useToast } from '../../lib/hooks.tsx';

export const campaignError = (err: unknown): string => {
  const code = codeOf(err);
  return (code && hc.errors.codes[code]) || fallbackMessage(err, hc.errors.failed);
};
const Problem = ({ text }: { text: string | null }) => (text ? <InfoStrip tone="warn"><p role="alert">{text}</p></InfoStrip> : null);

/** One request at a time; the error stays until the next try. */
function useAct() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flying = useRef(false);
  const act = async (run: () => Promise<void>) => {
    if (flying.current) return;
    flying.current = true; setBusy(true); setError(null);
    try { await run(); } catch (err) { setError(campaignError(err)); } finally { flying.current = false; setBusy(false); }
  };
  return { busy, error, setError, act };
}

/** Ids in groups the server accepts, one after the other; the answers are added up. */
export async function bulkRequest(action: string, ids: string[], extra: Record<string, unknown> = {}): Promise<BulkResult> {
  const out: BulkResult = { done: [], refused: [] };
  for (let i = 0; i < ids.length; i += 200) {
    const r = await api<BulkResult>('/api/campaigns/bulk', { method: 'POST', body: { action, ids: ids.slice(i, i + 200), ...extra } });
    out.done.push(...r.done); out.refused.push(...r.refused);
  }
  return out;
}

export function RefusedLines({ refused }: { refused: BulkResult['refused'] }) {
  const reasons = [...new Set(refused.map((r) => r.reason))];
  return <ul>{reasons.map((reason) => <li key={reason}>{(hc.refusals.lines[reason] ?? hc.refusals.lines['not_found']!)(refused.filter((r) => r.reason === reason).length)}</li>)}</ul>;
}

export function RenameDialog({ row, onClose, onDone }: { row: CampaignRow; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(row.internalName ?? '');
  const { busy, error, act } = useAct();
  const toast = useToast();
  const save = () => void act(async () => {
    await api(`/api/campaigns/${row.id}`, { method: 'PATCH', body: { name } });
    toast(hc.naming.saved); onDone();
  });
  return (
    <Modal open title={hc.naming.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hc.common.cancel}</Button><Button variant="primary" loading={busy} onClick={save}>{hc.naming.save}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <TextField label={hc.naming.label} help={hc.naming.help} placeholder={hc.naming.placeholder} maxLength={100} value={name} error={error}
          data-autofocus onChange={(e) => setName(e.currentTarget.value)} />
      </form>
    </Modal>
  );
}

export function MoveDialog({ ids, current, folders, onClose, onDone }: {
  ids: string[]; current: string | null; folders: CampaignFolder[]; onClose: () => void; onDone: (r: BulkResult) => void;
}) {
  const [chosen, setChosen] = useState<string>(current ?? 'none');
  const [name, setName] = useState('');
  const { busy, error, act } = useAct();
  const group = useId();
  const go = () => void act(async () => {
    const folderId = chosen === 'none' ? null
      : chosen === 'new' ? (await api<{ folder: CampaignFolder }>('/api/campaign-folders', { method: 'POST', body: { name } })).folder.id : chosen;
    onDone(await bulkRequest('move', ids, { folderId }));
  });
  const option = (value: string, label: string) => (
    <label key={value} className={`choice${chosen === value ? ' is-chosen' : ''}`}>
      <input type="radio" name={group} checked={chosen === value} onChange={() => setChosen(value)} /><span dir="auto">{label}</span>
    </label>
  );
  return (
    <Modal open title={hc.folders.moveTitle(ids.length)} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hc.common.cancel}</Button><Button variant="primary" loading={busy} onClick={go}>{hc.folders.move}</Button></>}>
      <fieldset className="choice-set choice-set--scroll">
        <legend className="visually-hidden">{hc.toolbar.folder}</legend>
        {option('none', hc.toolbar.noFolder)}
        {folders.map((f) => option(f.id, f.name))}
        {option('new', hc.folders.create)}
      </fieldset>
      {chosen === 'new' ? <TextField label={hc.folders.name} value={name} maxLength={40} error={error} onChange={(e) => setName(e.currentTarget.value)} /> : <Problem text={error} />}
    </Modal>
  );
}

export function FoldersDialog({ folders, onClose, onChanged }: { folders: CampaignFolder[]; onClose: () => void; onChanged: () => void }) {
  const [creating, setCreating] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<CampaignFolder | null>(null);
  const { busy, error, setError, act } = useAct();
  const save = (run: () => Promise<unknown>, after: () => void) => void act(async () => { await run(); after(); onChanged(); });
  if (removing) {
    return (
      <Modal key="remove" open title={hc.folders.removeTitle(removing.name)} onClose={() => { setRemoving(null); setError(null); }}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setRemoving(null); setError(null); }}>{hc.common.cancel}</Button>
            <Button variant="destructive" loading={busy} onClick={() => save(() => api(`/api/campaign-folders/${removing.id}`, { method: 'DELETE' }), () => setRemoving(null))}>{hc.folders.removeGo}</Button>
          </>
        )}>
        <p>{hc.folders.removeBody(removing.campaigns)}</p>
        <Problem text={error} />
      </Modal>
    );
  }
  return (
    <Modal key="list" open title={hc.folders.manageTitle} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{hc.common.close}</Button>}>
      <p>{hc.folders.manageBody}</p>
      {folders.length === 0 ? <p className="muted">{hc.folders.none}</p> : (
        <ul className="folder-list">
          {folders.map((f) => (
            <li key={f.id}>
              {editing?.id === f.id ? (
                <form className="folder-form" onSubmit={(e) => { e.preventDefault(); save(() => api(`/api/campaign-folders/${f.id}`, { method: 'PATCH', body: { name: editing.name } }), () => setEditing(null)); }}>
                  <TextField label={hc.folders.name} value={editing.name} maxLength={40} error={error} onChange={(e) => setEditing({ id: f.id, name: e.currentTarget.value })} />
                  <Button type="submit" variant="primary" size="sm" loading={busy}>{hc.folders.save}</Button>
                </form>
              ) : (
                <>
                  <span className="folder-list__name"><span dir="auto">{f.name}</span><span className="muted">{hc.folders.count(f.campaigns)}</span></span>
                  <Button variant="quiet" size="sm" aria-label={hc.folders.renameOf(f.name)} onClick={() => { setError(null); setEditing({ id: f.id, name: f.name }); }}>{hc.folders.rename}</Button>
                  <Button variant="quiet" size="sm" aria-label={hc.folders.removeOf(f.name)} onClick={() => { setError(null); setEditing(null); setRemoving(f); }}>{hc.folders.remove}</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <form className="folder-form" onSubmit={(e) => { e.preventDefault(); setEditing(null); save(() => api('/api/campaign-folders', { method: 'POST', body: { name: creating } }), () => setCreating('')); }}>
        <TextField label={hc.folders.create} value={creating} maxLength={40} error={editing ? null : error} onChange={(e) => setCreating(e.currentTarget.value)} />
        <Button type="submit" variant="secondary" size="md" loading={busy}>{hc.folders.createGo}</Button>
      </form>
    </Modal>
  );
}

/**
 * Deleting drafts. One whose send confirmation is open (maybe in another tab) is not deleted on the first yes: the owner is
 * told, and decides about those alone.
 */
export function DeleteDialog({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: (r: BulkResult) => void }) {
  const [first, setFirst] = useState<BulkResult | null>(null);
  const { busy, error, act } = useAct();
  const open = first?.refused.filter((r) => r.reason === 'under_review').map((r) => r.id) ?? [];
  const go = () => void act(async () => {
    if (first === null) {
      const r = await bulkRequest('delete', ids);
      if (r.refused.some((x) => x.reason === 'under_review')) setFirst(r); else onDone(r);
      return;
    }
    const r = await bulkRequest('delete', open, { evenUnderReview: true });
    onDone({ done: [...first.done, ...r.done], refused: [...first.refused.filter((x) => x.reason !== 'under_review'), ...r.refused] });
  });
  // Closing after the first round: what was deleted is deleted, and the list is told.
  const close = () => { if (first) onDone({ ...first, refused: first.refused.filter((x) => x.reason !== 'under_review') }); else onClose(); };
  return (
    <Modal key={first ? 'review' : 'ask'} open title={first ? hc.remove.reviewTitle : hc.remove.title(ids.length)} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{hc.common.cancel}</Button>
          <Button variant="destructive" loading={busy} onClick={go}>{first ? hc.remove.reviewGo : hc.remove.go(ids.length)}</Button>
        </>
      )}>
      <p>{first ? hc.remove.reviewBody(open.length) : hc.remove.body(ids.length)}</p>
      <Problem text={error} />
    </Modal>
  );
}

/** Stop a mailing. What already went is said as a number, and what was cancelled can go on as a new draft. */
export function CancelDialog({ row, canCopy, onClose, onChanged, onReopen }: {
  row: CampaignRow; canCopy: boolean; onClose: () => void; onChanged: () => void; onReopen: () => void;
}) {
  const [out, setOut] = useState<CancelOutcome | null>(null);
  const { busy, error, act } = useAct();
  const go = () => void act(async () => {
    const r = await api<CancelOutcome>(`/api/broadcasts/${row.id}/cancel`, { method: 'POST' });
    setOut(r); onChanged();
  });
  if (out) {
    return (
      <Modal key="done" open title={out.cancelled ? hc.cancelling.doneTitle : hc.cancelling.title} onClose={onClose}
        footer={(
          <>
            <Button variant="secondary" onClick={onClose}>{hc.common.close}</Button>
            {out.cancelled && out.alreadySent === 0 && canCopy ? <Button variant="primary" onClick={onReopen}>{hc.cancelling.reopen}</Button> : null}
          </>
        )}>
        <p role="status">{out.cancelled ? hc.cancelling.doneBody(out.alreadySent) : hc.cancelling.tooLate}</p>
      </Modal>
    );
  }
  return (
    <Modal key="ask" open title={hc.cancelling.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{hc.cancelling.keep}</Button><Button variant="destructive" loading={busy} onClick={go}>{hc.cancelling.go}</Button></>}>
      <p>{row.startedAt ? hc.cancelling.bodySending : hc.cancelling.bodyScheduled}</p>
      <Problem text={error} />
    </Modal>
  );
}

export function PreviewDialog({ row, onClose }: { row: CampaignRow; onClose: () => void }) {
  const text = useQuery<BroadcastReview>(row.designed ? null : `/api/broadcasts/${row.id}/review`);
  return (
    <Modal open width={640} title={rowName(row, hc.list.noSubject)} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{hc.common.close}</Button>}>
      {row.designed
        ? <iframe className="mail-frame campaign-preview" sandbox="" title={hc.preview.frame} src={`/api/broadcasts/${row.id}/preview?v=${row.contentVersion}`} />
        : text.data ? <MailPreview mode="rendered" subject={text.data.subject} body={text.data.bodyText} />
          : text.error ? <ErrorState title={he.errors.loadFailed} onRetry={text.refetch} retryLabel={he.errors.retry} /> : <Loading label={he.shell.loading} />}
    </Modal>
  );
}

/** Reads the message the "save as template" dialog needs, then hands over. */
export function useReviewOf(id: string | null, onFail: (message: string) => void): BroadcastReview | null {
  const [review, setReview] = useState<BroadcastReview | null>(null);
  const fail = useRef(onFail);
  useEffect(() => { fail.current = onFail; });
  useEffect(() => {
    setReview(null);
    if (id === null) return;
    let live = true;
    api<BroadcastReview>(`/api/broadcasts/${id}/review`).then((r) => { if (live) setReview(r); }, (err: unknown) => { if (live) fail.current(campaignError(err)); });
    return () => { live = false; };
  }, [id]);
  return review;
}

