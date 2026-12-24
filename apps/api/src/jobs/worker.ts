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
 *
 * C-2 (critic, `docs/review/25-critic.md`): the four retention purge kinds sit BESIDE the reaper,
 * for the identical reason — "implemented is not wired" (CLAUDE.md §3): a scheduler that only
 * exists as a job nobody enqueues is not a scheduler. Every tick enqueues each purge kind at most
 * once per `PURGE_INTERVAL_MS` window, keyed by an idempotency key derived from the window index
 * (`window-<floor(now / interval)>`) rather than a fixed string — every worker process computing
 * "now" independently lands on the SAME window index and therefore the SAME idempotency key, so
 * the database's unique index over `(kind, idempotency_key)` — not this function, and not the
 * in-memory throttle below (`lastPurgeCheckAt`, a pure write-avoidance optimization) — is what
 * makes "enqueue once per kind per window" a property of the database under any number of workers.
 *
 * That index is `jobs_idempotency_window_forever` (migration 0100), NOT the older
 * `jobs_idempotency` (0004). `jobs_idempotency` only holds while a row is `queued`/`running` — it
 * enforces "not already pending", which is exactly the right rule for a key like
 * `send_broadcast:<id>:remaining:<n>` that MUST become reusable once its job is `done` (see
 * `jobs/handlers/sendBroadcast.ts`), but it is the WRONG rule for a `window-*` key: this scheduler
 * was found (orchestrator-diagnosed, see `docs/lessons.md`) re-enqueueing a window up to ~5x,
 * because the very first purge job to finish freed its key for the next quarter-window check to
 * reuse. `jobs_idempotency_window_forever` has no state predicate at all, so a `window-*` key stays
 * claimed for its `kind` FOREVER, independent of whether the job it named ever completes. Anything
 * that schedules itself with a `window-<n>`-prefixed key inherits this "once, ever" guarantee for
 * free; anything that needs "once while pending, reusable once done" must use a differently-shaped
 * key, exactly as every non-purge call site already does.
 */
import { writeFile } from 'node:fs/promises';
import type { Logger } from '../lib/logger.ts';
import type { Clock } from '../lib/clock.ts';
import { HeldUntil, isProviderError, PermanentError, ProviderSuspendedError, RateLimitedError, TransientError } from '../lib/errors.ts';
import { PacedShare } from '../domain/delivery/lanes.ts';
import type { FairClaim, JobKind, JobRecord, Queue } from './queue.ts';
import { raiseOperatorAlertStandalone } from '../domain/alerts/alerts.ts';

const MAIL_KINDS: ReadonlySet<JobKind> = new Set<JobKind>(['send_mail', 'send_dashboard_mail', 'send_owner_test', 'send_operator_alert']);
/**
 * A person is waiting for these: their "כן", their file request, a code. They have a loop of their own, so they never
 * stand behind other businesses' mailing batches. Metering is unchanged: every message is counted as it leaves.
 */
export const REPLY_KINDS: readonly JobKind[] = ['process_inbound', 'process_form_signup', 'deliver_file', ...MAIL_KINDS];

export type JobHandler = (job: JobRecord) => Promise<void>;
export type JobHandlers = Partial<Record<JobKind, JobHandler>>;

