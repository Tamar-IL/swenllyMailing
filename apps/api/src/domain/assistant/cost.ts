/**
 * apps/api/src/domain/assistant/cost.ts — the cost ledger, the windows and the cap check (doc 20 section 6.6 steps 2 and 6).
 * Windows are Israel-local calendar day and month computed from the INJECTED clock (one clock); the ledger rows carry that
 * same clock's `created_at`, never SQL `now()`.
 */
import type { Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { israelLocalToUtc, israelWallClock } from '../broadcast/pace.ts';
import type { LlmUsage } from '../../ports/llm.ts';
import { AssistantError } from './errors.ts';

export type Windows = { dayStart: Date; dayEnd: Date; monthStart: Date; monthEnd: Date; resetAt: Date; localDay: string };

export function windowsAt(at: Date): Windows {
  const w = israelWallClock(at);
  const dayStart = israelLocalToUtc(w.year, w.month, w.day, 0);
  const next = new Date(Date.UTC(w.year, w.month - 1, w.day + 1));
  const dayEnd = israelLocalToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0);
  const monthStart = israelLocalToUtc(w.year, w.month, 1, 0);
  const nm = new Date(Date.UTC(w.year, w.month, 1));
  const monthEnd = israelLocalToUtc(nm.getUTCFullYear(), nm.getUTCMonth() + 1, 1, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { dayStart, dayEnd, monthStart, monthEnd, resetAt: dayEnd, localDay: `${w.year}-${pad(w.month)}-${pad(w.day)}` };
}

export type TurnCaps = { dailyMicros: number; monthlyMicros: number; upgradeAvailable: boolean };

/** Refuses with a closed code when the tenant's ledger or the platform's day is at its cap. Overshoot is at most one call. */
export async function checkCostCaps(
  tx: Tx, clock: Clock, tenantId: string, caps: TurnCaps, platformDailyBudgetMicros: number,
): Promise<void> {
  const w = windowsAt(clock.now());
  const r = await tx.query<{ day: string; month: string }>(
    `SELECT COALESCE(sum(cost_micros) FILTER (WHERE created_at >= $2 AND created_at < $3), 0)::text AS day,
            COALESCE(sum(cost_micros) FILTER (WHERE created_at >= $4 AND created_at < $5), 0)::text AS month
       FROM assistant_usage WHERE tenant_id = $1 AND created_at >= $4 AND created_at < $5`,
    [tenantId, w.dayStart, w.dayEnd, w.monthStart, w.monthEnd]);
  const day = Number(r.rows[0]?.day ?? '0'); const month = Number(r.rows[0]?.month ?? '0');
  if (day >= caps.dailyMicros || month >= caps.monthlyMicros) {
    throw new AssistantError(caps.upgradeAvailable ? 'cost_cap_upgrade' : 'cost_cap_top_plan');
  }
  const p = await tx.query<{ cost_micros: string }>(`SELECT cost_micros::text FROM assistant_platform_spend WHERE day = $1::date`, [w.localDay]);
  if (Number(p.rows[0]?.cost_micros ?? '0') >= platformDailyBudgetMicros) throw new AssistantError('cost_cap_platform');
}

/** One ledger row per call, plus the platform's running day total. Both stamped from the injected clock. */
export async function recordUsage(
  tx: Tx, clock: Clock, row: { tenantId: string; turnId: string | null; model: string; usage: LlmUsage; costMicros: number; outcome: string },
): Promise<void> {
  const now = clock.now();
  await tx.query(
    `INSERT INTO assistant_usage (tenant_id, turn_id, model, input_tokens, cached_tokens, cache_write_30m_tokens, cache_write_12h_tokens,
                                  output_tokens, reasoning_tokens, cost_micros, outcome, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [row.tenantId, row.turnId, row.model, row.usage.inputTokens, row.usage.cachedTokens, row.usage.cacheWrite30mTokens,
      row.usage.cacheWrite12hTokens, row.usage.outputTokens, row.usage.reasoningTokens, row.costMicros, row.outcome, now]);
  await tx.query(
    `INSERT INTO assistant_platform_spend (day, cost_micros) VALUES ($1::date, $2)
     ON CONFLICT (day) DO UPDATE SET cost_micros = assistant_platform_spend.cost_micros + EXCLUDED.cost_micros`,
    [windowsAt(now).localDay, row.costMicros]);
}
