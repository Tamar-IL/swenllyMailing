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
 */
import type { Logger } from '../lib/logger.ts';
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
  workerId: string;
  batchSize: number;
  idleMs: number;
  sleep: (ms: number) => Promise<void>;
}): Worker {
  const { queue, handlers, logger, workerId, batchSize } = options;
  let running = false;
  let loop: Promise<void> | null = null;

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
      await queue.complete(job.id);
      log.debug('job.done');
    } catch (err) {
      const retryAfterMs = isProviderError(err) && err.retryable ? err.retryAfterMs : null;
      await queue.fail(job, err, retryAfterMs);
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'job.failed');
    }
  }

  async function tick(): Promise<number> {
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
            if (n === 0) await options.sleep(options.idleMs);
          } catch (err) {
            logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker.tick_failed');
            await options.sleep(options.idleMs);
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
