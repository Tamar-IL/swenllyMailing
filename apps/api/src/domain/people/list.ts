/**
 * apps/api/src/domain/people/list.ts — the subscribers list: filter, count, sort, page, and "everyone who matches".
 *
 * ONE FILTER, THREE READERS. The page, the numbers on the tabs, and a bulk action on "all that match" all go through
 * `filterSql`, so a bulk action can never reach a person the owner's filter did not show. Conditions are the smart-group
 * ones, from the same compiler: a filter that looks useful can become a group and mean the same people.
 *
 * PAGING. An import gives thousands of rows one `created_at`, so a page ends at (sort key, id) and the key travels as text
 * with its microseconds. A timestamp cut to milliseconds, or used alone, skips people.
 */
import type { Tx } from '../../db/pool.ts';
import { groupsOf, parseCondition, type Condition } from '../groups/conditions.ts';
import { MAX_CONDITIONS, checkRuleRefs, compileRule, roomForSets } from '../groups/rules.ts';
import { GroupError } from '../groups/service.ts';
import { SUBSCRIBER_STATUSES, type SubscriberRow, type SubscriberStatus } from '../dashboard/subscribers.ts';
import { valuesOf } from './fields.ts';

export type PeopleFilter = { status: SubscriberStatus | null; q: string; conditions: Condition[] };
export const SORTS = ['newest', 'oldest', 'name', 'email', 'last_sent'] as const;
export type Sort = (typeof SORTS)[number];
export const MAX_IDS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Refs are checked too: a filter on a deleted group must say so, not quietly show nobody. */
export async function readFilter(tx: Tx, tenantId: string, raw: unknown): Promise<PeopleFilter> {
  const o = (raw ?? {}) as Record<string, unknown>;
  const status = o['status'] ?? null;
  if (status !== null && !SUBSCRIBER_STATUSES.includes(status as SubscriberStatus)) throw new GroupError(400, 'filter_invalid', { field: 'status' });
  const q = typeof o['q'] === 'string' ? o['q'].normalize('NFC').replace(/\p{Cf}/gu, '').trim().slice(0, 200) : '';
  const list = o['conditions'];
  if (list !== undefined && list !== null && !Array.isArray(list)) throw new GroupError(400, 'filter_invalid', { field: 'conditions' });
  if (Array.isArray(list) && list.length > MAX_CONDITIONS) throw new GroupError(400, 'rule_too_long', { max: MAX_CONDITIONS });
  // One flat list, all of which hold. A set of conditions is a smart group's.
  const conditions = ((list ?? []) as unknown[]).map((c, i) => parseCondition(c, `conditions.${i}`));
  if (conditions.length > 0) {
    // Unlike a rule, a filter may name a smart group: it is read once and nothing depends on it.
    const smartOk = new Set(conditions.flatMap(groupsOf));
    await checkRuleRefs(tx, tenantId, { match: 'all', conditions }, smartOk);
  }
  return { status: status as SubscriberStatus | null, q, conditions };
}

type Sql = { where: string; params: unknown[] };
/** `$1` tenant, `$2` clock; the filter's own parameters follow. `s` is the subscriber. */
function filterSql(tenantId: string, f: PeopleFilter, at: Date, withStatus = true): Sql {
  const c = f.conditions.length > 0 ? compileRule({ match: 'all', conditions: f.conditions }, at) : { where: '', params: [] };
  const params: unknown[] = [tenantId, at, ...c.params];
  const parts = ['s.tenant_id = $1', '$2::timestamptz IS NOT NULL', 'NOT s.is_test'];
  if (c.where) parts.push(`(${c.where})`);
  if (f.q !== '') {
    params.push(`%${f.q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`);
    parts.push(`(s.email::text ILIKE $${params.length} ESCAPE '\\' OR s.display_name ILIKE $${params.length} ESCAPE '\\')`);
  }
  if (withStatus && f.status) { params.push(f.status); parts.push(`s.status = $${params.length}::subscriber_status`); }
  return { where: parts.join(' AND '), params };
}