export type Worker = {
  /** One pass: claim a batch and run it. Returns how many jobs ran. */
  tick: () => Promise<number>;
  /** Run until nothing is claimable. `maxPasses` stops a handler that re-enqueues itself. */
  drain: (maxPasses?: number) => Promise<number>;
  start: () => void;
  stop: () => Promise<void>;
  /** S-7: `epochMs` of the last completed `tick()`, or `null` before the first one — `/healthz`
   *  reports this when `ROLE` includes `worker`, so an operator can see the loop is actually
   *  turning, not just that the process exists. */
  lastTickAt: () => number | null;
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
  /** C-2: the four (five, with `purge_jobs`) retention purge kinds, enqueued on this interval.
   *  Omit/`0` to schedule none — every acceptance test that does not care about retention need
   *  not pay for it. */
  purgeIntervalMs?: number;
  purgeKinds?: readonly JobKind[];
  /**
   * D9: how often the tick checks "is any tenant due for today's digest" — see
   * `domain/digest/schedule.ts`'s header for why this cannot be a `window-*`-style single global
   * interval the way the purge kinds above are (the digest's window is a PER-TENANT local hour,
   * not one shared platform-wide index). Omit/`0` to schedule none, same convention as
   * `purgeIntervalMs`.
   */
  digestCheckIntervalMs?: number;
  scheduleDigests?: (now: Date) => Promise<void>;
  /** Subscription billing: the same tick-driven throttle as the digest, its own interval
   *  (`BILLING_CHECK_INTERVAL_MS`). Omit/`0` schedules none — and `app.ts` omits it entirely
   *  when `BILLING_ENABLED=false`, so a deployment that does not bill never charges. */
  /** Automation sweep; `0`/absent = never. */
  automationCheckIntervalMs?: number;
  sweepAutomations?: (now: Date) => Promise<void>;
  billingCheckIntervalMs?: number;
  scheduleBilling?: (now: Date) => Promise<void>;
  /** Finds work that says it is going on but has no job, and restarts it. `0`/absent = never. */
  rescueCheckIntervalMs?: number;
  rescueStalled?: (now: Date) => Promise<void>;
  /**
   * S-6 (critic): the delivery-lane canary rides the IDENTICAL window-keyed mechanism as the
   * purges above (migration 0100's "claimed forever" index is what makes "once per window" a
   * database property here too — see `schedulePurges`'s own comment) but on a SEPARATE interval
   * and a SEPARATE default-off switch, deliberately not folded into `purgeKinds`/
   * `purgeIntervalMs`. A purge sweep is silent (it only deletes expired rows); a canary performs
   * REAL provider calls with observable side effects — mail sent, a share granted, a link
   * minted — so it must never fire unless deliberately configured, the same "default off, an
   * operator turns it on" contract `INBOUND_AUTHRESULTS_VERIFIED`/`TRUST_PROXY` already use in
   * this codebase. Omit/`0` (the default) schedules none, which is what keeps every existing
   * test's fake-provider call counts (`outbound.sent.length` and friends) undisturbed.
   */
  canaryIntervalMs?: number;
  canaryKinds?: readonly JobKind[];
  /**
   * S-3 (`docs/review/25-critic.md`): alert an operator when the reaper reclaims a job (a worker
   * died mid-handler) or when a tick itself fails (almost always the database — `queue.claim`,
   * `reapStale` and `schedulePurges` are the only things a tick does before running handlers).
   * Omit to alert on neither, exactly like every existing test in this file that does not
   * exercise alerting. KNOWN RESIDUAL, stated plainly: this alert is ITSELF a DB-backed job
   * enqueue, so during a genuine, sustained database outage it cannot be delivered either — an
   * out-of-band health check (an external uptime monitor against `/healthz`) is the correct
   * complementary control for that window, and is out of this file's scope. What this DOES catch:
   * a transient blip whose very next tick succeeds enqueuing the alert, and any reaper activity
   * at all, which needs no live DB beyond the one `reapStale` already required to observe it.
   */
  alerts?: { windowSeconds: number };
  /**
   * Should-fix 2 (`docs/review/26-code-review-2.md`): a `ROLE=worker` container has NO HTTP
   * listener at all (`app.ts`'s `listen()` only calls `http.listen()` for `web`/`both`), so the
   * Dockerfile's HTTP-based `HEALTHCHECK` reports every worker container permanently unhealthy.
   * When set, every completed `tick()` touches this file (`scripts/docker-healthcheck.mjs` reads
   * its mtime) — see that script's header for why this is REAL wall-clock time, deliberately not
   * the injected clock: the reader is an external OS process (Docker's health-check subprocess)
   * with no concept of one, the same reasoning `domain/delivery/canary.ts` already uses for its
   * own `Date.now()` elapsed-time measurement. Omit (every existing test) to skip the write
   * entirely — this is a deploy-time concern, not a correctness one.
   */
  livenessFilePath?: string;
  /**
   * The kind that talks to servers we do not run. It has a loop of its own, so a customer's slow address (up to eight seconds
   * each) can never hold back a mailing or an unsubscribe, and a share per account, so it cannot hold back another customer's
   * either. `size` is this worker's; `perTenant` and `perMinute` are over all workers. `drain()` runs both lanes in turn.
   */
  sideLane?: { size: number } & Omit<FairClaim, 'free'>;
}): Worker {
  const { queue, handlers, logger, clock, workerId, batchSize, staleAfterMs } = options;
  const purgeIntervalMs = options.purgeIntervalMs ?? 0;
  const purgeKinds = options.purgeKinds ?? [];
  const digestCheckIntervalMs = options.digestCheckIntervalMs ?? 0;
  const canaryIntervalMs = options.canaryIntervalMs ?? 0;
  const canaryKinds = options.canaryKinds ?? [];
  const alertWindowSeconds = options.alerts?.windowSeconds;
  const livenessFilePath = options.livenessFilePath;
  // AWAITED (not fire-and-forget): a single small write to what is normally a tmpfs-backed path
  // is cheap enough to pay for every tick, and awaiting it is what makes "tick() returned" mean
  // "the liveness signal for this tick is durably visible" — load-bearing for the Docker
  // healthcheck reading it from an entirely separate process. Best-effort in the failure sense
  // only: caught and logged, never thrown, so a read-only /tmp in some exotic runtime degrades
  // the healthcheck signal, not the worker loop itself.
  const touchLiveness = async (): Promise<void> => {
    if (!livenessFilePath) return;
    try {
      await writeFile(livenessFilePath, String(Date.now()));
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err), livenessFilePath },
        'worker.liveness_write_failed');
    }
  };
  const lane = options.sideLane;
  let running = false;
  let sideLoop: Promise<void> | null = null;
  let replyLoop: Promise<void> | null = null;
  let loop: Promise<void> | null = null;
  // The sweep is a cheap indexed UPDATE, but at `idleMs` = 250 an unthrottled one is four
  // pointless statements a second on an idle deployment. Quarter of the lease is soon enough:
  // the worst case it adds to a reclaim is a quarter of `staleAfterMs`.
  const sweepEveryMs = Math.max(1000, Math.floor(staleAfterMs / 4));
  let lastSweepAt = Number.NEGATIVE_INFINITY;
  // C-2: checked at most this often — purely an optimization (see the file header: correctness
  // comes from the idempotency key, not from this throttle). A quarter of the window is the same
  // reasoning as the reaper's own sweep cadence above.
  const purgeCheckEveryMs = purgeIntervalMs > 0 ? Math.max(1000, Math.floor(purgeIntervalMs / 4)) : Infinity;
  let lastPurgeCheckAt = Number.NEGATIVE_INFINITY;
  // D9: no "/4" here — unlike the purge windows, "due" stays true for the rest of a tenant's local
  // day once it starts, so there is no analogous quarter-window re-check risk (migration 0100's
  // bug class) to guard against by checking MORE often than the configured interval; checking
  // less often just delays a digest by up to this many minutes past its configured hour.
  const digestCheckEveryMs = digestCheckIntervalMs > 0 ? digestCheckIntervalMs : Infinity;
  let lastDigestCheckAt = Number.NEGATIVE_INFINITY;
  const automationCheckIntervalMs = options.automationCheckIntervalMs ?? 0;
  let lastAutomationCheckAt = Number.NEGATIVE_INFINITY;
  const billingCheckIntervalMs = options.billingCheckIntervalMs ?? 0;
  let lastBillingCheckAt = Number.NEGATIVE_INFINITY;
  // S-6: same reasoning, independent clock — see the `canaryIntervalMs` option comment above.
  const canaryCheckEveryMs = canaryIntervalMs > 0 ? Math.max(1000, Math.floor(canaryIntervalMs / 4)) : Infinity;
  let lastCanaryCheckAt = Number.NEGATIVE_INFINITY;
  let lastTickAt: number | null = null;
  let lastRescueCheckAt = Number.NEGATIVE_INFINITY;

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
      if (err instanceof HeldUntil) {
        if (!(await queue.hold(job, err.until))) log.warn('job.lease_lost');
        else log.info({ until: err.until.toISOString() }, 'job.held');
        return;
      }
      const retryAfterMs = isProviderError(err) && err.retryable ? err.retryAfterMs : null;
      // A rate limit on mail is not a failure of the job: it waits, and spends no attempt.
      const paced = err instanceof PacedShare;
      if (paced || (MAIL_KINDS.has(job.kind) && (err instanceof RateLimitedError || err instanceof ProviderSuspendedError
        // An owner's own test send is not a person waiting: during an outage it ends `failed` and they press again.
        || (err instanceof TransientError && job.kind !== 'send_owner_test')))) {
        const outcome = await queue.defer(job, err, paced ? err.retryAfterMs : retryAfterMs);
        log.warn({ outcome }, 'job.deferred');
        if (outcome === 'dead') await alertDead(job);
        return;
      }
      if (!(await queue.fail(job, err, retryAfterMs))) log.warn('job.lease_lost');
      // A permanent error has its own alert (below, or a class-specific one): one failure pages once.
      else if (job.attempts >= job.maxAttempts && !(err instanceof PermanentError)) await alertDead(job);
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'job.failed');
      // S-3: a PermanentError means an adapter has given up on this lane for good — a config or
      // account-level problem no retry will fix (§3.2's own vocabulary: "never to TransientError,
      // which would retry a request that can never succeed"). Worth an operator's attention the
      // first time it happens, not just once buried in `dead` jobs nobody is watching.
      //
      // R16-4 / RT7-03: the alert carries the TYPED code and HTTP status only. `err.message` is
      // never serialised here -- this alert reaches `audit_log`, the operator mail and the webhook,
      // and a provider's own text can echo untrusted input. R16-5: skipped when a class-specific
      // alert already covered the same failure (`alerted`), so one failure pages once.
      if (err instanceof PermanentError && !err.alerted && alertWindowSeconds !== undefined) {
        await raiseOperatorAlertStandalone(queue, {
          class: 'provider.permanent_error', tenantId: job.tenantId,
          subject: `${err.provider} returned a permanent error on job kind ${job.kind}`,
          detail: { code: err.code, status: err.status, jobKind: job.kind },
        }, new Date(clock.epochMs()), alertWindowSeconds).catch((alertErr) => {
          log.warn({ err: alertErr instanceof Error ? alertErr.message : String(alertErr) }, 'worker.alert_failed');
        });
      }
    }
  }

  /** A job nobody will retry is told to the operator, not left in a table. */
  async function alertDead(job: JobRecord): Promise<void> {
    if (alertWindowSeconds === undefined || job.kind === 'send_operator_alert' || job.kind === 'post_operator_webhook') return;
    await raiseOperatorAlertStandalone(queue, {
      class: 'jobs.dead', tenantId: job.tenantId, subject: `a ${job.kind} job gave up and will not be retried`,
      detail: { jobKind: job.kind, jobId: job.id },
    }, new Date(clock.epochMs()), alertWindowSeconds).catch((err) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'worker.alert_failed');
    });
  }

  /** The safety net (`domain/jobs/rescue.ts`): same throttle as the automation sweep, and a failure must not stop the queue. */
  async function runRescue(): Promise<void> {
    const every = options.rescueCheckIntervalMs ?? 0;
    if (!options.rescueStalled || every <= 0) return;
    if (clock.epochMs() - lastRescueCheckAt < every) return;
    lastRescueCheckAt = clock.epochMs();
    await options.rescueStalled(new Date(clock.epochMs()));
  }

  /** Reclaim what a dead process left behind, at most once per `sweepEveryMs`. */
  async function sweep(): Promise<void> {
    if (clock.epochMs() - lastSweepAt < sweepEveryMs) return;
    lastSweepAt = clock.epochMs();
    const { requeued, dead } = await queue.reapStale(staleAfterMs);
    if (requeued > 0 || dead > 0) {
      logger.warn({ requeued, dead, staleAfterMs }, 'worker.reaped_stale_jobs');
      if (alertWindowSeconds !== undefined) {
        await raiseOperatorAlertStandalone(queue, {
          class: 'jobs.reaper_reclaimed', tenantId: null,
          subject: `the lease reaper reclaimed ${requeued} job(s) and retired ${dead} to dead`,
          detail: { requeued, dead, staleAfterMs },
        }, new Date(clock.epochMs()), alertWindowSeconds).catch((err) => {
          logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'worker.alert_failed');
        });
      }
    }
  }

  /**
   * C-2: enqueue each purge kind for the CURRENT window, at most once per `purgeCheckEveryMs`.
   * The window index — not the wall-clock timestamp — is the idempotency key, so every worker
   * process ticking within the same window computes the identical key and the database's unique
   * index (not this function) is what collapses N attempts into one row.
   */
  async function schedulePurges(): Promise<void> {
    if (purgeKinds.length === 0 || purgeIntervalMs <= 0) return;
    if (clock.epochMs() - lastPurgeCheckAt < purgeCheckEveryMs) return;
    lastPurgeCheckAt = clock.epochMs();
    const windowIndex = Math.floor(clock.epochMs() / purgeIntervalMs);
    for (const kind of purgeKinds) {
      const id = await queue.enqueueStandalone({ kind, idempotencyKey: `window-${windowIndex}` });
      if (id) logger.debug({ kind, windowIndex }, 'worker.purge_scheduled');
    }
  }

  /** D9: `scheduleDigests` (`domain/digest/schedule.ts`'s `scheduleOwnerDigests`) owns the actual
   *  per-tenant decision and the idempotency-key shape; this function is only the same
   *  tick-driven throttle `schedulePurges` uses above. */
  async function runDigestSchedule(): Promise<void> {
    if (!options.scheduleDigests || digestCheckIntervalMs <= 0) return;
    if (clock.epochMs() - lastDigestCheckAt < digestCheckEveryMs) return;
    lastDigestCheckAt = clock.epochMs();
    await options.scheduleDigests(new Date(clock.epochMs()));
  }

  /** Billing: identical throttle to `runDigestSchedule`; `domain/billing/schedule.ts` owns the
   *  per-account decision and the idempotency key. */
  async function runBillingSchedule(): Promise<void> {
    if (!options.scheduleBilling || billingCheckIntervalMs <= 0) return;
    if (clock.epochMs() - lastBillingCheckAt < billingCheckIntervalMs) return;
    lastBillingCheckAt = clock.epochMs();
    await options.scheduleBilling(new Date(clock.epochMs()));
  }

  /** Automations: who is due a step now (`domain/automations/service.ts`). A failed sweep must not stop the queue. */
  async function runAutomations(): Promise<void> {
    if (!options.sweepAutomations || automationCheckIntervalMs <= 0) return;
    if (clock.epochMs() - lastAutomationCheckAt < automationCheckIntervalMs) return;
    lastAutomationCheckAt = clock.epochMs();
    await options.sweepAutomations(new Date(clock.epochMs()));
  }

  /** S-6: identical mechanism to `schedulePurges`, own interval, own default-off switch — see
   *  the `canaryIntervalMs` option comment above for why this is not just `purgeKinds` with an
   *  extra entry. */
  async function scheduleCanaries(): Promise<void> {
    if (canaryKinds.length === 0 || canaryIntervalMs <= 0) return;
    if (clock.epochMs() - lastCanaryCheckAt < canaryCheckEveryMs) return;
    lastCanaryCheckAt = clock.epochMs();
    const windowIndex = Math.floor(clock.epochMs() / canaryIntervalMs);
    for (const kind of canaryKinds) {
      const id = await queue.enqueueStandalone({ kind, idempotencyKey: `window-${windowIndex}` });
      if (id) logger.debug({ kind, windowIndex }, 'worker.canary_scheduled');
    }
  }

  /** One pass over the replies and transactional mail. */
  async function replyTick(): Promise<number> {
    const jobs = await queue.claim(batchSize, workerId, undefined, REPLY_KINDS);
    for (const job of jobs) await runOne(job);
    return jobs.length;
  }

  /** Everything else (mailings, imports, sweeps): what does not have a loop of its own. */
  async function mainTick(): Promise<number> {
    await sweep();
    await schedulePurges();
    await runDigestSchedule();
    await runBillingSchedule();
    await runAutomations();
    await runRescue();
    await scheduleCanaries();
    const jobs = await queue.claim(batchSize, workerId, [...REPLY_KINDS, ...(lane ? [lane.kind] : [])]);
    // Sequential on purpose: at MVP volume the queue is not the bottleneck, and serial execution
    // makes a failing acceptance test reproduce in the order the log shows.
    for (const job of jobs) await runOne(job);
    lastTickAt = clock.epochMs();
    await touchLiveness();
    return jobs.length;
  }

  /** Both, replies first: what `drain()` and a test run. `start()` runs them side by side. */
  async function tick(): Promise<number> {
    const replies = await replyTick();
    return replies + await mainTick();
  }

  async function sideTick(): Promise<number> {
    if (!lane) return 0;
    const jobs = await queue.claimFairly({ ...lane, free: lane.size }, workerId);
    await Promise.all(jobs.map(runOne));
    return jobs.length;
  }

  /** A place is filled again the moment it is free: one slow address holds its own place and no other. */
  async function runLane(l: NonNullable<typeof lane>): Promise<void> {
    const inFlight = new Set<Promise<void>>();
    while (running) {
      let started = 0;
      try {
        const jobs = inFlight.size < l.size ? await queue.claimFairly({ ...l, free: l.size - inFlight.size }, workerId) : [];
        started = jobs.length;
        for (const job of jobs) {
          const p: Promise<void> = runOne(job).catch((err) => { logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker.side_job_failed'); }).finally(() => { inFlight.delete(p); });
          inFlight.add(p);
        }
      } catch (err) { logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker.side_tick_failed'); }
      if (started === 0) await Promise.race([clock.sleep(options.idleMs), ...inFlight]);
    }
    await Promise.all(inFlight);
  }

  async function runReplies(): Promise<void> {
    while (running) {
      try {
        if (await replyTick() === 0) await clock.sleep(options.idleMs);
      } catch (err) {
        logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker.reply_tick_failed');
        await clock.sleep(options.idleMs);
      }
    }
  }

  return {
    tick,
    lastTickAt: () => lastTickAt,

    async drain(maxPasses = 100) {
      let total = 0;
      for (let pass = 0; pass < maxPasses; pass++) {
        const n = await tick() + await sideTick();
        if (n === 0) return total;
        total += n;
      }
      throw new Error(`worker.drain: still claiming jobs after ${maxPasses} passes — a handler is re-enqueueing itself`);
    },

    start() {
      if (running) return;
      running = true;
      if (lane) sideLoop = runLane(lane);
      replyLoop = runReplies();
      loop = (async () => {
        while (running) {
          try {
            const n = await mainTick();
            if (n === 0) await clock.sleep(options.idleMs);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error({ err: message }, 'worker.tick_failed');
            // A tick does nothing but talk to the database before it reaches a handler (claim,
            // reapStale, schedulePurges) — see the `alerts` option's doc comment for the known
            // residual (this alert is itself DB-backed) and what it does and does not catch.
            if (alertWindowSeconds !== undefined) {
              await raiseOperatorAlertStandalone(queue, {
                class: 'worker.healthz_db_failure', tenantId: null,
                subject: 'the worker tick failed — almost always a database connectivity problem',
                detail: { error: message },
              }, new Date(clock.epochMs()), alertWindowSeconds).catch(() => {});
            }
            await clock.sleep(options.idleMs);
          }
        }
      })();
    },

    async stop() {
      running = false;
      await loop?.catch(() => {});
      await sideLoop?.catch(() => {});
      await replyLoop?.catch(() => {});
      sideLoop = null;
      replyLoop = null;
      loop = null;
    },
  };
}
