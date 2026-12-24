/**
 * Whether the provider's daily quota can carry what has been sold. Asked at boot, so the operator raises the quota (or a
 * limit) before a customer finds out that a paid month cannot be delivered.
 */
import type { Db } from '../../db/pool.ts';
import { SENDING_STATES } from '../billing/lifecycle.ts';
import { reserveOf } from './capacity.ts';

export type PlanCapacityWarning =
  /** A business's own daily limit is more than the provider takes in a day. */
  | { problem: 'daily_limit_above_quota'; limit: number; quota: number }
  /** The monthly volume of the active plans, spread over 30 days, is more than the provider takes. */
  | { problem: 'monthly_volume_above_quota'; neededPerDay: number; quota: number };

export async function checkPlanCapacity(db: Db, input: { quota: number; reservePercent: number }): Promise<PlanCapacityWarning[]> {
  const room = input.quota - reserveOf(input.quota, input.reservePercent);
  const r = await db.withSystem(async (tx) => (await tx.query<{ largest: string; monthly: string }>(
    `SELECT COALESCE(max(COALESCE(t.daily_send_budget, l.daily_sends, p.daily_broadcast_sends)), 0)::text AS largest,
            COALESCE(sum(p.period_broadcast_sends), 0)::text AS monthly
       FROM billing_accounts a JOIN tenants t ON t.id = a.tenant_id JOIN billing_plans p ON p.id = a.plan_id
       LEFT JOIN plan_daily_limits l ON l.plan_code = p.code
      WHERE t.status = 'active' AND a.state::text = ANY($1::text[])`, [SENDING_STATES])).rows[0]!);
  const out: PlanCapacityWarning[] = [];
  const largest = Number(r.largest), neededPerDay = Math.ceil(Number(r.monthly) / 30);
  if (largest > room) out.push({ problem: 'daily_limit_above_quota', limit: largest, quota: input.quota });
  if (neededPerDay > room) out.push({ problem: 'monthly_volume_above_quota', neededPerDay, quota: input.quota });
  return out;
}
