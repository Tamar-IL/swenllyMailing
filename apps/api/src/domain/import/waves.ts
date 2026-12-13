/**
 * domain/import/waves.ts — when each invite of an import is due (B1: waves and pacing).
 *
 * A tenant's FIRST committed import goes out as a small first wave (`min(firstWaveMax,
 * ceil(pct% of rows))`), then holds `holdHours` so the first bounces/objections can arrive and the
 * breaker can act BEFORE the rest is mailed. Later waves (and every later import) are paced by the
 * daily cap, spread across each day. Pure: the result is a delay in ms from "now" per row ordinal.
 */
export type WaveConfig = { firstWaveMax: number; firstWavePct: number; holdHours: number; perDayCap: number };
const DAY_MS = 86_400_000;

export function firstWaveSize(total: number, c: Pick<WaveConfig, 'firstWaveMax' | 'firstWavePct'>): number {
  return Math.min(total, c.firstWaveMax, Math.max(1, Math.ceil((total * c.firstWavePct) / 100)));
}

export function inviteDelayMs(ordinal: number, total: number, firstImport: boolean, c: WaveConfig): number {
  const cap = Math.max(1, c.perDayCap);
  const step = Math.floor(DAY_MS / cap);
  if (!firstImport) return Math.floor(ordinal / cap) * DAY_MS + (ordinal % cap) * step;
  const w1 = firstWaveSize(total, c);
  if (ordinal < w1) return ordinal * Math.min(step, 60_000);            // first wave: within the hour
  const j = ordinal - w1;
  return c.holdHours * 3_600_000 + Math.floor(j / cap) * DAY_MS + (j % cap) * step;
}
