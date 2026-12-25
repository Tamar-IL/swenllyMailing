/**
 * apps/web/src/components/ruleBuilder.tsx — a smart group's conditions: one set of them, or several joined by "or" / "and".
 * Under them stand the rule in one plain sentence, how many match, and a few of those people. The count comes from the
 * server's own evaluation of the same rule (debounced, announced politely), so what is counted is what will be saved, and a
 * refusal is shown at the condition it is about.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, TextField } from './primitives.tsx';
import { IconChevron, IconCopy, IconX } from './icons.tsx';
import { SelectField } from './automation.tsx';
import { FieldConditionEditor } from './people/FieldCondition.tsx';
import { suggestionText } from './people/Suggestions.tsx';
import { Machine, UserText } from '../lib/bidi.tsx';
import { conditions as t, forms, growth as hg, main as he, people as hp } from '../i18n/index.ts';
import type { FieldList, Suggestion } from '../lib/people.ts';
import type { FormList } from '../lib/forms.ts';
import { api, ApiError, type BroadcastSummary, type FilesListResponse, type GroupRule, type GroupView, type RuleOptions } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';
import { formatNumber } from '../lib/format.ts';
import { useQuery } from '../lib/hooks.tsx';
import { useAccess } from '../lib/access.ts';
import {
  KIND_GROUPS, MAX_CONDITIONS, MAX_GROUPS, MAX_SETS, copyCondition, copySet, draftFromRule, importName, includesUnknown, newCondition, newSet,
  refusedCondition, sayRule, toCondition, toRule, type ConditionDraft, type Kind, type Names, type RuleDraft, type SetDraft,
} from '../lib/rules.ts';

export { draftFromRule, emptyRule, newCondition, toRule, type RuleDraft } from '../lib/rules.ts';

export function ruleMessage(err: unknown): string {
  const code = codeOf(err);
  if (code === 'rule_field_not_found') return hp.rules.fieldGone;
  if (code === 'rule_form_not_found') return forms.rules.gone;
  return (code && hg.rules.errors[code]) || fallbackMessage(err, he.errors.saveFailed);
}

/** The lists an automation's step can point at. */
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

/** Everything a condition can name: to choose from, and to say a saved rule with. */
export function useRuleNames(enabled: boolean): Names {
  const options = useQuery<RuleOptions>(enabled ? '/api/group-rules/options' : null);
  const fields = useQuery<FieldList>(enabled ? '/api/subscriber-fields' : null);
  return { options: options.data, fields: fields.data?.fields ?? [] };
}

/** The words before "all / at least one / none of the conditions". */
export const matchLead = (match: SetDraft['match'], inSet: boolean): string =>
  (match === 'none' ? (inSet ? t.builder.setLeadNone : t.builder.matchLeadNone) : inSet ? t.builder.setLead : t.builder.matchLead);

export const COUNT_DEBOUNCE_MS = 400;
type Person = { id: string; email: string; name: string | null };
type Count = { state: 'incomplete' } | { state: 'counting' } | { state: 'ok'; n: number; sample: Person[] } | { state: 'failed'; message: string; field: unknown };

