/**
 * apps/web/src/lib/people.ts — the subscribers area without a screen: response shapes, the list's state as a URL, the
 * filter it sends, and error codes turned into words. Pure, so it is tested without a DOM.
 */
import type { FieldKind } from '../i18n/hePeople.ts';
import { ApiError, pageHeaders, refusal, type GroupRule, type RuleCondition, type SubscriberStatus } from './api.ts';
import { fallbackMessage } from './ft2.ts';
import { people as t } from '../i18n/index.ts';

export type FieldView = { id: string; name: string; kind: FieldKind; values: number; createdAt: string };
export type FieldList = { fields: FieldView[]; max: number };
export type FieldUse = {
  name: string; people: number;
  blocking: { kind: string; id: string; label: string }[]; affected: { kind: string; id: string; label: string }[];
};
export type Suggestion = { key: string; matching: number; rule?: GroupRule; field: { name: string; birthday: boolean } | null; group: { id: string; name: string } | null };
export type Cleanup = { active: number; pending: number; nextExpiry: string | null; bounced: number; silent: number; days: number };
export type HistoryItem = {
  id: string; at: string; who: string | null; type: string;
  batchId?: string; source?: string; status?: string; filename?: string | null; rows?: number; counts?: Record<string, number>;
  invited?: number; confirmed?: number; bounced?: number; declined?: number; openable?: boolean;
  detail?: Record<string, unknown>; groupId?: string | null; groupName?: string | null;
};

// ---- the list's state, which is its URL -----------------------------------------------------------

export const STATUSES = ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED'] as const;
export const SORTS = ['newest', 'oldest', 'name', 'email', 'last_sent'] as const;
export type Sort = (typeof SORTS)[number];
export type FieldFilter = { fieldId: string; op: string; value: string };
export type ListState = { status: SubscriberStatus | null; q: string; sort: Sort; group: string; field: FieldFilter | null; silent: number };

const NO_VALUE = new Set(['empty', 'not_empty']);
export const needsValue = (op: string): boolean => !NO_VALUE.has(op);

export function readState(p: URLSearchParams): ListState {
  const status = p.get('status') as SubscriberStatus | null, sort = p.get('sort') as Sort | null;
  const fieldId = p.get('field') ?? '', op = p.get('op') ?? '';
  const silent = Number(p.get('silent') ?? 0);
  return {
    status: status !== null && (STATUSES as readonly string[]).includes(status) ? status : null,
    q: p.get('q') ?? '', sort: sort !== null && SORTS.includes(sort) ? sort : 'newest', group: p.get('group') ?? '',
    field: fieldId && op ? { fieldId, op, value: p.get('value') ?? '' } : null,
    silent: Number.isInteger(silent) && silent > 0 && silent <= 3650 ? silent : 0,
  };
}
export function writeState(s: ListState, keep: URLSearchParams = new URLSearchParams()): URLSearchParams {
  const p = new URLSearchParams();
  const put = (k: string, v: string) => { if (v !== '') p.set(k, v); };
  put('status', s.status ?? ''); put('q', s.q); put('sort', s.sort === 'newest' ? '' : s.sort); put('group', s.group);
  if (s.field) { put('field', s.field.fieldId); put('op', s.field.op); put('value', s.field.value); }
  put('silent', s.silent ? String(s.silent) : '');
  put('cols', keep.get('cols') ?? '');
  return p;
}

