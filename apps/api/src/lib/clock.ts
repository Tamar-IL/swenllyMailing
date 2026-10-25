/**
 * apps/api/src/lib/clock.ts — time is injected, never read from the wall (architecture §3.3).
 *
 * A test that depends on `Date.now()` is a test that fails at midnight, and a fake provider that
 * depends on it is not deterministic. Every component that needs "now" takes a Clock.
 */

export type Clock = {
  now: () => Date;
  /** Milliseconds since epoch — the form the rate gate and the freshness check want. */
  epochMs: () => number;
  /** Resolves after `ms` of the clock's own time (real time for the system clock). */
  sleep: (ms: number) => Promise<void>;
};

export const systemClock: Clock = {
  now: () => new Date(),
  epochMs: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export type ManualClock = Clock & {
  /** Move the clock forward. Pending `sleep()`s that fall inside the jump resolve. */
  advance: (ms: number) => Promise<void>;
  set: (d: Date) => void;
};

/** A clock the test drives. `sleep` never actually waits — it waits for `advance`. */
export function manualClock(start: Date | string = '2026-09-07T09:00:00.000Z'): ManualClock {
  let t = new Date(start).getTime();
  let waiters: { at: number; resolve: () => void }[] = [];

  const drain = () => {
    const due = waiters.filter((w) => w.at <= t);
    waiters = waiters.filter((w) => w.at > t);
    for (const w of due) w.resolve();
  };

  return {
    now: () => new Date(t),
    epochMs: () => t,
    sleep: (ms) =>
      ms <= 0 ? Promise.resolve() : new Promise<void>((resolve) => { waiters.push({ at: t + ms, resolve }); }),
    advance: async (ms) => { t += ms; drain(); await Promise.resolve(); },
    set: (d) => { t = d.getTime(); drain(); },
  };
}
