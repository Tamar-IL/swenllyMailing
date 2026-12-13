/**
 * domain/import/breaker.ts — the single halt rule for an import batch (FT-2 R2).
 *
 *   objections = not_requested + declined + complaints
 *   halt(objection) when objections >= minEvents AND objections / invitesSent > pct
 *   halt(bounce)    when invitesSent >= bounceMinSent AND bounces / invitesSent > bouncePct
 *
 * Pure: the caller supplies the counters (read in the same tenant transaction that wrote the
 * event) and the thresholds from config. Integer arithmetic only, so a boundary is exact.
 */
export type BreakerCounters = { invitesSent: number; bounces: number; complaints: number; notRequested: number; declined: number };
export type BreakerThresholds = { bouncePct: number; bounceMinSent: number; objectionPct: number; objectionMinEvents: number };
/**
 * Design note: doc 20 §2.7 says "> 3% once 30 are sent" AND "30 sent with 1 bounce -> no halt",
 * but 1/30 = 3.33% is > 3%. The worked boundary examples are the tests, so a single bounce can
 * never halt: the bounce leg also needs at least two hard bounces. Reported as a doc inconsistency.
 */
export const BOUNCE_MIN_EVENTS = 2;
export type HaltDecision = { halt: false } | { halt: true; reason: 'bounce' | 'objection' };

export const objectionCount = (c: BreakerCounters): number => c.notRequested + c.declined + c.complaints;

/** a/b > pct/100, computed in integers (pct may have one decimal place -> scale by 10). */
const exceeds = (num: number, den: number, pct: number): boolean => den > 0 && num * 1000 > Math.round(pct * 10) * den;

export function evaluateBreaker(c: BreakerCounters, t: BreakerThresholds): HaltDecision {
  if (c.invitesSent >= t.bounceMinSent && c.bounces >= BOUNCE_MIN_EVENTS && exceeds(c.bounces, c.invitesSent, t.bouncePct)) return { halt: true, reason: 'bounce' };
  const o = objectionCount(c);
  if (o >= t.objectionMinEvents && exceeds(o, c.invitesSent, t.objectionPct)) return { halt: true, reason: 'objection' };
  return { halt: false };
}
