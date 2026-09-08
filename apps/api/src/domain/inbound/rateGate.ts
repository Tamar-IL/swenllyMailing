/**
 * apps/api/src/domain/inbound/rateGate.ts — AC-I4 (architecture §6.3).
 *
 * Fixed-window counters in Postgres:
 *
 *   INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1,$2,1)
 *   ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1
 *   RETURNING count
 *
 * Five scopes, evaluated BEFORE intent classification so bombing is dropped cheaply:
 * `sender:<sha256>`, `tenant:<id>`, `file:<id>`, `sender:<h>|tenant:<id>`, and a global
 * `platform:` circuit breaker.
 *
 * Over limit ⇒ drop + anomaly + audit. **Never a bounce and never an auto-reply** — the same
 * amplifier reasoning as the auth gate: the address on a bombing run is usually forged, so a
 * "you are sending too much" reply is mail we send to a victim on an attacker's behalf.
 *
 * Two properties worth naming:
 *   - Every scope is counted, not short-circuited on the first breach, so the dashboard sees
 *     which limit is actually being hit rather than only the first one in the list.
 *   - `tenant:` and `sender|tenant:` keys carry the tenant id, so tenant A being over limit
 *     cannot consume tenant B's budget. That is AC-I4's "without affecting other tenants",
 *     and it is a property of the KEY, not of a `WHERE` clause someone must remember.
 *
 * Accepted (architecture §10.2): a fixed window allows a 2x burst across a window boundary. For
 * an abuse throttle that is fine; a sliding window is a later refinement.
 */
import type { Tx } from '../../db/pool.ts';
import { hashEmail } from '../../lib/ids.ts';

export type RateLimits = {
  windowSeconds: number;
  sender: number;
  tenant: number;
  file: number;
  senderTenant: number;
  platform: number;
};

export type RateScope = { key: string; limit: number; name: 'sender' | 'tenant' | 'file' | 'sender_tenant' | 'platform' };

export type RateGateResult = {
  allowed: boolean;
  /** Every scope that is over its limit, in evaluation order. */
  breached: { name: RateScope['name']; key: string; count: number; limit: number }[];
  counts: Record<string, number>;
};

/** Truncate to the window. `Math.floor` on epoch seconds keeps the key stable and comparable. */
export function windowStart(at: Date, windowSeconds: number): Date {
  const seconds = Math.floor(at.getTime() / 1000);
  return new Date(Math.floor(seconds / windowSeconds) * windowSeconds * 1000);
}

export function scopesFor(
  input: { senderEmail: string | null; tenantId: string | null; fileId?: string | null },
  limits: RateLimits,
): RateScope[] {
  const scopes: RateScope[] = [{ key: 'platform:', limit: limits.platform, name: 'platform' }];
  const senderHash = input.senderEmail ? hashEmail(input.senderEmail) : null;

  if (senderHash) scopes.push({ key: `sender:${senderHash}`, limit: limits.sender, name: 'sender' });
  if (input.tenantId) scopes.push({ key: `tenant:${input.tenantId}`, limit: limits.tenant, name: 'tenant' });
  if (senderHash && input.tenantId) {
    scopes.push({ key: `sender:${senderHash}|tenant:${input.tenantId}`, limit: limits.senderTenant, name: 'sender_tenant' });
  }
  if (input.fileId) scopes.push({ key: `file:${input.fileId}`, limit: limits.file, name: 'file' });
  return scopes;
}

/**
 * Count this message against every applicable scope and report which limits it broke.
 * Runs on the SYSTEM pool — `rate_counters` is deliberately tenant-agnostic because the gate
 * runs before tenant resolution is trusted and must not need a tenant in order to count.
 */
export async function checkRate(
  tx: Tx,
  input: { senderEmail: string | null; tenantId: string | null; fileId?: string | null },
  limits: RateLimits,
  at: Date,
): Promise<RateGateResult> {
  const start = windowStart(at, limits.windowSeconds);
  const scopes = scopesFor(input, limits);
  const breached: RateGateResult['breached'] = [];
  const counts: Record<string, number> = {};

  for (const scope of scopes) {
    const r = await tx.query<{ count: number }>(
      `INSERT INTO rate_counters (scope_key, window_start, count)
       VALUES ($1, $2, 1)
       ON CONFLICT (scope_key, window_start)
       DO UPDATE SET count = rate_counters.count + 1
       RETURNING count`,
      [scope.key, start],
    );
    const count = r.rows[0]?.count ?? 0;
    counts[scope.name] = count;
    if (count > scope.limit) breached.push({ name: scope.name, key: scope.key, count, limit: scope.limit });
  }

  return { allowed: breached.length === 0, breached, counts };
}