/** What takes a number, two values, or several: each is typed as text here, and kept apart by a new line. */
const COUNTS = new Set(['day_within', 'last_days', 'next_days', 'ago', 'month']);
export const PAIRS = new Set(['between', 'range']);
export const LISTS = new Set(['any_of', 'none_of']);
export const partsOf = (value: string): string[] => value.split('\n').map((x) => x.trim());
/** Typed day first, as everywhere here (3.12); kept month first (12-03). */
const dayMonth = (typed: string): string => { const m = /^(\d{1,2})[./-](\d{1,2})$/.exec(typed.trim()); return m ? `${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : typed; };
const typedDay = (kept: string): string => { const m = /^(\d{2})-(\d{2})$/.exec(kept); return m ? `${Number(m[2])}.${Number(m[1])}` : kept; };

/** A value as the rule wants it: counts as numbers, several as a list, the rest as typed. */
export function fieldCondition(f: FieldFilter): RuleCondition {
  const base = { kind: 'field' as const, op: f.op, fieldId: f.fieldId };
  if (!needsValue(f.op)) return base;
  return { ...base, value: COUNTS.has(f.op) ? Number(f.value) : PAIRS.has(f.op) || LISTS.has(f.op) ? partsOf(f.value).filter(Boolean) : f.op === 'day_on' ? dayMonth(f.value) : f.value.trim() };
}
/** And back, to be edited or said. */
export const filterFrom = (c: Extract<RuleCondition, { kind: 'field' }>): FieldFilter =>
  ({ fieldId: c.fieldId, op: c.op, value: c.value === undefined ? '' : Array.isArray(c.value) ? c.value.join('\n') : c.op === 'day_on' ? typedDay(String(c.value)) : String(c.value) });
export function conditionsOf(s: ListState): RuleCondition[] {
  return [
    ...(s.group ? [{ kind: 'group' as const, op: 'in' as const, groupId: s.group }] : []),
    ...(s.field ? [fieldCondition(s.field)] : []),
    ...(s.silent ? [{ kind: 'activity' as const, op: 'silent' as const, days: s.silent }] : []),
  ];
}
export const filterOf = (s: ListState) => ({ status: s.status, q: s.q, conditions: conditionsOf(s) });
export const filtersOn = (s: ListState): number => conditionsOf(s).length;

export function listPath(s: ListState, cursor: string | null = null): string {
  const p = new URLSearchParams();
  if (s.status) p.set('status', s.status);
  if (s.q) p.set('q', s.q);
  if (s.sort !== 'newest') p.set('sort', s.sort);
  const c = conditionsOf(s);
  if (c.length > 0) p.set('conditions', JSON.stringify(c));
  if (cursor) p.set('cursor', cursor);
  const qs = p.toString();
  return `/api/subscribers${qs ? `?${qs}` : ''}`;
}

// ---- chosen columns ---------------------------------------------------------------------------------

export const COLUMNS = ['name', 'status', 'groups', 'source', 'joined', 'confirmed', 'last_sent', 'last_message'] as const;
export const DEFAULT_COLUMNS = ['name', 'status', 'groups', 'joined'];
const COLS_KEY = 'swenlly.people.columns';
/** `f:<id>` is one of the owner's fields; one that no longer exists is dropped when the list is drawn. */
const validCol = (c: string): boolean => (COLUMNS as readonly string[]).includes(c) || /^f:[0-9a-f-]{36}$/.test(c);
export function readColumns(p: URLSearchParams): string[] {
  let raw = p.get('cols');
  if (raw === null) { try { raw = localStorage.getItem(COLS_KEY); } catch { /* the default, then */ } }
  return raw === null ? DEFAULT_COLUMNS : [...new Set(raw.split(',').filter(validCol))];
}
export function rememberColumns(cols: string[]): void {
  try { localStorage.setItem(COLS_KEY, cols.join(',')); } catch { /* a convenience only */ }
}

// ---- words for a refusal ------------------------------------------------------------------------------

export function peopleError(err: unknown, generic: string = t.saveFailed): string {
  if (!(err instanceof ApiError)) return generic;
  if (err.code === 'field_name_was') return t.takenBefore(String(err.detail['field'] ?? ''));
  if (err.code === 'field_value_invalid') return t.valueProblem[String(err.detail['problem'] ?? '')] ?? generic;
  if (err.code === 'too_many_exceptions') return t.select.tooManyOut(Number(err.detail['max'] ?? 1000));
  if (err.code === 'too_many_ids') return t.select.tooMany(Number(err.detail['max'] ?? 1000));
  return t.errors[err.code] ?? fallbackMessage(err, generic);
}

// ---- the file -------------------------------------------------------------------------------------------

/** A selection is posted, so the file comes back as an answer and is handed to the browser from here. */
export async function downloadSelection(selection: unknown): Promise<void> {
  let r: Response;
  try {
    r = await fetch('/api/subscribers/export', {
      method: 'POST', credentials: 'same-origin',
      headers: { ...pageHeaders(true), 'content-type': 'application/json' }, body: JSON.stringify({ selection }),
    });
  } catch (cause) { throw new ApiError(0, 'offline', 'network request failed', { cause: String(cause) }); }
  if (!r.ok) {
    const body = await r.json().catch(() => ({})) as Record<string, unknown>;
    throw refusal(r.status, body, r.statusText);
  }
  const name = /filename="?([^";]+)/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? 'subscribers.csv';
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
