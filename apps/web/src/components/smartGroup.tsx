/**
 * apps/web/src/components/smartGroup.tsx — a smart group's page: its conditions in words, refresh, edit,
 * and turning it back into a hand-picked group. An EMPTY plain group may be given conditions; a list the
 * owner picked by hand is never replaced (the server refuses it, and the button is not offered).
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { RuleBuilder, describeCondition, draftFromRule, emptyRule, ruleMessage, toRule, useRuleRefs, type RuleDraft } from './ruleBuilder.tsx';
import { useStable } from './automation.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { api, type GroupView } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useToast } from '../lib/hooks.tsx';

export function SmartGroupPanel({ group, onChanged }: { group: GroupView; onChanged: () => void }) {
  const toast = useToast();
  const refs = useRuleRefs(Boolean(group.rule));
  const [editing, setEditing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [draft, setDraft] = useState<RuleDraft>(emptyRule);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const close = useStable(() => { setEditing(false); setLeaving(false); setError(null); });
  const rule = group.rule ?? null;

  useEffect(() => { if (editing) { setDraft(rule ? draftFromRule(rule) : emptyRule()); setError(null); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [editing]);

  const run = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { await fn(); }
    catch (err) { setError(ruleMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const save = () => run(async () => {
    const next = toRule(draft);
    if (!next) { setError(hg.rules.errors['rule_invalid']!); return; }
    await api(`/api/groups/${group.id}/rule`, { method: 'POST', body: { rule: next } });
    setEditing(false); toast(hg.rules.ruleSaved); onChanged();
  });
  const refresh = () => run(async () => {
    const out = await api<{ group: GroupView }>(`/api/groups/${group.id}/refresh`, { method: 'POST' });
    // Frozen while a scheduled send points at the group: the stamp does not move, and the owner is told why.
    toast(out.group.ruleSyncedAt && out.group.ruleSyncedAt !== group.ruleSyncedAt ? hg.rules.refreshed : hg.rules.notRefreshed);
    onChanged();
  });
  const toPlain = () => run(async () => {
    await api(`/api/groups/${group.id}/rule`, { method: 'POST', body: { rule: null } });
    setLeaving(false); toast(hg.rules.toPlainDone); onChanged();
  });

  const name = (list: { id: string; name?: string; subject?: string }[]) => (id: string) => {
    const x = list.find((i) => i.id === id);
    return x?.name ?? x?.subject ?? '…';
  };

  return (
    <>
      {rule ? (
        <section className="card rule-card" aria-labelledby="rule-h">
          <h2 id="rule-h" className="rule-card__title">{hg.rules.rulesTitle}</h2>
          <p>{hg.rules.matchLead} <strong>{hg.rules.match[rule.match]}</strong>:</p>
          <ul className="rule-read">
            {rule.conditions.map((c, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <li key={i}>{describeCondition(c, { group: name(refs.groups), broadcast: name(refs.broadcasts), file: name(refs.files), form: name(refs.forms), fields: refs.fields })}</li>
            ))}
          </ul>
          <p className="footnote">
            {hg.rules.membersNote}{' '}
            {group.ruleSyncedAt ? he.interpolate(hg.rules.synced, { when: formatDateTime(group.ruleSyncedAt) }).join('') : null}
          </p>
          <div className="rule-card__actions">
            <Button variant="secondary" size="sm" loading={busy && !editing && !leaving} onClick={() => void refresh()}>{hg.rules.refresh}</Button>
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{hg.rules.edit}</Button>
            <Button variant="quiet" size="sm" onClick={() => { setError(null); setLeaving(true); }}>{hg.rules.toPlain}</Button>
          </div>
          {error && !editing && !leaving ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
        </section>
      ) : group.members === 0 ? (
        <div><Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{hg.rules.addRule}</Button></div>
      ) : null}

      <Modal
        open={editing} title={hg.rules.editTitle} onClose={close} width={640}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{he.groups.cancel}</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>{hg.rules.saveRule}</Button>
          </>
        )}
      >
        <RuleBuilder value={draft} onChange={(d) => { setDraft(d); setError(null); }} excludeGroupId={group.id} />
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>

      <Modal
        open={leaving} title={hg.rules.toPlain} onClose={close}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{he.groups.cancel}</Button>
            <Button variant="primary" loading={busy} onClick={() => void toPlain()}>{hg.rules.toPlain}</Button>
          </>
        )}
      >
        <p>{hg.rules.toPlainConfirm}</p>
        {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
      </Modal>
    </>
  );
}
