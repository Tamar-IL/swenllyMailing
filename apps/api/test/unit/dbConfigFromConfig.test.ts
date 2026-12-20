/**
 * P7 wiring: every `config.db` field the pool understands reaches `createDb`. main.ts used to list the fields by hand and dropped
 * `assistantUrl` / `assistantPoolMax`, so the first real assistant turn threw. This is table-driven over the config's own keys, so a
 * NEW `config.db` field fails here until it is either carried or explicitly declared not-for-the-app.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { dbConfigFromConfig } from '../../src/db/fromConfig.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { systemClock } from '../../src/lib/clock.ts';

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly', DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  DATABASE_SECRETS_URL: 'postgres://swenlly_secrets@localhost/swenlly',
  DATABASE_ASSISTANT_URL: 'postgres://swenlly_assistant@localhost/swenlly', DATABASE_ASSISTANT_POOL_MAX: '3',
  DATABASE_OWNER_URL: 'postgres://swenlly_owner@localhost/swenlly', ...extra,
});
/** config.db key -> the DbConfig key that must carry it. `null` = deliberately not given to the running app (reason in fromConfig.ts). */
const CARRIED: Record<string, string | null> = {
  appUrl: 'appUrl', systemUrl: 'systemUrl', secretsUrl: 'secretsUrl', assistantUrl: 'assistantUrl', assistantPoolMax: 'assistantPoolMax',
  ownerUrl: null,
};

describe('dbConfigFromConfig', () => {
  it('carries every config.db field the pool understands, and none the app must not hold', () => {
    const c = parseConfig(env());
    const out = dbConfigFromConfig(c) as Record<string, unknown>;
    for (const key of Object.keys(c.db)) {
      assert.ok(key in CARRIED, `config.db.${key} is new: carry it in dbConfigFromConfig or list it as not-for-the-app in this test`);
      const target = CARRIED[key] ?? null;
      if (target === null) assert.ok(!Object.values(out).includes((c.db as Record<string, unknown>)[key]), `${key} must not reach the app pool`);
      else assert.equal(out[target], (c.db as Record<string, unknown>)[key], `config.db.${key} did not reach the pool config`);
    }
    assert.equal(out['assistantPoolMax'], 3);
  });
  it('passes the clock through', () => {
    assert.equal(dbConfigFromConfig(parseConfig(env()), systemClock).clock, systemClock);
  });
  it('refuses (ConfigError) an enabled assistant with no assistant login in the pool config', () => {
    const c = parseConfig(env());
    const broken = { ...c, assistant: { ...c.assistant, enabled: true }, db: { ...c.db, assistantUrl: null } };
    assert.throws(() => dbConfigFromConfig(broken), ConfigError);
  });
  it('a disabled assistant without a login is fine', () => {
    const { DATABASE_ASSISTANT_URL: _drop, ...rest } = env();
    const out = dbConfigFromConfig(parseConfig(rest));
    assert.equal(out.assistantUrl, undefined);
  });
});
