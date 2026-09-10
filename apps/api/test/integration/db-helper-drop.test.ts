/**
 * apps/api/test/integration/db-helper-drop.test.ts — code review M1, proved end to end against
 * the real cluster.
 *
 * `createTestDatabase().drop()` runs `DROP DATABASE ... WITH (FORCE)` as `swenlly_owner`. FORCE
 * has to terminate every OTHER backend still connected to the target database, and doing that for
 * a backend under a DIFFERENT role needs `swenlly_owner` to hold `pg_signal_backend` — granted in
 * `db/roles/test-roles.sql` (moved out of `db/roles/roles.sql` by Should-fix 1,
 * `docs/review/26-code-review-2.md`, so a production restore never grants it; applied by
 * `scripts/db-up.sh --with-test-roles`/`ci-local.sh`/CI instead). Before that grant, a lingering
 * `swenlly_app` connection made the DROP raise "permission denied to terminate process", and
 * `drop()` used to fold that into the same `true` as a real success — which is how ~30 throwaway
 * databases leaked
 * into the shared cluster.
 *
 * This test reproduces the leak condition DETERMINISTICALLY (the original bug was a race — "half
 * the runs" — because it depended on a pool connection not yet being reaped; here a connection is
 * deliberately left open, every run, every time) and asserts the two things that matter: `drop()`
 * does not throw, and the database is actually, verifiably gone afterward — not merely reported
 * gone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, createTestDatabase, url } from '../helpers/db.ts';

describe('test-helper self-test: drop() actually drops a database with a lingering connection (code review M1)', () => {
  it('creates a DB, opens a lingering swenlly_app connection, drops with FORCE, and the database is gone', async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');

    const ctx = await createTestDatabase('dropselftest');
    const { database } = ctx;

    // The exact leak condition M1 named: a connection under a DIFFERENT role (swenlly_app, same
    // as every request/job pool connection) still open when teardown runs. FORCE must terminate
    // it, which is only possible with pg_signal_backend.
    const lingering = new pg.Client({ connectionString: url('swenlly_app', database) });
    // `pg.Client` is an EventEmitter; a server-initiated termination (exactly what FORCE is about
    // to do) emits 'error' asynchronously, and an unhandled 'error' event is an uncaught
    // exception in Node. This IS the expected outcome of this test, not a bug — swallow it here
    // rather than let it crash the test after the assertions already ran.
    lingering.on('error', () => {});
    await lingering.connect();
    await lingering.query('SELECT 1'); // prove it is a live backend, not merely a TCP handshake

    // Must not throw (which it would if the grant were missing, per the fixed drop()'s new
    // error-surfacing behaviour), and must not silently no-op.
    await ctx.drop();

    const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
    await admin.connect();
    try {
      const r = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
      assert.equal(r.rowCount, 0,
        `expected ${database} to have been dropped, but it still exists in the cluster`);
    } finally {
      await admin.end();
    }

    // The lingering connection was force-terminated server-side by the DROP itself; ending an
    // already-severed client must not hang this test.
    await lingering.end().catch(() => {});
  });
});
