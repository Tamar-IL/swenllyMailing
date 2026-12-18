/**
 * apps/api/src/domain/broadcast/received.ts — ONE definition of "already received" (QA 76 / critic 77 P2-m4).
 *
 * A recipient has "received" a broadcast once the message LEFT US: the provider accepted it, whatever happened
 * afterwards (delivered, bounced, complained). A complained recipient did get the mail, and a half-sent broadcast
 * whose first recipients bounced must not read "nothing was sent". Three surfaces ask this question, and they all
 * read it here so they cannot disagree: the screen's "{n} people already received it" (`paced.sent`), the pause
 * notice email's `sentCount`, and the cancel result's `alreadySent` (and the completion audit and billing, which
 * count the same rows).
 *
 * `v_broadcast_stats.sent` counts only `sent` + `delivered` (it predates this), so the screen derives the number
 * from the outcome counts with `handedOverCount`, and every SQL that counts rows uses `HANDED_OVER_SQL`.
 */
import type { Tx } from '../../db/pool.ts';

export const HANDED_OVER_STATUSES = ['sent', 'delivered', 'bounced', 'complained'] as const;

/** The same list as a SQL `IN` operand. Built from the constant, never typed again elsewhere. */
export const HANDED_OVER_SQL = `(${HANDED_OVER_STATUSES.map((s) => `'${s}'`).join(',')})`;

/** How many recipients of one broadcast have received it, by the one definition. Used by the pause email and by cancel. */
export async function countHandedOver(tx: Tx, tenantId: string, broadcastId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2 AND status IN ${HANDED_OVER_SQL}`,
    [tenantId, broadcastId]);
  return Number(r.rows[0]!.n);
}

/** Recipients still to be mailed: materialised and `queued`. */
export async function countQueued(tx: Tx, tenantId: string, broadcastId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2 AND status = 'queued'`, [tenantId, broadcastId]);
  return Number(r.rows[0]!.n);
}

/** From the view's outcome counts (`sent` already includes `delivered`). */
export const handedOverCount = (o: { sent: number; bounced: number; complained: number }): number => o.sent + o.bounced + o.complained;