/** Each key is ordered with the id behind it, and compared as the type it has. */
const KEYS: Record<Sort, { key: string; type: string; dir: 'ASC' | 'DESC' }> = {
  newest: { key: 's.created_at', type: 'timestamptz', dir: 'DESC' },
  oldest: { key: 's.created_at', type: 'timestamptz', dir: 'ASC' },
  email: { key: 's.email', type: 'citext', dir: 'ASC' },
  // People with no name, and people never written to, come last.
  name: { key: `coalesce(s.display_name, U&'\\FFFF')`, type: 'text', dir: 'ASC' },
  last_sent: { key: `coalesce(s.last_sent_at, '-infinity'::timestamptz)`, type: 'timestamptz', dir: 'DESC' },
};
const encode = (key: string, id: string): string => Buffer.from(JSON.stringify([key, id]), 'utf8').toString('base64url');
function decode(raw: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' && UUID.test(v[1]) && v[0].length <= 300) return v as [string, string];
  } catch { /* below */ }
  throw new GroupError(400, 'filter_invalid', { field: 'cursor' });
}

export type PeopleRow = SubscriberRow & { groups: { id: string; name: string }[]; fields: Record<string, string>; lastSentAt: string | null };
export type StatusCounts = Record<SubscriberStatus, number>;
export type PeoplePage = {
  rows: PeopleRow[]; nextCursor: string | null; total: number;
  /** Under this filter, for every tab. `null` on a later page: the first one has said it. */
  counts: StatusCounts | null;
};

export async function countByStatus(tx: Tx, tenantId: string, f: PeopleFilter, at: Date): Promise<StatusCounts> {
  const w = filterSql(tenantId, f, at, false);
  await roomForSets(tx);
  const r = await tx.query<{ status: SubscriberStatus; n: string }>(`SELECT s.status::text AS status, count(*)::text AS n FROM subscribers s WHERE ${w.where} GROUP BY s.status`, w.params);
  const out: StatusCounts = { ACTIVE: 0, PENDING: 0, UNSUBSCRIBED: 0, BOUNCED: 0 };
  for (const x of r.rows) out[x.status] = Number(x.n);
  return out;
}
export const totalOf = (c: StatusCounts, status: SubscriberStatus | null): number =>
  (status ? c[status] : c.ACTIVE + c.PENDING + c.UNSUBSCRIBED + c.BOUNCED);

export async function listPeople(
  tx: Tx, tenantId: string, f: PeopleFilter, opts: { sort: Sort; cursor: string | null; limit: number; at: Date },
): Promise<PeoplePage> {
  const limit = Math.min(Math.max(opts.limit, 1), 200);
  const w = filterSql(tenantId, f, opts.at);
  await roomForSets(tx);
  const { key, type, dir } = KEYS[opts.sort];
  const params = [...w.params];
  let after = '';
  if (opts.cursor !== null) {
    const [k, id] = decode(opts.cursor);
    params.push(k, id);
    after = ` AND (${key}, s.id) ${dir === 'ASC' ? '>' : '<'} ($${params.length - 1}::${type}, $${params.length}::uuid)`;
  }
  params.push(limit + 1);
  let page;
  try {
    // The page is chosen first and widened after: the last-message lookup runs 50 times, not once per subscriber.
    page = await tx.query<{
      id: string; email: string; name: string | null; status: SubscriberStatus; source: string; is_test: boolean; key: string;
      activated_at: Date | null; unsubscribed_at: Date | null; pending_expires_at: Date | null; invite_due_at: Date | null; created_at: Date; last_sent_at: Date | null;
      last_status: string | null; last_at: Date | null; groups: { id: string; name: string }[];
    }>(
      `WITH page AS MATERIALIZED (
         SELECT s.*, (${key})::text AS sort_key, row_number() OVER (ORDER BY ${key} ${dir}, s.id ${dir}) AS n
           FROM subscribers s WHERE ${w.where}${after} ORDER BY ${key} ${dir}, s.id ${dir} LIMIT $${params.length})
       SELECT s.id, s.email::text AS email, s.display_name AS name, s.status::text AS status, s.source::text AS source, s.is_test, s.sort_key AS key,
              s.activated_at, s.unsubscribed_at, s.pending_expires_at, s.invite_due_at, s.created_at, s.last_sent_at, last.status::text AS last_status, last.at AS last_at,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name) FROM group_members m JOIN groups g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                 WHERE m.tenant_id = s.tenant_id AND m.subscriber_id = s.id AND g.archived_at IS NULL AND g.owner_saved_at IS NOT NULL), '[]'::jsonb) AS groups
         FROM page s
         LEFT JOIN LATERAL (
           SELECT br.status, coalesce(br.delivered_at, br.failed_at, br.sent_at, br.queued_at) AS at FROM broadcast_recipients br
            WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id ORDER BY br.queued_at DESC LIMIT 1) last ON true
        ORDER BY s.n`, params);
  } catch (err) {
    // A cursor whose key does not read as its type is a damaged link, not a server fault.
    if (opts.cursor !== null && /^22/.test((err as { code?: string }).code ?? '')) throw new GroupError(400, 'filter_invalid', { field: 'cursor' });
    throw err;
  }
  const rows = page.rows.slice(0, limit);
  const values = await valuesOf(tx, tenantId, rows.map((r) => r.id));
  const counts = opts.cursor === null ? await countByStatus(tx, tenantId, f, opts.at) : null;
  const last = rows[rows.length - 1];
  return {
    rows: rows.map((r) => ({
      id: r.id, email: r.email, name: r.name, status: r.status, source: r.source, isTest: r.is_test,
      activatedAt: r.activated_at?.toISOString() ?? null, unsubscribedAt: r.unsubscribed_at?.toISOString() ?? null,
      pendingExpiresAt: r.pending_expires_at?.toISOString() ?? null, inviteDueAt: r.invite_due_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(),
      lastMessage: r.last_status && r.last_at ? { status: r.last_status, at: r.last_at.toISOString() } : null,
      groups: r.groups, fields: values.get(r.id) ?? {}, lastSentAt: r.last_sent_at?.toISOString() ?? null,
    })),
    nextCursor: page.rows.length > limit && last ? encode(last.key, last.id) : null,
    total: counts ? totalOf(counts, f.status) : 0, counts,
  };
}

