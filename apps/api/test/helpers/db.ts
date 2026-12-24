/**
 * Test helpers for the data layer. No Docker: these connect to the cluster scripts/db-up.sh
 * starts, and each test file gets its own database created from the migrated template, so the
 * files are independent and a failure is reproducible on its own.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { until } from './until.ts';
import { createDb, type Db } from '../../src/db/pool.ts';

export const PGHOST = process.env.PGHOST ?? '/tmp/pgsock';
export const PGPORT = process.env.PGPORT ?? '55432';
export const TEMPLATE = process.env.SWENLLY_TEST_TEMPLATE ?? 'swenlly_test_template';

export const url = (role: string, database: string) =>
  `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

/**
 * Close a client, and refuse to wait forever for it. On a timeout the socket is destroyed, so a
 * connection that will not close politely can never be the handle that keeps the process alive.
 * See the note above `raceWithDeadline` for the failure this whole pair of helpers exists to bound.
 */
export async function endOrDestroy(client: pg.Client, label: string, ms = 5000): Promise<void> {
  const stream = (client as unknown as { connection?: { stream?: { destroy: () => void } } }).connection?.stream;
  let timer: NodeJS.Timeout | undefined;
  const bail = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      process.stderr.write(`[test-db] ${label}: end() did not settle in ${ms}ms; destroying the socket\n`);
      try { stream?.destroy(); } catch { /* already gone */ }
      resolve();
    }, ms);
    timer.unref();
  });
  try { await Promise.race([client.end().catch(() => {}), bail]); }
  finally { if (timer) clearTimeout(timer); }
}

/**
 * Resolve when `work` settles first, or with `{ kind: 'timeout' }` when the deadline wins. The
 * timer is unref'd, so it can never be the thing keeping the process alive.
 *
 * WHY (backend, 2026-09-08 — for the database-engineer): `npm test` HUNG, rather than failed, in
 * roughly half of all runs, always in this teardown. Instrumented timings pinned it exactly:
 * `await a.query('DROP DATABASE ... WITH (FORCE)')` never settled — 3 of 6 isolated runs of
 * `rotation-concurrency.test.ts`. At the same moment `pg_stat_activity` showed the server had
 * FINISHED the drop and gone idle in ClientRead, and the Node process sat in `ep_poll` at 0% CPU
 * with no work queued. Both sides waiting for each other: a lost socket wake-up after a
 * connection's database was force-terminated out from under it.
 *
 * Two things worth knowing before someone "simplifies" this away:
 *   - the fix is not merely defensive. With the deadline in place the loop runs 8/8 green in
 *     1-2 s and the deadline is NEVER reached, which is consistent with the lost-wake-up reading:
 *     an armed timer gives epoll a wake-up it otherwise never gets, and the pending response is
 *     read. Removing the timer is likely to bring the hang back.
 *   - the root cause of THIS PART is NOT diagnosed further than "kernel/epoll-layer lost wakeup
 *     on this socket, server-side work already done" (code review M2, 2026-09-08: reproduced with
 *     first-hand `/proc` evidence — `epoll_pwait` blocked forever with the client fd correctly
 *     registered — on this sandboxed kernel; not an application bug). Repro:
 *     `for i in $(seq 6); do npx tsx --test apps/api/test/integration/rotation-concurrency.test.ts; done`
 *     against the helper without this deadline.
 *
 * Either way, the blast radius is what matters: a teardown must never be able to hang a suite.
 * A suite that hangs reports nothing at all; a suite that finishes reports everything but this.
 *
 * This is a SEPARATE failure mode from a genuine query error (code review M1): a permission
 * error on the DROP itself settles immediately and must not be confused with a timeout — see
 * `dropDatabase` below, which is why the three outcomes are a discriminated union rather than a
 * boolean.
 */
export const DROP_DEADLINE_MS = 10_000;

export type DropAttempt =
  | { kind: 'dropped' }
  | { kind: 'timeout' }
  | { kind: 'error'; error: Error };

