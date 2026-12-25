/**
 * apps/web/src/lib/rules.ts — a smart group's rule without a screen: the draft that is edited, the rule it becomes, and the
 * rule said in words. Pure, so it is tested without a DOM.
 */
import { conditions as t } from '../i18n/index.ts';
import { describeFilter, isComplete } from '../components/people/FieldCondition.tsx';
import type { GroupRule, RuleCondition, RuleOptions, RuleSet } from './api.ts';
import { formatDate } from './format.ts';
import { formatIsoDay } from './peopleValues.ts';
import { fieldCondition, filterFrom, type FieldFilter, type FieldView } from './people.ts';

/** The server's own limits (domain/groups/rules.ts). */
export const MAX_SETS = 5, MAX_CONDITIONS = 8, MAX_GROUPS = 10;
/** One group or several is one question on the screen. */
export type Kind = Exclude<RuleCondition['kind'], 'groups'>;

/** A condition while it is being typed: anything may still be empty, or wrong. */
export type ConditionDraft = {
  key: number; kind: Kind; op: string;
  days: string; count: string; from: string; to: string; text: string;
  /** What it points at: groups, or one thing of any other kind. '' = any. */
  refs: string[];
  /** For `field`: the whole condition, edited by the same control the list's filter uses. */
  field: FieldFilter | null;
};
export type SetDraft = { key: number; match: RuleSet['match']; conditions: ConditionDraft[] };
export type RuleDraft = { match: 'all' | 'any'; sets: SetDraft[] };

let nextKey = 1;
const START: Record<Kind, Partial<ConditionDraft> & { op: string }> = {
  joined: { op: 'within', days: '30' }, source: { op: 'is', text: 'inbound_email' }, import: { op: 'from' }, form: { op: 'joined' },
  address: { op: 'domain' }, name: { op: 'contains' }, field: { op: '' },
  group: { op: 'any' }, topic: { op: 'chosen' }, choice: { op: 'paused' },
  broadcast: { op: 'not_received' }, mailed: { op: 'not_within', days: '30' }, mail_count: { op: 'at_least', count: '1', days: '30' }, automation: { op: 'finished' }, bounce_count: { op: 'at_least', count: '3', days: '90' },
  file: { op: 'requested' }, file_count: { op: 'at_least', count: '2', days: '' }, wrote: { op: 'within', days: '30' }, activity: { op: 'silent', days: '180' },
};
/** The kinds as the list of choices shows them. */
export const KIND_GROUPS: Record<keyof typeof t.kindGroups, Kind[]> = {
  who: ['joined', 'source', 'import', 'form', 'address', 'name', 'field'], choice: ['group', 'topic', 'choice'],
  sent: ['broadcast', 'mailed', 'mail_count', 'automation', 'bounce_count'], did: ['file', 'file_count', 'wrote', 'activity'],
};
export const newCondition = (kind: Kind = 'joined'): ConditionDraft =>
  ({ key: nextKey++, kind, days: '', count: '', from: '', to: '', text: '', refs: [], field: null, ...START[kind] });
export const newSet = (conditions: ConditionDraft[] = [newCondition()], match: RuleSet['match'] = 'all'): SetDraft => ({ key: nextKey++, match, conditions });
export const emptyRule = (): RuleDraft => ({ match: 'any', sets: [newSet()] });
export const copyCondition = (c: ConditionDraft): ConditionDraft => ({ ...c, key: nextKey++, refs: [...c.refs], field: c.field ? { ...c.field } : null });
export const copySet = (s: SetDraft): SetDraft => newSet(s.conditions.map(copyCondition), s.match);

/** The same rule as it stands on the screen, finished or not. Keys are the screen's own. */
export const sameDraft = (a: RuleDraft, b: RuleDraft): boolean => {
  const said = (d: RuleDraft): string => JSON.stringify(d, (k, v: unknown) => (k === 'key' ? undefined : v));
  return said(a) === said(b);
};

/** The sets of a saved rule. One set is written without a wrapper. */
export function setsOf(rule: GroupRule): RuleSet[] {
  const nested = (rule.conditions as (RuleCondition | ({ kind: 'set' } & RuleSet))[]).filter((c) => c.kind === 'set');
  return nested.length > 0 ? nested : [rule as RuleSet];
}

