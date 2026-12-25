/**
 * apps/api/src/domain/groups/conditions.ts — what a smart group (and the list's filter) can ask about a person: the closed
 * set of conditions, how one is read from a request, and the SQL it becomes. What a group does with a rule is `rules.ts`.
 *
 * ONLY FACTS WE HOLD. Opens and clicks are never measured, so nothing here asks about them. Everything asked about is kept
 * for as long as the person is on the list: requests for files, the record of who wrote to us (its words are deleted, the
 * line stays), what was sent, what readers chose and what bounced are not swept. A fact that starts being deleted after a
 * time must leave this file, or say so on the screen.
 *
 * "NOT" MEANS EVERYBODY ELSE. A condition worded as a negation holds for a person who has no value at all: whoever has no
 * city is "not from Haifa". So no fragment may come out as NULL for a negation; `rules-oracle.test.ts` compares every kind
 * with a plain evaluation in memory.
 *
 * SAFE BY SHAPE. An op, a kind and a word compared are picked from lists in this file; whatever the owner wrote is a bound
 * parameter. `$1` is the tenant, `$2` the injected clock, `s` the subscriber.
 */
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import { answerSql, pausedSql } from '../preferences/held.ts';
import { civilDay, dayMonthsFrom } from '../people/days.ts';
import { parseFieldValue, type FieldKind } from '../people/values.ts';
import { GroupError } from './service.ts';

/** How many times. `at_most` 0 and `exactly` 0 are "never". */
export type CountOp = 'at_least' | 'at_most' | 'exactly';
export type TextOp = 'is' | 'is_not' | 'contains' | 'not_contains' | 'starts' | 'not_starts';
export type FieldOp =
  | TextOp | 'any_of' | 'none_of'
  | 'eq' | 'ne' | 'gt' | 'lt' | 'range'
  | 'on' | 'before' | 'after' | 'between' | 'last_days' | 'next_days' | 'ago' | 'day_within' | 'day_on' | 'month'
  | 'empty' | 'not_empty';
/** `import` is everybody the business added, in any way; the other three say which way. */
export type SourceValue = 'inbound_email' | 'web_form' | 'import' | 'file' | 'hand' | 'api';

export type Condition =
  | { kind: 'joined'; op: 'within' | 'before' | 'ago'; days: number }
  /** Whole days in the owner's time zone, both ends included. One end may be missing. */
  | { kind: 'joined'; op: 'between'; from: string | null; to: string | null }
  | { kind: 'group'; op: 'in' | 'not_in'; groupId: string }
  /** Two groups or more. One is written as `group`, so that a rule has one spelling. */
  | { kind: 'groups'; op: 'any' | 'all' | 'none'; groupIds: string[] }
  | { kind: 'broadcast'; op: 'received' | 'not_received'; broadcastId: string }
  | { kind: 'mailed'; op: 'within' | 'not_within'; days: number }
  /** Mailings and messages of automations that left us for them. `days: null` = since ever. */
  | { kind: 'mail_count'; op: CountOp; count: number; days: number | null }
  | { kind: 'source'; op: 'is' | 'is_not'; value: SourceValue }
  /** Added to the list by that import. Whoever was already on the list when it ran is not. */
  | { kind: 'import'; op: 'from' | 'not_from'; batchId: string }
  /**
   * We sent them the file they asked for; a request that was refused, or still waits, is not one. `days` counts from the
   * sending, and is written only when asked for, so that a rule from before it reads and compares as it did.
   */
  | { kind: 'file'; op: 'requested' | 'not_requested'; fileId: string | null; days?: number }
  | { kind: 'file_count'; op: CountOp; count: number; days: number | null }
  /** Confirmed a request made in that form; `null` = in any form. A form that was deleted since keeps its people. */
  | { kind: 'form'; op: 'joined' | 'not_joined'; formId: string | null }
  | { kind: 'automation'; op: 'started' | 'not_started' | 'inside' | 'finished'; automationId: string }
  /** The owner's own field. The op belongs to the field's kind (`FIELD_OPS`). */
  | { kind: 'field'; op: FieldOp; fieldId: string; value?: string | number | string[] }
  | { kind: 'address'; op: 'contains' | 'not_contains' | 'domain' | 'not_domain'; value: string }
  | { kind: 'name'; op: TextOp | 'empty' | 'not_empty'; value?: string }
  /** A verified mail to one of our addresses since they joined, not written by a program for them (`inbound_messages.automated`). Replies to a mailing go to the owner's own mailbox: we do not see them. */
  | { kind: 'wrote'; op: 'within' | 'not_within'; days: number }
  /** No file request and no verified mail to one of our addresses for that long. Opens are not measured, so this is a hint. */
  | { kind: 'activity'; op: 'silent'; days: number }
  /** What the reader answered in the preference mail. `left_out`: they saw the topic and did not choose it. */
  | { kind: 'topic'; op: 'chosen' | 'not_chosen' | 'left_out'; groupId: string }
  | { kind: 'choice'; op: 'paused' | 'not_paused' | 'general_off' | 'general_on' }
  /** Messages a mailbox refused for the moment (full, or not answering), each counted once however often it was tried. One that refuses for good leaves the list by itself. */
  | { kind: 'bounce_count'; op: CountOp; count: number; days: number | null };

