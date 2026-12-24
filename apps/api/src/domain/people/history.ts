/**
 * apps/api/src/domain/people/history.ts — what happened to the list as a whole: imports, exports, bulk actions, fields.
 *
 * Typed facts, no sentences: the client words them. The three reasons "we will not invite this address" stay one number,
 * as everywhere else (R1): naming them would tell the owner who has unsubscribed from somebody else.
 */
import type { Tx } from '../../db/pool.ts';
import { ownerCounts } from '../import/classify.ts';
import { GroupError } from '../groups/service.ts';

export const HISTORY_KINDS = ['imports', 'exports', 'bulk', 'fields'] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];
const ACTIONS: Record<Exclude<HistoryKind, 'imports'>, readonly string[]> = {
  exports: ['subscribers.exported'], bulk: ['subscribers.bulk_action'],
  fields: ['subscriber_field.created', 'subscriber_field.renamed', 'subscriber_field.deleted', 'import.fields_updated'],
};

export type HistoryItem = {
  id: string; at: string; who: string | null;
} & (
  | { type: 'import'; batchId: string; source: string; status: string; filename: string | null; errorCode: string | null; rows: number; counts: Record<string, number>;
      invited: number; confirmed: number; bounced: number; declined: number; openable: boolean }
  | { type: string; detail: Record<string, unknown>; groupId: string | null; groupName: string | null });

const PAGE = 30;
/** The partial index `audit_log_people_history` is written for exactly this list. */
const LOGGED = `a.action IN ('subscribers.exported', 'subscribers.bulk_action', 'subscriber_field.created', 'subscriber_field.renamed', 'subscriber_field.deleted', 'import.fields_updated')`;

export async function listHistory(tx: Tx, tenantId: string, opts: { kind: HistoryKind | null; before: string | null }): Promise<{ items: HistoryItem[]; nextCursor: string | null }> {
  // Two sources, one order: (instant, id), both as text the client hands back untouched.
  let at: string | null = null, id = '';
  if (opts.before !== null) {
    const m = /^(\d{4}-\d{2}-\d{2} [\d:.]+[+-][\d:]+)_([a-z]:[0-9a-f-]{1,40})$/.exec(opts.before);
    if (!m) throw new GroupError(400, 'filter_invalid', { field: 'cursor' });
    at = m[1]!; id = m[2]!;
  }
  const actions = opts.kind === null ? null : opts.kind === 'imports' ? [] : ACTIONS[opts.kind];
  type Row = { key: string; at_text: string; at: Date; who: string | null; action: string; detail: Record<string, unknown>; group_id: string | null; group_name: string | null };
  const log = actions !== null && actions.length === 0 ? [] : (await tx.query<Row>(
    `SELECT 'a:' || a.id AS key, a.occurred_at::text AS at_text, a.occurred_at AS at, u.display_name AS who, a.action, a.detail,
            g.id AS group_id, g.name::text AS group_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
       LEFT JOIN groups g ON g.tenant_id = a.tenant_id AND g.id = a.subject_id AND a.subject_type = 'group'
      WHERE a.tenant_id = $1 AND ${LOGGED} AND a.decision = 'accepted' AND ($2::text[] IS NULL OR a.action = ANY($2::text[]))
        AND ($3::timestamptz IS NULL OR (a.occurred_at, 'a:' || a.id) < ($3::timestamptz, $4::text))
      ORDER BY a.occurred_at DESC, 'a:' || a.id DESC LIMIT ${PAGE + 1}`, [tenantId, actions, at, id])).rows;
  type Batch = { key: string; at_text: string; at: Date; who: string | null; id: string; source: string; status: string; filename: string | null; error_code: string | null; row_count: number;
    counts: Record<string, number>; invites_scheduled: number; confirmed: number; bounces: number; objections: number; purged: boolean };
  const batches = opts.kind !== null && opts.kind !== 'imports' ? [] : (await tx.query<Batch>(
    `SELECT * FROM (
       SELECT 'i:' || b.id AS key, coalesce(b.committed_at, b.owner_ready_at, b.created_at)::text AS at_text, coalesce(b.committed_at, b.owner_ready_at, b.created_at) AS at,
              u.display_name AS who, b.id, b.source::text AS source, b.status::text AS status, b.original_filename AS filename, b.error_code::text AS error_code, b.row_count, b.counts,
              b.invites_scheduled, b.confirmed, b.bounces, b.not_requested + b.declined + b.complaints AS objections, b.rows_purged_at IS NOT NULL AS purged
         FROM import_batches b LEFT JOIN users u ON u.id = coalesce(b.committed_by_user_id, b.created_by_user_id) WHERE b.tenant_id = $1) x
      WHERE ($2::timestamptz IS NULL OR (x.at, x.key) < ($2::timestamptz, $3::text)) ORDER BY x.at DESC, x.key DESC LIMIT ${PAGE + 1}`, [tenantId, at, id])).rows;

  const all = [
    ...log.map((r) => ({ key: r.key, atText: r.at_text, item: { id: r.key, at: r.at.toISOString(), who: r.who, type: r.action, detail: r.detail, groupId: r.group_id, groupName: r.group_name } as HistoryItem })),
    ...batches.map((b) => ({ key: b.key, atText: b.at_text, item: { id: b.key, at: b.at.toISOString(), who: b.who, type: 'import', batchId: b.id, source: b.source, status: b.status,
      filename: b.filename, errorCode: b.error_code, rows: b.row_count, counts: ownerCounts(b.counts), invited: b.invites_scheduled, confirmed: b.confirmed, bounced: b.bounces, declined: b.objections,
      openable: !b.purged && b.source !== 'manual_one' && b.status !== 'expired' && b.status !== 'cancelled' } as HistoryItem })),
  // Text order is instant order here: one session time zone, one width, no trimmed fraction differences that matter below a second.
  ].sort((x, y) => Date.parse(y.item.at) - Date.parse(x.item.at) || (y.atText < x.atText ? -1 : y.atText > x.atText ? 1 : 0) || (y.key < x.key ? -1 : 1));
  const page = all.slice(0, PAGE);
  const last = page[page.length - 1];
  return { items: page.map((x) => x.item), nextCursor: all.length > PAGE && last ? `${last.atText}_${last.key}` : null };
}
