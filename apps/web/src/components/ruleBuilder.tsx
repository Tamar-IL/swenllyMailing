/**
 * apps/web/src/components/ruleBuilder.tsx — a smart group's conditions, read as a sentence: "people for whom
 * ALL of these hold: joined in the last 30 days, ...". The count beside it comes from the server's own
 * evaluation of the same rule (debounced, announced politely), so what is counted is what will be saved.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from './primitives.tsx';
import { SelectField, usableGroups } from './automation.tsx';
import { main as he } from '../i18n/index.ts';
import { growth as hg } from '../i18n/index.ts';
import { people as t } from '../i18n/index.ts';
import { forms } from '../i18n/index.ts';
import type { FormList } from '../lib/forms.ts';
import { FieldConditionEditor, describeFilter, isComplete } from './people/FieldCondition.tsx';
import { fieldCondition, type FieldFilter, type FieldList, type FieldView } from '../lib/people.ts';
import { api, type BroadcastSummary, type FilesListResponse, type GroupRule, type GroupView, type RuleCondition } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatNumber } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';

export const MAX_CONDITIONS = 5;
type Kind = RuleCondition['kind'];
/** A condition while it is being typed: days and ids may still be empty. */
export type ConditionDraft = { key: number; kind: Kind; op: string; days: string; ref: string;
  /** For `field`: the whole condition, edited by the same control the list's filter uses. */
  field: FieldFilter | null };

let nextKey = 1;
const DEFAULTS: Record<Kind, { op: string; days: string; ref: string }> = {
  joined: { op: 'within', days: '30', ref: '' },
  group: { op: 'in', days: '', ref: '' },
  broadcast: { op: 'not_received', days: '', ref: '' },
  mailed: { op: 'not_within', days: '30', ref: '' },
  source: { op: 'is', days: '', ref: 'inbound_email' },
  file: { op: 'requested', days: '', ref: '' },
  form: { op: 'joined', days: '', ref: '' },
  field: { op: '', days: '', ref: '' },
  activity: { op: 'silent', days: '180', ref: '' },
};
const KINDS: Record<Kind, string> = { ...hg.rules.kinds, form: forms.rules.kind, field: t.rules.kindField, activity: t.rules.kindActivity };
const OPS = { ...hg.rules.ops, form: forms.rules.ops };
export const newCondition = (kind: Kind = 'joined'): ConditionDraft => ({ key: nextKey++, kind, field: null, ...DEFAULTS[kind] });

export type RuleDraft = { match: 'all' | 'any'; conditions: ConditionDraft[] };
export const emptyRule = (): RuleDraft => ({ match: 'all', conditions: [newCondition()] });

export function draftFromRule(rule: GroupRule): RuleDraft {
  return {
    match: rule.match,
    conditions: rule.conditions.map((c) => ({
      ...newCondition(c.kind), op: c.op,
      days: 'days' in c ? String(c.days) : '',
      ref: c.kind === 'group' ? c.groupId : c.kind === 'broadcast' ? c.broadcastId : c.kind === 'source' ? c.value : c.kind === 'file' ? c.fileId ?? '' : c.kind === 'form' ? c.formId ?? '' : '',
      field: c.kind === 'field' ? { fieldId: c.fieldId, op: c.op, value: c.value === undefined ? '' : String(c.value) } : null,
    })),
  };
}

function toCondition(c: ConditionDraft): RuleCondition | null {
  const days = /^\d+$/.test(c.days.trim()) ? Number(c.days) : 0;
  const goodDays = days >= 1 && days <= 3650;
  switch (c.kind) {
    case 'joined': return goodDays ? { kind: 'joined', op: c.op as 'within' | 'before', days } : null;
    case 'mailed': return goodDays ? { kind: 'mailed', op: c.op as 'within' | 'not_within', days } : null;
    case 'group': return c.ref ? { kind: 'group', op: c.op as 'in' | 'not_in', groupId: c.ref } : null;
    case 'broadcast': return c.ref ? { kind: 'broadcast', op: c.op as 'received' | 'not_received', broadcastId: c.ref } : null;
    case 'source': return { kind: 'source', op: 'is', value: c.ref as 'import' | 'inbound_email' };
    case 'file': return { kind: 'file', op: c.op as 'requested' | 'not_requested', fileId: c.ref || null };
    case 'form': return { kind: 'form', op: c.op as 'joined' | 'not_joined', formId: c.ref || null };
    case 'activity': return goodDays ? { kind: 'activity', op: 'silent', days } : null;
    case 'field': return c.field && isComplete(c.field) ? fieldCondition(c.field) : null;
  }
}

/** `null` while any condition is incomplete. */
export function toRule(draft: RuleDraft): GroupRule | null {
  const conditions = draft.conditions.map(toCondition);
  if (conditions.length === 0 || conditions.some((c) => c === null)) return null;
  return { match: draft.match, conditions: conditions as RuleCondition[] };
}

export function ruleMessage(err: unknown): string {
  const code = codeOf(err);
  if (code === 'rule_field_not_found') return t.rules.fieldGone;
  if (code === 'rule_form_not_found') return forms.rules.gone;
  return (code && hg.rules.errors[code]) || fallbackMessage(err, he.errors.saveFailed);
}

