/**
 * RT2-09 (AI Red Team, pass 2) — **every production guard, including the RT-01 amendment's own,
 * is switched off by one unset environment variable.**
 *
 * `NODE_ENV: z.enum([...]).default('development')`. Every check in `crossFieldChecks` that
 * protects a live deployment sits inside `if (e.NODE_ENV === 'production')`:
 *
 *   - `PROVIDER_SCENARIO` rejected — the fake/real seam (§7.2);
 *   - `SESSION_SECRET` must not be the `development-` default;
 *   - `INBOUND_WEBHOOK_PATH_SECRET` must not be `dev-inbound-hook`;
 *   - `DELIVERY_WEBHOOK_PATH_SECRET` must not be `dev-delivery-hook`;
 *   - **`MAILGUN_INBOUND_AUTHSERV_ID` must be explicitly set** — the second half of the RT-01 fix,
 *     whose whole point is that "a silently-defaulted authserv-id is a guessable value, not a
 *     configured one".
 *
 * The config that fails all five is a config that never says the word "production". A deploy with
 * `PROVIDER_INBOUND=mailgun` and real Mailgun credentials — unambiguously live; it is talking to
 * Mailgun — starts happily with the guessable default authserv-id, the two dev webhook path
 * secrets, the dev session secret, and an active `PROVIDER_SCENARIO` feeding every port still in
 * fake mode. That last one is not hypothetical: `composition.ts`'s own docstring blesses the mixed
 * topology ("a live Mailgun run can still use a fake Drive"), so a leftover
 * `PROVIDER_SCENARIO=shareCapSilent` on such a host means real inbound mail, real file requests,
 * and a private-share lane that records grants which do not work.
 *
 * The rule: liveness must be inferred from what the process is actually configured to TALK to, not
 * from a label the deployer may not have set. `LIVE_MODES` already exists in this file and already
 * says exactly that.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';

/** A live Mailgun deployment that never mentions `production`. */
const LIVE_BUT_UNLABELLED = {
  PLATFORM_MAIL_DOMAIN: 'mg.swenlly.example',
  APP_BASE_URL: 'https://app.swenlly.example',
  DATABASE_URL: 'postgres://swenlly_app@/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@/swenlly',
  PROVIDER_INBOUND: 'mailgun',
  MAILGUN_WEBHOOK_SIGNING_KEY: 'a-real-signing-key',
  MAILGUN_API_KEY: 'a-real-api-key',
  // NODE_ENV: deliberately absent.
  // MAILGUN_INBOUND_AUTHSERV_ID: deliberately absent.
  INBOUND_WEBHOOK_PATH_SECRET: 'dev-inbound-hook',
  PROVIDER_SCENARIO: 'shareCapSilent',
  PROVIDER_PRIVATE_SHARE: 'fake',
};

describe('RT2-09: a live provider without NODE_ENV=production', () => {
  it('is refused, or at minimum does not silently inherit the guessable authserv-id', () => {
    let config;
    try {
      config = parseConfig(LIVE_BUT_UNLABELLED as never);
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      return;   // refusing is the preferred outcome
    }
    assert.fail(
      'a process configured to talk to live Mailgun started with '
      + `authservId=${config.inbound.authservId}, scenario=${config.providers.scenario}, `
      + 'and the dev webhook path secret — every production guard was skipped because '
      + 'NODE_ENV defaulted to "development"');
  });

  it('a scenario string must never be live alongside a live provider', () => {
    try {
      const config = parseConfig(LIVE_BUT_UNLABELLED as never);
      assert.equal(config.providers.scenario, null,
        'PROVIDER_SCENARIO is a test affordance (§7.2) and a live provider is present');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
    }
  });
});
