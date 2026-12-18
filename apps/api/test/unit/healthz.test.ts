/**
 * apps/api/test/unit/healthz.test.ts — S-7 (critic, `docs/review/25-critic.md`).
 *
 * Before this fix, `/healthz` answered from the HTTP layer alone: it returned 200 to a process
 * whose database was completely unreachable. This is the unit-level proof that the endpoint
 * ACTUALLY executes a query against the db it is handed, and reports the two things §7.4's own
 * liveness contract needs — reachability, and (for a worker-carrying role) that the loop is
 * turning. The end-to-end version of "this gate must be seen to fail" lives in
 * `scripts/boot-check.sh`, which points a REAL process at a nonexistent database first.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../src/http/server.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import type { Db, Tx } from '../../src/db/pool.ts';

const notReachedTx = (): Promise<never> => Promise.reject(new Error('not exercised by this test'));

const fakeDb = (pingResult: 'ok' | 'unreachable'): Db => ({
  withTenant: <T>(_tenantId: string, _fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  withSystem: <T>(_fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  withSecrets: <T>(_fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  withAssistant: <T>(_t: string, _c: string | null, _fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  ping: async () => {
    if (pingResult === 'unreachable') throw new Error('connection refused');
  },
  close: async () => {},
});

/** S-6: a `withSystem` that answers `lane_health`'s query shape, for the additive field below. */
const fakeDbWithLaneHealth = (rows: { lane_id: string; status: string; checked_at: Date; latency_ms: number | null; throughput_kbps: number | null }[]): Db => ({
  withTenant: <T>(_tenantId: string, _fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  withSystem: (async (fn: (tx: Tx) => Promise<unknown>) => fn({
    query: (async () => ({ rows, rowCount: rows.length })) as unknown as Tx['query'],
  })) as Db['withSystem'],
  withSecrets: <T>(_fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  withAssistant: <T>(_t: string, _c: string | null, _fn: (tx: Tx) => Promise<T>): Promise<T> => notReachedTx() as Promise<T>,
  ping: async () => {},
  close: async () => {},
});

describe('S-7: /healthz reflects the database, not just the HTTP layer', () => {
  it('returns 200 with ok:true when the app pool answers', async () => {
    const app = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('ok'), role: 'web',
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
  });

  it('returns 503 when the database is unreachable — the gate this file exists to prove can fail', async () => {
    const app = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('unreachable'), role: 'web',
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body).ok, false);
  });

  it('reports the worker\'s last tick only when ROLE includes worker', async () => {
    const webOnly = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('ok'), role: 'web', workerStatus: { lastTickAt: () => 12345 },
    });
    const webBody = JSON.parse((await webOnly.inject({ method: 'GET', url: '/healthz' })).body);
    assert.equal(webBody.worker, undefined, 'a web-only instance has no worker loop to report on');

    const both = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('ok'), role: 'both', workerStatus: { lastTickAt: () => 12345 },
    });
    const bothBody = JSON.parse((await both.inject({ method: 'GET', url: '/healthz' })).body);
    assert.deepEqual(bothBody.worker, { lastTickAt: 12345 });

    const beforeFirstTick = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('ok'), role: 'worker', workerStatus: { lastTickAt: () => null },
    });
    const workerBody = JSON.parse((await beforeFirstTick.inject({ method: 'GET', url: '/healthz' })).body);
    assert.deepEqual(workerBody.worker, { lastTickAt: null }, 'a worker that has not ticked yet reports null, not absence');
  });

  it('S-6: worker.laneHealth is additive — present with real rows, absent when the query fails, never present for web-only', async () => {
    const checkedAt = new Date('2026-09-10T00:00:00.000Z');
    const withRows = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDbWithLaneHealth([
        { lane_id: 'public-link', status: 'healthy', checked_at: checkedAt, latency_ms: 120, throughput_kbps: 800 },
        { lane_id: 'attachment', status: 'skipped', checked_at: checkedAt, latency_ms: null, throughput_kbps: null },
      ]),
      role: 'both', workerStatus: { lastTickAt: () => 1 },
    });
    const body = JSON.parse((await withRows.inject({ method: 'GET', url: '/healthz' })).body);
    assert.deepEqual(body.worker.laneHealth, [
      { laneId: 'public-link', status: 'healthy', checkedAt: checkedAt.toISOString(), latencyMs: 120, throughputKBps: 800 },
      { laneId: 'attachment', status: 'skipped', checkedAt: checkedAt.toISOString(), latencyMs: null, throughputKBps: null },
    ]);

    // A query failure must never turn a healthy /healthz into an error — this is a monitoring
    // surface, not the liveness check (db.ping() alone decides 200 vs 503).
    const withFailingQuery = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDb('ok'), role: 'both', workerStatus: { lastTickAt: () => 1 },
    });
    const failBody = JSON.parse((await withFailingQuery.inject({ method: 'GET', url: '/healthz' })).body);
    assert.equal(failBody.ok, true, 'a lane_health read failure must not fail the liveness check itself');
    assert.equal(failBody.worker.laneHealth, undefined);

    const webOnlyWithRows = createServer({
      logger: silentLogger(), maxBodyBytes: 1_000_000, secureOrigin: false, trustProxy: false,
      db: fakeDbWithLaneHealth([{ lane_id: 'public-link', status: 'healthy', checked_at: checkedAt, latency_ms: 1, throughput_kbps: 1 }]),
      role: 'web',
    });
    const webBody = JSON.parse((await webOnlyWithRows.inject({ method: 'GET', url: '/healthz' })).body);
    assert.equal(webBody.worker, undefined, 'a web-only instance must never report lane health either');
  });
});