const TEXT_OPS = ['is', 'is_not', 'contains', 'not_contains', 'starts', 'not_starts'] as const;
/**
 * `day_within`: the day and month fall today or in the N-1 days after it, whatever the year. That is a birthday. `last_days`
 * and `next_days` are the date itself with its year, and today is the first of the N; `ago` is one day, N days back.
 */
export const FIELD_OPS: Readonly<Record<FieldKind, readonly FieldOp[]>> = {
  text: [...TEXT_OPS, 'any_of', 'none_of', 'empty', 'not_empty'],
  number: ['eq', 'ne', 'gt', 'lt', 'range', 'empty', 'not_empty'],
  date: ['day_within', 'day_on', 'month', 'on', 'before', 'after', 'between', 'last_days', 'next_days', 'ago', 'empty', 'not_empty'],
};

export const MAX_DAYS = 3650;
export const MAX_COUNT = 1000;
export const MAX_IN_LIST = 30;
export const MAX_GROUPS_NAMED = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `co.il` is one too: it means every address under it. */
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** One condition of a request. `f` is where it stands (`conditions.2`): the screen marks that one. */
export function parseCondition(raw: unknown, f: string): Condition {
  const bad = (): never => { throw new GroupError(400, 'rule_invalid', { field: f }); };
  const x = (raw ?? {}) as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, allowed: readonly T[]): T => (allowed.includes(v as T) ? v as T : bad());
  const whole = (v: unknown, min: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : bad());
  const days = (): number => whole(x['days'], 1, MAX_DAYS);
  const anyDays = (): number | null => (x['days'] === null || x['days'] === undefined ? null : days());
  const id = (v: unknown): string => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad());
  const orAny = (v: unknown): string | null => (v === null || v === undefined ? null : id(v));
  const as = (kind: FieldKind, v: unknown = x['value']): string => { const r = parseFieldValue(kind, v); return r.ok && r.value !== null ? r.value : bad(); };
  const pair = (kind: 'number' | 'date'): string[] => {
    const v = x['value'];
    if (!Array.isArray(v) || v.length !== 2) return bad();
    const [a, b] = [as(kind, v[0]), as(kind, v[1])];
    return (kind === 'number' ? Number(a) <= Number(b) : a <= b) ? [a, b] : bad();
  };
  const count = (): { op: CountOp; count: number; days: number | null } => {
    const op = pick(x['op'], ['at_least', 'at_most', 'exactly'] as const);
    return { op, count: whole(x['count'], op === 'at_least' ? 1 : 0, MAX_COUNT), days: anyDays() };
  };
  switch (x['kind']) {
    case 'joined': {
      const op = pick(x['op'], ['within', 'before', 'ago', 'between'] as const);
      if (op !== 'between') return { kind: 'joined', op, days: days() };
      const end = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : as('date', v));
      const from = end(x['from']), to = end(x['to']);
      return (from === null && to === null) || (from !== null && to !== null && from > to) ? bad() : { kind: 'joined', op, from, to };
    }
    case 'group': return { kind: 'group', op: pick(x['op'], ['in', 'not_in'] as const), groupId: id(x['groupId']) };
    case 'groups': {
      const op = pick(x['op'], ['any', 'all', 'none'] as const);
      if (!Array.isArray(x['groupIds']) || x['groupIds'].length === 0 || x['groupIds'].length > MAX_GROUPS_NAMED) return bad();
      const groupIds = [...new Set((x['groupIds'] as unknown[]).map(id))].sort();
      return groupIds.length === 1 ? { kind: 'group', op: op === 'none' ? 'not_in' : 'in', groupId: groupIds[0]! } : { kind: 'groups', op, groupIds };
    }
    case 'broadcast': return { kind: 'broadcast', op: pick(x['op'], ['received', 'not_received'] as const), broadcastId: id(x['broadcastId']) };
    case 'mailed': return { kind: 'mailed', op: pick(x['op'], ['within', 'not_within'] as const), days: days() };
    case 'mail_count': return { kind: 'mail_count', ...count() };
    case 'source': return { kind: 'source', op: pick(x['op'], ['is', 'is_not'] as const), value: pick(x['value'], ['inbound_email', 'web_form', 'import', 'file', 'hand', 'api'] as const) };
    case 'import': return { kind: 'import', op: pick(x['op'], ['from', 'not_from'] as const), batchId: id(x['batchId']) };
    case 'file': {
      const within = anyDays();
      return { kind: 'file', op: pick(x['op'], ['requested', 'not_requested'] as const), fileId: orAny(x['fileId']), ...(within === null ? {} : { days: within }) };
    }
    case 'file_count': return { kind: 'file_count', ...count() };
    case 'form': return { kind: 'form', op: pick(x['op'], ['joined', 'not_joined'] as const), formId: orAny(x['formId']) };
    case 'automation': return { kind: 'automation', op: pick(x['op'], ['started', 'not_started', 'inside', 'finished'] as const), automationId: id(x['automationId']) };
    case 'address': {
      const op = pick(x['op'], ['contains', 'not_contains', 'domain', 'not_domain'] as const);
      const value = as('text').toLowerCase();
      if (op === 'contains' || op === 'not_contains') return { kind: 'address', op, value };
      const domain = value.replace(/^@/, '');
      return DOMAIN.test(domain) ? { kind: 'address', op, value: domain } : bad();
    }
    case 'name': {
      const op = pick(x['op'], [...TEXT_OPS, 'empty', 'not_empty'] as const);
      return op === 'empty' || op === 'not_empty' ? { kind: 'name', op } : { kind: 'name', op, value: as('text') };
    }
    case 'wrote': return { kind: 'wrote', op: pick(x['op'], ['within', 'not_within'] as const), days: days() };
    case 'activity': return { kind: 'activity', op: pick(x['op'], ['silent'] as const), days: days() };
    case 'topic': return { kind: 'topic', op: pick(x['op'], ['chosen', 'not_chosen', 'left_out'] as const), groupId: id(x['groupId']) };
    case 'choice': return { kind: 'choice', op: pick(x['op'], ['paused', 'not_paused', 'general_off', 'general_on'] as const) };
    case 'bounce_count': return { kind: 'bounce_count', ...count() };
    case 'field': {
      const fieldId = id(x['fieldId']);
      const op = pick(x['op'], [...new Set(Object.values(FIELD_OPS).flat())]);
      const on = (value: string | number | string[]): Condition => ({ kind: 'field', op, fieldId, value });
      switch (op) {
        case 'empty': case 'not_empty': return { kind: 'field', op, fieldId };
        case 'is': case 'is_not': case 'contains': case 'not_contains': case 'starts': case 'not_starts': return on(as('text'));
        case 'any_of': case 'none_of': {
          const v = x['value'];
          return Array.isArray(v) && v.length > 0 && v.length <= MAX_IN_LIST ? on([...new Set(v.map((one) => as('text', one)))]) : bad();
        }
        case 'eq': case 'ne': case 'gt': case 'lt': return on(as('number'));
        case 'range': return on(pair('number'));
        case 'on': case 'before': case 'after': return on(as('date'));
        case 'between': return on(pair('date'));
        case 'last_days': case 'next_days': case 'ago': return on(whole(x['value'], 1, MAX_DAYS));
        case 'day_within': return on(whole(x['value'], 1, 366));
        case 'month': return on(whole(x['value'], 1, 12));
        // Kept as MM-DD. Read in a leap year, so that 29 February is a day.
        case 'day_on': return on(typeof x['value'] === 'string' && /^\d{2}-\d{2}$/.test(x['value']) ? as('date', `2000-${x['value']}`).slice(5) : bad());
      }
    }
    // eslint-disable-next-line no-fallthrough
    default: return bad();
  }
}

