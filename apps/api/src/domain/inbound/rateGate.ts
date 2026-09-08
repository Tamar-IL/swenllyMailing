/**
 * apps/api/src/domain/inbound/rateGate.ts — AC-I4 (architecture §6.3).
 *
 * Fixed-window counters in Postgres:
 *
 *   INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1,$2,1)
 *   ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1
 *   RETURNING count
 *
 * Scopes, all configurable per tenant, evaluated BEFORE intent classification so bombing is
 * dropped cheaply: `sender:<sha256>`, `tenant:<id>`, `file:<id>`, `sender:<h>|tenant:<id>`, and a
 * global `platform:` circuit breaker.
 *
 * Over limit ⇒ drop + anomaly + audit. **Never a bounce and never an auto-reply** — the same
 * amplifier reasoning as the auth gate: the address on a bombing run is usually forged, so a
 * "you are sending too much" reply is mail we send to a victim on an attacker's behalf.
 *
 * Accepted (architecture §10.2): a fixed window allows a 2x burst across a window boundary. For
 * an abuse throttle that is fine; a sliding window is a later refinement.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety, RT-04 MEDIUM + RT-05 MEDIUM, `docs/review/22-red-team.md`).
 *
 * RT-05: every scope above is keyed on the FULL address string the sender chose, and every scope
 * was counted unconditionally regardless of whether an earlier, narrower scope already breached
 * for this same message. Sub-addressing (`attacker+1@x`, `attacker+2@x`, ...) and fresh local
 * parts at an attacker-owned domain are both free and both pass DMARC exactly like the first
 * one, so `RATE_LIMIT_SENDER`/`RATE_LIMIT_SENDER_TENANT` were per-STRING, not per-actor — and
 * because every scope was ALWAYS incremented, an actor who tripped their OWN narrow limit kept
 * spending the shared `tenant:` budget on every subsequent message, eventually locking out
 * genuine readers in silence.
 *
 * Two changes:
 *   1. Two new scopes: `sender_norm:` (the sender's local part with a `+`/`-` sub-address tag
 *      stripped before hashing — this codebase's own recipient grammar already treats both as
 *      separators, A13) and `domain_tenant:` (the sender's domain, tenant-scoped, its OWN
 *      `RATE_LIMIT_DOMAIN_TENANT` limit — deliberately more generous by default than `sender`,
 *      because a domain aggregates many DIFFERENT legitimate senders) — a fresh tag or a fresh
 *      burner local part at the SAME domain no longer buys a fresh budget.
 *   2. Scopes now form a NARROW-TO-WIDE CHAIN (`sender_norm` → `sender` → `domain_tenant` →
 *      `sender_tenant` → `tenant`) and SHORT-CIRCUIT: once a scope in the chain is over limit
 *      for this message, later (coarser, more widely shared) scopes in the chain are not
 *      incremented for it. An actor who trips their own limit is dropped without also spending
 *      the tenant-wide budget — `platform:` and `file:` sit outside the chain and are always
 *      counted, unchanged. `checkRate`'s narrower scopes (sender, sender_norm) still increment
 *      on every message regardless — AC-I4's exact per-scope counts are unaffected.
 *
 * RT-04: the pipeline's stage order (② auth gate before ③ rate gate) is correct and unchanged —
 * a spoofed message must never reach tenant data — but it meant the refusal path had NO meter of
 * its own: `checkRate` is only reached by a message that already passed DMARC, so an attacker
 * with no valid signature and no relationship to the tenant sent the CHEAPEST, and only
 * unmetered, traffic on the platform. `checkPreAuthRate` (below) runs BEFORE the auth gate, keyed
 * on something a spoofing attacker cannot vary as freely as the `From` they forge: the CLAIMED
 * sender's domain, tenant-scoped. It shares the tenant's own configured ceiling
 * (`limits.tenant`) rather than a private budget, because that is exactly the budget an
 * unmetered flood was spending anyway — the fix is making it COST something, not adding a new
 * number to tune. See `pipeline.ts` stage ①.5 and `anomalies.ts`'s per-tenant quarantine ceiling
 * for the complementary defense against an attacker who varies the domain too.
 * ---------------------------------------------------------------------------------------------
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
  /** RT-05: a SEPARATE, more generous default than `sender` — a domain aggregates many
   *  DIFFERENT legitimate senders (a busy tenant's readers are not all on distinct domains),
   *  so it must tolerate more traffic by default than one actor's own limit before it protects
   *  the shared tenant budget from a domain-varying attacker. */
  domainTenant: number;
};

export type RateScope = {
  key: string;
  limit: number;
  name: 'sender' | 'sender_norm' | 'tenant' | 'file' | 'sender_tenant' | 'domain_tenant' | 'platform';
  /** RT-05: part of the narrow-to-wide short-circuit chain — see the file amendment above. */
  chained: boolean;
};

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

/**
 * RT-05: strip a sub-address tag before hashing, so `attacker+1@x`, `attacker+2@x`, ... collapse
 * to one budget for the one mailbox they are all delivered to by any real provider. `-` is
 * included because this codebase's OWN recipient grammar (A13) already treats it as a
 * separator. The tradeoff — a genuinely hyphenated local part shares a bucket with any other
 * local part sharing its prefix — is an availability cost paid by legitimate senders sharing a
 * scope, never a security hole: it can only make the gate MORE conservative.
 */
function stripSubaddress(localPart: string): string {
  const cut = localPart.search(/[+-]/);
  return cut === -1 ? localPart : localPart.slice(0, cut);
}

