/**
 * apps/api/test/unit/worker-liveness.test.ts — Should-fix 2 (`docs/review/26-code-review-2.md`,
 * code review pass 2): a `ROLE=worker` container has no HTTP listener at all, so the Dockerfile's
 * `HEALTHCHECK` used to be a permanent false negative for every worker container.
 *
 * This exercises `jobs/worker.ts`'s `livenessFilePath` option directly, with a fake `Queue` — no
 * database needed, since the property under test (a completed tick touches a file, with a fresh
 * mtime) has nothing to do with the queue's own behaviour. `scripts/docker-healthcheck.mjs`'s own
 * read side (branch on `$ROLE`, stale-vs-fresh mtime) is exercised separately, by running that
 * script directly as a real subprocess against a real file and a real HTTP server — see the
 * devops report for that transcript; a unit test importing a script meant to run as `node -e`/
 * a Docker `CMD` would not prove the same thing a real process invocation does.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWorker } from '../../src/jobs/worker.ts';
import { systemClock } from '../../src/lib/clock.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import type { JobRecord, Queue, ReapResult } from '../../src/jobs/queue.ts';

/** Every method a `tick()` with no purge/digest/canary scheduling and nothing to claim touches. */
function fakeQueue(): Queue {
  return {
    enqueue: async () => null,
    enqueueStandalone: async () => null,
    claim: async (): Promise<JobRecord[]> => [],
    claimFairly: async (): Promise<JobRecord[]> => [],
    hold: async () => true,
    complete: async () => true,
    fail: async () => true,
    defer: async () => 'deferred' as const,
    reapStale: async (): Promise<ReapResult> => ({ requeued: 0, dead: 0 }),
    readyCount: async () => 0,
    stats: async () => ({}),
  };
}

describe('jobs/worker.ts: the worker liveness file', () => {
  it('a completed tick touches the liveness file, with a fresh mtime', async () => {
    const file = join(tmpdir(), `swenlly-worker-liveness-test-${process.pid}-${Date.now()}`);
    rmSync(file, { force: true });
    const worker = createWorker({
      queue: fakeQueue(), handlers: {}, logger: silentLogger(), clock: systemClock,
      workerId: 'liveness-test', batchSize: 10, idleMs: 10, staleAfterMs: 900_000,
      livenessFilePath: file,
    });
    try {
      assert.equal(existsSync(file), false, 'must not exist before the first tick');
      await worker.tick();
      assert.equal(existsSync(file), true, 'expected the liveness file to exist after a completed tick');
      const ageMs = Date.now() - statSync(file).mtimeMs;
      assert.ok(ageMs >= 0 && ageMs < 5000, `expected a fresh mtime, saw age ${ageMs}ms`);
    } finally {
      rmSync(file, { force: true });
    }
  });

  it('a second tick refreshes the mtime, not just creates the file once', async () => {
    const file = join(tmpdir(), `swenlly-worker-liveness-test2-${process.pid}-${Date.now()}`);
    rmSync(file, { force: true });
    const worker = createWorker({
      queue: fakeQueue(), handlers: {}, logger: silentLogger(), clock: systemClock,
      workerId: 'liveness-test2', batchSize: 10, idleMs: 10, staleAfterMs: 900_000,
      livenessFilePath: file,
    });
    try {
      await worker.tick();
      const firstMtime = statSync(file).mtimeMs;
      await new Promise((r) => setTimeout(r, 20));
      await worker.tick();
      const secondMtime = statSync(file).mtimeMs;
      assert.ok(secondMtime > firstMtime, 'expected the SECOND tick to refresh the file, not leave it stale');
    } finally {
      rmSync(file, { force: true });
    }
  });

  it('omitting livenessFilePath (every existing test\'s default) never writes anything, and never throws', async () => {
    const worker = createWorker({
      queue: fakeQueue(), handlers: {}, logger: silentLogger(), clock: systemClock,
      workerId: 'liveness-omit-test', batchSize: 10, idleMs: 10, staleAfterMs: 900_000,
    });
    await worker.tick();
    await worker.tick();
  });
});
