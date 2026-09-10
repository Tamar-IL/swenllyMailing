/**
 * §7.2 — "validated at boot; the process refuses to start on a violation".
 *
 * Each case here is a way a deployment could come up half-configured and LOOK fine. A live
 * Mailgun with an empty signing key is the worst of them: `verifySignature` would return
 * `not_configured` for every request, and a build that treated that as "skip the check" would
 * accept every forged POST on the internet.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';

const base = {
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
};

describe('§7.2 config: fail fast', () => {
  it('builds a development config from the two database urls alone', () => {
    const config = parseConfig({ ...base });
    assert.equal(config.env, 'development');
    assert.equal(config.providers.inbound, 'fake');
    assert.equal(config.limits.attachmentMaxBytes, 15_000_000, 'A6: the default is 15 MB, not 20');
    assert.equal(config.lanes.publicLink, true);
  });

  it('refuses to start with a missing database url', () => {
    assert.throws(() => parseConfig({ DATABASE_URL: base.DATABASE_URL }), ConfigError);
  });

  it('refuses a LIVE provider whose credentials are missing', () => {
    assert.throws(
      () => parseConfig({ ...base, PROVIDER_INBOUND: 'mailgun' }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /MAILGUN_WEBHOOK_SIGNING_KEY/);
        return true;
      });
  });

  it('refuses a LIVE provider whose credential is present but EMPTY', () => {
    assert.throws(() => parseConfig({
      ...base, PROVIDER_INBOUND: 'mailgun', MAILGUN_WEBHOOK_SIGNING_KEY: '   ',
      MAILGUN_API_KEY: 'k', INBOUND_WEBHOOK_PATH_SECRET: 's',
    }), ConfigError);
  });

  it('names every missing credential at once rather than one per restart', () => {
    try {
      parseConfig({ ...base, PROVIDER_OUTBOUND: 'brevo', PROVIDER_PUBLIC_LINK: 'zoho' });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /BREVO_API_KEY/);
      assert.match(err.message, /ZOHO_CLIENT_ID/);
    }
  });

  it('§7.4: NODE_ENV=test refuses every live provider — a test run must reach no provider', () => {
    for (const [key, value] of [
      ['PROVIDER_INBOUND', 'mailgun'], ['PROVIDER_OUTBOUND', 'brevo'],
      ['PROVIDER_PRIVATE_SHARE', 'gdrive'], ['PROVIDER_PUBLIC_LINK', 'zoho'], ['PROVIDER_BLOB', 's3'],
    ] as const) {
      assert.throws(
        () => parseConfig({
          ...base, NODE_ENV: 'test', [key]: value,
          MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k',
          BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 'k',
          GOOGLE_OAUTH_CLIENT_ID: 'k', GOOGLE_OAUTH_CLIENT_SECRET: 'k',
          GOOGLE_OAUTH_REFRESH_TOKEN: 'k', GOOGLE_DRIVE_ROOT_FOLDER_ID: 'k',
          ZOHO_CLIENT_ID: 'k', ZOHO_CLIENT_SECRET: 'k', ZOHO_REFRESH_TOKEN: 'k', ZOHO_TEAM_FOLDER_ID: 'k',
        }),
        (err: unknown) => {
          assert.ok(err instanceof ConfigError, `${key}=${value} must be refused under NODE_ENV=test`);
          assert.match(err.message, new RegExp(key));
          return true;
        });
    }
  });

  it('rejects PROVIDER_SCENARIO in production — a remote-controlled failure injector', () => {
    assert.throws(() => parseConfig({
      ...base, NODE_ENV: 'production', PROVIDER_SCENARIO: 'dmarcFail',
      SESSION_SECRET: 'a-real-production-secret', INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
    }), (err: unknown) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /PROVIDER_SCENARIO/);
      return true;
    });
  });

  it('refuses production defaults for the two secrets that must never be defaults', () => {
    try {
      parseConfig({ ...base, NODE_ENV: 'production' });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /SESSION_SECRET/);
      assert.match(err.message, /INBOUND_WEBHOOK_PATH_SECRET/);
    }
  });

  it('RT-01: refuses production with mailgun live but MAILGUN_INBOUND_AUTHSERV_ID left at its default', () => {
    // The schema silently defaults this field for dev/test convenience, which means a live
    // production boot could inherit the guessable default without anyone ever typing it.
    try {
      parseConfig({
        ...base, NODE_ENV: 'production', PROVIDER_INBOUND: 'mailgun',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', SESSION_SECRET: 'a-real-production-secret',
      });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /MAILGUN_INBOUND_AUTHSERV_ID/);
    }
  });

  it('RT-01: accepts production with mailgun live once MAILGUN_INBOUND_AUTHSERV_ID is explicit', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'production', PROVIDER_INBOUND: 'mailgun',
      MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', SESSION_SECRET: 'a-real-production-secret',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    });
    assert.equal(config.inbound.authservId, 'mx.mailgun.org');
  });

  it('refuses a replay window wider than §6.1 accepts', () => {
    assert.throws(() => parseConfig({ ...base, INBOUND_SIGNATURE_MAX_SKEW_SECONDS: '3600' }), ConfigError);
  });

  it('accepts booleans and integers in their env-string forms', () => {
    const config = parseConfig({ ...base, LANE_PUBLIC_LINK_ENABLED: 'false', SHARE_SOFT_THRESHOLD: '250' });
    assert.equal(config.lanes.publicLink, false);
    assert.equal(config.limits.shareSoftThreshold, 250);
  });

  it('rejects a non-boolean where a boolean is required, rather than coercing it', () => {
    assert.throws(() => parseConfig({ ...base, LANE_ATTACHMENT_ENABLED: 'maybe' }), ConfigError);
  });

  it('returns a frozen object — config is read once and injected, never mutated', () => {
    const config = parseConfig({ ...base });
    assert.equal(Object.isFrozen(config), true);
  });

  it('C-1: INBOUND_AUTHRESULTS_VERIFIED defaults to false — a fresh deployment starts interlocked', () => {
    const config = parseConfig({ ...base });
    assert.equal(config.inbound.authresultsVerified, false);
  });

  it('C-1: INBOUND_AUTHRESULTS_VERIFIED can be explicitly set true', () => {
    const config = parseConfig({ ...base, INBOUND_AUTHRESULTS_VERIFIED: 'true' });
    assert.equal(config.inbound.authresultsVerified, true);
  });

  it('C-2: PURGE_INTERVAL_MS has a sane default and can be overridden', () => {
    const config = parseConfig({ ...base });
    assert.equal(config.worker.purgeIntervalMs, 3_600_000);
    const overridden = parseConfig({ ...base, PURGE_INTERVAL_MS: '60000' });
    assert.equal(overridden.worker.purgeIntervalMs, 60_000);
  });

  // RT2-09 (AI red team, pass 2): NODE_ENV must be explicit whenever the process is configured
  // to talk to something real.
  it('RT2-09: refuses a live provider with NODE_ENV unset', () => {
    try {
      parseConfig({
        ...base, PROVIDER_INBOUND: 'mailgun',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /NODE_ENV/);
    }
  });

  it('RT2-09: refuses a non-loopback APP_BASE_URL with NODE_ENV unset, even with every provider fake', () => {
    try {
      parseConfig({ ...base, APP_BASE_URL: 'https://app.swenlly.example' });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /NODE_ENV/);
    }
  });

  it('RT2-09: a loopback APP_BASE_URL with every provider fake and no NODE_ENV is still fine', () => {
    const config = parseConfig({ ...base, APP_BASE_URL: 'http://127.0.0.1:4000' });
    assert.equal(config.env, 'development');
  });

  it('RT2-09: PROVIDER_SCENARIO next to a live provider is refused in ANY NODE_ENV, not just production', () => {
    try {
      parseConfig({
        ...base, NODE_ENV: 'development', PROVIDER_INBOUND: 'mailgun', PROVIDER_SCENARIO: 'dmarcFail',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /PROVIDER_SCENARIO/);
    }
  });

  it('RT2-09: PROVIDER_SCENARIO with every provider fake is still fine (the ordinary dev/test case)', () => {
    const config = parseConfig({ ...base, NODE_ENV: 'development', PROVIDER_SCENARIO: 'dmarcFail' });
    assert.equal(config.providers.scenario, 'dmarcFail');
  });

  // -----------------------------------------------------------------------------------------
  // Code-review-2 must-fix 1 (`docs/review/26-code-review-2.md`): production hardening gated on
  // the `NODE_ENV` LITERAL, not liveness — `NODE_ENV=development` set EXPLICITLY (not merely
  // left unset, which RT2-09 already refuses) with a live provider sailed straight past the
  // session-secret / webhook-path-secret / authserv-id checks below.
  // -----------------------------------------------------------------------------------------

  it('must-fix 1: NODE_ENV=development + live Mailgun + default session secret refuses to boot', () => {
    try {
      parseConfig({
        ...base, NODE_ENV: 'development', PROVIDER_INBOUND: 'mailgun', PROVIDER_OUTBOUND: 'brevo',
        APP_BASE_URL: 'https://app.swenlly.com',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real',
        BREVO_API_KEY: 'real', BREVO_WEBHOOK_TOKEN: 'real',
        // SESSION_SECRET, INBOUND_WEBHOOK_PATH_SECRET, DELIVERY_WEBHOOK_PATH_SECRET,
        // MAILGUN_INBOUND_AUTHSERV_ID: every one left at its schema default, on purpose — this is
        // the exact reproduction from the code review.
      });
      assert.fail('expected a ConfigError — a live, internet-facing deploy must not boot with default secrets');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /SESSION_SECRET/);
      assert.match(err.message, /INBOUND_WEBHOOK_PATH_SECRET/);
      assert.match(err.message, /DELIVERY_WEBHOOK_PATH_SECRET/);
      assert.match(err.message, /MAILGUN_INBOUND_AUTHSERV_ID/);
    }
  });

  it('must-fix 1: a loopback APP_BASE_URL with every provider fake still boots in ANY NODE_ENV', () => {
    for (const nodeEnv of ['development', 'production'] as const) {
      const extra = nodeEnv === 'production'
        ? { SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
            INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
            DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment' }
        : {};
      const config = parseConfig({ ...base, NODE_ENV: nodeEnv, APP_BASE_URL: 'http://127.0.0.1:4000', ...extra });
      assert.equal(config.env, nodeEnv);
    }
  });

  it('must-fix 1: NODE_ENV=production with every provider fake and a loopback URL still requires ' +
     'real secrets — the explicit trigger stays live alongside the new liveness one', () => {
    assert.throws(
      () => parseConfig({ ...base, NODE_ENV: 'production', APP_BASE_URL: 'http://127.0.0.1:4000' }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /SESSION_SECRET/);
        return true;
      });
  });

  it('must-fix 1: a non-loopback APP_BASE_URL alone (no live provider) also triggers the hardening checks', () => {
    assert.throws(
      () => parseConfig({ ...base, NODE_ENV: 'development', APP_BASE_URL: 'https://app.swenlly.com' }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /SESSION_SECRET/);
        return true;
      });
  });

  // -----------------------------------------------------------------------------------------
  // S-3 (`docs/review/25-critic.md`): operator alerting config.
  // -----------------------------------------------------------------------------------------

  it('S-3: refuses an OPERATOR_ALERT_WEBHOOK_URL with no signing secret', () => {
    try {
      parseConfig({ ...base, OPERATOR_ALERT_WEBHOOK_URL: 'https://ops.example/hook' });
      assert.fail('expected a ConfigError');
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /OPERATOR_ALERT_WEBHOOK_SECRET/);
    }
  });

  it('S-3: an OPERATOR_ALERT_WEBHOOK_URL with a secret boots fine', () => {
    const config = parseConfig({
      ...base, OPERATOR_ALERT_WEBHOOK_URL: 'https://ops.example/hook',
      OPERATOR_ALERT_WEBHOOK_SECRET: 's3cr3t',
    });
    assert.equal(config.alerts.webhookUrl, 'https://ops.example/hook');
    assert.equal(config.alerts.webhookSecret, 's3cr3t');
  });

  it('S-3: both alert vars are optional — no warning, no error, outside production', () => {
    const config = parseConfig({ ...base });
    assert.equal(config.alerts.operatorEmail, null);
    assert.equal(config.alerts.webhookUrl, null);
    assert.deepEqual(config.warnings, [], 'a dev/test boot with nothing configured is not a warning-worthy state');
  });

  it('S-3: production with no operator alerting configured WARNS LOUDLY but still boots', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    });
    assert.ok(config.warnings.some((w) => /operator alerting/.test(w)),
      `expected a warning naming operator alerting, saw: ${JSON.stringify(config.warnings)}`);
  });

  it('must-fix 1: the operator-alerting warning ALSO fires under NODE_ENV=development with a ' +
     'live provider — the same liveness gate as the hardening checks above', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'development', PROVIDER_INBOUND: 'mailgun',
      MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    });
    assert.ok(config.warnings.some((w) => /operator alerting/.test(w)),
      `expected a warning naming operator alerting even outside NODE_ENV=production, saw: ${JSON.stringify(config.warnings)}`);
  });

  it('S-3: production WITH operator alerting configured has no such warning', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
    });
    assert.ok(!config.warnings.some((w) => /operator alerting/.test(w)));
  });
});