// ---- a selection: these people, or everyone the filter shows ------------------------------------------

/** `except`: people the owner unticked after choosing everyone. They are left out wherever the selection is read. */
export type Selection = { ids: string[] } | { filter: PeopleFilter; except: string[] };
const uuids = (list: unknown[]): string[] => {
  if (!list.every((x): x is string => typeof x === 'string' && UUID.test(x))) throw new GroupError(400, 'invalid_ids');
  return [...new Set(list.map((x) => x.toLowerCase()))];
};
export async function readSelection(tx: Tx, tenantId: string, raw: unknown): Promise<Selection> {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (Array.isArray(o['ids'])) {
    const ids = o['ids'] as unknown[];
    if (ids.length === 0) throw new GroupError(400, 'nothing_selected');
    if (ids.length > MAX_IDS) throw new GroupError(400, 'too_many_ids', { max: MAX_IDS });
    return { ids: uuids(ids) };
  }
  if (o['filter'] === null || typeof o['filter'] !== 'object') throw new GroupError(400, 'nothing_selected');
  const except = o['except'] ?? [];
  // Anything unreadable here is refused: guessing would put back someone the owner took out.
  if (!Array.isArray(except)) throw new GroupError(400, 'invalid_ids');
  if (except.length > MAX_IDS) throw new GroupError(400, 'too_many_exceptions', { max: MAX_IDS });
  return { filter: await readFilter(tx, tenantId, o['filter']), except: uuids(except) };
}

/** The people a selection means at this moment, in a stable order. A named id that is not this tenant's is refused, not skipped. */
export async function resolveSelection(tx: Tx, tenantId: string, sel: Selection, at: Date): Promise<{ id: string; status: SubscriberStatus }[]> {
  const w: Sql = 'ids' in sel
    ? { where: 's.tenant_id = $1 AND NOT s.is_test AND s.id = ANY($2::uuid[])', params: [tenantId, sel.ids] }
    : filterSql(tenantId, sel.filter, at);
  if ('except' in sel && sel.except.length > 0) { w.params.push(sel.except); w.where += ` AND NOT s.id = ANY($${w.params.length}::uuid[])`; }
  const r = await tx.query<{ id: string; status: SubscriberStatus }>(`SELECT s.id, s.status::text AS status FROM subscribers s WHERE ${w.where} ORDER BY s.id`, w.params);
  if ('ids' in sel && r.rows.length !== sel.ids.length) throw new GroupError(400, 'unknown_subscribers');
  if (r.rows.length === 0) throw new GroupError(400, 'nothing_selected');
  return r.rows;
}