export function useRuleCount(rule: GroupRule | null, groupId?: string): Count {
  const [count, setCount] = useState<Count>({ state: 'incomplete' });
  const latest = useRef(0);
  const key = rule ? JSON.stringify(rule) : '';
  useEffect(() => {
    const mine = ++latest.current;
    if (!key) { setCount({ state: 'incomplete' }); return; }
    setCount({ state: 'counting' });
    const timer = setTimeout(() => {
      void api<{ matching: number; sample?: Person[] }>('/api/group-rules/preview', { method: 'POST', body: { rule: JSON.parse(key) as GroupRule, sample: true, ...(groupId ? { groupId } : {}) } })
        // An answer for a rule the owner has since changed is not shown.
        .then((r) => { if (mine === latest.current) setCount({ state: 'ok', n: r.matching, sample: r.sample ?? [] }); })
        .catch((err) => {
          if (mine !== latest.current) return;
          const refused = err instanceof ApiError && err.status === 400;
          setCount({ state: 'failed', message: refused ? ruleMessage(err) : hg.rules.countFailed, field: refused ? err.detail['field'] : null });
        });
    }, COUNT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key, groupId]);
  return count;
}

const swap = <T,>(list: readonly T[], i: number, j: number): T[] => { const out = [...list]; [out[i], out[j]] = [out[j]!, out[i]!]; return out; };
type Tool = 'up' | 'down' | 'copy' | 'remove';

export function RuleBuilder({ value, onChange, groupId, examples = false, onExample, showMissing = false }: {
  value: RuleDraft; onChange: (next: RuleDraft) => void;
  /** The group whose rule this is, once it exists. */
  groupId?: string | undefined;
  /** Offer the ready-made groups as a start. */
  examples?: boolean; onExample?: (name: string) => void;
  /** After an attempt to save: say which conditions are not finished. */
  showMissing?: boolean;
}) {
  const names = useRuleNames(true);
  const rule = toRule(value);
  const count = useRuleCount(rule, groupId);
  const refused = count.state === 'failed' ? refusedCondition(value, count.field) : null;
  const [note, setNote] = useState('');
  const root = useRef<HTMLDivElement>(null);
  /** Where the keyboard goes once the change is on the screen: a condition's first control, or one of its buttons. */
  const goTo = useRef<{ key: number; tool: Tool | null } | null>(null);
  useEffect(() => {
    const to = goTo.current;
    if (!to) return;
    goTo.current = null;
    const row = root.current?.querySelector<HTMLElement>(`[data-condition="${to.key}"]`);
    // At the end of the way there is no further step: the other direction is next to it.
    const button = to.tool ? row?.querySelector<HTMLElement>(`[data-tool="${to.tool}"]`) ?? row?.querySelector<HTMLElement>('[data-tool]') : null;
    (button ?? row?.querySelector<HTMLElement>('select'))?.focus();
  }, [value]);

  const many = value.sets.length > 1;
  const change = (set: SetDraft, patch: Partial<SetDraft>) => onChange({ ...value, sets: value.sets.map((s) => (s.key === set.key ? { ...s, ...patch } : s)) });
  const patch = (set: SetDraft, key: number, p: Partial<ConditionDraft>) => change(set, { conditions: set.conditions.map((c) => (c.key === key ? { ...c, ...p } : c)) });
  const add = (set: SetDraft) => { const c = newCondition(); goTo.current = { key: c.key, tool: null }; setNote(''); change(set, { conditions: [...set.conditions, c] }); };
  const move = (set: SetDraft, i: number, by: 1 | -1) => {
    goTo.current = { key: set.conditions[i]!.key, tool: by < 0 ? 'up' : 'down' };
    setNote(t.builder.moved(i + by + 1)); change(set, { conditions: swap(set.conditions, i, i + by) });
  };
  const copy = (set: SetDraft, i: number) => {
    const c = copyCondition(set.conditions[i]!);
    goTo.current = { key: c.key, tool: null }; setNote(t.builder.duplicated(i + 2));
    change(set, { conditions: [...set.conditions.slice(0, i + 1), c, ...set.conditions.slice(i + 1)] });
  };
  const remove = (set: SetDraft, i: number) => {
    const rest = set.conditions.filter((_c, k) => k !== i);
    goTo.current = { key: rest[Math.min(i, rest.length - 1)]!.key, tool: 'remove' }; setNote(t.builder.removed); change(set, { conditions: rest });
  };
  const addSet = (made: SetDraft, at = value.sets.length) => {
    goTo.current = { key: made.conditions[0]!.key, tool: null }; setNote('');
    // "All of these, or all of those" is what a second set is nearly always for; "any of these and any of those" the rest.
    const match = many ? value.match : value.sets[0]!.match === 'all' ? 'any' : 'all';
    onChange({ match, sets: [...value.sets.slice(0, at), made, ...value.sets.slice(at)] });
  };
  const removeSet = (set: SetDraft) => {
    const rest = value.sets.filter((s) => s.key !== set.key);
    goTo.current = { key: rest[0]!.conditions[0]!.key, tool: null }; setNote(''); onChange({ ...value, sets: rest });
  };

  const matchSelect = <M extends string>(v: M, label: string, options: Record<M, string>, set: (m: M) => void) => (
    <label>
      <span className="visually-hidden">{label}</span>
      <select className="input select" data-autofocus value={v} onChange={(e) => set(e.currentTarget.value as M)}>
        {(Object.keys(options) as M[]).map((m) => <option key={m} value={m}>{options[m]}</option>)}
      </select>
    </label>
  );

  return (
    <div className="rule-builder" ref={root}>
      {examples ? <Examples onChoose={(s, name) => { setNote(''); onChange(draftFromRule(s.rule!)); onExample?.(name); }} /> : null}
      {many ? (
        <div className="rule-lead">
          <span>{t.builder.matchSetsLead}</span>
          {matchSelect(value.match, t.builder.matchSetsLabel, t.builder.matchSets, (match) => onChange({ ...value, match }))}
        </div>
      ) : null}

      {value.sets.map((set, s) => {
        const body = (
          <>
            <div className="rule-lead">
              <span>{matchLead(set.match, many)}</span>
              {matchSelect(set.match, many ? `${t.builder.set(s + 1)}: ${hg.rules.matchLabel}` : hg.rules.matchLabel, hg.rules.match, (match) => change(set, { match }))}
            </div>
            {set.match === 'none' ? <p className="footnote">{t.builder.noneNote}</p> : null}
            <ol className="rule-list">
              {set.conditions.map((c, i) => (
                <li key={c.key} data-condition={c.key}>
                  {i > 0 ? <span className="rule-join">{set.match === 'all' ? hg.rules.joinAll : hg.rules.joinAny}</span> : null}
                  <ConditionRow
                    c={c} n={i + 1} last={i === set.conditions.length - 1} negated={set.match === 'none'} names={names} groupId={groupId}
                    problem={refused === c.key && count.state === 'failed' ? count.message : showMissing && toCondition(c) === null ? t.builder.missing : null}
                    onChange={(p) => patch(set, c.key, p)} onMove={(by) => move(set, i, by)}
                    onCopy={set.conditions.length < MAX_CONDITIONS ? () => copy(set, i) : null} onRemove={set.conditions.length > 1 ? () => remove(set, i) : null}
                  />
                </li>
              ))}
            </ol>
            {set.conditions.length < MAX_CONDITIONS
              ? <Button variant="secondary" size="sm" onClick={() => add(set)}>{hg.rules.add}</Button>
              : <p className="footnote">{t.builder.maxConditions(MAX_CONDITIONS)}</p>}
          </>
        );
        if (!many) return <div key={set.key} className="rule-set">{body}</div>;
        return (
          <div key={set.key} className="rule-set-with-join">
            {s > 0 ? <p className="rule-join rule-join--sets">{t.builder.joinSets[value.match]}</p> : null}
            <section className="rule-set rule-set--card" aria-labelledby={`rule-set-${set.key}`}>
              <div className="rule-set__head">
                <h4 id={`rule-set-${set.key}`}>{t.builder.set(s + 1)}</h4>
                {value.sets.length < MAX_SETS ? <Button variant="quiet" size="sm" aria-label={t.builder.duplicateSetOf(s + 1)} onClick={() => addSet(copySet(set), s + 1)}>{t.builder.duplicateSet}</Button> : null}
                <Button variant="quiet" size="sm" aria-label={t.builder.removeSetOf(s + 1)} onClick={() => removeSet(set)}>{t.builder.removeSet}</Button>
              </div>
              {body}
            </section>
          </div>
        );
      })}

      {value.sets.length < MAX_SETS ? (
        <div className="rule-more">
          <Button variant="quiet" size="sm" onClick={() => addSet(newSet([newCondition()], value.sets[value.sets.length - 1]!.match === 'any' ? 'any' : 'all'))}>{t.builder.addSet}</Button>
          {many ? null : <p className="footnote">{t.builder.addSetHelp}</p>}
        </div>
      ) : <p className="footnote">{t.builder.maxSets(MAX_SETS)}</p>}
      <p className="visually-hidden" role="status">{note}</p>

      <div className="rule-result">
        <p className="rule-result__says"><strong>{t.builder.summary}: </strong><span>{rule ? sayRule(rule, names) : t.builder.summaryEmpty}</span></p>
        <p className={`rule-count rule-count--${count.state}`} role="status" aria-live="polite">
          {count.state === 'incomplete' ? hg.rules.incomplete
            : count.state === 'counting' ? hg.rules.counting
              : count.state === 'failed' ? count.message
                : count.n === 0 ? hg.rules.matchingNone : he.interpolate(hg.rules.matching, { n: formatNumber(count.n) }).join('')}
        </p>
        {count.state === 'ok' && count.sample.length > 0 ? (
          <div className="rule-sample">
            <span className="footnote">{t.builder.sample}:</span>
            <ul>{count.sample.map((x) => <li key={x.id}>{x.name ? <UserText value={x.name} /> : null}<Machine value={x.email} wrapAtMarks /></li>)}</ul>
            {count.n > count.sample.length ? <span className="footnote">{t.builder.sampleMore(count.n - count.sample.length)}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Examples({ onChoose }: { onChoose: (s: Suggestion, name: string) => void }) {
  const list = useQuery<{ suggestions: Suggestion[] }>('/api/group-suggestions');
  const [chosen, setChosen] = useState('');
  const shown = (list.data?.suggestions ?? []).filter((s) => s.rule).flatMap((s) => { const x = suggestionText(s); return x ? [{ s, name: x.name }] : []; });
  if (shown.length === 0) return null;
  return (
    <div className="rule-start">
      <SelectField label={t.builder.start} placeholder={t.builder.startNone} value={chosen} options={shown.map((x) => ({ value: x.s.key, label: x.name }))}
        onChange={(key) => { setChosen(key); const x = shown.find((one) => one.s.key === key); if (x) onChoose(x.s, x.name); }} />
      <p className="footnote">{t.builder.startHelp}</p>
    </div>
  );
}

const entries = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }));
const OPS = t.ops as Record<string, Record<string, string>>;

function ConditionRow({ c, n, last, negated, names, groupId, problem, onChange, onMove, onCopy, onRemove }: {
  c: ConditionDraft; n: number; last: boolean; /** In a set of which none may hold: a "no" there takes people out. */ negated: boolean; names: Names; groupId?: string | undefined; problem: string | null;
  onChange: (p: Partial<ConditionDraft>) => void; onMove: (by: 1 | -1) => void; onCopy: (() => void) | null; onRemove: (() => void) | null;
}) {
  const o = names.options;
  const bad = toCondition(c) === null;
  const days = (label: string = hg.rules.days, help?: string) => (
    <div className="rule-days">
      <TextField label={label} help={help} inputMode="numeric" dir="ltr" value={c.days} maxLength={4}
        aria-invalid={(bad && !(help && c.days === '')) || undefined} onChange={(e) => onChange({ days: e.currentTarget.value })} />
    </div>
  );
  const text = (label: string, more: Partial<Parameters<typeof TextField>[0]> = {}) =>
    <TextField {...more} label={label} value={c.text} maxLength={200} onChange={(e) => onChange({ text: e.currentTarget.value })} />;
  /** Choose one. What is gone is offered only where it is already chosen, so that it can be seen and changed. */
  const one = (label: string, list: readonly { id: string; name: string; gone: boolean }[], empty: string | null, any?: string) => {
    const ref = c.refs[0] ?? '', offered = list.filter((x) => !x.gone || x.id === ref);
    const options = offered.map((x) => ({ value: x.id, label: x.gone ? t.said.gone(x.name) : x.name }));
    if (o && ref && !offered.some((x) => x.id === ref)) options.unshift({ value: ref, label: t.said.unknown });
    return (
      <div>
        <SelectField label={label} {...(any === undefined ? {} : { placeholder: any })} value={ref} onChange={(id) => onChange({ refs: [id] })} options={options} />
        {o && empty && options.length === 0 ? <p className="footnote">{empty}</p> : null}
      </div>
    );
  };
  const op = (label: string, placeholder: string | null = null): ReactNode => (
    <SelectField label={label} placeholder={placeholder} value={c.op} options={entries(OPS[c.kind]!)} onChange={(v) => onChange({ op: v })} />
  );
  const counted = c.kind === 'mail_count' || c.kind === 'file_count' || c.kind === 'bounce_count';

  return (
    <fieldset className={`rule-row${problem ? ' rule-row--bad' : ''}`}>
      <legend className="visually-hidden">{he.interpolate(hg.rules.condition, { n }).join('')}</legend>
      <div className="rule-row__head">
        <span aria-hidden className="rule-row__n">{he.interpolate(hg.rules.condition, { n }).join('')}</span>
        {n > 1 ? <ToolButton tool="up" label={t.builder.upOf(n)} title={t.builder.up} onClick={() => onMove(-1)}><IconChevron size={18} /></ToolButton> : null}
        {!last ? <ToolButton tool="down" label={t.builder.downOf(n)} title={t.builder.down} onClick={() => onMove(1)}><IconChevron size={18} /></ToolButton> : null}
        {onCopy ? <ToolButton tool="copy" label={t.builder.duplicateOf(n)} title={t.builder.duplicate} onClick={onCopy}><IconCopy size={18} /></ToolButton> : null}
        {onRemove ? <ToolButton tool="remove" label={he.interpolate(hg.rules.removeCondition, { n }).join('')} title={hg.rules.remove} onClick={onRemove}><IconX size={18} /></ToolButton> : null}
      </div>
      <div className="rule-row__main">
        <KindField value={c.kind} onChange={(kind) => onChange({ ...newCondition(kind), key: c.key })} />
        {c.kind === 'field' ? (
          <>
            <FieldConditionEditor value={c.field} fields={names.fields} onChange={(field) => onChange({ field })} />
            {o && names.fields.length === 0 ? <p className="footnote">{hp.ops.noFields}</p> : null}
          </>
        ) : c.kind === 'activity' ? null : op(hg.rules.opLabel)}
        {(c.kind === 'joined' && c.op !== 'between') || c.kind === 'mailed' || c.kind === 'wrote' || c.kind === 'activity' ? days() : null}
        {c.kind === 'joined' && c.op === 'between' ? (
          <>
            <TextField label={t.labels.from} dir="ltr" inputMode="decimal" placeholder={hp.profile.datePlaceholder} value={c.from} maxLength={10} help={t.labels.openEnd} onChange={(e) => onChange({ from: e.currentTarget.value })} />
            <TextField label={t.labels.to} dir="ltr" inputMode="decimal" placeholder={hp.profile.datePlaceholder} value={c.to} maxLength={10} onChange={(e) => onChange({ to: e.currentTarget.value })} />
          </>
        ) : null}
        {counted ? (
          <>
            <div className="rule-days"><TextField label={t.labels.count} inputMode="numeric" dir="ltr" value={c.count} maxLength={4} onChange={(e) => onChange({ count: e.currentTarget.value })} /></div>
            {days(t.labels.withinDays, t.labels.ever)}
          </>
        ) : null}
        {c.kind === 'source' ? <SelectField label={hg.rules.opLabel} placeholder={null} value={c.text} onChange={(v) => onChange({ text: v })} options={entries(t.sources)} /> : null}
        {c.kind === 'address' ? (c.op.endsWith('domain') ? text(t.labels.domain, { dir: 'ltr', placeholder: t.labels.domainPlaceholder }) : text(t.labels.text, { dir: 'ltr' })) : null}
        {c.kind === 'name' && c.op !== 'empty' && c.op !== 'not_empty' ? text(t.labels.text) : null}
        {c.kind === 'group' ? <GroupsField value={c.refs} options={o?.groups ?? []} loaded={o !== null} except={groupId} onChange={(refs) => onChange({ refs })} /> : null}
        {c.kind === 'topic' ? one(t.labels.topic, o ? (o.topics.some((x) => x.id === c.refs[0]) ? o.topics : [...o.topics, ...o.groups.filter((x) => x.id === c.refs[0])]) : [], t.labels.noTopics) : null}
        {c.kind === 'broadcast' ? one(hg.rules.broadcastLabel, o?.broadcasts ?? [], hg.rules.noBroadcasts) : null}
        {c.kind === 'import' ? one(t.labels.import, (o?.imports ?? []).map((x) => ({ ...x, name: importName(x) })), t.labels.noImports) : null}
        {c.kind === 'automation' ? one(t.labels.automation, o?.automations ?? [], t.labels.noAutomations) : null}
        {c.kind === 'form' ? one(t.labels.form, o?.forms ?? [], null, t.labels.anyForm) : null}
        {c.kind === 'file' ? <>{one(hg.rules.fileLabel, o?.files ?? [], null, hg.rules.anyFile)}{days(t.labels.withinDays, t.labels.ever)}</> : null}
      </div>
      {t.hints[c.kind] ? <p className="footnote rule-row__note">{t.hints[c.kind]}</p> : null}
      {includesUnknown(c) && !negated ? <p className="footnote rule-row__note">{t.builder.others}</p> : null}
      {problem ? <p className="field__error rule-row__note" role="alert">{problem}</p> : null}
    </fieldset>
  );
}

const ToolButton = ({ tool, label, title, onClick, children }: { tool: Tool; label: string; title: string; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`rule-tool rule-tool--${tool}`} data-tool={tool} aria-label={label} title={title} onClick={onClick}>{children}</button>
);

function KindField({ value, onChange }: { value: Kind; onChange: (k: Kind) => void }) {
  return (
    <label className="field">
      <span className="field__label">{hg.rules.kindLabel}</span>
      <select className="input select" value={value} onChange={(e) => onChange(e.currentTarget.value as Kind)}>
        {(Object.keys(KIND_GROUPS) as (keyof typeof KIND_GROUPS)[]).map((g) => (
          <optgroup key={g} label={t.kindGroups[g]}>{KIND_GROUPS[g].map((k) => <option key={k} value={k}>{t.kinds[k]}</option>)}</optgroup>
        ))}
      </select>
    </label>
  );
}

/** Several groups in one condition: the chosen ones as tags, and a list to add from. */
function GroupsField({ value, options, loaded, except, onChange }: { value: string[]; options: RuleOptions['groups']; loaded: boolean; except?: string | undefined; onChange: (next: string[]) => void }) {
  // A condition on a smart group, or on itself, is refused by the server, so it is not offered.
  const offered = options.filter((g) => !g.gone && !g.smart && g.id !== except && !value.includes(g.id));
  const nameOf = (id: string): string => { const g = options.find((x) => x.id === id); return g ? (g.gone ? t.said.gone(g.name) : g.name) : loaded ? t.said.unknown : '…'; };
  return (
    <div className="rule-groups">
      {value.length < MAX_GROUPS
        ? <SelectField label={t.labels.groups} placeholder={value.length > 0 ? t.labels.addGroup : hg.rules.choose} value="" onChange={(id) => { if (id) onChange([...value, id]); }} options={offered.map((g) => ({ value: g.id, label: g.name }))} />
        : <p className="footnote">{t.labels.maxGroups(MAX_GROUPS)}</p>}
      {loaded && offered.length === 0 && value.length === 0 ? <p className="footnote">{hg.rules.noGroups}</p> : null}
      {value.length > 0 ? (
        <ul className="rule-tags">
          {value.map((id) => (
            <li key={id} className="on-chip"><span dir="auto">{nameOf(id)}</span>
              <button type="button" className="on-chip__x" aria-label={t.labels.removeGroup(nameOf(id))} onClick={() => onChange(value.filter((x) => x !== id))}><IconX size={14} /></button></li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