function draftOf(c: RuleCondition): ConditionDraft {
  const n = (v: number | null | undefined): string => (v === null || v === undefined ? '' : String(v));
  if (c.kind === 'groups') return { ...newCondition('group'), op: c.op, refs: [...c.groupIds] };
  const d = { ...newCondition(c.kind), op: c.op, days: 'days' in c ? n(c.days) : '' };
  switch (c.kind) {
    case 'joined': return c.op === 'between' ? { ...d, from: c.from ? formatIsoDay(c.from) : '', to: c.to ? formatIsoDay(c.to) : '' } : d;
    case 'group': return { ...d, op: c.op === 'in' ? 'any' : 'none', refs: [c.groupId] };
    case 'topic': return { ...d, refs: [c.groupId] };
    case 'broadcast': return { ...d, refs: [c.broadcastId] };
    case 'import': return { ...d, refs: [c.batchId] };
    case 'automation': return { ...d, refs: [c.automationId] };
    case 'form': return { ...d, refs: [c.formId ?? ''] };
    case 'file': return { ...d, refs: [c.fileId ?? ''] };
    case 'mail_count': case 'file_count': case 'bounce_count': return { ...d, count: String(c.count) };
    case 'source': case 'address': case 'name': return { ...d, text: c.value ?? '' };
    case 'field': return { ...d, field: filterFrom(c) };
    default: return d;
  }
}
export function draftFromRule(rule: GroupRule): RuleDraft {
  const sets = setsOf(rule).map((s) => newSet(s.conditions.map(draftOf), s.match));
  return { match: sets.length > 1 && rule.match === 'all' ? 'all' : 'any', sets };
}

