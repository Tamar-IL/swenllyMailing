/**
 * apps/api/test/unit/dbHelperDrop.test.ts — code review M1's fix, proved without a live cluster.
 *
 * `createTestDatabase().drop()` used to fold three genuinely different `DROP DATABASE` outcomes
 * — success, deadline timeout, and a real Postgres error (most commonly "permission denied to
 * terminate process" when `swenlly_owner` lacked `pg_signal_backend`) — into a single `true`. That
 * silently leaked ~30 `swenlly_t_*` databases into the shared cluster: every failed drop looked
 * exactly like a successful one.
 *
 * `dropDatabase` is the fixed classifier. This test drives it directly against a fake `pg.Client`
 * so the three cases are pinned down fast and deterministically, independent of the live-cluster
 * self-test in `test/integration/db-helper-drop.test.ts` (which proves the real, permission-gated
 * path end to end).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { dropDatabase, type DropAttempt } from '../helpers/db.ts';

/** A `pg.Client` stand-in: `dropDatabase` only ever calls `.query`. */
function fakeClient(query: () => Promise<unknown>): pg.Client {
  return { query } as unknown as pg.Client;
}

describe('test-helper self-test: dropDatabase distinguishes dropped / timeout / error (code review M1)', () => {
  it('a successful DROP resolves { kind: "dropped" }', async () => {
    const attempt = await dropDatabase(fakeClient(() => Promise.resolve({})), 'irrelevant', 1000);
    assert.deepEqual(attempt, { kind: 'dropped' });
  });

  it('a genuine query error is surfaced as { kind: "error" } — the bug: this used to become "dropped"', async () => {
    const attempt: DropAttempt = await dropDatabase(
      fakeClient(() => Promise.reject(new Error('permission denied to terminate process'))),
      'irrelevant', 1000);
    assert.equal(attempt.kind, 'error', `expected an error outcome, got ${JSON.stringify(attempt)}`);
    if (attempt.kind === 'error') {
      assert.match(attempt.error.message, /permission denied to terminate process/);
    }
  });

  it('a non-Error rejection is still surfaced as { kind: "error" }, wrapped, never swallowed', async () => {
    // eslint-disable-next-line prefer-promise-reject-errors -- deliberately a non-Error rejection
    const attempt = await dropDatabase(fakeClient(() => Promise.reject('boom')), 'irrelevant', 1000);
    assert.equal(attempt.kind, 'error');
    if (attempt.kind === 'error') assert.match(attempt.error.message, /boom/);
  });

  it('a DROP that never settles hits the deadline as { kind: "timeout" }, never mistaken for an error', async () => {
    // Deliberately slower than the deadline, not literally never-resolving: `node --test` flags a
    // truly unsettled promise as a leak when the process would otherwise exit ("Promise
    // resolution is still pending but the event loop has already resolved"), which would make
    // this pass for the wrong reason. Resolving later, past the assertion, proves the SAME thing
    // `raceWithDeadline` exists for — the deadline wins the race — without leaving a real leak.
    const slow = fakeClient(() => new Promise((resolve) => {
      setTimeout(() => resolve({ kind: 'dropped' }), 200);
    }));
    const attempt = await dropDatabase(slow, 'irrelevant', 50);
    assert.deepEqual(attempt, { kind: 'timeout' });
  });
});