/** Split an address into its domain and its sub-address-normalized hash. `null` if unparseable. */
function senderParts(email: string): { domain: string; normalizedHash: string } | null {
  const at = email.lastIndexOf('@');
  if (at <= 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (!domain) return null;
  const local = stripSubaddress(email.slice(0, at).trim().toLowerCase());
  return { domain, normalizedHash: hashEmail(`${local}@${domain}`) };
}

export function scopesFor(
  input: { senderEmail: string | null; tenantId: string | null; fileId?: string | null },
  limits: RateLimits,
): RateScope[] {
  const scopes: RateScope[] = [];
  const senderHash = input.senderEmail ? hashEmail(input.senderEmail) : null;
  const parts = input.senderEmail ? senderParts(input.senderEmail) : null;

  // ---- the narrow-to-wide chain (RT-05) ----------------------------------------------------
  if (parts) scopes.push({ key: `sender_norm:${parts.normalizedHash}`, limit: limits.sender, name: 'sender_norm', chained: true });
  if (senderHash) scopes.push({ key: `sender:${senderHash}`, limit: limits.sender, name: 'sender', chained: true });
  if (parts && input.tenantId) {
    scopes.push({
      key: `domain:${hashEmail(parts.domain)}|tenant:${input.tenantId}`,
      limit: limits.domainTenant, name: 'domain_tenant', chained: true,
    });
  }
  if (senderHash && input.tenantId) {
    scopes.push({ key: `sender:${senderHash}|tenant:${input.tenantId}`, limit: limits.senderTenant, name: 'sender_tenant', chained: true });
  }
  if (input.tenantId) scopes.push({ key: `tenant:${input.tenantId}`, limit: limits.tenant, name: 'tenant', chained: true });

  // ---- outside the chain: always counted, exactly as before --------------------------------
  scopes.push({ key: 'platform:', limit: limits.platform, name: 'platform', chained: false });
  if (input.fileId) scopes.push({ key: `file:${input.fileId}`, limit: limits.file, name: 'file', chained: false });

  return scopes;
}

async function bump(tx: Tx, key: string, start: Date): Promise<number> {
  const r = await tx.query<{ count: number }>(
    `INSERT INTO rate_counters (scope_key, window_start, count)
     VALUES ($1, $2, 1)
     ON CONFLICT (scope_key, window_start)
     DO UPDATE SET count = rate_counters.count + 1
     RETURNING count`,
    [key, start],
  );
  return r.rows[0]?.count ?? 0;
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

  // RT-05: once a scope in the chain breaches for THIS message, a later (coarser) chained scope
  // is not spent on it — the message is being dropped regardless, so it must not also consume a
  // budget shared with other actors. Non-chained scopes (`platform`, `file`) are unaffected.
  let chainBroken = false;

  for (const scope of scopes) {
    if (scope.chained && chainBroken) continue;

    const count = await bump(tx, scope.key, start);
    counts[scope.name] = count;
    if (count > scope.limit) {
      breached.push({ name: scope.name, key: scope.key, count, limit: scope.limit });
      if (scope.chained) chainBroken = true;
    }
  }

  return { allowed: breached.length === 0, breached, counts };
}

export type PreAuthRateResult = {
  allowed: boolean;
  breached: { key: string; count: number; limit: number } | null;
};

/**
 * RT-04: metering for the path an auth-failing message actually travels — BEFORE the auth gate,
 * so the cheapest traffic on the platform (a spoofed `From`, no valid signature required) is no
 * longer the only unmetered traffic. Keyed on the CLAIMED sender's domain, tenant-scoped: an
 * attacker can vary the local part for free, but a domain is at least a domain they had to
 * register or borrow. Deliberately reuses `limits.tenant` — the budget an unmetered flood was
 * silently spending anyway — rather than adding a private ceiling nobody would tune. A tenant
 * that does not yet exist (unresolved recipient) has no budget to spend here; that path is
 * `inbound.unresolvable`, not this gate.
 */
export async function checkPreAuthRate(
  tx: Tx,
  input: { senderDomain: string | null; tenantId: string },
  limits: Pick<RateLimits, 'tenant' | 'windowSeconds'>,
  at: Date,
): Promise<PreAuthRateResult> {
  const domainKey = input.senderDomain ? hashEmail(input.senderDomain.trim().toLowerCase()) : 'unknown';
  const key = `preauth:domain:${domainKey}|tenant:${input.tenantId}`;
  const start = windowStart(at, limits.windowSeconds);
  const count = await bump(tx, key, start);
  if (count > limits.tenant) return { allowed: false, breached: { key, count, limit: limits.tenant } };
  return { allowed: true, breached: null };
}

/**
 * RT-04, complementary defense: a per-tenant, FIXED-HOUR ceiling on how many quarantine-path
 * `inbound_quarantine`/`audit_log` rows get written, independent of how the attacker varies the
 * scope key `checkPreAuthRate` and the quarantine anomaly key are keyed on. An attacker who
 * varies BOTH the claimed local part and the claimed domain per message defeats every hashed
 * scope above (each one is fresh), but cannot make this counter anything other than "one more
 * quarantine decision for this tenant this hour". Once over the ceiling, the caller still bumps
 * the (already-collapsing) anomaly — the "…and N more" the owner sees — but must not write
 * another permanent row.
 */
export async function checkQuarantineCeiling(
  tx: Tx, tenantId: string, ceiling: number, at: Date,
): Promise<{ underCeiling: boolean; count: number }> {
  const start = windowStart(at, 3600);
  const count = await bump(tx, `quarantine_ceiling:tenant:${tenantId}`, start);
  return { underCeiling: count <= ceiling, count };
}
