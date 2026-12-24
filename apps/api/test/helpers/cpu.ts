/**
 * What a piece of work COSTS, for tests that say "this input is cheap". CPU time of this process, worker threads included, not
 * wall-clock time: a machine that is busy with something else makes the clock run on, and would fail a test of nothing.
 * `const cost = cpuTimer(); work(); assert.ok(cost() < 500)`
 */
export function cpuTimer(): () => number {
  const from = process.cpuUsage();
  return () => { const u = process.cpuUsage(from); return (u.user + u.system) / 1000; };
}
