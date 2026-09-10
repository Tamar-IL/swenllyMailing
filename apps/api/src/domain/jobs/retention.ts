/**
 * apps/api/src/domain/jobs/retention.ts — the `jobs` table's own retention (fix-round-4 follow-
 * up, `docs/progress.md`: "jobs table has no retention").
 *
 * The definition of "expired" is the SQL function in `db/migrations/0122_jobs_retention.sql` —
 * this module schedules it, exactly like `domain/subscribe/purge.ts` does for the other four
 * retention sweeps, and must not grow a `DELETE` of its own. Read that migration's header before
 * touching this file: a `window-*` idempotency key (migration 0100) is claimed FOREVER for its
 * `kind`, and this is the one purge that can undo that guarantee if it deletes the wrong row.
 */
import type { Tx } from '../../db/pool.ts';

/**
 * `purgeIntervalMs` is the worker's CURRENT `PURGE_INTERVAL_MS` — always the live config value,
 * never a value read back from any row — because the whole point of the SQL function's
 * reinterpretation is to ask "could TODAY's scheduler, with TODAY's interval, ever recompute this
 * window number again", not "what did the interval used to be".
 */
export async function purgeExpiredJobs(tx: Tx, ttlDays: number, purgeIntervalMs: number): Promise<number> {
  const r = await tx.query<{ n: number }>(
    `SELECT purge_expired_jobs(make_interval(days => $1), $2) AS n`,
    [ttlDays, purgeIntervalMs]);
  return r.rows[0]?.n ?? 0;
}