/** The groups whose MEMBERS a condition reads. A topic is asked of the reader's answers, not of the group. */
export const groupsOf = (c: Condition): string[] => (c.kind === 'group' ? [c.groupId] : c.kind === 'groups' ? c.groupIds : []);

/**
 * The people whose address is in a table, asked ONCE for everybody. Comparing addresses inside a question about one person
 * reads every row of the account, once per person: `citext =` is not leakproof, so under row security it may not lead an
 * index, and inside an "or" the database cannot turn the question round by itself. `GROUP BY` keeps the set as small as the
 * people in it; `roomForSets` (`rules.ts`) gives it the memory to stay a set.
 */
const byAddress = (address: string, from: string, having = ''): string => `s.email IN (SELECT ${address} FROM ${from} GROUP BY ${address}${having && ` HAVING ${having}`})`;
/** Wrote to one of our addresses. Only mail that passed DMARC, since anyone can put a stranger's address in `From:`, and nothing a program sent for them. */
const BY_HAND = `im.dmarc = 'pass' AND NOT im.automated`;
const wroteSql = (when: string): string => `s.id IN (SELECT w.id FROM subscribers w JOIN inbound_messages im ON im.tenant_id = w.tenant_id AND im.from_address = w.email
  WHERE w.tenant_id = $1 AND ${BY_HAND}${when} GROUP BY w.id)`;

