/**
 * apps/api/src/domain/assistant/planCaps.ts — the per-plan cost caps. PLACEHOLDER VALUES: founder decision F17 (the price
 * list) is unset, so these are conservative stand-ins, loudly marked, and the behaviour (upgrade prompt or "back tomorrow")
 * is what is built and tested. Resolved by the owner's POST (app role, which can read the plan) onto the turn row.
 */
export type PlanCode = 'trial' | 'basic' | 'business' | 'pro';
export const PLAN_ORDER: readonly PlanCode[] = ['trial', 'basic', 'business', 'pro'];

/** micro-USD. PLACEHOLDER (F17). */
export const PLACEHOLDER_PLAN_CAPS: Readonly<Record<PlanCode, { daily: number; monthly: number }>> = Object.freeze({
  trial: { daily: 2_000_000, monthly: 20_000_000 },
  basic: { daily: 1_000_000, monthly: 10_000_000 },
  business: { daily: 2_500_000, monthly: 30_000_000 },
  pro: { daily: 5_000_000, monthly: 80_000_000 },
});

export type ResolvedCaps = { daily: number; monthly: number; upgradeAvailable: boolean };

/**
 * The caps a turn carries. During the trial and the first 24 hours the SETUP FLOOR applies (a new owner's setup must not be
 * cut off by a placeholder): the cap is the larger of the plan's and the floor.
 */
export function resolveCaps(plan: string, opts: { setupFloorMicros: number; inSetupWindow: boolean }): ResolvedCaps {
  const code = (PLAN_ORDER as readonly string[]).includes(plan) ? (plan as PlanCode) : 'basic';
  const base = PLACEHOLDER_PLAN_CAPS[code];
  const floor = opts.inSetupWindow || code === 'trial' ? opts.setupFloorMicros : 0;
  return { daily: Math.max(base.daily, floor), monthly: Math.max(base.monthly, floor), upgradeAvailable: code !== 'pro' };
}
