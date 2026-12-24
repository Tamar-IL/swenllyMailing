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
 * DEPLOYMENT NOTE (AppSec M-2), stated plainly so nobody has to rediscover it or overtrust this
 * gate:
 *
 *   WHAT THIS PROTECTS AGAINST: a single script, from a single IP, guessing logins or reset codes
 *   against one web process.
 *
 *   WHAT THIS DOES NOT PROTECT AGAINST:
 *     1. Multi-process. This map is per-process memory. Behind N web processes an attacker who
 *        keeps landing on different processes gets N × `limit` attempts per window — there is no
 *        cross-process coordination, by design (see above).
 *     2. A spoofable client IP. The "IP" this gate keys on is whatever `request.ip` resolves to,
 *        which is the raw socket peer UNLESS `trustProxy` is on (`server.ts`, config'd via
 *        `TRUST_PROXY` — see `config.ts`'s schema comment on that flag). If `trustProxy` is on
 *        and this process is ever reachable WITHOUT every hop in front of it being a proxy that
 *        OVERWRITES `X-Forwarded-For` (rather than trusting a client-supplied one), an attacker
 *        can set that header directly and get a FRESH bucket on every single request — not just
 *        N×, unboundedly defeated.
 *
 *   THE LOAD-BEARING CONTROL IS NOT THIS GATE. It is the per-ACCOUNT lockout
 *   (`domain/auth/login.ts`, `users.locked_until`, DB-resident, exponential backoff) and the
 *   per-CODE attempt burn (`MAX_CODE_ATTEMPTS = 5`, after which a reset code is dead regardless of
 *   how many IPs tried it). Both are IP-independent and unaffected by either limitation above.
 *   This gate is defence-in-depth on top of them, not a substitute for them — do not add a new
 *   security property here that assumes it holds under multi-process or a spoofed IP.
 */

export type IpGate = {
  /** Record an attempt. `false` once the window's limit is exceeded. */
  allow: (ip: string, now: Date) => boolean;
  /**
   * Give back ONE attempt, after a successful login, so an office (or a filtered-internet provider) behind one address is not
   * punished for signing in. It never forgets the failures: clearing them let anybody with one account of their own guess for ever.
   */
  refund: (ip: string) => void;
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
    refund(ip) { const w = windows.get(ip); if (w && w.count > 0) w.count -= 1; },
    size: () => windows.size,
  };
}
