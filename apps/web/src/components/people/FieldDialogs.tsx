/** apps/web/src/components/people/FieldDialogs.tsx — create, rename and delete a field of the owner's own. */
import type { FieldKind } from '../../i18n/hePeople.ts';
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Loading, Modal, TextField } from '../primitives.tsx';
import { InfoStrip } from '../status.tsx';
import { useStable } from '../automation.tsx';
import { api } from '../../lib/api.ts';
import { codeOf } from '../../lib/ft2.ts';
import { peopleError, type FieldUse, type FieldView } from '../../lib/people.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { people as t } from '../../i18n/index.ts';
import { ScreenLink } from '../refused.tsx';

const KINDS: FieldKind[] = ['text', 'number', 'date'];

export function CreateFieldDialog({ open, suggested = '', onClose, onCreated }: { open: boolean; suggested?: string; onClose: () => void; onCreated: (field: FieldView) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (open) { setName(suggested); setKind('text'); setError(null); } }, [open, suggested]);
  const submit = async () => {
    if (inFlight.current) return;
    if (name.trim() === '') { setError(t.errors['field_name_required']!); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await api<{ id: string; fields: FieldView[] }>('/api/subscriber-fields', { method: 'POST', body: { name, kind } });
      onCreated(out.fields.find((f) => f.id === out.id)!);
    } catch (err) { setError(peopleError(err)); } finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal
      open={open} title={t.fields.create} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{t.fields.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{t.fields.save}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={t.fields.nameLabel} help={t.fields.nameHelp} value={name} error={error} maxLength={60} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setError(null); }} />
        <fieldset className="choice-set">
          <legend>{t.fields.kindLabel}</legend>
          {KINDS.map((k) => (
            <label key={k} className={`choice${kind === k ? ' is-chosen' : ''}`}>
              <input type="radio" name="field-kind" checked={kind === k} onChange={() => setKind(k)} />
              <span>{t.fields.kinds[k]}<span className="choice__help">{t.fields.kindHelp[k]}</span></span>
            </label>
          ))}
        </fieldset>
        <p className="footnote">{t.fields.kindFixed}</p>
      </form>
    </Modal>
  );
}

export function RenameFieldDialog({ field, onClose, onDone }: { field: FieldView | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useStable(onClose);
  useEffect(() => { setName(field?.name ?? ''); setError(null); }, [field]);
  const submit = async () => {
    if (!field || busy) return;
    setBusy(true); setError(null);
    try { await api(`/api/subscriber-fields/${field.id}`, { method: 'PATCH', body: { name } }); onDone(); }
    catch (err) { setError(peopleError(err)); } finally { setBusy(false); }
  };
  return (
    <Modal
      open={field !== null} title={t.fields.renameTitle} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{t.fields.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{t.fields.save}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={t.fields.nameLabel} help={t.fields.renameNote} value={name} error={error} maxLength={60} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setError(null); }} />
      </form>
    </Modal>
  );
}

const linkTo = (kind: string, id: string): string | null =>
  (kind === 'group' ? `/subscribers/groups/${id}` : kind === 'automation' ? `/automations/${id}` : kind === 'broadcast' ? `/broadcasts/${id}` : null);
function Uses({ items }: { items: FieldUse['blocking'] }) {
  return (
    <ul className="use-list">
      {items.map((u) => {
        const to = linkTo(u.kind, u.id), label = <span dir="auto">{u.label || t.fields.untitled}</span>;
        return <li key={`${u.kind}:${u.id}`}><span className="muted">{t.fields.useKinds[u.kind]}</span> {to ? <ScreenLink to={to} instead={label}>{label}</ScreenLink> : label}</li>;
      })}
    </ul>
  );
}

/** Says who has a value and what uses the field BEFORE the button; the server checks the same count again. */
export function DeleteFieldDialog({ field, onClose, onDone }: { field: FieldView | null; onClose: () => void; onDone: (name: string) => void }) {
  const use = useQuery<FieldUse>(field ? `/api/subscriber-fields/${field.id}/use` : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useStable(onClose);
  useEffect(() => { setError(null); }, [field]);
  const remove = async () => {
    if (!field || !use.data || busy) return;
    setBusy(true); setError(null);
    try { await api(`/api/subscriber-fields/${field.id}`, { method: 'DELETE', body: { people: use.data.people } }); onDone(field.name); }
    catch (err) {
      const code = codeOf(err);
      setError(code === 'review_changed' ? t.fields.countMoved : peopleError(err));
      if (code === 'review_changed' || code === 'field_in_use') use.refetch();
    } finally { setBusy(false); }
  };
  const u = use.data;
  const blocked = (u?.blocking.length ?? 0) > 0;
  return (
    <Modal
      open={field !== null} title={t.fields.deleteTitle(field?.name ?? '')} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{t.fields.cancel}</Button>
          {u && !blocked ? <Button variant="destructive" loading={busy} onClick={() => void remove()}>{t.fields.deleteAnyway}</Button> : null}
        </>
      )}
    >
      {use.error ? <ErrorState title={t.loadFailed} onRetry={use.refetch} retryLabel={t.retry} /> : u === null ? <Loading label={t.fields.loadUse} /> : (
        <>
          {blocked ? <><p>{t.fields.deleteBlocked}</p><Uses items={u.blocking} /></> : <p role="status">{t.fields.deletePeople(u.people)}</p>}
          {!blocked && u.affected.length > 0 ? <><p>{t.fields.deleteAffected}</p><Uses items={u.affected} /></> : null}
        </>
      )}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}