/** The rule as words, for a group that already has one. */
export function describeCondition(c: RuleCondition, names: { group: (id: string) => string; broadcast: (id: string) => string; file: (id: string) => string; form?: (id: string) => string; fields?: readonly FieldView[] }): string {
  const o = hg.rules.ops;
  const n = (days: number) => `${formatNumber(days)} ${hg.rules.daysSuffix}`;
  switch (c.kind) {
    case 'joined': return c.op === 'within' ? hg.rules.said.joinedWithin(n(c.days)) : hg.rules.said.joinedBefore(n(c.days));
    case 'mailed': return c.op === 'within' ? hg.rules.said.mailedWithin(n(c.days)) : hg.rules.said.mailedNotWithin(n(c.days));
    case 'group': return `${o.group[c.op]} "${names.group(c.groupId)}"`;
    case 'broadcast': return `${o.broadcast[c.op]} "${names.broadcast(c.broadcastId)}"`;
    case 'source': return hg.rules.said.joinedBy(hg.rules.sources[c.value]);
    case 'file': return c.fileId === null ? (c.op === 'requested' ? hg.rules.said.anyFile : hg.rules.said.noFile) : `${o.file[c.op]} "${names.file(c.fileId)}"`;
    case 'form': return forms.rules.describe(c.op, c.formId === null ? null : names.form?.(c.formId) ?? '');
    case 'activity': return t.rules.describeSilent(c.days);
    case 'field': return describeFilter({ fieldId: c.fieldId, op: c.op, value: c.value === undefined ? '' : String(c.value) }, names.fields ?? []);
  }
}

/** The lists a condition can point at. */
export function useRuleRefs(enabled: boolean) {
  const { owner } = useAccess();   // the forms are the owner's
  const groups = useQuery<{ groups: GroupView[] }>(enabled ? '/api/groups' : null);
  const broadcasts = useQuery<{ rows: BroadcastSummary[] }>(enabled ? '/api/broadcasts' : null);
  const files = useQuery<FilesListResponse>(enabled ? '/api/files' : null);
  const fields = useQuery<FieldList>(enabled ? '/api/subscriber-fields' : null);
  const forms = useQuery<FormList>(enabled && owner ? '/api/forms' : null);
  return {
    fields: fields.data?.fields ?? [],
    forms: (forms.data?.forms ?? []).filter((f) => f.status !== 'draft'),
    groups: groups.data?.groups ?? [],
    broadcasts: (broadcasts.data?.rows ?? []).filter((b) => b.status !== 'draft'),
    files: (files.data?.files ?? []).filter((f) => f.status === 'active'),
    loaded: groups.data !== null && broadcasts.data !== null && files.data !== null,
  };
}

export const COUNT_DEBOUNCE_MS = 400;

type Count = { state: 'incomplete' } | { state: 'counting' } | { state: 'ok'; n: number } | { state: 'failed'; message: string };

