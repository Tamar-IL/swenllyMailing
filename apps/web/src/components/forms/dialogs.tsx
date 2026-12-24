/** Making a form from a ready design, renaming it, and deleting it for good. */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FilterChips } from '../data.tsx';
import { DesignFrame } from '../designer/DesignFrame.tsx';
import { Button, ErrorState, Loading, Modal, TextField } from '../primitives.tsx';
import { useStable } from '../automation.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { UserText } from '../../lib/bidi.tsx';
import { appears, FORM_KINDS, FORM_USES, formError, LIMITS, type FormAnswer, type FormDesign, type FormKind, type FormSummary, type FormUse } from '../../lib/forms.ts';
import { useQuery } from '../../lib/hooks.tsx';
import { forms as t } from '../../i18n/index.ts';

/** A small picture of a form, from the server's own page. A form never changes under the same version, so the address names it. */
export function FormThumb({ src, title, kind }: { src: string; title: string; kind: FormKind }) {
  // One that opens over a site is a whole screen, so the picture says where it stands. The others are a page, from its top.
  const site = appears(kind);
  return <span className={`form-thumb${site ? ' form-thumb--site' : ''}`} aria-hidden><DesignFrame thumb src={src} width={site ? 960 : 480} height={site ? 620 : 760} title={title} /></span>;
}

export function CreateFormDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const designs = useQuery<{ designs: FormDesign[] }>(open ? '/api/form-designs' : null);
  const [design, setDesign] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (open) { setName(''); setError(null); } }, [open]);
  const [kind, setKind] = useState<FormKind | 'all'>('all');
  const [use, setUse] = useState<FormUse | 'all'>('all');
  const shown = (designs.data?.designs ?? []).filter((d) => (kind === 'all' || d.kind === kind) && (use === 'all' || d.use === use));
  // What is made is always one that is on the screen.
  const chosen = shown.some((d) => d.id === design) ? design : shown[0]?.id ?? '';
  const go = async () => {
    if (inFlight.current || chosen === '') return;
    if (name.trim() === '') { setError(t.errors['form_name_required']!); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try { onCreated((await api<FormAnswer>('/api/forms', { method: 'POST', body: { name, design: chosen } })).form.id); }
    catch (err) { setError(formError(err)); } finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Modal
      open={open} title={t.create.title} onClose={close} width={920}
      footer={<><Button variant="secondary" onClick={close}>{t.create.cancel}</Button><Button variant="primary" loading={busy} onClick={() => void go()}>{t.create.go}</Button></>}
    >
      <form className="mini-form form-create" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <TextField label={t.create.name} help={t.create.nameHelp} value={name} error={error} maxLength={LIMITS.name} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setError(null); }} />
        {designs.loading && !designs.data ? <Loading label={t.editor.loading} /> : null}
        {designs.error ? <ErrorState title={t.create.failed} onRetry={designs.refetch} retryLabel={t.editor.reload} /> : null}
        {designs.data ? (
          <fieldset className="form-designs">
            <legend>{t.create.pick}</legend>
            <p className="footnote">{t.create.pickHelp}</p>
            <div className="form-designs__filters">
              <FilterChips ariaLabel={t.create.kinds} active={kind} onSelect={setKind} items={[{ key: 'all' as const, label: t.create.all }, ...FORM_KINDS.map((k) => ({ key: k, label: t.kinds[k].name }))]} />
              <FilterChips ariaLabel={t.create.uses} active={use} onSelect={setUse} items={[{ key: 'all' as const, label: t.create.anyUse }, ...FORM_USES.map((u) => ({ key: u, label: t.uses[u] }))]} />
            </div>
            <p className="footnote" role="status">{shown.length === 0 ? t.create.none : t.create.found(shown.length)}</p>
            <div className="form-designs__grid">
              {shown.map((server) => ({ ...server, ...t.designs[server.id] })).map((d) => (
                <label key={d.id} className={`form-design${chosen === d.id ? ' is-chosen' : ''}`}>
                  <FormThumb src={`/api/form-designs/preview?design=${d.id}`} title={d.name} kind={d.kind} />
                  <span className="form-design__text">
                    <span className="form-design__name"><input type="radio" name="form-design" checked={chosen === d.id} onChange={() => setDesign(d.id)} />{d.name}</span>
                    <span className="form-design__kind">{t.kinds[d.kind].name}</span>
                    <span className="form-design__about">{d.about}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
      </form>
    </Modal>
  );
}

export function RenameFormDialog({ form, onClose, onDone }: { form: { id: string; name: string } | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useStable(onClose);
  useEffect(() => { setName(form?.name ?? ''); setError(null); }, [form?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    if (!form || busy) return;
    setBusy(true); setError(null);
    try { await api(`/api/forms/${form.id}`, { method: 'PATCH', body: { name } }); onDone(); }
    catch (err) { setError(formError(err)); } finally { setBusy(false); }
  };
  return (
    <Modal
      open={form !== null} title={t.dialog.renameTitle} onClose={close}
      footer={<><Button variant="secondary" onClick={close}>{t.dialog.cancel}</Button><Button variant="primary" loading={busy} onClick={() => void go()}>{t.dialog.save}</Button></>}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <TextField label={t.create.name} help={t.create.nameHelp} value={name} error={error} maxLength={LIMITS.name} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setError(null); }} />
      </form>
    </Modal>
  );
}

export function DeleteFormDialog({ form, onClose, onDone }: { form: FormSummary | null; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const close = useStable(onClose);
  useEffect(() => { setError(null); setUsers([]); }, [form?.id]);
  const go = async () => {
    if (!form || busy) return;
    setBusy(true); setError(null); setUsers([]);
    try { await api(`/api/forms/${form.id}`, { method: 'DELETE' }); onDone(); }
    catch (err) {
      setError(formError(err));
      if (err instanceof ApiError && err.code === 'form_in_use' && Array.isArray(err.detail['automations'])) setUsers(err.detail['automations'] as { id: string; name: string }[]);
    } finally { setBusy(false); }
  };
  return (
    <Modal
      open={form !== null} title={t.dialog.removeTitle(form?.name ?? '')} onClose={close}
      footer={<><Button variant="secondary" onClick={close}>{t.dialog.cancel}</Button><Button variant="destructive" loading={busy} onClick={() => void go()}>{t.dialog.removeGo}</Button></>}
    >
      {form ? (
        <div className="form-remove">
          {form.status === 'draft' ? null : <p>{t.dialog.removeBody}</p>}
          <p>{t.dialog.removeKept(form.counts.confirmed)}</p>
          {form.counts.waiting > 0 ? <p>{t.dialog.removeWaiting(form.counts.waiting)}</p> : null}
          {form.status === 'active' || form.status === 'paused' ? <p className="footnote">{t.dialog.archiveInstead}</p> : null}
          {error ? <p className="field__error" role="alert">{error}</p> : null}
          {users.length > 0 ? <ul>{users.map((u) => <li key={u.id}><Link to={`/automations/${u.id}`}><UserText value={u.name} /></Link></li>)}</ul> : null}
        </div>
      ) : null}
    </Modal>
  );
}