/**
 * No sign of life since `cutoff`: they joined before it, and since then asked for no file (whatever came of it) and wrote to
 * none of our addresses. A reply to a broadcast goes to the OWNER's mailbox, which we do not see, and opens are never measured.
 */
const silentSql = (cutoff: string): string => `coalesce(s.activated_at < ${cutoff}, false)
  AND NOT ${byAddress('fr.requester_email', `file_requests fr WHERE fr.tenant_id = $1 AND fr.created_at >= ${cutoff}`)}
  AND NOT ${wroteSql(` AND im.received_at >= ${cutoff}`)}`;

/**
 * The same signs as a table (`who`, `at`): the last one of each address, later than `after`. An automation that starts from
 * "quiet for N days" needs the moment and not only a yes or no. `one` names a subscriber when only they are asked about.
 */
export const lastSignsSql = (after: string, one: string | null = null): string => {
  const only = (address: string): string => (one === null ? '' : ` AND ${address} = (SELECT o.email FROM subscribers o WHERE o.tenant_id = $1 AND o.id = ${one})`);
  return `(SELECT x.who, max(x.at) AS at FROM (
       SELECT fr.requester_email AS who, fr.created_at AS at FROM file_requests fr WHERE fr.tenant_id = $1 AND fr.created_at > ${after}${only('fr.requester_email')}
       UNION ALL SELECT im.from_address, im.received_at FROM inbound_messages im WHERE im.tenant_id = $1 AND ${BY_HAND} AND im.received_at > ${after}${only('im.from_address')}) x GROUP BY x.who)`;
};

