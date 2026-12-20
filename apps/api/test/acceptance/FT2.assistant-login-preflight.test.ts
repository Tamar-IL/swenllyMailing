/**
 * 97 S-1: the assistant's database login is opened once by the boot preflight. `/healthz` pings only the app pool, so before this a
 * wrong, missing or unwired `swenlly_assistant` login booted green and failed every owner turn.
 *
 *  - assistant ON, login rejected   => listening, /healthz 503 (`not_ready` gate on every other route), a warning naming the role.
 *  - assistant ON, login correct    => /healthz 200.
 *  - assistant ON, no assistant pool => listen() rejects with ConfigError (main.ts: exit 78), nothing listens.
 *  - assistant OFF                  => untouched (a bad URL is never opened).
 *
 * The test cluster trusts every local connection (scripts/db-up.sh), so a wrong PASSWORD cannot be rejected here; the login that is
 * rejected is a role that does not exist (SQLSTATE 28000), which is the same "authentication failed" family `isDatabaseUnreachable`
 * treats as pending (28000 and 28P01).
 * Mutation (recorded in the commit): drop `assistantLoginPreflight()` from `bootPreflight` and the first and third cases go red.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, url } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { createApp, type App } from '../../src/app.ts';
import { createDb } from '../../src/db/pool.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { createLogger } from '../../src/lib/logger.ts';

describe('FT-2 assistant: the boot preflight opens the assistant login', () => {
  const cleanup: (() => Promise<void>)[] = [];
  after(async () => { for (const f of cleanup.reverse()) await f().catch(() => {}); });

  async function appWith(label: string, assistantLogin: string | null, assistantOn = true):
    Promise<{ app: App; base: TestApp; logs: Record<string, unknown>[]; port: number }> {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    const port = 20000 + Math.floor(Math.random() * 10000);
    const base = await createTestApp({ label, assistant: assistantOn, env: { PORT: String(port), ROLE: 'web' } });
    cleanup.push(() => base.drop());
    const db = createDb({
      appUrl: url('swenlly_app', base.database), systemUrl: url('swenlly_system', base.database),
      ...(assistantLogin ? { assistantUrl: url(assistantLogin, base.database) } : {}), clock: base.clock,
    });
    const logs: Record<string, unknown>[] = [];
    const app = createApp({ config: base.config, db, ports: base.app.ports, clock: base.clock, logger: createLogger({ level: 'debug', sink: (l) => logs.push(l) }) });
    cleanup.push(async () => { await app.close(); });
    return { app, base, logs, port };
  }
  const health = async (port: number) => (await fetch(`http://127.0.0.1:${port}/healthz`)).status;

  it('a login the database rejects: /healthz is 503, the gate holds the routes, and the log names swenlly_assistant', async () => {
    const { app, logs, port } = await appWith('asstbad', 'swenlly_assistant_no_such_login');
    await app.listen({ retry: { initialMs: 20, maxMs: 40 }, onFatal: (e) => assert.fail(`unexpected fatal: ${String(e)}`) });
    assert.equal(await health(port), 503);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/home`)).status, 503);
    const warn = logs.find((l) => l['msg'] === 'boot.assistant_login_unreachable');
    assert.ok(warn, `no warning in ${JSON.stringify(logs.map((l) => l['msg']))}`);
    assert.equal(warn['role'], 'swenlly_assistant');
    assert.equal(logs.some((l) => l['msg'] === 'worker.started'), false);
  });

  it('the correct login: /healthz is 200', async () => {
    const { app, logs, port } = await appWith('asstgood', 'swenlly_assistant');
    await app.listen();
    assert.equal(await health(port), 200);
    assert.equal(logs.some((l) => l['msg'] === 'boot.assistant_login_unreachable'), false);
  });

  it('no assistant pool at all: listen() rejects with ConfigError and nothing listens', async () => {
    const { app } = await appWith('asstnone', null);
    await assert.rejects(app.listen(), (e: unknown) => e instanceof ConfigError && /DATABASE_ASSISTANT_URL/.test(e.message));
    assert.equal(app.http.server.listening, false);
  });

  it('assistant OFF: the assistant login is never opened, so a bad one does not hold the boot', async () => {
    const { app, port } = await appWith('asstoff', 'swenlly_assistant_no_such_login', false);
    await app.listen();
    assert.equal(await health(port), 200);
  });
});
