/**
 * FT-2 Phase 4: the assistant's BOOT refusals (doc 20 section 8 "Cross-field checks", section 6.10). Each refusal below was shown to
 * fail once on purpose (the rule deleted from config.ts, the test seen red, the rule restored) — recorded in the phase report.
 *
 *   - ASSISTANT_ENABLED with PROVIDER_LLM=fake on a live deployment: a scripted fake must never answer real owners;
 *   - OPENAI_CUSTOM_HEADERS / OPENAI_ADMIN_KEY in the environment: the SDK reads them and no client option overrides them;
 *   - the provider-id key set: parse, current key present, never the contact HMAC keys.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';

const KEY = (n: number) => Buffer.alloc(32, n).toString('base64');
const live = {
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly', DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
  SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
  INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
  BILLING_ENABLED: 'false', IMPORT_COMMIT_ENABLED: 'false',
  CONTACT_HMAC_KEYS: JSON.stringify({ c1: KEY(1) }), CONTACT_HMAC_CURRENT_KEY_ID: 'c1',
};
const openai = {
  ...live, ASSISTANT_ENABLED: 'true', PROVIDER_LLM: 'openai', DATABASE_ASSISTANT_URL: 'postgres://swenlly_assistant@localhost/swenlly',
  OPENAI_API_KEY: 'sk-real', OPENAI_PROJECT_ID: 'proj_real', OPERATOR_ALERT_EMAIL: 'ops@swenlly.example',
  ASSISTANT_PROVIDER_ID_KEYS: JSON.stringify({ k1: KEY(2), k2: KEY(3) }), ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'k2',
};
const refuses = (env: Record<string, string>, re: RegExp) =>
  assert.throws(() => parseConfig(env), (e: unknown) => { assert.ok(e instanceof ConfigError); assert.match(e.message, re); return true; });

describe('assistant boot refusals', () => {
  it('the control: a complete live OpenAI configuration boots', () => {
    const c = parseConfig(openai);
    assert.equal(c.assistant.enabled, true); assert.equal(c.assistant.providerIdCurrentKeyId, 'k2');
  });

  it('ASSISTANT_ENABLED=true with PROVIDER_LLM=fake on a live deployment refuses the boot', () => {
    const { PROVIDER_LLM: _p, OPENAI_API_KEY: _k, OPENAI_PROJECT_ID: _j, ...rest } = openai;
    refuses({ ...rest, PROVIDER_LLM: 'fake' }, /ASSISTANT_ENABLED=true with PROVIDER_LLM=fake on a live deployment/);
  });
  it('...also through a non-production NODE_ENV that is live by its base URL; but not when the assistant is off, nor in test', () => {
    const dev = { ...live, NODE_ENV: 'development', ASSISTANT_ENABLED: 'true', DATABASE_ASSISTANT_URL: openai.DATABASE_ASSISTANT_URL };
    refuses(dev, /PROVIDER_LLM=fake on a live deployment/);
    assert.doesNotThrow(() => parseConfig({ ...live, ASSISTANT_ENABLED: 'false' }));
    assert.doesNotThrow(() => parseConfig({ ...dev, NODE_ENV: 'test' }));
  });

  for (const name of ['OPENAI_CUSTOM_HEADERS', 'OPENAI_ADMIN_KEY']) {
    it(`${name} in the environment refuses the boot (the SDK reads it; no client option overrides it)`, () => {
      refuses({ ...openai, [name]: 'x-evil: 1' }, new RegExp(`${name} is set in the environment`));
    });
  }
  it('a blank value of those two is not a refusal (the SDK ignores it too)', () => {
    assert.doesNotThrow(() => parseConfig({ ...openai, OPENAI_CUSTOM_HEADERS: '  ', OPENAI_ADMIN_KEY: '' }));
  });

  it('the provider-id key set: malformed, current key absent, or a contact HMAC key reused all refuse', () => {
    refuses({ ...openai, ASSISTANT_PROVIDER_ID_KEYS: 'not json' }, /ASSISTANT_PROVIDER_ID_KEYS must be a JSON object/);
    refuses({ ...openai, ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'k9' }, /CURRENT_KEY_ID must name a key present/);
    refuses({ ...openai, ASSISTANT_PROVIDER_ID_KEYS: JSON.stringify({ fake: KEY(5) }), ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'fake' }, /must not use the key id 'fake'/);
    refuses({ ...openai, ASSISTANT_PROVIDER_ID_KEYS: JSON.stringify({ k1: KEY(1) }), ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'k1' }, /dedicated keys, never CONTACT_HMAC_KEYS/);
  });
});
