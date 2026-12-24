/**
 * apps/web/src/components/people/ProfileCard.tsx — what the owner knows about one person: name and own fields, groups, a
 * private note. It sits beside the consent record and never touches it: nothing here changes a status or a consent.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { UserText } from '../../lib/bidi.tsx';
import { Button, Modal, TextArea, TextField } from '../primitives.tsx';
import { Pair, PairGrid } from '../data.tsx';
import { InfoStrip, Section } from '../status.tsx';
import { SelectField, usableGroups, useStable } from '../automation.tsx';
import { api, ApiError, type GroupView, type SubscriberDetail } from '../../lib/api.ts';
import { peopleError, type FieldList, type FieldView } from '../../lib/people.ts';
import { shownField } from '../../lib/peopleValues.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useMe, useQuery, useToast } from '../../lib/hooks.tsx';
import { people as t } from '../../i18n/index.ts';
import { forms } from '../../i18n/index.ts';
const fromForm = forms.fromForm;

export function ProfileCard({ detail, onChanged }: { detail: SubscriberDetail; onChanged: () => void }) {
  const owner = useMe().user.role === 'owner';
  const { subscriber, profile } = detail;
  const list = useQuery<FieldList>('/api/subscriber-fields');
  const fields = list.data?.fields ?? [];
  const [editing, setEditing] = useState(false);
  const typed = (key: string) => (profile.fromForm?.includes(key) ? <span className="footnote from-form">{fromForm.mark}</span> : null);
  return (
    <div className="profile">
      <Section title={t.profile.title} action={owner && list.data ? <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{t.profile.edit}</Button> : undefined}>
        <PairGrid>
          <Pair label={t.profile.name}><UserText value={subscriber.name} fallback={t.profile.noName} />{typed('name')}</Pair>
          {fields.map((f) => <Pair key={f.id} label={f.name}><UserText value={shownField(f.kind, profile.fields[f.id])} fallback={t.profile.empty} />{typed(f.id)}</Pair>)}
          <Pair label={t.profile.lastSent}>{profile.lastSentAt ? <span className="num">{formatDateTime(profile.lastSentAt)}</span> : <span className="muted">{t.profile.neverSent}</span>}</Pair>
        </PairGrid>
        {(profile.fromForm ?? []).length > 0 ? <p className="footnote">{fromForm.why}</p> : null}
        {list.data && fields.length === 0 && owner ? <p className="footnote">{t.profile.noFields} <Link to="/subscribers/fields">{t.profile.toFields}</Link></p> : null}
      </Section>
      <GroupsPart subscriberId={subscriber.id} groups={profile.groups} owner={owner} onChanged={onChanged} />
      <NotePart subscriberId={subscriber.id} note={profile.note} noteAt={profile.noteAt} owner={owner} onChanged={onChanged} />
      <EditDialog open={editing} detail={detail} fields={fields} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />
    </div>
  );
}

function EditDialog({ open, detail, fields, onClose, onSaved }: { open: boolean; detail: SubscriberDetail; fields: readonly FieldView[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  /** A date is typed as it is read, day first; a native date box would follow the browser's language instead. */
  const shown: Record<string, string> = Object.fromEntries(fields.map((f) => [f.id, shownField(f.kind, detail.profile.fields[f.id]) ?? '']));
  const [name, setName] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<{ field: string | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useStable(onClose);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) { setName(detail.subscriber.name ?? ''); setValues(shown); setError(null); } }, [open]);
  const submit = async () => {
    if (busy) return;
    // Only what the owner changed: a colleague's edit of another field, made meanwhile, stays.
    const changed = Object.fromEntries(fields.filter((f) => (values[f.id] ?? '') !== (shown[f.id] ?? '')).map((f) => [f.id, (values[f.id] ?? '').trim() || null]));
    const body = { ...(name.trim() !== (detail.subscriber.name ?? '') ? { name: name.trim() || null } : {}), ...(Object.keys(changed).length > 0 ? { fields: changed } : {}) };
    if (Object.keys(body).length === 0) { close(); return; }
    setBusy(true); setError(null);
    try { await api(`/api/subscribers/${detail.subscriber.id}`, { method: 'PATCH', body }); toast(t.profile.saved); onSaved(); }
    catch (err) {
      const on = err instanceof ApiError && err.code === 'field_value_invalid' ? String(err.detail['fieldId'] ?? '') : err instanceof ApiError && err.code === 'name_too_long' ? 'name' : null;
      setError({ field: on, text: peopleError(err) });
    } finally { setBusy(false); }
  };
  const errorOf = (key: string) => (error?.field === key ? error.text : null);
  return (
    <Modal
      open={open} title={t.profile.editTitle} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{t.profile.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{t.profile.save}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={t.profile.name} help={t.profile.nameHelp} value={name} maxLength={100} error={errorOf('name')} data-autofocus onChange={(e) => setName(e.currentTarget.value)} />
        {fields.map((f) => (
          <TextField
            key={f.id} label={f.name} value={values[f.id] ?? ''} maxLength={200} error={errorOf(f.id)}
            {...(f.kind === 'date' ? { placeholder: t.profile.datePlaceholder, inputMode: 'decimal' as const, dir: 'ltr' } : f.kind === 'number' ? { inputMode: 'decimal' as const, dir: 'ltr' } : {})}
            onChange={(e) => { const v = e.currentTarget.value; setValues((prev) => ({ ...prev, [f.id]: v })); }}
          />
        ))}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
      {error && error.field === null ? <InfoStrip tone="warn"><p role="alert">{error.text}</p></InfoStrip> : null}
    </Modal>
  );
}