function raceWithDeadline(work: Promise<DropAttempt>, ms: number): Promise<DropAttempt> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<DropAttempt>((resolve) => {
    timer = setTimeout(() => resolve({ kind: 'timeout' }), ms);
    timer.unref();
  });
  return Promise.race([work, deadline]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * Run `DROP DATABASE ... WITH (FORCE)`, bounded by the deadline above, and report which of the
 * three genuinely different outcomes happened — this is code review M1's fix.
 *
 * `WITH (FORCE)` has to terminate every other backend still connected to the target database.
 * Doing that for a backend under a DIFFERENT role needs the caller to hold `pg_signal_backend`
 * (granted to `swenlly_owner` in `db/roles/test-roles.sql` — a TEST-HARNESS-ONLY grant, moved out
 * of `db/roles/roles.sql` by Should-fix 1, `docs/review/26-code-review-2.md`, so it is never
 * applied to a production database) — without it, a lingering `swenlly_app`/`swenlly_system`
 * connection makes the DROP raise "permission denied to terminate process". That error settles
 * fast (it is not the timeout above) and previously was collapsed into the same "fine, move on"
 * bucket as a real timeout, which is how ~30 throwaway databases
 * leaked into the shared cluster: the test believed every one of them had been dropped.
 */
export async function dropDatabase(client: pg.Client, database: string, ms: number): Promise<DropAttempt> {
  const work: Promise<DropAttempt> = client
    .query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
    .then((): DropAttempt => ({ kind: 'dropped' }))
    .catch((error: unknown): DropAttempt =>
      ({ kind: 'error', error: error instanceof Error ? error : new Error(String(error)) }));
  return raceWithDeadline(work, ms);
}

/** Create a throwaway database from the migrated template. Returns its name + a teardown. */
export async function createTestDatabase(label: string, clock?: { now: () => Date }): Promise<{
  database: string; db: Db; owner: pg.Client; drop: () => Promise<void>;
}> {
  const database = `swenlly_t_${label}_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
  const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE "${TEMPLATE}"`);
  await endOrDestroy(admin, `admin client creating ${database}`);

  const db = createDb({
    appUrl: url('swenlly_app', database), systemUrl: url('swenlly_system', database),
    // Present unconditionally: this codebase's own template db carries the swenlly_secrets role
    // (§2.3) whenever the drive-connect migrations have been applied, and a Db handed to a test
    // that never calls withSecrets() pays nothing for a pool that is never checked out from.
    secretsUrl: url('swenlly_secrets', database),
    // FT-2 Phase 4: the assistant principal's login (doc 20 §6.4).
    assistantUrl: url('swenlly_assistant', database),
    // R16-11: the app's injected clock, so audit rows are stamped on the same clock the tests drive.
    ...(clock ? { clock } : {}),
  });
  const owner = new pg.Client({ connectionString: url('swenlly_owner', database) });
  await owner.connect();

  return {
    database, db, owner,
    drop: async () => {
      await endOrDestroy(owner, `owner client for ${database}`);
      await db.close().catch(() => {});
      const a = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
      await a.connect();
      // The DROP itself is bounded — see the note above `dropDatabase`. A timeout means "the
      // server has almost certainly executed it anyway; move on". A genuine error does NOT mean
      // that, and must not be treated as if it did (code review M1) — it is surfaced so the test
      // run fails loudly instead of quietly leaking a database.
      let attempt: DropAttempt;
      try {
        attempt = await dropDatabase(a, database, DROP_DEADLINE_MS);
      } finally {
        await endOrDestroy(a, `admin client dropping ${database}`);
      }
      if (attempt.kind === 'timeout') {
        process.stderr.write(
          `[test-db] DROP DATABASE ${database} did not settle in ${DROP_DEADLINE_MS}ms; ` +
          `the server has probably executed it. Run \`npm run db:reset\` if swenlly_t_* rows pile up.\n`);
      } else if (attempt.kind === 'error') {
        throw new Error(
          `[test-db] DROP DATABASE ${database} failed: ${attempt.error.message}. ` +
          `This database was NOT dropped — see code review M1 (apps/api/test/helpers/db.ts).`,
          { cause: attempt.error });
      }
    },
  };
}

/** True when the local cluster is reachable — the tests skip loudly rather than lie if not. */
export function clusterIsUp(): boolean {
  try {
    execFileSync('/usr/lib/postgresql/16/bin/pg_isready', ['-h', PGHOST, '-p', PGPORT, '-q']);
    return true;
  } catch { return false; }
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** Deterministic 26-char base32 token for seeding: same seed -> same token, distinct seeds -> distinct. */
export const token = (seed: string): string => {
  const h = createHash('sha256').update(seed).digest();
  let out = '';
  for (let i = 0; i < 26; i++) out += B32[h[i]! % 32];
  return out;
};

/**
 * A SUPERUSER connection to a test database, for fixtures that must write what no application role
 * may (R18-4: `swenlly_app`'s column UPDATE grant on `storage_accounts` is now narrowed to the
 * columns code writes, so a test that back-dates `connected_at` cannot do it as the app role).
 * Never use it to exercise production code paths.
 */
/** Resolves when some connection of this client's database is waiting for a lock: "it is blocked", as the server says it. */
export async function untilLockWait(su: pg.Client): Promise<'blocked'> {
  await until(async () => (await su.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount! > 0, 'a connection waiting for a lock');
  return 'blocked';
}

export async function connectSuperuser(database: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url('postgres', database) });
  await client.connect();
  return client;
}
