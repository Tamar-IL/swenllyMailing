/**
 * apps/api/src/jobs/queue.ts — the Postgres-backed queue (architecture §1, §7.4).
 *
 * Why Postgres and not Redis: **transactional enqueue**. The state change and the job that acts
 * on it commit together, so a crash can never leave "subscriber activated but welcome never
 * queued". That is the outbox pattern, and it is the reason `enqueue` takes a `Tx` rather than
 * opening its own connection — a caller who cannot pass a transaction is telling you the enqueue
 * is not atomic with the thing it follows.
 *
 * Claiming is `FOR UPDATE SKIP LOCKED` against the `jobs_ready` partial index, so N workers
 * share one table without blocking each other.
 *
 * `run_after` is always written from the injected clock, never from SQL `now()`: a test with a
 * controllable clock must be able to reason about when a retry becomes claimable.
 *
 * THE LEASE (decision E2). `claim` COMMITS immediately — the row lock taken by
 * `FOR UPDATE SKIP LOCKED` is gone the moment the claim transaction ends, and the handler then
 * runs with no database lock at all. That is what keeps a provider round trip out of a lock, and
 * it is also why worker liveness is NOT observable from the database: after the claim commits,
 * `SKIP LOCKED` says nothing about whether the process that took the row still exists. So a job
 * that dies with the process stays `running` forever, and a `send_broadcast` that does it wedges
 * its broadcast in `sending`.
 *
 * The fix is a LEASE, not a heartbeat: `locked_at` is when the lease was taken, and
 * `reapStale()` returns a job whose lease has aged past `JOB_STALE_AFTER_MS` to `queued`. A
 * heartbeat was considered and rejected — it needs a timer per in-flight job writing to the same
 * row the handler is working from, it adds a failure mode of its own (a busy event loop stops the
 * heartbeat while the job is perfectly healthy), and the sweep would still have to be
 * "last beat older than X", which is a lease with extra machinery. Every handler here is bounded
 * and short by design (`send_broadcast` sends at most one batch and re-enqueues itself), so
 * elapsed time is a sound signal.
 *
 * A lease can still be WRONG — a slow provider call can outlive it. `lockedBy` is therefore a
 * fencing token: see `JobRecord.lockedBy`.
 */
import type { Db, Tx } from '../db/pool.ts';
import type { Clock } from '../lib/clock.ts';

export type JobKind =
  // FT-2 Phase 1a: parse an uploaded/pasted contact file; commit a ready batch in chunks; the
  // staged / held / tombstone retention sweeps.
  | 'import_parse'
  | 'import_commit'
  | 'purge_import_rows'
  /** The account may invite from now on: run the imports the owner clicked while it could not. */
  | 'release_held_imports'
  /** FT-2 Phase 4: assistant conversations past ASSISTANT_CONVERSATION_RETENTION_DAYS (`domain/assistant/retention.ts`). */
  | 'purge_assistant_conversations'
  | 'process_inbound'
  | 'send_mail'
  | 'deliver_file'
  // Phase 4. `send_broadcast` re-enqueues itself for the next daily window (F6), so one broadcast
  // is a chain of short jobs rather than one long-running one.
  | 'send_broadcast'
  /** FT-2 Phase 2: one test message to the owner's own verified address (`domain/testsend`). */
  | 'send_owner_test'
  | 'apply_delivery_event'
  /** Platform-to-owner mail: the link-free reset and verification codes (Phase 3). */
  | 'send_dashboard_mail'
  /** "N people joined in the last hour": counted when the hour is over. */
  | 'new_subscribers_notice'
  | 'purge_pending_subscribers'
  | 'purge_raw_inbound'
  | 'purge_webhook_nonces'
  // E4. The AC-S4 send log has a clock of its own; `purge_outbound_sends` runs it.
  | 'purge_outbound_sends'
  // RT4-07 (fix round 7B): `rate_counters` retention — migration 0009 defined the SQL function,
  // nothing scheduled it until now (`jobs/handlers/purge.ts#purgeRateCountersHandler`).
  | 'purge_rate_counters'
  /** D9: the owner's daily digest — scheduled by `domain/digest/schedule.ts`, one per tenant per
   *  Asia/Jerusalem local calendar day (migration 0130's `digest-%` idempotency index). */
  | 'send_owner_digest'
  // Fix-round-4 follow-up: the `jobs` table's own retention (`docs/progress.md`).
  | 'purge_jobs'
  // S-6 (critic)/§5 advisor memo: the delivery-lane canary — see `domain/delivery/canary.ts`.
  | 'lane_canary'
  // S-3 (`docs/review/25-critic.md`): operator alerting. `send_operator_alert` writes the audit
  // row and sends the optional email; `post_operator_webhook` is its own job (never called
  // inline) so a webhook failure retries independently and never re-sends the operator mail.
  | 'send_operator_alert'
  | 'post_operator_webhook'
  // Drive connection tier (architecture §2.5/§5.3).
  | 'revoke_storage_credential'
  | 'customer_credential_check'
  | 'purge_oauth_authorizations'
  // Subscription billing (`docs/06-prd-subscription-billing.md` §5.1): one tenant's due step —
  // renewal charge, dunning retry, trial expiry, or the 30-day → CANCELED step.
  | 'billing_renew'
  /** One outgoing webhook (`domain/webhooks/deliver.ts`). Runs in the worker's side lane. */
  | 'deliver_webhook'
  /** The webhook log past 30 days, and the API's stored answers past a day. */
  | 'purge_api_records'
  // Sign-up forms: decide about one request (mail it or drop it), and let a confirmed person into a group a scheduled mailing was holding.
  | 'process_form_signup'
  | 'join_form_groups'
  | 'sync_preference_groups'
  | 'credit_form_yes';

