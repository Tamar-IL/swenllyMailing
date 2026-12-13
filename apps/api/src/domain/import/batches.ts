/**
 * domain/import/batches.ts — the counters an import's halt rule reads, and the halt itself (R2).
 *
 * Every counter write and its breaker evaluation happen in ONE tenant transaction, from the
 * delivery-event path (`applyDeliveryEvent`), the send path (`sendMail`) or the inbound reply
 * path (`importReply`). `UPDATE ... RETURNING` hands back the counters AS WRITTEN, so two
 * concurrent events cannot both read a stale total and both miss the threshold.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { evaluateBreaker, type BreakerThresholds } from './breaker.ts';

export type CounterField = 'invites_sent' | 'bounces' | 'complaints' | 'not_requested' | 'declined' | 'confirmed';
const FIELDS: ReadonlySet<string> = new Set(['invites_sent', 'bounces', 'complaints', 'not_requested', 'declined', 'confirmed']);

export type HaltContext = { queue: Queue; thresholds: BreakerThresholds; alertWindowSeconds: number; at: Date };

/** Increment one counter and evaluate the halt in the same transaction. Returns whether it halted. */
export async function bumpAndEvaluate(
  tx: Tx, ctx: HaltContext, tenantId: string, batchId: string, field: CounterField,
): Promise<{ halted: boolean }> {
  if (!FIELDS.has(field)) throw new Error(`unknown import counter ${field}`);   // never interpolate a stranger
  const r = await tx.query<{
    status: string; invites_sent: number; bounces: number; complaints: number; not_requested: number; declined: number;
  }>(
    `UPDATE import_batches SET ${field} = ${field} + 1
      WHERE tenant_id = $1 AND id = $2
      RETURNING status::text AS status, invites_sent, bounces, complaints, not_requested, declined`,
    [tenantId, batchId]);
  const row = r.rows[0];
  if (!row) return { halted: false };                       // batch purged: nothing to count against
  if (row.status !== 'committed' && row.status !== 'committing') return { halted: row.status === 'halted' };
  const decision = evaluateBreaker({
    invitesSent: row.invites_sent, bounces: row.bounces, complaints: row.complaints,
    notRequested: row.not_requested, declined: row.declined,
  }, ctx.thresholds);
  if (!decision.halt) return { halted: false };
  await haltBatch(tx, ctx, tenantId, batchId, decision.reason);
  return { halted: true };
}

export async function haltBatch(
  tx: Tx, ctx: HaltContext, tenantId: string, batchId: string, reason: 'bounce' | 'objection' | 'operator',
): Promise<void> {
  const u = await tx.query(
    `UPDATE import_batches SET status = 'halted', halted_at = $3, halt_reason = $4::import_halt_reason
      WHERE tenant_id = $1 AND id = $2 AND status IN ('committing','committed')`,
    [tenantId, batchId, ctx.at, reason]);
  if (u.rowCount === 0) return;                             // already halted: do not double-notify
  // Cancel every invite not yet sent. The jobs table has no 'cancelled' state: 'dead' is terminal
  // and never claimed again. The payload carries the batch id (never an address).
  const cancelled = await tx.query(
    `UPDATE jobs SET state = 'dead', last_error = 'import halted'
      WHERE kind = 'send_mail' AND tenant_id = $1 AND state = 'queued'
        AND payload->>'importBatchId' = $2`, [tenantId, batchId]);
  await audit(tx, {
    tenantId, action: 'import.halted', decision: 'denied', actorType: 'system',
    subjectType: 'import_batch', subjectId: batchId,
    detail: { reason, cancelledInvites: cancelled.rowCount ?? 0 },
  });
  await raiseOperatorAlert(tx, ctx.queue, {
    class: 'import.halted', tenantId, subject: `import halted (${reason}) for tenant ${tenantId}`,
    detail: { batchId, reason, cancelledInvites: cancelled.rowCount ?? 0 },
    dedupeScope: `import:${batchId}`,
  }, ctx.at, ctx.alertWindowSeconds);
}

/** Is this recipient an imported person who has not yet confirmed? (the one definition, R7 refined) */
export async function isImportedUnconfirmed(tx: Tx, tenantId: string, email: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM subscribers s
       JOIN consent_records c ON c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
      WHERE s.tenant_id = $1 AND s.email = $2::citext AND s.source = 'import' AND s.status = 'PENDING'
        AND c.request_kind = 'owner_attestation' AND c.state = 'pending' AND c.revoked_at IS NULL
      LIMIT 1`, [tenantId, email]);
  return (r.rowCount ?? 0) > 0;
}