export function useRuleCount(rule: GroupRule | null): Count {
  const [count, setCount] = useState<Count>({ state: 'incomplete' });
  const latest = useRef(0);
  const key = rule ? JSON.stringify(rule) : '';
  useEffect(() => {
    const mine = ++latest.current;
    if (!key) { setCount({ state: 'incomplete' }); return; }
    setCount({ state: 'counting' });
    const timer = setTimeout(() => {
      void api<{ matching: number }>('/api/group-rules/preview', { method: 'POST', body: { rule: JSON.parse(key) as GroupRule } })
        // An answer for a rule the owner has since changed is not shown.
        .then((r) => { if (mine === latest.current) setCount({ state: 'ok', n: r.matching }); })
        .catch((err) => { if (mine === latest.current) setCount({ state: 'failed', message: codeOf(err) && (hg.rules.errors[codeOf(err)!] || codeOf(err) === 'rule_field_not_found' || codeOf(err) === 'rule_form_not_found') ? ruleMessage(err) : hg.rules.countFailed }); });
    }, COUNT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return count;
}

export function RuleBuilder({
  value, onChange, excludeGroupId,
}: { value: RuleDraft; onChange: (next: RuleDraft) => void; excludeGroupId?: string }) {
  const refs = useRuleRefs(true);
  const count = useRuleCount(toRule(value));
  // A condition on a smart group, or on itself, is refused by the server, so it is not offered.
  const groupOptions = usableGroups(refs.groups).filter((g) => !g.rule && g.id !== excludeGroupId).map((g) => ({ value: g.id, label: g.name }));
  const set = (key: number, patch: Partial<ConditionDraft>) =>
    onChange({ ...value, conditions: value.conditions.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
  const listRef = useRef<HTMLOListElement>(null);
  const focusLast = useRef(false);
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    listRef.current?.querySelector<HTMLElement>('li:last-child select')?.focus();
  }, [value.conditions.length]);

  return (
    <div className="rule-builder">
      <div className="rule-lead">
        <span>{hg.rules.matchLead}</span>
        <label>
          <span className="visually-hidden">{hg.rules.matchLabel}</span>
          <select className="input select" value={value.match} onChange={(e) => onChange({ ...value, match: e.currentTarget.value as 'all' | 'any' })}>
            <option value="all">{hg.rules.match.all}</option>
            <option value="any">{hg.rules.match.any}</option>
          </select>
        </label>
        <span aria-hidden>:</span>
      </div>

      <ol className="rule-list" ref={listRef}>
        {value.conditions.map((c, i) => (
          <li key={c.key}>
            {i > 0 ? <span className="rule-join">{value.match === 'all' ? hg.rules.joinAll : hg.rules.joinAny}</span> : null}
            <fieldset className="rule-row">
              <legend className="visually-hidden">{he.interpolate(hg.rules.condition, { n: i + 1 }).join('')}</legend>
              <SelectField label={hg.rules.kindLabel} placeholder={null} value={c.kind}
                onChange={(k) => set(c.key, { kind: k as Kind, field: null, ...DEFAULTS[k as Kind] })}
                options={Object.entries(KINDS).map(([v, label]) => ({ value: v, label }))} />
              {c.kind === 'field' ? (
                <>
                  <FieldConditionEditor value={c.field} fields={refs.fields} onChange={(field) => set(c.key, { field })} />
                  {refs.loaded && refs.fields.length === 0 ? <p className="footnote">{t.ops.noFields}</p> : null}
                </>
              ) : c.kind === 'activity' ? (
                <p className="rule-says">{t.rules.silentOp}</p>
              ) : c.kind !== 'source' ? (
                <SelectField label={hg.rules.opLabel} placeholder={null} value={c.op} onChange={(op) => set(c.key, { op })}
                  options={Object.entries(OPS[c.kind]).map(([v, label]) => ({ value: v, label }))} />
              ) : (
                <SelectField label={hg.rules.sourceLabel} placeholder={null} value={c.ref} onChange={(ref) => set(c.key, { ref })}
                  options={Object.entries(hg.rules.sources).map(([v, label]) => ({ value: v, label }))} />
              )}
              {c.kind === 'joined' || c.kind === 'mailed' || c.kind === 'activity' ? (
                <label className="field rule-days">
                  <span className="field__label">{hg.rules.days}</span>
                  <span className="rule-days__row">
                    <input className="input" inputMode="numeric" dir="ltr" value={c.days} aria-invalid={toCondition(c) === null || undefined}
                      onChange={(e) => set(c.key, { days: e.currentTarget.value })} />
                    <span>{hg.rules.daysSuffix}</span>
                  </span>
                </label>
              ) : null}
              {c.kind === 'group' ? (
                <div>
                  <SelectField label={hg.rules.groupLabel} value={c.ref} onChange={(ref) => set(c.key, { ref })} options={groupOptions} />
                  {refs.loaded && groupOptions.length === 0 ? <p className="footnote">{hg.rules.noGroups}</p> : null}
                </div>
              ) : null}
              {c.kind === 'broadcast' ? (
                <div>
                  <SelectField label={hg.rules.broadcastLabel} value={c.ref} onChange={(ref) => set(c.key, { ref })}
                    options={refs.broadcasts.map((b) => ({ value: b.id, label: b.subject }))} />
                  {refs.loaded && refs.broadcasts.length === 0 ? <p className="footnote">{hg.rules.noBroadcasts}</p> : null}
                </div>
              ) : null}
              {c.kind === 'form' ? (
                <SelectField label={forms.rules.label} placeholder={forms.rules.any} value={c.ref} onChange={(ref) => set(c.key, { ref })} options={refs.forms.map((f) => ({ value: f.id, label: f.name }))} />
              ) : null}
              {c.kind === 'file' ? (
                <SelectField label={hg.rules.fileLabel} placeholder={hg.rules.anyFile} value={c.ref} onChange={(ref) => set(c.key, { ref })}
                  options={refs.files.map((f) => ({ value: f.id, label: f.name }))} />
              ) : null}
              {value.conditions.length > 1 ? (
                <Button variant="quiet" size="sm" aria-label={he.interpolate(hg.rules.removeCondition, { n: i + 1 }).join('')}
                  onClick={() => onChange({ ...value, conditions: value.conditions.filter((x) => x.key !== c.key) })}>{hg.rules.remove}</Button>
              ) : null}
            </fieldset>
          </li>
        ))}
      </ol>

      {value.conditions.length < MAX_CONDITIONS
        ? <Button variant="secondary" size="sm" onClick={() => { focusLast.current = true; onChange({ ...value, conditions: [...value.conditions, newCondition()] }); }}>{hg.rules.add}</Button>
        : <p className="footnote">{hg.rules.maxReached}</p>}

      <p className={`rule-count rule-count--${count.state}`} role="status" aria-live="polite">
        {count.state === 'incomplete' ? hg.rules.incomplete
          : count.state === 'counting' ? hg.rules.counting
            : count.state === 'failed' ? count.message
              : count.n === 0 ? hg.rules.matchingNone : he.interpolate(hg.rules.matching, { n: formatNumber(count.n) }).join('')}
      </p>
    </div>
  );
}
