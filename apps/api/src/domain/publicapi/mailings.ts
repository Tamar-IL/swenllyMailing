/** apps/api/src/domain/publicapi/mailings.ts — one mailing and its numbers, as the campaigns list and the report count them. */
import type { Tx } from '../../db/pool.ts';
import { STATS_OF_B, SUMMARY_COLUMNS, toSummary, type BroadcastSummary, type StatsRow } from '../dashboard/broadcasts.ts';
import { resultsOf, type ResultNumbers } from '../dashboard/reports.ts';

export type MailingFacts = BroadcastSummary & {
  internalName: string | null; audience: { kind: 'all' | 'group' | null; groupId: string | null }; results: ResultNumbers | null;
};

/** `null` for another account's id, and for the messages of an automation, which are not mailings. */
export async function readMailing(tx: Tx, tenantId: string, id: string): Promise<MailingFacts | null> {
  const r = await tx.query<StatsRow & { internal_name: string | null; audience_kind: 'all' | 'group' | null; audience_group_id: string | null }>(
    `SELECT ${SUMMARY_COLUMNS}, b.internal_name, b.audience_kind::text AS audience_kind, b.audience_group_id FROM broadcasts b ${STATS_OF_B}
      WHERE b.tenant_id = $1 AND b.id = $2 AND b.automation_id IS NULL AND NOT b.is_self_test`, [tenantId, id]);
  const row = r.rows[0];
  if (!row) return null;
  const results = row.started_at === null ? null : (await resultsOf(tx, tenantId, [id])).get(id) ?? null;
  return { ...toSummary(row), internalName: row.internal_name, audience: { kind: row.audience_kind, groupId: row.audience_group_id }, results };
}
