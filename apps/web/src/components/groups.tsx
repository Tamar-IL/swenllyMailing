/**
 * apps/web/src/components/groups.tsx — the group dialogs (doc 21 §8.3, §8.4).
 *
 *  - `GroupNameDialog`: create and rename. One in-flight guard (a double click is one request),
 *    and every refusal the server can return for a name is its own sentence.
 *  - `MembershipDialog`: manual add and remove, always preview -> commit. The server's preview
 *    returns the effect and a `reviewDigest`; the commit echoes it. A 409 `review_changed` means
 *    the facts moved under the owner: the dialog re-asks for a fresh preview and shows THAT, with
 *    a sentence saying nothing was changed. Nothing is committed without the owner's click on the
 *    numbers they are looking at.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, ErrorState, Loading, Modal, TextField } from './primitives.tsx';
import { RuleBuilder, draftFromRule, emptyRule, ruleMessage, toRule, type RuleDraft } from './ruleBuilder.tsx';
import { useStable } from './automation.tsx';
import { useCloseGuard } from './closeGuard.tsx';
import { sameDraft } from '../lib/rules.ts';
import { growth as hg } from '../i18n/index.ts';
import { InfoStrip } from './status.tsx';
import { Machine, UserText } from '../lib/bidi.tsx';
import { main as he } from '../i18n/index.ts';
import { people as hp } from '../i18n/index.ts';
import {
  api, ApiError, type GroupRule, type MembershipEffect, type MembershipPreview, type SubscriberPage,
} from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatNumber } from '../lib/format.ts';

// ---------------------------------------------------------------------------------------------
// Create / rename
// ---------------------------------------------------------------------------------------------

export function groupNameMessage(err: unknown): string {
  const code = codeOf(err);
  if (code && he.groups.nameErrors[code]) return he.groups.nameErrors[code]!;
  if (code === 'group_limit') return he.groups.groupLimit;
  if (code === 'owner_only') return he.groups.ownerOnly;
  return fallbackMessage(err, he.errors.saveFailed);
}

export function GroupNameDialog({
  open, title, submitLabel, initial = '', onSubmit, onClose,
}: {
  open: boolean; title: string; submitLabel: string; initial?: string;
  /** Resolves when saved; rejects with the ApiError to show. */
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => { if (open) { setName(initial); setError(null); } }, [open, initial]);

  const submit = async () => {
    if (inFlight.current) return;
    if (name.trim() === '') { setError(he.groups.nameErrors['name_required']!); return; }
    inFlight.current = true;
    setBusy(true); setError(null);
    try { await onSubmit(name); }
    catch (err) { setError(groupNameMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const length = [...name].length;
  return (
    <Modal
      open={open} title={title} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{he.groups.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{submitLabel}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField
          label={he.groups.nameLabel} help={he.groups.nameHelp} value={name} error={error}
          data-autofocus
          onChange={(e) => { setName(e.currentTarget.value); setError(null); }}
        />
        {length >= 30 ? <span className="counter" aria-live="polite">{length}/40</span> : null}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// New group: plain (hand-picked) or smart (a rule)
// ---------------------------------------------------------------------------------------------

/**
 * A smart group is two requests (create, then set the rule). If the rule is refused, the empty group just
 * made is removed again, so a failed attempt leaves nothing behind.
 */
export function CreateGroupDialog({
  open, onCreated, onClose, startWith = 'plain', start,
}: { open: boolean; startWith?: 'plain' | 'smart'; /** Conditions to go on from, and a name for them. */ start?: { name: string; rule: GroupRule } | null; onCreated: (name: string, id: string) => void; onClose: () => void }) {
  const [kind, setKind] = useState<'plain' | 'smart'>('plain');
  const [name, setName] = useState('');
  const [rule, setRule] = useState<RuleDraft>(emptyRule);
  const [opened, setOpened] = useState<RuleDraft>(rule);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // A name alone is typed again in a second. Conditions are not.
  const guard = useCloseGuard(open && !sameDraft(rule, opened), useStable(onClose));

  useEffect(() => { if (open) { const now = start ? draftFromRule(start.rule) : emptyRule(); setOpened(now); setKind(start ? 'smart' : startWith); setName(start?.name ?? ''); setRule(now); setTried(false); setError(null); setNameError(null); } }, [open, startWith, start]);

  const submit = async () => {
    if (inFlight.current) return;
    if (name.trim() === '') { setNameError(he.groups.nameErrors['name_required']!); return; }
    setTried(true);
    const smart = kind === 'smart' ? toRule(rule) : null;
    if (kind === 'smart' && !smart) { setError(hg.rules.errors['rule_invalid']!); return; }
    inFlight.current = true;
    setBusy(true); setError(null); setNameError(null);
    try {
      let group: { id: string; name: string };
      try { group = (await api<{ group: { id: string; name: string } }>('/api/groups', { method: 'POST', body: { name } })).group; }
      catch (err) { setNameError(groupNameMessage(err)); return; }
      if (smart) {
        try { await api(`/api/groups/${group.id}/rule`, { method: 'POST', body: { rule: smart } }); }
        catch (err) {
          await api(`/api/groups/${group.id}`, { method: 'DELETE' }).catch(() => {});
          setError(ruleMessage(err));
          return;
        }
      }
      onCreated(group.name, group.id);
    } finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <>
      <Modal
        open={open} title={he.groups.createTitle} onClose={guard.ask} width={640}
        footer={(
          <>
            <Button variant="secondary" onClick={guard.ask}>{he.groups.cancel}</Button>
            <Button variant="primary" loading={busy} onClick={() => void submit()}>{he.groups.create}</Button>
          </>
        )}
      >
        <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <TextField
            label={he.groups.nameLabel} help={he.groups.nameHelp} value={name} error={nameError} data-autofocus
            onChange={(e) => { setName(e.currentTarget.value); setNameError(null); }}
          />
          <fieldset className="choice-set choice-set--two">
            <legend>{hg.rules.kindLegend}</legend>
            {(['plain', 'smart'] as const).map((k) => (
              <label key={k} className={`choice${kind === k ? ' is-chosen' : ''}`}>
                <input type="radio" name="group-kind" checked={kind === k} onChange={() => { setKind(k); setError(null); }} />
                <span>{hg.rules[k]}<span className="choice__help">{k === 'plain' ? hg.rules.plainHelp : hg.rules.smartHelp}</span></span>
              </label>
            ))}
          </fieldset>
        </form>
        {kind === 'smart' ? <RuleBuilder value={rule} onChange={(r) => { setRule(r); setError(null); }} examples={!start} onExample={(example) => { if (name.trim() === '') setName(example); }} showMissing={tried} /> : null}
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>
      {guard.question}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Manual add / remove: preview -> commit
// ---------------------------------------------------------------------------------------------

export function membershipMessage(err: unknown): string {
  const code = codeOf(err);
  const d = err instanceof ApiError ? err.detail : {};
  switch (code) {
    case 'nothing_to_change': return he.groups.nothingToChange;
    case 'too_many_ids': return he.interpolate(he.groups.tooManyIds, { max: formatNumber(Number(d['max'] ?? 1000)) }).join('');
    case 'unknown_subscribers': return he.groups.unknownSubscribers;
    case 'group_archived': return he.groups.groupArchived;
    case 'group_not_saved': return he.groups.groupNotSaved;
    case 'owner_only': return he.groups.ownerOnly;
    default: return fallbackMessage(err, he.errors.saveFailed);
  }
}

type Phase =
  | { kind: 'pick' }
  | { kind: 'review'; add: string[]; remove: string[]; effect: MembershipEffect; digest: string; changed: boolean };

export function EffectSummary({ mode, effect }: { mode: 'add' | 'remove'; effect: MembershipEffect }) {
  return mode === 'add' ? (
    <>
      <p>{he.interpolate(he.groups.previewAdd, { added: formatNumber(effect.added), alreadyIn: formatNumber(effect.alreadyIn) }).join('')}</p>
      {effect.added > 0 ? (
        <p className="footnote">{he.interpolate(he.groups.previewAddSplit, { active: formatNumber(effect.addActive), pending: formatNumber(effect.addPending) }).join('')}</p>
      ) : null}
    </>
  ) : (
    <>
      <p>{he.interpolate(he.groups.previewRemove, { removed: formatNumber(effect.removed), notIn: formatNumber(effect.notIn) }).join('')}</p>
      <p className="footnote">{he.groups.removeNote}</p>
    </>
  );
}

export function MembershipDialog({
  open, mode, groupId, groupName, removeIds = [], onClose, onDone,
}: {
  open: boolean; mode: 'add' | 'remove'; groupId: string; groupName: string;
  /** Remove mode: the subscriber ids to take out (already chosen by the row click). */
  removeIds?: string[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' });
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [rows, setRows] = useState<SubscriberPage | null>(null);
  /** The words the rows on screen answer: "more" continues those, not what is being typed. */
  const [shownFor, setShownFor] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const reset = () => { setPhase({ kind: 'pick' }); setQuery(''); setPicked(new Map()); setError(null); setRows(null); };
  const close = () => { reset(); onClose(); };

  /** `after` = the next page of the list already shown; an answer for words the owner has since replaced is dropped. */
  const asked = useRef(0);
  const search = async (q: string, after: SubscriberPage | null = null) => {
    const mine = ++asked.current;
    setLoadError(false);
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (after?.nextCursor) p.set('cursor', after.nextCursor);
    const qs = p.toString();
    try {
      const page = await api<SubscriberPage>(`/api/subscribers${qs ? `?${qs}` : ''}`);
      if (mine !== asked.current) return;
      setShownFor(q);
      setRows(after ? { ...page, rows: [...after.rows, ...page.rows] } : page);
    } catch { if (mine === asked.current) setLoadError(true); }
  };

  // Add mode opens on a picker; remove mode opens straight on its preview.
  useEffect(() => {
    if (!open) return;
    if (mode === 'add') void search('');
    else void preview([], removeIds, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode]);

  const preview = async (add: string[], remove: string[], changed: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try {
      const out = await api<MembershipPreview>(`/api/groups/${groupId}/members/preview`, { method: 'POST', body: { add, remove } });
      setPhase({ kind: 'review', add, remove, effect: out.effect, digest: out.reviewDigest, changed });
    } catch (err) { setError(membershipMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const commit = async () => {
    if (phase.kind !== 'review' || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    const { add, remove } = phase;
    try {
      const out = await api<{ ok: true; effect: MembershipEffect }>(`/api/groups/${groupId}/members`, {
        method: 'POST', body: { add, remove, reviewDigest: phase.digest },
      });
      const n = mode === 'add' ? out.effect.added : out.effect.removed;
      const text = he.interpolate(mode === 'add' ? he.groups.addedToast : he.groups.removedToast, { n: formatNumber(n), name: groupName }).join('');
      reset();
      onDone(text);
    } catch (err) {
      inFlight.current = false;
      if (codeOf(err) === 'review_changed') {
        // Nothing was committed. Re-ask the server and show the owner what is true now.
        setBusy(false);
        await preview(add, remove, true);
        return;
      }
      setError(membershipMessage(err));
    } finally { inFlight.current = false; setBusy(false); }
  };

  const toggle = (id: string, email: string, on: boolean) => {
    setPicked((prev) => { const next = new Map(prev); if (on) next.set(id, email); else next.delete(id); return next; });
  };

  const title = mode === 'add' ? he.groups.addTitle : he.groups.removeTitle;
  return (
    <Modal
      open={open} title={title} onClose={close} width={520}
      footer={phase.kind === 'pick' && mode === 'add' ? (
        <>
          <Button variant="secondary" onClick={close}>{he.groups.cancel}</Button>
          {picked.size === 0
            ? <Button variant="primary" disabled disabledReason={he.groups.nothingToChange}>{he.groups.addNext}</Button>
            : <Button variant="primary" loading={busy} onClick={() => void preview([...picked.keys()], [], false)}>{he.groups.addNext}</Button>}
        </>
      ) : (
        <>
          <Button variant="secondary" onClick={close}>{he.groups.cancel}</Button>
          {phase.kind === 'review' ? (
            <>
              {mode === 'add' ? <Button variant="quiet" onClick={() => { setPhase({ kind: 'pick' }); setError(null); }}>{he.groups.back2}</Button> : null}
              {(mode === 'add' ? phase.effect.added : phase.effect.removed) === 0
                ? <Button variant="primary" disabled disabledReason={he.groups.nothingToChange}>{mode === 'add' ? he.groups.confirmAdd : he.groups.confirmRemove}</Button>
                : (
                  <Button variant={mode === 'add' ? 'primary' : 'destructive'} loading={busy} onClick={() => void commit()}>
                    {mode === 'add' ? he.groups.confirmAdd : he.groups.confirmRemove}
                  </Button>
                )}
            </>
          ) : null}
        </>
      )}
    >
      {phase.kind === 'pick' && mode === 'add' ? (
        <>
          <form className="inline-search" role="search" onSubmit={(e) => { e.preventDefault(); void search(query); }}>
            <TextField label={he.groups.addSearch} value={query} dir="ltr" onChange={(e) => setQuery(e.currentTarget.value)} />
            <Button type="submit" variant="secondary">{he.groups.addSearchGo}</Button>
          </form>
          {rows === null && !loadError ? <Loading label={he.shell.loading} /> : null}
          {loadError ? <ErrorState title={he.errors.loadFailed} onRetry={() => void search(query)} retryLabel={he.errors.retry} /> : null}
          {rows && rows.rows.length === 0 ? <p>{he.groups.addNoneFound}</p> : null}
          {rows && rows.rows.length > 0 ? (
            <ul className="pick-list">
              {rows.rows.map((r) => (
                <li key={r.id} className="pick-list__item">
                  <Checkbox
                    id={`pick-${r.id}`} checked={picked.has(r.id)} onChange={(on) => toggle(r.id, r.email, on)}
                    label={<><Machine value={r.email} truncate />{r.name ? <> <UserText value={r.name} className="muted" /></> : null}</>}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          {rows && rows.nextCursor !== null ? <Button variant="quiet" size="sm" onClick={() => void search(shownFor, rows)}>{hp.list.loadMore}</Button> : null}
          <p className="footnote" aria-live="polite">{he.interpolate(he.groups.addSelected, { n: formatNumber(picked.size) }).join('')}</p>
        </>
      ) : null}

      {phase.kind === 'review' ? (
        <>
          {phase.changed ? <InfoStrip tone="warn"><p role="alert">{he.groups.reviewChanged}</p></InfoStrip> : null}
          <EffectSummary mode={mode} effect={phase.effect} />
        </>
      ) : null}
      {phase.kind === 'pick' && mode === 'remove' && !error ? <Loading label={he.shell.loading} /> : null}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}