const whole = (v: string, min: number, max: number): number | null => (/^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
const DATE = /^\d{1,2}[./-]\d{1,2}[./-]\d{4}$|^\d{4}-\d{2}-\d{2}$/;

/** `null` while something is missing. The same limits as the server's, so what is missing is said before anything is sent. */
export function toCondition(c: ConditionDraft): RuleCondition | null {
  const days = whole(c.days, 1, 3650), text = c.text.trim(), ref = c.refs[0] ?? '';
  const as = (x: object): RuleCondition => ({ kind: c.kind, op: c.op, ...x }) as RuleCondition;
  switch (c.kind) {
    case 'joined': {
      if (c.op !== 'between') return days === null ? null : as({ days });
      const [from, to] = [c.from.trim(), c.to.trim()];
      return (from || to) && [from, to].every((x) => x === '' || DATE.test(x)) ? as({ from: from || null, to: to || null }) : null;
    }
    case 'mailed': case 'wrote': case 'activity': return days === null ? null : as({ days });
    case 'mail_count': case 'file_count': case 'bounce_count': {
      const count = whole(c.count, c.op === 'at_least' ? 1 : 0, 1000);
      return count === null || (days === null && c.days.trim() !== '') ? null : as({ count, days });
    }
    case 'group': {
      if (c.refs.length === 0) return null;
      if (c.refs.length === 1) return { kind: 'group', op: c.op === 'none' ? 'not_in' : 'in', groupId: ref };
      return { kind: 'groups', op: c.op as 'any' | 'all' | 'none', groupIds: [...c.refs] };
    }
    case 'topic': return ref ? as({ groupId: ref }) : null;
    case 'broadcast': return ref ? as({ broadcastId: ref }) : null;
    case 'import': return ref ? as({ batchId: ref }) : null;
    case 'automation': return ref ? as({ automationId: ref }) : null;
    case 'form': return as({ formId: ref || null });
    case 'file': return days === null && c.days.trim() !== '' ? null : as({ fileId: ref || null, ...(days === null ? {} : { days }) });
    case 'choice': return as({});
    case 'source': return as({ value: c.text });
    case 'address': return text === '' || (c.op.endsWith('domain') && !/^@?[^\s@.]+(\.[^\s@.]+)+$/.test(text)) ? null : as({ value: text });
    case 'name': return c.op === 'empty' || c.op === 'not_empty' ? as({}) : text === '' ? null : as({ value: text });
    case 'field': return c.field && isComplete(c.field) ? fieldCondition(c.field) : null;
  }
}

/** `null` while any condition is incomplete. */
export function toRule(draft: RuleDraft): GroupRule | null {
  const sets: RuleSet[] = [];
  for (const s of draft.sets) {
    const list = s.conditions.map(toCondition);
    if (list.length === 0 || list.some((c) => c === null)) return null;
    sets.push({ match: s.match, conditions: list as RuleCondition[] });
  }
  if (sets.length === 0) return null;
  return sets.length === 1 ? sets[0]! : { match: draft.match, conditions: sets.map((s) => ({ kind: 'set' as const, ...s })) };
}

/** Which condition a refusal is about: the server names its place, `conditions.1` or `conditions.0.conditions.1`. */
export function refusedCondition(draft: RuleDraft, field: unknown): number | null {
  const at = [...String(field ?? '').matchAll(/conditions\.(\d+)/g)].map((m) => Number(m[1]));
  const [set, i] = at.length === 2 ? at : [0, at[0]];
  return i === undefined ? null : draft.sets[set!]?.conditions[i]?.key ?? null;
}

// ---- in words ------------------------------------------------------------------------------------------

export type Names = { options: RuleOptions | null; fields: readonly FieldView[] };
type Named = Exclude<keyof RuleOptions, 'pause' | 'imports'>;
export const importName = (x: RuleOptions['imports'][number]): string => t.labels.importOf(x.name, formatDate(x.at), x.people);

export function sayCondition(c: RuleCondition, names: Names): string {
  const s = t.said;
  const find = (list: Named, id: string): string => {
    if (!names.options) return '…';
    const x = names.options[list].find((o) => o.id === id);
    return x ? (x.gone ? s.gone(x.name) : s.named(x.name)) : s.unknown;
  };
  switch (c.kind) {
    case 'joined': return c.op === 'between' ? s.joinedBetween(c.from && formatIsoDay(c.from), c.to && formatIsoDay(c.to)) : (c.op === 'within' ? s.joinedWithin : c.op === 'before' ? s.joinedBefore : s.joinedAgo)(c.days);
    case 'mailed': return (c.op === 'within' ? s.mailedWithin : s.mailedNotWithin)(c.days);
    case 'wrote': return s.wrote(c.days, c.op === 'not_within');
    case 'mail_count': return s.mailCount(c.op, c.count, c.days);
    case 'file_count': return s.fileCount(c.op, c.count, c.days);
    case 'bounce_count': return s.bounceCount(c.op, c.count, c.days);
    case 'source': return s.source(c.value, c.op === 'is_not');
    case 'import': { const x = names.options?.imports.find((o) => o.id === c.batchId); return s.import(x ? s.named(importName(x)) : names.options ? s.unknown : '…', c.op === 'not_from'); }
    case 'group': return s.group(c.op === 'in' ? 'any' : 'none', [find('groups', c.groupId)]);
    case 'groups': return s.group(c.op, c.groupIds.map((id) => find('groups', id)));
    case 'topic': return s.topic(c.op, find(names.options?.topics.some((x) => x.id === c.groupId) ? 'topics' : 'groups', c.groupId));
    case 'choice': return s.choice[c.op];
    case 'broadcast': return s.broadcast(find('broadcasts', c.broadcastId), c.op === 'not_received');
    case 'automation': return s.automation(c.op, find('automations', c.automationId));
    case 'form': return s.form(c.formId === null ? null : find('forms', c.formId), c.op === 'not_joined');
    case 'file': return (c.fileId === null ? (c.op === 'requested' ? s.anyFile : s.noFile) : s.file(find('files', c.fileId), c.op === 'not_requested')) + s.since(c.days ?? null);
    case 'address': return s.address(c.op, c.value);
    case 'name': return s.name(c.op, c.value === undefined ? '' : s.named(c.value));
    case 'activity': return s.silent(c.days);
    case 'field': return describeFilter(filterFrom(c), names.fields);
  }
}
export const sayRule = (rule: GroupRule, names: Names): string =>
  t.said.sentence(rule.match === 'all' ? 'all' : 'any', setsOf(rule).map((x) => t.said.joined(x.match, x.conditions.map((c) => sayCondition(c, names)))));

/** A "no" also holds for whoever we know nothing about. It surprises people, so it is said beside the condition. */
export const includesUnknown = (c: ConditionDraft): boolean => {
  const op = c.kind === 'field' ? c.field?.op ?? '' : c.op;
  return c.kind === 'name' || c.kind === 'field' ? op.startsWith('not_') && op !== 'not_empty' || ['is_not', 'none_of', 'ne'].includes(op) : false;
};
