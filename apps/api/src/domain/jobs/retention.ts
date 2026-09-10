/**
 * apps/api/src/domain/jobs/retention.ts — the `jobs` table's own retention (fix-round-4 follow-
 * up, `docs/progress.md`: "jobs table has no retention").
 *
 * The definition of "expired" is the SQL function in `db/migrations/0122_jobs_retention.sql`,
 * amended by `0140_one_clock_retention_sweeps.sql` — this module schedules it, exactly like
 * `domain/subscribe/purge.ts` does for the other four retention sweeps, and must not grow a
 * `DELETE` of its own. Read that migration's header before touching this file: a `window-*`
 * idempotency key (migration 0100) is claimed FOREVER for its `kind`, and this is the one purge
 * that can undo that guarantee if it deletes the wrong row.
 *
 * ONE CLOCK (CLAUDE.md §3, `docs/lessons.md` 2026-09-10): every `jobs` timestamp
 * (`run_after`/`locked_at`/`completed_at`) is written from the INJECTED clock (`jobs/queue.ts`),
 * never SQL `now()`. `at`, when given, is that SAME clock's current time, so the sweep's cutoff
 * can never disagree with the rows it reads — including a row that just completed in the SAME
 * tick (the reaper-alert case this fixes). Omitted, the SQL function's own `p_now DEFAULT now()`
 * applies, for a caller with no application clock to hand (an ops script; `jobs-retention.test.ts`'s
 * direct SQL-semantics cases, which control `completed_at` with raw `now() - interval` and need
 * no injected clock at all).
 */
import type { Tx } from '../../db/pool.ts';

/**
 * `purgeIntervalMs` is the worker's CURRENT `PURGE_INTERVAL_MS` — always the live config value,
 * never a value read back from any row — because the whole point of the SQL function's
 * reinterpretation is to ask "could TODAY's scheduler, with TODAY's interval, ever recompute this
 * window number again", not "what did the interval used to be".
 */
export async function purgeExpiredJobs(
  tx: Tx, ttlDays: number, purgeIntervalMs: number, at?: Date,
): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(
        `SELECT purge_expired_jobs(make_interval(days => $1), $2, $3) AS n`,
        [ttlDays, purgeIntervalMs, at])
    : await tx.query<{ n: number }>(
        `SELECT purge_expired_jobs(make_interval(days => $1), $2) AS n`,
        [ttlDays, purgeIntervalMs]);
  return r.rows[0]?.n ?? 0;
}