/** `p` binds a value and returns its placeholder. The fragment is a complete boolean: the caller puts it in brackets. */
export function conditionSql(c: Condition, at: Date, p: (v: unknown) => string): string {
  const ago = (days: number): string => `$2::timestamptz - make_interval(days => ${p(days)}::int)`;
  const since = (column: string, days: number | null | undefined): string => (days === null || days === undefined ? '' : ` AND ${column} >= ${ago(days)}`);
  const not = (yes: boolean): string => (yes ? 'NOT ' : '');
  /** Counting stops one past the number asked about, so a person with a thousand messages costs no more than one with ten. */
  const times = (x: { op: CountOp; count: number }, from: string): string => {
    const [cmp, stop] = x.op === 'at_least' ? ['>=', x.count] : x.op === 'at_most' ? ['<=', x.count + 1] : ['=', x.count + 1];
    return `(SELECT count(*) FROM (SELECT 1 FROM ${from} LIMIT ${p(stop)}::int) seen) ${cmp} ${p(x.count)}::int`;
  };
  /** The same by address. `one` is what is counted once, where one thing can leave several rows. */
  const timesOf = (x: { op: CountOp; count: number }, address: string, from: string, one = '*'): string => {
    const [none, cmp] = x.op === 'at_least' ? [false, '>='] : x.op === 'at_most' ? [true, '>'] : x.count === 0 ? [true, '>'] : [false, '='];
    return `${not(none)}${byAddress(address, from, `count(${one}) ${cmp} ${p(x.count)}::int`)}`;
  };
  /** `lower` on both sides is the database's own, so the two are folded alike. */
  const text = (value: string, op: TextOp, v: string): string => {
    const t = `lower(${p(v)}::text)`;
    const holds = op === 'is' || op === 'is_not' ? `lower(${value}) = ${t}` : op === 'starts' || op === 'not_starts' ? `starts_with(lower(${value}), ${t})` : `position(${t} in lower(${value})) > 0`;
    return `${not(op.startsWith('not_') || op === 'is_not')}coalesce(${holds}, false)`;
  };
  const answer = (where: string): string => `EXISTS (SELECT 1 FROM (${answerSql('true')}) v WHERE ${where})`;
  const member = (which: string): string => `FROM group_members gm WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = ${which}`;
  switch (c.kind) {
    case 'joined': {
      const day = `(s.activated_at AT TIME ZONE 'Asia/Jerusalem')::date`;
      if ('days' in c) return c.op === 'ago' ? `${day} = ${p(civilDay(at))}::date - ${p(c.days)}::int` : `s.activated_at ${c.op === 'within' ? '>=' : '<'} ${ago(c.days)}`;
      return [c.from === null ? '' : `${day} >= ${p(c.from)}::date`, c.to === null ? '' : `${day} <= ${p(c.to)}::date`].filter(Boolean).join(' AND ');
    }
    case 'group': return `${not(c.op === 'not_in')}EXISTS (SELECT 1 ${member(`${p(c.groupId)}::uuid`)})`;
    case 'groups': return c.op === 'all'
      ? c.groupIds.map((g) => `EXISTS (SELECT 1 ${member(`${p(g)}::uuid`)})`).join(' AND ')
      : `${not(c.op === 'none')}EXISTS (SELECT 1 ${member(`ANY(${p(c.groupIds)}::uuid[])`)})`;
    case 'broadcast': return `${not(c.op === 'not_received')}EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id AND br.broadcast_id = ${p(c.broadcastId)}::uuid AND br.status IN ${HANDED_OVER_SQL})`;
    case 'mailed': return c.op === 'within' ? `coalesce(s.last_sent_at >= ${ago(c.days)}, false)` : `coalesce(s.last_sent_at < ${ago(c.days)}, true)`;
    case 'mail_count': return times(c, `broadcast_recipients br WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id AND br.status IN ${HANDED_OVER_SQL}${since('br.sent_at', c.days)}`);
    case 'source': {
      if (c.value === 'inbound_email' || c.value === 'web_form' || c.value === 'import') return `s.source ${c.op === 'is' ? '=' : '<>'} ${p(c.value)}::subscriber_source`;
      const way = c.value === 'api' ? 'ib.via_api' : `NOT ib.via_api AND ib.source ${c.value === 'hand' ? '=' : '<>'} 'manual_one'`;
      return `${not(c.op === 'is_not')}EXISTS (SELECT 1 FROM import_batches ib WHERE ib.tenant_id = s.tenant_id AND ib.id = s.import_batch_id AND ${way})`;
    }
    case 'import': return `${not(c.op === 'not_from')}coalesce(s.import_batch_id = ${p(c.batchId)}::uuid, false)`;
    case 'file': return `${not(c.op === 'not_requested')}${byAddress('fr.requester_email', `file_requests fr WHERE fr.tenant_id = $1 AND fr.state = 'granted'${c.fileId === null ? '' : ` AND fr.file_id = ${p(c.fileId)}::uuid`}${since('fr.resolved_at', c.days)}`)}`;
    case 'file_count': return timesOf(c, 'fr.requester_email', `file_requests fr WHERE fr.tenant_id = $1 AND fr.state = 'granted'${since('fr.resolved_at', c.days)}`);
    case 'form': return `${not(c.op === 'not_joined')}EXISTS (SELECT 1 FROM signup_form_submissions fs WHERE fs.tenant_id = s.tenant_id AND fs.subscriber_id = s.id AND fs.state = 'confirmed'${c.formId === null ? '' : ` AND fs.form_id = ${p(c.formId)}::uuid`})`;
    case 'automation': return `${not(c.op === 'not_started')}EXISTS (SELECT 1 FROM automation_runs ar WHERE ar.tenant_id = s.tenant_id AND ar.subscriber_id = s.id AND ar.automation_id = ${p(c.automationId)}::uuid${c.op === 'inside' ? ` AND ar.status = 'active'` : c.op === 'finished' ? ` AND ar.status = 'finished'` : ''})`;
    case 'address': return c.op === 'contains' || c.op === 'not_contains' ? text('s.email::text', c.op, c.value)
      : `${not(c.op === 'not_domain')}(right(lower(s.email::text), ${p(c.value.length + 1)}::int) IN ('@' || ${p(c.value)}::text, '.' || ${p(c.value)}::text))`;
    case 'name': return c.op === 'empty' ? `coalesce(s.display_name, '') = ''` : c.op === 'not_empty' ? `coalesce(s.display_name, '') <> ''` : text('s.display_name', c.op, c.value!);
    // The mail that confirmed them is how they joined, not something they wrote to us afterwards.
    case 'wrote': return `${not(c.op === 'not_within')}${wroteSql(` AND im.received_at > w.activated_at${since('im.received_at', c.days)}`)}`;
    case 'activity': return silentSql(ago(c.days));
    case 'topic': {
      const g = `${p(c.groupId)}::uuid`;
      return c.op === 'left_out' ? answer(`${g} = ANY(v.offered) AND NOT ${g} = ANY(v.picked)`) : `${not(c.op === 'not_chosen')}${answer(`${g} = ANY(v.picked)`)}`;
    }
    case 'choice': return c.op === 'paused' || c.op === 'not_paused' ? `${not(c.op === 'not_paused')}${pausedSql('$2::timestamptz')}` : `${not(c.op === 'general_on')}${answer('NOT v.general')}`;
    case 'bounce_count': return timesOf(c, 'de.email', `delivery_events de WHERE de.tenant_id = $1 AND de.event_type = 'soft_bounce'${since('de.occurred_at', c.days)}`, 'DISTINCT coalesce(de.broadcast_recipient_id, de.id)');
    case 'field': {
      const v = c.value;
      const has = (test: string): string => `EXISTS (SELECT 1 FROM subscriber_field_values v WHERE v.tenant_id = s.tenant_id AND v.subscriber_id = s.id AND v.field_id = ${p(c.fieldId)}::uuid${test && ` AND ${test}`})`;
      const today = (): string => `${p(civilDay(at))}::date`;
      const monthDay = `(extract(month FROM v.value_date) * 100 + extract(day FROM v.value_date))::int`;
      switch (c.op) {
        case 'not_empty': return has('');
        case 'empty': return `NOT ${has('')}`;
        case 'is': case 'contains': case 'starts': return has(text('v.value_text', c.op, String(v)));
        case 'is_not': return `NOT ${has(text('v.value_text', 'is', String(v)))}`;
        case 'not_contains': return `NOT ${has(text('v.value_text', 'contains', String(v)))}`;
        case 'not_starts': return `NOT ${has(text('v.value_text', 'starts', String(v)))}`;
        case 'any_of': case 'none_of': return `${not(c.op === 'none_of')}${has(`lower(v.value_text) IN (SELECT lower(x) FROM unnest(${p(v)}::text[]) x)`)}`;
        case 'eq': return has(`v.value_num = ${p(v)}::numeric`);
        case 'ne': return `NOT ${has(`v.value_num = ${p(v)}::numeric`)}`;
        case 'gt': return has(`v.value_num > ${p(v)}::numeric`);
        case 'lt': return has(`v.value_num < ${p(v)}::numeric`);
        case 'range': { const [a, b] = v as string[]; return has(`v.value_num BETWEEN ${p(a)}::numeric AND ${p(b)}::numeric`); }
        case 'on': return has(`v.value_date = ${p(v)}::date`);
        case 'before': return has(`v.value_date < ${p(v)}::date`);
        case 'after': return has(`v.value_date > ${p(v)}::date`);
        case 'between': { const [a, b] = v as string[]; return has(`v.value_date BETWEEN ${p(a)}::date AND ${p(b)}::date`); }
        case 'last_days': { const t = today(); return has(`v.value_date <= ${t} AND v.value_date > ${t} - ${p(v)}::int`); }
        case 'next_days': { const t = today(); return has(`v.value_date >= ${t} AND v.value_date < ${t} + ${p(v)}::int`); }
        case 'ago': return has(`v.value_date = ${today()} - ${p(v)}::int`);
        case 'month': return has(`extract(month FROM v.value_date) = ${p(v)}::int`);
        case 'day_on': return has(`${monthDay} = ${p(Number(String(v).replace('-', '')))}::int`);
        case 'day_within': return has(`${monthDay} = ANY(${p(dayMonthsFrom(at, Number(v)))}::int[])`);
      }
    }
  }
}

