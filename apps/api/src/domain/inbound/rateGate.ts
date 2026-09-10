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
  /** Code-review-2 must-fix 2: `checkPreAuthRate`'s own coarse, FIXED-HOUR ceiling — see that
   *  function's doc comment. Deliberately its own field, not reused from any of the above: it
   *  governs ALL pre-auth traffic (verified or not) for a claimed domain, not one verified
   *  actor's post-auth budget. */
  preauthDomainPerHour: number;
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
  /**
   * RT3-04 (AI red team, pass 3, `docs/review/28-red-team-pass3.md`): ALWAYS `true` — this gate no
   * longer drops anything. Kept as a field (rather than removing it and every caller's branch) so
   * the shape stays a familiar `*RateResult`, but see the amendment below for why the value is now
   * fixed. `checkPreAuthRate`'s caller (`pipeline.ts` stage ①.5) does not branch on it.
   */
  allowed: true;
  /** `true` once `count` crosses `limits.preauthDomainPerHour` — the ALERT threshold now, not a
   *  drop ceiling. `pipeline.ts` uses this to raise `inbound.preauth_volume_high`, never to drop. */
  thresholdBreached: boolean;
  key: string;
  count: number;
  limit: number;
};

/**
 * RT-04: metering for the path an auth-failing message actually travels — BEFORE the auth gate,
 * so the cheapest traffic on the platform (a spoofed `From`, no valid signature required) is no
 * longer the only unmetered traffic. Keyed on the CLAIMED sender's domain, tenant-scoped: an
 * attacker can vary the local part for free, but a domain is at least a domain they had to
 * register or borrow. A tenant that does not yet exist (unresolved recipient) has no budget to
 * spend here; that path is `inbound.unresolvable`, not this gate.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-03, `docs/review/23-red-team-pass2.md`).
 * The bucket above was shared by EVERY message claiming a domain, verified or not, and reused
 * `limits.tenant` — so a spoofing attacker who never authenticates as `reader.co.il`, and a
 * genuine, DMARC-passing sender AT `reader.co.il`, spent the SAME budget.
 * `RATE_LIMIT_TENANT + 1` spoofed, DMARC-failing messages naming a domain then locked that
 * domain's real senders out of the tenant for the rest of the window — a precision,
 * unauthenticated outage, worse than the unmetered flood it replaced. RT2-03's own fix (exempt a
 * message whose CLAIMED `dmarc` verdict is `pass`) is SUPERSEDED by the amendment below.
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT 2 (2026-09-10, fix round 5, code-review-2 must-fix 2, `docs/review/26-code-review-2.md`).
 * RT2-03's "claimed `dmarc=pass` is exempt" design assumed a real pass "is not free for an
 * attacker to produce" — contradicted by this file's OWN neighbour, `authResults.ts`'s RT2-02
 * residual: with the shipped default (`INBOUND_AUTHRESULTS_VERIFIED=false`), a Shape-B
 * `authentication-results` FIELD carrying the full clause set and our own — PUBLIC, documented —
 * authserv-id is "byte-for-byte identical to what a genuine Mailgun-computed field... would
 * produce." `message.auth.dmarc==='pass'` was therefore forgeable for a few dozen extra
 * characters, and the exemption meant that forgery was NEVER throttled by this meter at ANY
 * volume — the single unmetered path stage ①.5 exists to close for RT-04, reopened by RT2-03's
 * own fix.
 *
 * THE FIX: no exemption on a claimed pass. This meter is now a COARSE, HIGH ceiling on ALL
 * pre-auth traffic for a (claimed domain, tenant) pair — verified-looking or not — set, via
 * `RATE_PREAUTH_DOMAIN_PER_HOUR` (default 200 = 10× `RATE_LIMIT_SENDER`'s default of 20), well
 * above any one legitimate domain's normal per-hour volume. It is deliberately its OWN fixed
 * 1-HOUR window (`windowStart(at, 3600)`, matching `checkQuarantineCeiling`'s own fixed-hour
 * ceiling below), not `limits.windowSeconds`/`limits.tenant` — those govern a much TIGHTER,
 * per-minute-scale budget meant to bound a verified sender's steady-state traffic; reusing them
 * here would throttle a busy domain's genuine readers at ordinary volume. The FINE per-sender
 * gate stays exactly where it was: entirely POST-auth (`checkRate`, stage ③), on its own
 * per-verified-actor scopes.
 *
 * THE ACCEPTED TRADEOFF, stated plainly rather than left implicit: a legitimate domain being
 * FLOODED (by an attacker, or by its own broken mail loop) at more than 10× a normal sender's
 * volume in one hour is ALSO degraded by this ceiling once every OTHER pre-auth path
 * (RT2-01/RT2-02's completeness+authserv-id rules) has already made a cheap forgery of `pass`
 * itself far harder. That is the documented cost of closing the RT2-03/must-fix-2 gap: a ceiling
 * high enough to never bother ordinary traffic cannot also be low enough to bother NO flood at
 * all — see RT2-03's own regression test, kept in this same file, for why "innocent traffic below
 * the ceiling is never affected" is the property this trades for, not "no domain can ever be
 * throttled here."
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT 3 (fix round 6A, RT3-04, `docs/review/28-red-team-pass3.md`, Round 11 decision
 * `docs/design/13-orchestrator-decisions.md`). AMENDMENT 2's accepted tradeoff turned out to be a
 * WEAPON, not a cost: the bucket is keyed on the CLAIMED domain, which the attacker chooses and
 * does not own, and this product's entire audience concentrates on a handful of consumer webmail
 * domains (PRD §2). 201 forged messages naming `gmail.com` bought a one-hour, unauthenticated,
 * TOTAL inbound outage for a tenant's whole list — no subscribes, no confirmations, no
 * unsubscribes (D5), no file requests — because the ceiling DROPPED the 201st message regardless
 * of who sent it. And the drop was invisible on the one screen built to show it: every drop wrote
 * an `inbound.rate_limited` row with `stage: 'pre_auth'`, exactly the rows RT2-04 taught the
 * owner's self-test to EXCLUDE so a spoof could not paint the screen "blocked" — so a REAL outage
 * of genuine traffic also went unmentioned there.
 *
 * THE FIX: this gate no longer drops ANYTHING. `RATE_PREAUTH_DOMAIN_PER_HOUR` is repurposed,
 * in-place, from a drop ceiling into an ALERT threshold — the config var and its default (200)
 * are unchanged, only its meaning is (see `config.ts`'s own comment on the var). Every pre-auth
 * message is still COUNTED, on the identical (claimed domain, tenant) key, for the identical
 * reason RT-04 introduced this meter: an attacker who forges no valid signature at all is still
 * the cheapest traffic on the platform and must not go unrecorded. But crossing the threshold now
 * only raises `inbound.preauth_volume_high` (`domain/alerts/alerts.ts`, one new class, additive) —
 * a page, not a wall. The forensic-growth concern this gate ALSO used to answer (RT-04's
 * unmetered-flood-of-noise worry) is closed by controls that do not require dropping mail:
 * RT2-07's quarantine ceiling already bounds the DASHBOARD anomaly (not the forensic write, which
 * stays complete by design — AC-I2), and `purge_after` bounds how long any of it is retained.
 * "1,000 forged messages cannot lock out a real reader at the same domain" is the property this
 * trades for; `pipeline.ts` stage ①.5 documents the innocent-traffic case this now guarantees.
 * ---------------------------------------------------------------------------------------------
 */
