/**
 * apps/api/src/domain/dashboard/reports.ts — what came of some mailings, by id. The reports of a period are in domain/reports/.
 *
 * Facts we have, not estimates: joined, left, handed over, bounced, complained, and file requests. There is no open
 * or click rate, because filtered mail blocks the pixel and any number would be false. `fileRequests` is the honest
 * signal of interest this audience does give: people who asked for a file within a week of getting the message.
 */
import type { Tx } from '../../db/pool.ts';
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import { numbersOf } from '../reports/service.ts';

const WEEK = `interval '7 days'`;
/** Per recipient set, one row: shared by the comparison and the two halves of an A/B test. */
const RESULT = `
  count(*) FILTER (WHERE br.status IN ${HANDED_OVER_SQL})::text AS sent,
  count(*) FILTER (WHERE br.status = 'bounced')::text AS bounced,
  count(*) FILTER (WHERE br.status = 'complained')::text AS complained,
  count(*) FILTER (WHERE s.status = 'UNSUBSCRIBED' AND s.unsubscribed_at >= br.sent_at AND s.unsubscribed_at < br.sent_at + ${WEEK})::text AS unsubscribed,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM file_requests fr WHERE fr.tenant_id = br.tenant_id AND fr.requester_email = br.email
                      AND fr.state = 'granted' AND fr.created_at >= br.sent_at AND fr.created_at < br.sent_at + ${WEEK}))::text AS file_requests`;
type Row = { id: string; subject: string; at: Date | null; sent: string; bounced: string; complained: string; unsubscribed: string; file_requests: string };
const numbers = (r: Row) => ({ sent: Number(r.sent), bounced: Number(r.bounced), complained: Number(r.complained), unsubscribed: Number(r.unsubscribed), fileRequests: Number(r.file_requests) });

export type ResultNumbers = ReturnType<typeof numbers>;
/** The numbers of some mailings, by id, as the reports count them. One with no recipients yet is absent. */
export async function resultsOf(tx: Tx, tenantId: string, ids: readonly string[]): Promise<Map<string, ResultNumbers>> {
  const all = await numbersOf(tx, tenantId, ids);
  return new Map([...all].filter(([, n]) => n.recipients > 0).map(([id, { delivered: _d, recipients: _r, ...n }]) => [id, n]));
}

export type VariantResult = { variant: 'a' | 'b'; subject: string } & ReturnType<typeof numbers>;
/** The two subjects side by side. Empty unless the broadcast had a second subject and was materialised. */
export async function readVariants(tx: Tx, broadcastId: string): Promise<VariantResult[]> {
  const r = await tx.query<Row & { variant: 'a' | 'b' }>(
    `SELECT b.id, NULL::timestamptz AS at, br.subject_variant::text AS variant, CASE WHEN br.subject_variant = 'b' THEN b.subject_b ELSE b.subject END AS subject, ${RESULT}
       FROM broadcasts b JOIN broadcast_recipients br ON br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
       JOIN subscribers s ON s.tenant_id = br.tenant_id AND s.id = br.subscriber_id
      WHERE b.id = $1 AND b.subject_b IS NOT NULL GROUP BY b.id, br.subject_variant, b.subject, b.subject_b ORDER BY 3`, [broadcastId]);
  return r.rows.map((x) => ({ variant: x.variant, subject: x.subject, ...numbers(x) }));
}
