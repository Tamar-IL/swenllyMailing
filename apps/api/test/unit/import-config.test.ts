/** FT-2 Phase 1a gate fixes: the commit flag never fails open (AppSec M-1); keyring rotation (QA B-1). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { hmacAll, hmacCurrent, missingKeyIds, type ContactHmacRing } from '../../src/lib/contactHmac.ts';

const base = {
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  BILLING_ENABLED: 'false',
};
const secrets = { SESSION_SECRET: 'a-real-production-secret', INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment-1', DELIVERY_WEBHOOK_PATH_SECRET: 'a-real-random-segment-2' };
const live = { ...base, ...secrets, NODE_ENV: 'development', APP_BASE_URL: 'https://app.example.com' };

describe('IMPORT_COMMIT_ENABLED never fails open', () => {
  it('unset: ON only in development/test with no live provider', () => {
    assert.equal(parseConfig({ ...base }).imports.commitEnabled, true);
    assert.equal(parseConfig({ ...base, NODE_ENV: 'test' }).imports.commitEnabled, true);
  });
  it('unset: OFF in production even with nothing live', () => {
    assert.equal(parseConfig({ ...base, ...secrets, NODE_ENV: 'production' }).imports.commitEnabled, false);
  });
  it('unset on a LIVE deployment is a boot refusal, whatever NODE_ENV says', () => {
    assert.throws(() => parseConfig({ ...live }), (e: unknown) => e instanceof ConfigError && /IMPORT_COMMIT_ENABLED must be set explicitly/.test(e.message));
  });
  it('explicit values are honoured on a live deployment', () => {
    assert.equal(parseConfig({ ...live, IMPORT_COMMIT_ENABLED: 'false' }).imports.commitEnabled, false);
    assert.equal(parseConfig({ ...live, IMPORT_COMMIT_ENABLED: 'true' }).imports.commitEnabled, true);
  });
});

describe('contact HMAC rotation', () => {
  const k = (n: number) => Buffer.alloc(32, n).toString('base64');
  const ringK1: ContactHmacRing = { keys: { k1: k(1) }, currentKeyId: 'k1' };
  const ringK1K2: ContactHmacRing = { keys: { k1: k(1), k2: k(2) }, currentKeyId: 'k2' };
  const ringK2: ContactHmacRing = { keys: { k2: k(2) }, currentKeyId: 'k2' };

  it('a row written under k1 is still FOUND after rotating to k2 while k1 stays in the ring', () => {
    const written = hmacCurrent(ringK1, 'A@x.co').hmac;
    assert.ok(hmacAll(ringK1K2, 'a@x.co').some((h) => h.hmac.equals(written)));
    assert.deepEqual(missingKeyIds(ringK1K2, ['k1']), []);
  });
  it('with k1 dropped the lookup cannot find it, and the keyring check names k1', () => {
    const written = hmacCurrent(ringK1, 'a@x.co').hmac;
    assert.ok(!hmacAll(ringK2, 'a@x.co').some((h) => h.hmac.equals(written)));
    assert.deepEqual(missingKeyIds(ringK2, ['k1', 'k2']), ['k1']);
  });
});