/** Who changes the answer while the person themselves, and the owner, do nothing: `in` = it can turn into a yes, `out` = into a no. */
export type Moves = { in: boolean; out: boolean };
const still: Moves = { in: false, out: false };
const counted = (c: { op: CountOp; days: number | null }, ours: boolean): Moves => {
  // More of them come by themselves only when it is we who send; fewer, when the days they are counted in go by.
  const more = ours, fewer = c.days !== null;
  return c.op === 'at_least' ? { in: more, out: fewer } : c.op === 'at_most' ? { in: fewer, out: more } : { in: more || fewer, out: more || fewer };
};
/**
 * What our own sending, or the calendar alone, does to a condition. An automation that starts from a group with such a rule moves
 * its own people out by writing to them, so that is not a reason to stop (`applyExits`). `ofGroup` answers for a group the
 * condition reads. Every kind is here by name: a new one does not compile until this is decided for it.
 */
export function movesByItself(c: Condition, ofGroup: (groupId: string) => Moves): Moves {
  const turned = (no: boolean, m: Moves): Moves => (no ? { in: m.out, out: m.in } : m);
  switch (c.kind) {
    case 'joined': return { in: c.op === 'before' || c.op === 'ago', out: c.op === 'within' || c.op === 'ago' };
    case 'group': return turned(c.op === 'not_in', ofGroup(c.groupId));
    case 'groups': { const all = c.groupIds.map(ofGroup); return turned(c.op === 'none', { in: all.some((m) => m.in), out: all.some((m) => m.out) }); }
    case 'broadcast': return turned(c.op === 'not_received', { in: true, out: false });
    case 'mailed': return { in: true, out: true };
    case 'mail_count': return counted(c, true);
    case 'bounce_count': return counted(c, true);
    case 'file': return turned(c.op === 'not_requested', { in: false, out: c.days !== undefined });
    case 'file_count': return counted(c, false);
    case 'automation': return c.op === 'inside' ? { in: true, out: true } : turned(c.op === 'not_started', { in: true, out: false });
    case 'wrote': return turned(c.op === 'not_within', { in: false, out: true });
    // Time makes them silent. Only they themselves break it, and that is exactly when a series to the silent should stop.
    case 'activity': return { in: true, out: false };
    // A break ends by itself on its date.
    case 'choice': return c.op === 'paused' || c.op === 'not_paused' ? turned(c.op === 'not_paused', { in: false, out: true }) : still;
    case 'field': switch (c.op) {
      case 'last_days': case 'next_days': case 'ago': case 'day_within': case 'day_on': case 'month': return { in: true, out: true };
      default: return still;
    }
    case 'source': case 'import': case 'form': case 'address': case 'name': case 'topic': return still;
    // Written by a later release: what it means is not known here, and leaving goes on ending a series.
    default: { const unknown: never = c; void unknown; return still; }
  }
}
