/**
 * The safety net. A mailing that says "sending" (or an automation message with people waiting) and has no queued or
 * running job would stay so for ever, while the screen promises the next batch. Found here, restarted, audited, alerted.
 *
 * Safe with several workers: one at a time per tenant (advisory lock), and the send job claims each person with a row
 * lock, so even two jobs never mail anyone twice. A mailing that keeps losing its job is restarted less and less often.
 */
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';

export async function rescueStalled(
  db: Db, queue: Queue, at: Date, opts: { alertWindowSeconds: number; onError: (tenantId: string, err: unknown) => void },
): Promise<number> {
  // The meter only needs the current window.
  await db.withSystem((tx) => tx.query(`DELETE FROM outbound_handoffs WHERE at < $1`, [new Date(at.getTime() - 3 * 86_400_000)]));
  const tenants = await db.withSystem((tx) => tx.query<{ id: string }>(`SELECT id FROM tenants WHERE status = 'active' ORDER BY id`));
  let restarted = 0;
  for (const { id: tenantId } of tenants.rows) {
    try {
      restarted += await db.withTenant(tenantId, async (tx) => {
        const lock = await tx.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext('rescue:' || $1)) AS ok`, [tenantId]);
        if (!lock.rows[0]!.ok) return 0;
        // Restarts wait 5, 10, 20 ... minutes apart, at most 6 hours.
        const stalled = await tx.query<{ id: string; rescues: number }>(
          `SELECT b.id, b.rescues FROM broadcasts b
            WHERE b.tenant_id = $1
              AND (b.status = 'sending' OR (b.status = 'scheduled' AND b.scheduled_at <= $2))
              AND (b.automation_id IS NULL OR (
                    EXISTS (SELECT 1 FROM automations a WHERE a.tenant_id = b.tenant_id AND a.id = b.automation_id AND a.status = 'active')
                AND EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
                             AND br.status IN ('queued', 'sending') AND br.subscriber_is_active)))
              AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id = b.tenant_id AND j.kind = 'send_broadcast'
                               AND j.state IN ('queued', 'running') AND j.payload ->> 'broadcastId' = b.id::text)
              AND (b.rescued_at IS NULL OR b.rescued_at <= $2::timestamptz - make_interval(mins => least(5 * 2 ^ least(b.rescues - 1, 10), 360)::int))
            ORDER BY b.id`, [tenantId, at]);
        let n = 0;
        for (const b of stalled.rows) {
          const jobId = await queue.enqueue(tx, {
            kind: 'send_broadcast', tenantId, payload: { broadcastId: b.id }, maxAttempts: 5,
            idempotencyKey: `send_broadcast:${b.id}:rescue`,
          });
          if (jobId === null) continue;
          n += 1;
          await tx.query(`UPDATE broadcasts SET rescues = rescues + 1, rescued_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, b.id, at]);
          await audit(tx, { tenantId, action: 'broadcast.rescued', decision: 'accepted', actorType: 'system', broadcastId: b.id, at, detail: { times: b.rescues + 1 } });
          await raiseOperatorAlert(tx, queue, {
            class: 'broadcast.stalled', tenantId, subject: 'a mailing had no job and was restarted',
            detail: { broadcastId: b.id, times: b.rescues + 1 }, dedupeScope: `rescue:${b.id}`,
          }, at, opts.alertWindowSeconds);
        }
        return n;
      });
    } catch (err) {
      opts.onError(tenantId, err);
    }
  }
  return restarted;
}
