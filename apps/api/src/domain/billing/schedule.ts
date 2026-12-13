/**
 * apps/api/src/domain/billing/schedule.ts — which accounts need a billing step now.
 *
 * Same tick-driven shape as `domain/digest/schedule.ts`: the worker tick calls
 * `scheduleBillingSteps`, which reads `billing_accounts.next_action_at` on the SYSTEM pool (no
 * tenant context — the reason that table is DUAL-class) and enqueues one `billing_renew` job per
 * due tenant. The job itself runs inside `withTenant` and re-decides from a locked snapshot
 * (`renewal.ts`), so a stale schedule can never act on its own.
 *
 * The idempotency key names the account's `next_action_at` value: every worker ticking while the
 * same step is due computes the same key, and the queue's unique index collapses them into one job.
 */
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';

export async function scheduleBillingSteps(db: Db, queue: Queue, now: Date): Promise<number> {
  const due = await db.withSystem(async (tx) => (await tx.query<{ tenant_id: string; next_action_at: Date }>(
    `SELECT tenant_id, next_action_at FROM billing_accounts
      WHERE next_action_at IS NOT NULL AND next_action_at <= $1
      ORDER BY next_action_at LIMIT 500`, [now])).rows);
  let enqueued = 0;
  for (const row of due) {
    const id = await queue.enqueueStandalone({
      kind: 'billing_renew',
      tenantId: row.tenant_id,
      idempotencyKey: `billing-${row.tenant_id}-${row.next_action_at.toISOString()}`,
      payload: {},
      // A provider outage throws and retries; it is never a failed attempt against the customer.
      maxAttempts: 8,
    });
    if (id) enqueued++;
  }
  return enqueued;
}