/** One person in or out of one group goes through the bulk endpoints too: one path, one audit line, one set of rules. */
function GroupsPart({ subscriberId, groups, owner, onChanged }: { subscriberId: string; groups: SubscriberDetail['profile']['groups']; owner: boolean; onChanged: () => void }) {
  const toast = useToast();
  const all = useQuery<{ groups: GroupView[] }>(owner ? '/api/groups' : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mine = new Set(groups.map((g) => g.id));
  const free = usableGroups(all.data?.groups ?? []).filter((g) => !g.rule && !mine.has(g.id));
  const move = async (action: 'add_to_group' | 'remove_from_group', g: { id: string; name: string }) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    const body = { action, groupId: g.id, selection: { ids: [subscriberId] } };
    try {
      const { reviewDigest } = await api<{ reviewDigest: string }>('/api/subscribers/bulk/preview', { method: 'POST', body });
      await api('/api/subscribers/bulk', { method: 'POST', body: { ...body, reviewDigest } });
      toast(action === 'add_to_group' ? t.profile.added(g.name) : t.profile.removed(g.name));
      onChanged();
    } catch (err) { setError(peopleError(err)); } finally { inFlight.current = false; setBusy(false); }
  };
  return (
    <Section title={t.profile.groups}>
      {groups.length === 0 ? <p className="muted">{t.profile.noGroups}</p> : (
        <ul className="filter-chips-on">
          {groups.map((g) => (
            <li key={g.id} className="on-chip">
              <Link to={`/subscribers/groups/${g.id}`} dir="auto">{g.name}</Link>
              {g.smart ? <span className="muted">{t.profile.smartHint}</span> : owner ? (
                <button type="button" className="on-chip__x" disabled={busy} aria-label={t.profile.removeGroup(g.name)} onClick={() => void move('remove_from_group', g)}>
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden focusable="false"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {owner && free.length > 0 ? (
        <div className="profile__add">
          <SelectField label={t.profile.addGroup} value="" onChange={(id) => { const g = free.find((x) => x.id === id); if (g) void move('add_to_group', g); }} options={free.map((g) => ({ value: g.id, label: g.name }))} />
        </div>
      ) : null}
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </Section>
  );
}

function NotePart({ subscriberId, note, noteAt, owner, onChanged }: { subscriberId: string; note: string | null; noteAt: string | null; owner: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setText(note ?? ''); }, [note]);
  if (!owner) return <Section title={t.profile.note}><p className="muted">{t.profile.noteHidden}</p></Section>;
  const save = async () => {
    setBusy(true); setError(null);
    try { await api(`/api/subscribers/${subscriberId}`, { method: 'PATCH', body: { note: text.trim() || null } }); toast(t.profile.noteSaved); onChanged(); }
    catch (err) { setError(peopleError(err)); } finally { setBusy(false); }
  };
  return (
    <Section>
      <form className="mini-form profile__note" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <TextArea label={t.profile.note} help={t.profile.noteHelp} rows={3} maxLength={2000} value={text} error={error} onChange={(e) => setText(e.currentTarget.value)} />
        {text !== (note ?? '') ? <div><Button type="submit" variant="primary" size="sm" loading={busy}>{t.profile.noteSave}</Button></div>
          : noteAt && note ? <p className="footnote">{t.profile.noteAt(formatDateTime(noteAt))}</p> : null}
      </form>
    </Section>
  );
}
