/**
 * Test helpers for the data layer. No Docker: these connect to the cluster scripts/db-up.sh
 * starts, and each test file gets its own database created from the migrated template, so the
 * files are independent and a failure is reproducible on its own.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db } from '../../src/db/pool.ts';

export const PGHOST = process.env.PGHOST ?? '/tmp/pgsock';
export const PGPORT = process.env.PGPORT ?? '55432';
export const TEMPLATE = process.env.SWENLLY_TEST_TEMPLATE ?? 'swenlly_test_template';

export const url = (role: string, database: string) =>
  `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

/**
 * Close a client, and refuse to wait forever for it. On a timeout the socket is destroyed, so a
 * connection that will not close politely can never be the handle that keeps the process alive.
 * See the note on `withDeadline` for the failure this whole pair of helpers exists to bound.
 */
async function endOrDestroy(client: pg.Client, label: string, ms = 5000): Promise<void> {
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
 * Resolve `true` when `work` settles first, `false` when the deadline wins. The timer is
 * unref'd, so it can never be the thing keeping the process alive.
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
 *   - the root cause is NOT diagnosed. Repro:
 *     `for i in $(seq 6); do npx tsx --test apps/api/test/integration/rotation-concurrency.test.ts; done`
 *     against the helper without this deadline.
 *
 * Either way, the blast radius is what matters: a teardown must never be able to hang a suite.
 * A suite that hangs reports nothing at all; a suite that finishes reports everything but this.
 */
const DROP_DEADLINE_MS = 10_000;

function withDeadline(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref();
  });
  return Promise.race([work.then(() => true, () => true), deadline])
    .finally(() => { if (timer) clearTimeout(timer); });
}

/** Create a throwaway database from the migrated template. Returns its name + a teardown. */
export async function createTestDatabase(label: string): Promise<{
  database: string; db: Db; owner: pg.Client; drop: () => Promise<void>;
}> {
  const database = `swenlly_t_${label}_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
  const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE "${TEMPLATE}"`);
  await endOrDestroy(admin, `admin client creating ${database}`);

  const db = createDb({ appUrl: url('swenlly_app', database), systemUrl: url('swenlly_system', database) });
  const owner = new pg.Client({ connectionString: url('swenlly_owner', database) });
  await owner.connect();

  return {
    database, db, owner,
    drop: async () => {
      await endOrDestroy(owner, `owner client for ${database}`);
      await db.close().catch(() => {});
      const a = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
      await a.connect();
      // The DROP itself is bounded — see the note on `withDeadline`. On a timeout the server has
      // almost certainly executed it anyway; what matters is that the run continues.
      const dropped = await withDeadline(
        a.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).then(() => true, () => true),
        DROP_DEADLINE_MS);
      if (!dropped) {
        process.stderr.write(
          `[test-db] DROP DATABASE ${database} did not settle in ${DROP_DEADLINE_MS}ms; ` +
          `the server has probably executed it. Run \`npm run db:reset\` if swenlly_t_* rows pile up.\n`);
      }
      await endOrDestroy(a, `admin client dropping ${database}`);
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