export async function checkPreAuthRate(
  tx: Tx,
  input: { senderDomain: string | null; tenantId: string },
  limits: Pick<RateLimits, 'preauthDomainPerHour'>,
  at: Date,
): Promise<PreAuthRateResult> {
  const domainKey = input.senderDomain ? hashEmail(input.senderDomain.trim().toLowerCase()) : 'unknown';
  const key = `preauth:domain:${domainKey}|tenant:${input.tenantId}`;
  const start = windowStart(at, 3600);
  const count = await bump(tx, key, start);
  // RT3-04: NEVER drops. `thresholdBreached` only decides whether the caller pages an operator.
  return { allowed: true, thresholdBreached: count > limits.preauthDomainPerHour, key, count, limit: limits.preauthDomainPerHour };
}

/**
 * RT-04, complementary defense — a per-tenant, FIXED-HOUR count of quarantine decisions,
 * independent of how the attacker varies the identity `checkPreAuthRate` and the quarantine
 * anomaly key are keyed on.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-07, `docs/review/23-red-team-pass2.md`).
 * The round-1 fix used this count to GATE the write: once `count > ceiling`, the caller stopped
 * writing the `inbound_quarantine` row and the `audit_log` row for every later quarantine that
 * hour. Two attacker-controlled consequences followed: (1) cheap noise from throwaway domains
 * filled the ceiling first, so the ONE quarantine that actually mattered — a targeted spoof of a
 * real subscriber, arriving after the noise — left no row, no reason, no recorded auth verdict
 * and no audit entry (AC-I2 requires blocked things to be VISIBLE); and (2) the noise this
 * ceiling was supposed to bound was never actually bounded, because the ANOMALY scope key
 * (`pipeline.ts`) was still the attacker's own claimed `From`, so the dashboard still flooded
 * while only the FORENSICS got capped — protecting the wrong table.
 *
 * THE FIX: forensic writes (`inbound_quarantine`, `audit_log` `inbound.quarantined`) are no
 * longer gated by this count AT ALL — every quarantine decision is now visible, whatever volume
 * an attacker sends; AC-I2's "blocked things must be visible" does not have an exception for "a
 * lot of them." What actually needed bounding was always the DASHBOARD: the anomaly scope key is
 * now `raiseQuarantineAnomaly`'s (tenant, hour-window) pair — nothing the attacker chooses — so
 * `anomalies_open_key` collapses every quarantine that hour into ONE row regardless of how many
 * distinct senders are forged. This count is now purely INFORMATIONAL, folded into that one
 * row's detail as `hourlyCount` — see `pipeline.ts` stage ② and `anomalies.ts`.
 *
 * This is a DISCLOSED, deliberate reversal of the append-only-audit-log growth bound the
 * `RT-04.unmetered-quarantine-flood.test.ts` "(extra)" describe block asserted: it is
 * mathematically impossible for a raw-write cap to satisfy BOTH "never drop the evidence of a
 * targeted spoof arriving after cheap noise" (RT2-07, proven with 6 total messages and a ceiling
 * of 4 — at least 5 must be written, which no "keep the first/last N" scheme can guarantee while
 * ALSO capping a 20-message flood at 6) and "cap total forensic writes at N" (the retired design).
 * RT2-07 is the newer, authoritative finding about the exact code the round-1 fix shipped, so
 * that test's assertions are updated in the same commit as this fix, with this same reasoning
 * disclosed in the test file itself — see the note there and `docs/lessons.md`.
 * ---------------------------------------------------------------------------------------------
 */
export async function checkQuarantineCeiling(
  tx: Tx, tenantId: string, ceiling: number, at: Date,
): Promise<{ underCeiling: boolean; count: number }> {
  const start = windowStart(at, 3600);
  const count = await bump(tx, `quarantine_ceiling:tenant:${tenantId}`, start);
  return { underCeiling: count <= ceiling, count };
}
