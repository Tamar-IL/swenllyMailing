/**
 * apps/api/src/http/ipGate.ts — a per-IP fixed-window counter for the auth routes.
 *
 * Deliberately in memory, and deliberately NOT the `rate_counters` table the inbound gate uses.
 * The inbound gate counts things that must be counted exactly once across every process, because
 * exceeding it drops a customer's mail (AC-I4) — a decision that has to be consistent. This gate
 * only slows a password-guessing script, and the authoritative stop for that is the per-ACCOUNT
 * lockout in Postgres (`users.locked_until`). Putting a database round-trip in front of every
 * login attempt to make a defence-in-depth counter globally exact would buy very little and cost
 * a write on the unauthenticated path — which is itself a small denial-of-service lever.
 *
 * The honest limitation, stated so nobody has to rediscover it: behind N web processes an
 * attacker gets N × `limit` attempts per window. The account lockout is unaffected.
 */

export type IpGate = {
  /** Record an attempt. `false` once the window's limit is exceeded. */
  allow: (ip: string, now: Date) => boolean;
  /** Forget an address — called after a SUCCESSFUL login, so a shared office IP is not punished. */
  reset: (ip: string) => void;
  size: () => number;
};

export function createIpGate(options: { limit: number; windowMs: number }): IpGate {
  const windows = new Map<string, { start: number; count: number }>();

  /**
   * Evict expired entries opportunistically rather than on a timer. A `setInterval` here would
   * keep the process alive in tests and would need an `unref` and a shutdown hook for a map that
   * is bounded by the number of distinct IPs in one window anyway.
   */
  const sweep = (nowMs: number) => {
    if (windows.size < 10_000) return;
    for (const [ip, w] of windows) if (nowMs - w.start >= options.windowMs) windows.delete(ip);
  };

  return {
    allow(ip, now) {
      const nowMs = now.getTime();
      sweep(nowMs);
      const current = windows.get(ip);
      if (!current || nowMs - current.start >= options.windowMs) {
        windows.set(ip, { start: nowMs, count: 1 });
        return true;
      }
      current.count += 1;
      return current.count <= options.limit;
    },
    reset(ip) { windows.delete(ip); },
    size: () => windows.size,
  };
}
