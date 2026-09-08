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
 */
import type { Db, Tx } from '../db/pool.ts';
import type { Clock } from '../lib/clock.ts';

export type JobKind =
  | 'process_inbound'
  | 'send_mail'
  | 'deliver_file'
  // Phase 4. `send_broadcast` re-enqueues itself for the next daily window (F6), so one broadcast
  // is a chain of short jobs rather than one long-running one.
  | 'send_broadcast'
  | 'apply_delivery_event'
  | 'purge_pending_subscribers'
  | 'purge_raw_inbound'
  | 'purge_webhook_nonces';

export type JobRecord = {
  id: string;
  kind: JobKind;
  tenantId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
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
  claim: (batchSize: number, workerId: string) => Promise<JobRecord[]>;
  complete: (id: string) => Promise<void>;
  fail: (job: JobRecord, error: unknown, retryAfterMs: number | null) => Promise<void>;
  /** Jobs that are claimable right now. Used by the test harness to know when to stop. */
  readyCount: () => Promise<number>;
  stats: () => Promise<Record<string, number>>;
};

export function createQueue(db: Db, clock: Clock): Queue {
  return {
    enqueue: (tx, spec) => enqueue(tx, clock, spec),

    enqueueStandalone: (spec) => db.withSystem((tx) => enqueue(tx, clock, spec)),

    claim: (batchSize, workerId) => db.withSystem(async (tx) => {
      const res = await tx.query<{
        id: string; kind: JobKind; tenant_id: string | null; payload: Record<string, unknown>;
        attempts: number; max_attempts: number;
      }>(
        `WITH claimed AS (
           SELECT id FROM jobs
            WHERE state = 'queued' AND run_after <= $1
            ORDER BY run_after, id
            FOR UPDATE SKIP LOCKED
            LIMIT $2
         )
         UPDATE jobs j
            SET state = 'running', attempts = j.attempts + 1, locked_at = $1, locked_by = $3
           FROM claimed c
          WHERE j.id = c.id
        RETURNING j.id, j.kind, j.tenant_id, j.payload, j.attempts, j.max_attempts`,
        [new Date(clock.epochMs()), batchSize, workerId],
      );
      return res.rows.map((r) => ({
        id: r.id, kind: r.kind, tenantId: r.tenant_id, payload: r.payload,
        attempts: r.attempts, maxAttempts: r.max_attempts,
      }));
    }),

    complete: (id) => db.withSystem(async (tx) => {
      await tx.query(
        `UPDATE jobs SET state='done', completed_at=$2, locked_at=NULL, locked_by=NULL WHERE id=$1`,
        [id, new Date(clock.epochMs())]);
    }),

    fail: (job, error, retryAfterMs) => db.withSystem(async (tx) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const exhausted = job.attempts >= job.maxAttempts;
      if (exhausted) {
        // `dead` rather than `failed`: a job nobody will retry is an operational fact the
        // dashboard must be able to surface, not a silent drop.
        await tx.query(
          `UPDATE jobs SET state='dead', last_error=$2, locked_at=NULL, locked_by=NULL, completed_at=$3 WHERE id=$1`,
          [job.id, message.slice(0, 2000), new Date(clock.epochMs())]);
        return;
      }
      const delay = retryAfterMs ?? backoffMs(job.attempts);
      await tx.query(
        `UPDATE jobs SET state='queued', last_error=$2, run_after=$3, locked_at=NULL, locked_by=NULL WHERE id=$1`,
        [job.id, message.slice(0, 2000), new Date(clock.epochMs() + delay)]);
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
