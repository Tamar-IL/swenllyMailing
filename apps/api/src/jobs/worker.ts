/**
 * apps/api/src/jobs/worker.ts — the job loop.
 *
 * Two entry points on purpose:
 *   - `start()` runs forever, for `ROLE=worker|both`;
 *   - `drain()` runs until nothing is claimable and returns, which is what an acceptance test
 *     calls after delivering a webhook. `drain` is the reason tests need no timers: the whole
 *     async pipeline is deterministic once "run everything that is ready" is a callable step.
 *
 * A handler failure never kills the loop. Retryable provider errors go back on the queue with
 * backoff (or the provider's own `retryAfter`); everything else burns an attempt and eventually
 * lands in `dead`, where the dashboard can see it.
 *
 * A process death is NOT a handler failure — nothing runs to put the job back — so every tick
 * first sweeps expired leases (E2). It runs here rather than as a `reap_stale_jobs` job on
 * purpose: a reaper that is itself a queued job cannot reclaim itself, and the one job you most
 * need after a crash is the one you would have lost.
 */
import type { Logger } from '../lib/logger.ts';
import type { Clock } from '../lib/clock.ts';
import { isProviderError } from '../lib/errors.ts';
import type { JobKind, JobRecord, Queue } from './queue.ts';

export type JobHandler = (job: JobRecord) => Promise<void>;
export type JobHandlers = Partial<Record<JobKind, JobHandler>>;

export type Worker = {
  /** One pass: claim a batch and run it. Returns how many jobs ran. */
  tick: () => Promise<number>;
  /** Run until nothing is claimable. `maxPasses` stops a handler that re-enqueues itself. */
  drain: (maxPasses?: number) => Promise<number>;
  start: () => void;
  stop: () => Promise<void>;
};

export function createWorker(options: {
  queue: Queue;
  handlers: JobHandlers;
  logger: Logger;
  clock: Clock;
  workerId: string;
  batchSize: number;
  idleMs: number;
  /** E2: how long a `running` job may hold its lease before another worker may reclaim it. */
  staleAfterMs: number;
}): Worker {
  const { queue, handlers, logger, clock, workerId, batchSize, staleAfterMs } = options;
  let running = false;
  let loop: Promise<void> | null = null;
  // The sweep is a cheap indexed UPDATE, but at `idleMs` = 250 an unthrottled one is four
  // pointless statements a second on an idle deployment. Quarter of the lease is soon enough:
  // the worst case it adds to a reclaim is a quarter of `staleAfterMs`.
  const sweepEveryMs = Math.max(1000, Math.floor(staleAfterMs / 4));
  let lastSweepAt = Number.NEGATIVE_INFINITY;

  async function runOne(job: JobRecord): Promise<void> {
    const log = logger.child({ jobId: job.id, jobKind: job.kind, tenantId: job.tenantId, attempt: job.attempts });
    const handler = handlers[job.kind];
    if (!handler) {
      // An unroutable job is a deployment error, not a data error. Burn attempts so it lands in
      // `dead` and is visible, rather than spinning forever.
      await queue.fail(job, new Error(`no handler registered for job kind ${job.kind}`), null);
      log.error('job.no_handler');
      return;
    }
    try {
      await handler(job);
      // A false here means the reaper decided this worker was gone and gave the job to someone
      // else while the handler was still running. The work may well have been done twice — every
      // handler is idempotent, which is what makes that survivable — but the row is no longer
      // ours to close, and saying so is how a too-short lease becomes visible instead of silent.
      if (!(await queue.complete(job))) log.warn('job.lease_lost');
      else log.debug('job.done');
    } catch (err) {
      const retryAfterMs = isProviderError(err) && err.retryable ? err.retryAfterMs : null;
      if (!(await queue.fail(job, err, retryAfterMs))) log.warn('job.lease_lost');
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'job.failed');
    }
  }

  /** Reclaim what a dead process left behind, at most once per `sweepEveryMs`. */
  async function sweep(): Promise<void> {
    if (clock.epochMs() - lastSweepAt < sweepEveryMs) return;
    lastSweepAt = clock.epochMs();
    const { requeued, dead } = await queue.reapStale(staleAfterMs);
    if (requeued > 0 || dead > 0) logger.warn({ requeued, dead, staleAfterMs }, 'worker.reaped_stale_jobs');
  }

  async function tick(): Promise<number> {
    await sweep();
    const jobs = await queue.claim(batchSize, workerId);
    // Sequential on purpose: at MVP volume the queue is not the bottleneck, and serial execution
    // makes a failing acceptance test reproduce in the order the log shows.
    for (const job of jobs) await runOne(job);
    return jobs.length;
  }

  return {
    tick,

    async drain(maxPasses = 100) {
      let total = 0;
      for (let pass = 0; pass < maxPasses; pass++) {
        const n = await tick();
        if (n === 0) return total;
        total += n;
      }
      throw new Error(`worker.drain: still claiming jobs after ${maxPasses} passes — a handler is re-enqueueing itself`);
    },

    start() {
      if (running) return;
      running = true;
      loop = (async () => {
        while (running) {
          try {
            const n = await tick();
            if (n === 0) await clock.sleep(options.idleMs);
          } catch (err) {
            logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker.tick_failed');
            await clock.sleep(options.idleMs);
          }
        }
      })();
    },

    async stop() {
      running = false;
      await loop?.catch(() => {});
      loop = null;
    },
  };
}