export type JobRecord = {
  id: string;
  kind: JobKind;
  tenantId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  /**
   * The lease holder written by `claim`. It is the FENCING TOKEN (E2): `complete` and `fail` only
   * act on a row still held by this worker, so a worker the reaper has already given up on cannot
   * write over the run that replaced it.
   */
  lockedBy: string;
};

export type EnqueueSpec = {
  kind: JobKind;
  tenantId?: string | null;
  payload?: Record<string, unknown>;
  /** Unique among queued/running jobs of this kind — the enqueue-once key (`jobs_idempotency`). */
  idempotencyKey?: string | null;
  /** Pacing (§4.2) lives here: a delay in ms from the clock's now. */
  delayMs?: number;
  maxAttempts?: number;
};

/**
 * Enqueue inside the caller's transaction. Returns the job id, or `null` when an identical job
 * is already queued or running — the idempotency index made this call a no-op, which is the
 * intended outcome and not an error.
 */
export async function enqueue(tx: Tx, clock: Clock, spec: EnqueueSpec): Promise<string | null> {
  const runAfter = new Date(clock.epochMs() + (spec.delayMs ?? 0));
  const res = await tx.query<{ id: string }>(
    `INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, run_after, max_attempts)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      spec.kind, spec.tenantId ?? null, JSON.stringify(spec.payload ?? {}),
      spec.idempotencyKey ?? null, runAfter, spec.maxAttempts ?? 6,
    ],
  );
  return res.rows[0]?.id ?? null;
}

/** Exponential backoff with a ceiling: 1s, 2s, 4s, 8s, 16s, 32s, capped at 5 minutes. */
export const backoffMs = (attempts: number): number => Math.min(1000 * 2 ** Math.max(0, attempts - 1), 300_000);

export type Queue = {
  enqueue: (tx: Tx, spec: EnqueueSpec) => Promise<string | null>;
  /** Enqueue on its own system connection. Only for work that follows no state change. */
  enqueueStandalone: (spec: EnqueueSpec) => Promise<string | null>;
  /** `except` leaves out the kinds that have a lane of their own, `only` takes just a lane's; without them, everything. */
  claim: (batchSize: number, workerId: string, except?: readonly JobKind[], only?: readonly JobKind[]) => Promise<JobRecord[]>;
  /** Back to `queued` until that time, without spending an attempt (Shabbat and festivals). */
  hold: (job: JobRecord, until: Date) => Promise<boolean>;
  /** For the webhook lane: accounts take turns, and none holds more than its share. */
  claimFairly: (spec: FairClaim, workerId: string) => Promise<JobRecord[]>;
  /** Returns false when the lease was already taken away — the write was fenced off, not applied. */
  complete: (job: JobRecord) => Promise<boolean>;
  fail: (job: JobRecord, error: unknown, retryAfterMs: number | null) => Promise<boolean>;
  /**
   * The provider said wait: back to `queued` WITHOUT spending an attempt. The wait grows with each refusal (up to an hour,
   * or the provider's own `retry-after` when longer), and after `DEFER_LIMIT_MS` of refusals the job is `dead`, not looping.
   */
  defer: (job: JobRecord, error: unknown, retryAfterMs: number | null) => Promise<'deferred' | 'dead' | 'lost'>;
  /**
   * E2: return every `running` job whose lease is older than `staleAfterMs` to `queued`, and
   * retire the ones that have no attempts left. Safe to call from any worker at any time.
   */
  reapStale: (staleAfterMs: number) => Promise<ReapResult>;
  /** Jobs that are claimable right now. Used by the test harness to know when to stop. */
  readyCount: () => Promise<number>;
  stats: () => Promise<Record<string, number>>;
};

const DEFER_LIMIT_MS = 14 * 86_400_000;

/** How long to wait after the `n`th refusal in a row. The first one is the provider's own word. */
export function deferDelayMs(retryAfterMs: number | null, n: number): number {
  const asked = Math.max(1000, retryAfterMs ?? 60_000);
  const floor = n <= 1 ? 0 : Math.min(60_000 * 2 ** (n - 2), 3_600_000);
  return Math.min(Math.max(asked, floor), 86_400_000);
}

/**
 * The accounts with something ready take turns: each account's oldest, then each account's second. One account never has more
 * than `perTenant` running, over all workers, nor starts more than `perMinute` in a minute, so ten thousand people removed in
 * one click arrive at the owner's server as a stream and not as a wall, and nobody else waits for them.
 */
export type FairClaim = { kind: 'deliver_webhook'; free: number; perTenant: number; perMinute: number };

/** What one sweep did. `dead` are the stale jobs whose attempt budget was already spent. */
export type ReapResult = { requeued: number; dead: number };

/** The reason string a reclaimed job carries in `last_error`, so the dashboard can say why. */
export const STALE_LEASE_ERROR = 'StaleLease: the worker holding this job stopped reporting';

type ClaimedRow = {
  id: string; kind: JobKind; tenant_id: string | null; payload: Record<string, unknown>; attempts: number; max_attempts: number; locked_by: string;
};
const toRecord = (r: ClaimedRow): JobRecord => ({ id: r.id, kind: r.kind, tenantId: r.tenant_id, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts, lockedBy: r.locked_by });

export function createQueue(db: Db, clock: Clock): Queue {
  return {
    enqueue: (tx, spec) => enqueue(tx, clock, spec),

    enqueueStandalone: (spec) => db.withSystem((tx) => enqueue(tx, clock, spec)),

    claim: (batchSize, workerId, except, only) => db.withSystem(async (tx) => {
      const res = await tx.query<ClaimedRow>(
        `WITH claimed AS (
           SELECT id FROM jobs
            WHERE state = 'queued' AND run_after <= $1
              AND ($4::text[] IS NULL OR kind <> ALL($4::text[]))
              AND ($5::text[] IS NULL OR kind = ANY($5::text[]))
            -- Confirmations and notices go ahead of mailings: at a new window they take their share first.
            ORDER BY (kind = 'send_broadcast'), run_after, id
            FOR UPDATE SKIP LOCKED
            LIMIT $2
         )
         UPDATE jobs j
            SET state = 'running', attempts = j.attempts + 1, locked_at = $1, locked_by = $3
           FROM claimed c
          WHERE j.id = c.id
        RETURNING j.id, j.kind, j.tenant_id, j.payload, j.attempts, j.max_attempts, j.locked_by`,
        [new Date(clock.epochMs()), batchSize, workerId, except ?? null, only ?? null],
      );
      return res.rows.map(toRecord);
    }),

    hold: (job, until) => db.withSystem(async (tx) => ((await tx.query(
      `UPDATE jobs SET state = 'queued', run_after = $3, attempts = GREATEST(attempts - 1, 0), locked_at = NULL, locked_by = NULL
        WHERE id = $1 AND locked_by = $2 AND state = 'running'`, [job.id, job.lockedBy, until])).rowCount ?? 0) > 0),

    claimFairly: ({ kind, free, perTenant, perMinute }, workerId) => db.withSystem(async (tx) => {
      const now = clock.epochMs();
      // One claimer at a time: two that look together choose the same jobs, and the second gets nothing while there is work.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('jobs:fair:' || $1))`, [kind]);
      // The kind is written into the text, not passed: the partial indexes of 0408 are found by it.
      const mine = `kind = '${kind}'`;
      const res = await tx.query<ClaimedRow>(
        `WITH RECURSIVE t AS (
           (SELECT tenant_id FROM jobs WHERE ${mine} AND state = 'queued' ORDER BY tenant_id LIMIT 1)
           UNION ALL
           SELECT (SELECT j.tenant_id FROM jobs j WHERE j.${mine} AND j.state = 'queued' AND j.tenant_id > t.tenant_id ORDER BY j.tenant_id LIMIT 1) FROM t WHERE t.tenant_id IS NOT NULL
         ), busy AS (SELECT tenant_id, count(*) AS n FROM jobs WHERE ${mine} AND state = 'running' GROUP BY tenant_id),
         next AS (
           SELECT q.id FROM t LEFT JOIN busy b ON b.tenant_id = t.tenant_id
             CROSS JOIN LATERAL (SELECT count(*) AS n FROM (SELECT 1 FROM jobs d WHERE d.${mine} AND d.tenant_id = t.tenant_id AND d.completed_at > $4 LIMIT $6) x) done
             CROSS JOIN LATERAL (
               SELECT w.id, w.run_after, coalesce(b.n, 0) + row_number() OVER (ORDER BY w.run_after, w.id) AS turn
                 FROM (SELECT j.id, j.run_after FROM jobs j WHERE j.${mine} AND j.state = 'queued' AND j.tenant_id = t.tenant_id AND j.run_after <= $1
                        ORDER BY j.run_after, j.id LIMIT greatest(0, least($5, $6 - done.n) - coalesce(b.n, 0))) w) q
            WHERE t.tenant_id IS NOT NULL ORDER BY q.turn, q.run_after, q.id LIMIT $2)
         UPDATE jobs j SET state = 'running', attempts = j.attempts + 1, locked_at = $1, locked_by = $3
           FROM next WHERE j.id = next.id AND j.state = 'queued'
        RETURNING j.id, j.kind, j.tenant_id, j.payload, j.attempts, j.max_attempts, j.locked_by`,
        [new Date(now), free, workerId, new Date(now - 60_000), perTenant, perMinute]);
      return res.rows.map(toRecord);
    }),

    // `AND state='running' AND locked_by=$n` is the fence. Without it, a worker the reaper gave up
    // on could come back and mark `done` a job another worker is part-way through — the classic
    // lease race, and here it would mean a broadcast reported complete with recipients unsent.
    complete: (job) => db.withSystem(async (tx) => {
      const r = await tx.query(
        `UPDATE jobs SET state='done', completed_at=$2, locked_at=NULL, locked_by=NULL
          WHERE id=$1 AND state='running' AND locked_by=$3`,
        [job.id, new Date(clock.epochMs()), job.lockedBy]);
      return (r.rowCount ?? 0) > 0;
    }),

    fail: (job, error, retryAfterMs) => db.withSystem(async (tx) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const exhausted = job.attempts >= job.maxAttempts;
      if (exhausted) {
        // `dead` rather than `failed`: a job nobody will retry is an operational fact the
        // dashboard must be able to surface, not a silent drop.
        const r = await tx.query(
          `UPDATE jobs SET state='dead', last_error=$2, locked_at=NULL, locked_by=NULL, completed_at=$3
            WHERE id=$1 AND state='running' AND locked_by=$4`,
          [job.id, message.slice(0, 2000), new Date(clock.epochMs()), job.lockedBy]);
        return (r.rowCount ?? 0) > 0;
      }
      const delay = retryAfterMs ?? backoffMs(job.attempts);
      const r = await tx.query(
        `UPDATE jobs SET state='queued', last_error=$2, run_after=$3, locked_at=NULL, locked_by=NULL
          WHERE id=$1 AND state='running' AND locked_by=$4`,
        [job.id, message.slice(0, 2000), new Date(clock.epochMs() + delay), job.lockedBy]);
      return (r.rowCount ?? 0) > 0;
    }),

    defer: (job, error, retryAfterMs) => db.withSystem(async (tx) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const now = new Date(clock.epochMs());
      const row = (await tx.query<{ deferrals: number; deferred_since: Date | null }>(
        `SELECT deferrals, deferred_since FROM jobs WHERE id = $1 AND state = 'running' AND locked_by = $2 FOR UPDATE`,
        [job.id, job.lockedBy])).rows[0];
      if (!row) return 'lost';
      const since = row.deferred_since ?? now;
      if (now.getTime() - since.getTime() > DEFER_LIMIT_MS) {
        await tx.query(`UPDATE jobs SET state='dead', last_error=$2, locked_at=NULL, locked_by=NULL, completed_at=$3 WHERE id=$1`,
          [job.id, message.slice(0, 2000), now]);
        return 'dead';
      }
      const n = row.deferrals + 1;
      await tx.query(
        `UPDATE jobs SET state='queued', last_error=$2, run_after=$3, locked_at=NULL, locked_by=NULL,
                attempts = GREATEST(attempts - 1, 0), deferrals = $4, deferred_since = $5 WHERE id=$1`,
        [job.id, message.slice(0, 2000), new Date(now.getTime() + deferDelayMs(retryAfterMs, n)), n, since]);
      return 'deferred';
    }),

    /**
     * E2, the sweep. Two statements rather than one, because the two outcomes are different
     * facts and collapsing them would hide the second:
     *
     *   1. attempts spent  ⇒ `dead`, exactly as `fail` would have done. `max_attempts` is
     *      respected here or a job that kills its worker every time would be reclaimed forever.
     *   2. attempts left   ⇒ back to `queued` WITH `attempts` PRESERVED. The reclaim is not
     *      itself a new attempt; the next `claim` increments, so the budget still shrinks by
     *      exactly one per run and a crash-loop terminates.
     *
     * `run_after` gets the same backoff `fail` uses — `backoffMs`, expressed in SQL because the
     * sweep is one statement over many rows with different `attempts`. A crash is usually the
     * environment, but it can also be the job (an OOM on a poison payload), and an immediate
     * re-claim would spin.
     *
     * `locked_by` is cleared, which is what fences the old holder off (see `complete`).
     */
    reapStale: (staleAfterMs) => db.withSystem(async (tx) => {
      const now = new Date(clock.epochMs());
      const deadline = new Date(clock.epochMs() - staleAfterMs);

      const dead = await tx.query(
        `UPDATE jobs
            SET state='dead', last_error=$3, locked_at=NULL, locked_by=NULL, completed_at=$2
          WHERE state='running' AND locked_at IS NOT NULL AND locked_at <= $1
            AND attempts >= max_attempts`,
        [deadline, now, STALE_LEASE_ERROR]);

      // One statement per row would be simpler to read; one statement for all of them is what
      // makes the sweep atomic with respect to a second worker running it at the same instant.
      const requeued = await tx.query(
        `UPDATE jobs
            SET state='queued', last_error=$3, locked_at=NULL, locked_by=NULL,
                run_after = $2::timestamptz
                            + make_interval(secs => least(2 ^ greatest(0, attempts - 1), 300))
          WHERE state='running' AND locked_at IS NOT NULL AND locked_at <= $1
            AND attempts < max_attempts`,
        [deadline, now, STALE_LEASE_ERROR]);

      return { requeued: requeued.rowCount ?? 0, dead: dead.rowCount ?? 0 };
    }),

    readyCount: () => db.withSystem(async (tx) => {
      const r = await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM jobs WHERE state='queued' AND run_after <= $1`,
        [new Date(clock.epochMs())]);
      return Number(r.rows[0]?.n ?? '0');
    }),

    stats: () => db.withSystem(async (tx) => {
      const r = await tx.query<{ state: string; n: string }>(
        `SELECT state::text AS state, count(*)::text AS n FROM jobs GROUP BY state`);
      return Object.fromEntries(r.rows.map((row) => [row.state, Number(row.n)]));
    }),
  };
}
