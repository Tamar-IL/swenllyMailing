/**
 * apps/api/src/domain/publicapi/limits.ts — how often a key may ask. Counted in the database, so two servers share one count,
 * and in its own short transaction, so a refused or failed request still counts.
 */
import type { Tx } from '../../db/pool.ts';
import { windowStart } from '../inbound/rateGate.ts';

export const REQUESTS_PER_MINUTE = 120;
/** People added with one account's keys. A list is brought in as a file, with its own review; this is for a sign-up here and there. */
export const ADDS_PER_HOUR = 200;

export type LimitResult = { limit: number; remaining: number; allowed: boolean; retryAfterSeconds: number };

export async function countRequest(tx: Tx, scope: string, limit: number, windowSeconds: number, now: Date): Promise<LimitResult> {
  const start = windowStart(now, windowSeconds);
  const r = await tx.query<{ count: number }>(
    `INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1 RETURNING count`, [scope, start]);
  const count = r.rows[0]!.count;
  return {
    limit, remaining: Math.max(0, limit - count), allowed: count <= limit,
    retryAfterSeconds: Math.max(1, Math.ceil((start.getTime() + windowSeconds * 1000 - now.getTime()) / 1000)),
  };
}
