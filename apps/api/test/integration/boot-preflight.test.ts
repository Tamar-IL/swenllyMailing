/**
 * Boot preflight (S-7 critic vs QA B-1): the keyring interlocks are FAIL-CLOSED, and a missing/unreachable database is a live
 * process answering /healthz 503 — never a boot crash. Both properties, through the real `app.listen()` entrance.
 *
 *  - database does not exist at boot  => listening, /healthz 503, every other route 503, worker NOT started;
 *    the database appears            => the retried preflight passes, /healthz 200, routes serve, worker starts.
 *  - the check RUNS and fails (a key id the rows reference is not configured)
 *                                    => listen() rejects with ConfigError (first attempt) / onFatal fires (retried attempt).
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, createTestDatabase, dropDatabase, endOrDestroy, TEMPLATE, url } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { createApp, type App } from '../../src/app.ts';
import { createDb } from '../../src/db/pool.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { isDatabaseUnreachable } from '../../src/db/pool.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => Promise<boolean> | boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return; await sleep(25); }
  assert.fail(`timed out waiting for ${what}`);
}
/** Bounded like every other drop: this file's own unbounded one hung a whole run for 15 minutes (lost wake-up, see helpers/db.ts). */
const dropBounded = async (c: pg.Client, database: string): Promise<void> => {
  const r = await dropDatabase(c, database, 5_000);
  await endOrDestroy(c, `admin client dropping ${database}`);
  if (r.kind === 'error') throw r.error;
};
const admin = async () => { const c = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') }); await c.connect(); return c; };

describe('boot preflight: unreachable database vs failed interlock', () => {
  const cleanup: (() => Promise<void>)[] = [];
  after(async () => { for (const f of cleanup.reverse()) await f().catch(() => {}); });

  /** An app whose database name is chosen by the test (it may not exist yet). Ports/config come from the normal harness. */
  async function appAt(label: string, database: string, keys?: { ring: string; current: string }): Promise<{ app: App; base: TestApp; logs: Record<string, unknown>[]; port: number }> {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    const port = 20000 + Math.floor(Math.random() * 10000);
    const base = await createTestApp({ label, env: { PORT: String(port), ROLE: 'both',
      ...(keys ? { CONTACT_HMAC_KEYS: keys.ring, CONTACT_HMAC_CURRENT_KEY_ID: keys.current } : {}) } });
    cleanup.push(() => base.drop());
    const db = createDb({ appUrl: url('swenlly_app', database), systemUrl: url('swenlly_system', database), clock: base.clock });
    const logs: Record<string, unknown>[] = [];
    const app = createApp({ config: base.config, db, ports: base.app.ports, clock: base.clock, logger: createLogger({ level: 'debug', sink: (l) => logs.push(l) }) });
    cleanup.push(async () => { await app.close(); });
    return { app, base, logs, port };
  }
  const get = async (port: number, path: string) => { const r = await fetch(`http://127.0.0.1:${port}${path}`); return { status: r.status, body: await r.text() }; };
  const post = async (port: number, path: string, body = '{}') => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return { status: r.status, body: await r.text() };
  };

  it('isDatabaseUnreachable: connection-level errors yes, a query that ran and failed no', () => {
    for (const code of ['3D000', '57P03', '28P01', '08006', 'ECONNREFUSED', 'ENOENT']) assert.equal(isDatabaseUnreachable(Object.assign(new Error('x'), { code })), true, code);
    for (const code of ['42P01', '42501', '23505']) assert.equal(isDatabaseUnreachable(Object.assign(new Error('x'), { code })), false, code);
    assert.equal(isDatabaseUnreachable(new ConfigError('invalid configuration', { issues: [] })), false);
    assert.equal(isDatabaseUnreachable(new Error('Connection terminated unexpectedly')), true);
  });

  it('MISSING database: the process listens, /healthz and every route answer 503, the worker is not started; once the database exists it becomes ready', async () => {
    const database = `swenlly_t_bootmissing_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
    const { app, base, logs, port } = await appAt('bootmissing', database);
    await app.listen({ retry: { initialMs: 20, maxMs: 40 }, onFatal: (e) => assert.fail(`unexpected fatal: ${String(e)}`) });
    assert.equal(app.http.server.listening, true, 'a missing database must not stop the process listening');
    const health = await get(port, '/healthz');
    assert.equal(health.status, 503);
    assert.equal((await get(port, '/api/home')).status, 503, 'no route that could use the keys is served before the interlocks pass');
    assert.equal((await get(port, '/')).status, 503);
    // Critic 93 m-5: the gate is one global hook, so a webhook path and a POST are held too. A future change that registers webhooks
    // on a separate instance (or exempts a method) goes red here. The webhook is POST-only and answers before any secret check.
    for (const [what, r] of [
      ['inbound webhook POST', await post(port, `/hooks/inbound/${base.config.inbound.webhookPathSecret}`)],
      ['inbound webhook POST, wrong secret', await post(port, '/hooks/inbound/not-the-secret')],
      ['API POST', await post(port, '/api/auth/login', '{"email":"a@b.example","password":"x"}')],
    ] as const) {
      assert.equal(r.status, 503, `${what} is held while the preflight is pending`);
      assert.match(r.body, /not_ready/, `${what}: the gate's own answer, not a route's`);
    }
    await sleep(150);   // several retries against the still-missing database
    assert.equal((await get(port, '/healthz')).status, 503);
    assert.equal(logs.some((l) => l.msg === 'worker.started'), false, 'the worker must not run before the interlocks pass');

    const a = await admin();
    cleanup.push(async () => { const c = await admin(); await dropBounded(c, database); });
    await a.query(`CREATE DATABASE "${database}" TEMPLATE "${TEMPLATE}"`); await a.end();
    await until(async () => (await get(port, '/healthz')).status === 200, '/healthz to become 200');
    assert.equal((await get(port, '/api/home')).status, 401, 'now routed (anonymous => 401, not the 503 gate)');
    assert.equal(logs.some((l) => l.msg === 'worker.started'), true, 'the worker starts once the interlocks passed');
  });

  it('a check that RUNS and FAILS refuses to start at boot: a stored key id missing from the ring => listen() rejects with ConfigError, nothing listens', async () => {
    const ctx = await createTestDatabase('bootkey');
    cleanup.push(ctx.drop);
    await ctx.owner.query(`INSERT INTO import_invite_blocklist (email_hmac, key_id, created_at) VALUES (decode(repeat('ab', 32), 'hex'), 'ghost', now())`);
    const { app } = await appAt('bootkey-app', ctx.database);
    await assert.rejects(app.listen(), (e: unknown) => e instanceof ConfigError && /CONTACT_HMAC_KEYS no longer has key id\(s\) ghost/.test(e.message));
    assert.equal(app.http.server.listening, false);
  });

  it('a check that fails AFTER a deferred boot (database appears, but it references a key the ring lacks) fires onFatal and never becomes ready', async () => {
    const database = `swenlly_t_bootlate_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
    const { app, logs, port } = await appAt('bootlate', database);
    let fatal: unknown = null;
    await app.listen({ retry: { initialMs: 20, maxMs: 40 }, onFatal: (e) => { fatal = e; } });
    assert.equal((await get(port, '/healthz')).status, 503);
    const a = await admin();
    cleanup.push(async () => { const c = await admin(); await dropBounded(c, database); });
    // Build the database complete under another name, then RENAME it into place, so it appears to the
    // retrying preflight already holding the ghost row. Creating it under its final name and inserting
    // afterwards raced: a retry that landed in between saw a clean database, booted ready (correctly),
    // and onFatal never fired (failed about 1 run in 3).
    const staging = `${database}_stg`;
    cleanup.push(async () => { const c = await admin(); await dropBounded(c, staging); });
    await a.query(`CREATE DATABASE "${staging}" TEMPLATE "${TEMPLATE}"`);
    const owner = new pg.Client({ connectionString: url('swenlly_owner', staging) }); await owner.connect();
    await owner.query(`INSERT INTO import_invite_blocklist (email_hmac, key_id, created_at) VALUES (decode(repeat('cd', 32), 'hex'), 'ghost', now())`); await owner.end();
    await a.query(`ALTER DATABASE "${staging}" RENAME TO "${database}"`); await a.end();
    await until(() => fatal !== null, 'onFatal');
    assert.ok(fatal instanceof ConfigError && /ghost/.test(fatal.message));
    assert.equal((await get(port, '/healthz')).status, 503, 'a failed interlock never serves as healthy');
    assert.equal(logs.some((l) => l.msg === 'worker.started'), false);
  });
});
