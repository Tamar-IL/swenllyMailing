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
import { parseConfig, isAnyProviderLive } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { createMailgunInbound } from '../../src/adapters/mailgun/inbound.ts';

const base = {
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  // Subscription billing: a live deployment with BILLING_ENABLED=true (the default) and the fake
  // payment provider is refused at boot (`config.ts`). The suites below test OTHER guards on live
  // configs, so `base` states the billing decision explicitly; the billing guards themselves are
  // tested in their own describe block at the bottom, from configs that do NOT inherit this.
  BILLING_ENABLED: 'false',
  IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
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
      // Critic final pass S-3 gap 1 (fix round 6B): a live provider with no operator-alert sink
      // now fails fast (see the "S-3 gap 1" cases below) — set here so this case keeps testing
      // only what it was written to test, the authserv-id contract.
      OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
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
  // AppSec H-1 (`docs/review/32-appsec-drive.md`), architecture §7 item 9: the Drive-connect
  // test/dev endpoint overrides (`GOOGLE_OAUTH_*_URL`/`GDRIVE_*_URL`) used to be rejected only
  // under the `NODE_ENV === 'production'` LITERAL, unlike every sibling hardening check a few
  // lines above (SESSION_SECRET, both webhook path secrets, MAILGUN_INBOUND_AUTHSERV_ID), which
  // Code-review-2 must-fix 1 / RT2-09 already widened to the `isLive` idiom. A live, publicly
  // reachable deploy under an EXPLICIT `NODE_ENV=development` sailed straight past it with these
  // overrides pointed at an attacker-controlled host — this is the config test the architecture
  // (§7 item 9) already claimed existed.
  // -----------------------------------------------------------------------------------------

  const driveLiveCreds = {
    GOOGLE_CONNECT_ENABLED: 'true',
    GOOGLE_OAUTH_CLIENT_ID: 'a-client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'a-client-secret',
    DATABASE_SECRETS_URL: 'postgres://swenlly_secrets@localhost/swenlly',
    TOKEN_KEK: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=', // 32 zero-free bytes, base64
  };

  it('AppSec H-1: a public APP_BASE_URL + GOOGLE_CONNECT_ENABLED=true + an override URL + ' +
     'NODE_ENV=development refuses to boot', () => {
    assert.throws(
      () => parseConfig({
        ...base, ...driveLiveCreds,
        NODE_ENV: 'development',
        APP_BASE_URL: 'https://app.swenlly.com',
        SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
        DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
        GOOGLE_OAUTH_AUTHORIZE_URL: 'https://attacker.example/authorize',
        GOOGLE_OAUTH_TOKEN_URL: 'https://attacker.example/token',
        GOOGLE_OAUTH_REVOKE_URL: 'https://attacker.example/revoke',
        GDRIVE_BASE_URL: 'https://attacker.example/drive',
        GDRIVE_UPLOAD_URL: 'https://attacker.example/upload',
      }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        for (const key of [
          'GOOGLE_OAUTH_AUTHORIZE_URL', 'GOOGLE_OAUTH_TOKEN_URL', 'GOOGLE_OAUTH_REVOKE_URL',
          'GDRIVE_BASE_URL', 'GDRIVE_UPLOAD_URL',
        ]) {
          assert.match(err.message, new RegExp(key), `expected ${key} to be named as refused`);
        }
        return true;
      });
  });

  it('AppSec H-1: the same overrides are refused via a LIVE PROVIDER alone (loopback APP_BASE_URL, ' +
     'NODE_ENV=development, live Mailgun) — liveness, not just a public origin, must trigger it', () => {
    assert.throws(
      () => parseConfig({
        ...base, ...driveLiveCreds,
        NODE_ENV: 'development',
        APP_BASE_URL: 'http://127.0.0.1:4000',
        PROVIDER_INBOUND: 'mailgun',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
        SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
        DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
        OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
        GOOGLE_OAUTH_TOKEN_URL: 'https://attacker.example/token',
      }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /GOOGLE_OAUTH_TOKEN_URL/);
        return true;
      });
  });

  it('AppSec H-1: NODE_ENV=test + loopback APP_BASE_URL + Drive overrides still boots — the fake ' +
     'Google test harness and scripts/boot-check-drive.ts both depend on this', () => {
    const config = parseConfig({
      ...base, ...driveLiveCreds,
      NODE_ENV: 'test',
      APP_BASE_URL: 'http://127.0.0.1:20000',
      GOOGLE_OAUTH_AUTHORIZE_URL: 'http://127.0.0.1:20001/authorize',
      GOOGLE_OAUTH_TOKEN_URL: 'http://127.0.0.1:20001/token',
      GOOGLE_OAUTH_REVOKE_URL: 'http://127.0.0.1:20001/revoke',
      GDRIVE_BASE_URL: 'http://127.0.0.1:20001/drive',
      GDRIVE_UPLOAD_URL: 'http://127.0.0.1:20001/upload',
    });
    assert.equal(config.env, 'test');
    assert.equal(config.driveConnect.oauth.tokenUrl, 'http://127.0.0.1:20001/token');
    assert.equal(config.driveConnect.gdrive.baseUrl, 'http://127.0.0.1:20001/drive');
  });

  it('AppSec H-1: NODE_ENV=production still refuses the overrides (the pre-existing, narrower case)', () => {
    assert.throws(
      () => parseConfig({
        ...base, ...driveLiveCreds,
        NODE_ENV: 'production',
        APP_BASE_URL: 'https://app.swenlly.com',
        SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
        DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
        GDRIVE_UPLOAD_URL: 'https://attacker.example/upload',
      }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /GDRIVE_UPLOAD_URL/);
        return true;
      });
  });

  it('AppSec H-1: no overrides set at all, on a live public deploy, still boots (the ordinary ' +
     'production case using real Google endpoints)', () => {
    const config = parseConfig({
      ...base, ...driveLiveCreds,
      NODE_ENV: 'production',
      APP_BASE_URL: 'https://app.swenlly.com',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    });
    assert.equal(config.driveConnect.oauth.tokenUrl, 'https://oauth2.googleapis.com/token');
  });

  // AppSec H-1, sibling gap: the https-redirect-uri requirement (architecture §1.5) had the SAME
  // `NODE_ENV === 'production'`-only literal. Widened to fire on any non-loopback APP_BASE_URL
  // too — but deliberately NOT on bare `isLive`, since `isLive` also trips on an unrelated live
  // provider (e.g. Mailgun) while APP_BASE_URL stays loopback, a blessed mixed topology where
  // Google's own rules require plain http, not https.
  it('AppSec H-1 sibling: GOOGLE_CONNECT_ENABLED=true + a non-loopback http APP_BASE_URL + ' +
     'NODE_ENV=development refuses to boot (architecture §1.5, widened past production-only)', () => {
    assert.throws(
      () => parseConfig({
        ...base, ...driveLiveCreds,
        NODE_ENV: 'development',
        APP_BASE_URL: 'http://app.swenlly.com',
        SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
        INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
        DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /APP_BASE_URL must be https/);
        return true;
      });
  });

  it('AppSec H-1 sibling: GOOGLE_CONNECT_ENABLED=true + a loopback http APP_BASE_URL + a live ' +
     'OTHER provider still boots — the blessed mixed-topology case (composition.ts) must not break', () => {
    const config = parseConfig({
      ...base, ...driveLiveCreds,
      NODE_ENV: 'development',
      APP_BASE_URL: 'http://127.0.0.1:4000',
      PROVIDER_INBOUND: 'mailgun',
      MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
    });
    assert.equal(config.driveConnect.redirectUri, `http://127.0.0.1:${config.port}/api/integrations/drive/callback`);
  });

  // -----------------------------------------------------------------------------------------
  // Blank optional URLs read as unset (a verbatim .env.example must boot); the Mailgun region knob.
  // -----------------------------------------------------------------------------------------

  const OPTIONAL_URL_KEYS = [
    'CANARY_FETCH_PROXY_URL', 'GOOGLE_OAUTH_AUTHORIZE_URL', 'GOOGLE_OAUTH_TOKEN_URL',
    'GOOGLE_OAUTH_REVOKE_URL', 'GDRIVE_BASE_URL', 'GDRIVE_UPLOAD_URL', 'OPERATOR_ALERT_WEBHOOK_URL',
  ] as const;

  it('every optional URL set to the empty string is accepted and reads as unset', () => {
    const blank = Object.fromEntries(OPTIONAL_URL_KEYS.map((k) => [k, '']));
    const config = parseConfig({ ...base, ...blank, MAILGUN_BASE_URL: '' });
    assert.equal(config.canary.fetchProxyUrl, null);
    assert.equal(config.alerts.webhookUrl, null);
    assert.equal(config.driveConnect.gdrive.baseUrl, null);
    assert.equal(config.driveConnect.gdrive.uploadUrl, null);
    assert.equal(config.inbound.mailgunApiBaseUrl, 'https://api.mailgun.net/v3', 'blank = the US default');
  });

  for (const key of OPTIONAL_URL_KEYS) {
    it(`${key}: a non-blank value that is not a URL is rejected`, () => {
      assert.throws(() => parseConfig({ ...base, [key]: 'not-a-url' }), (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, new RegExp(key));
        return true;
      });
    });
  }

  it('a non-empty Drive override is STILL refused on a live deployment (blank handling did not loosen the interlock)', () => {
    assert.throws(() => parseConfig({
      ...base, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      OPERATOR_ALERT_EMAIL: 'ops@swenlly.com', GDRIVE_BASE_URL: 'https://evil.example/drive/v3',
    }), /GDRIVE_BASE_URL is a test\/dev affordance/);
  });

  it('MAILGUN_BASE_URL: defaults to US, accepts the EU region, normalizes a trailing slash', () => {
    assert.equal(parseConfig({ ...base }).inbound.mailgunApiBaseUrl, 'https://api.mailgun.net/v3');
    assert.equal(parseConfig({ ...base, MAILGUN_BASE_URL: 'https://api.eu.mailgun.net/v3' }).inbound.mailgunApiBaseUrl,
      'https://api.eu.mailgun.net/v3');
    assert.equal(parseConfig({ ...base, MAILGUN_BASE_URL: ' https://api.eu.mailgun.net/v3/ ' }).inbound.mailgunApiBaseUrl,
      'https://api.eu.mailgun.net/v3');
  });

  for (const bad of [
    'http://api.mailgun.net/v3',                    // not https
    'https://evil.example/v3',                      // arbitrary host
    'https://api.mailgun.net.evil.example/v3',      // allowlisted name as a prefix of another host
    'https://evil.example/@api.mailgun.net/v3',     // allowlisted name hidden in the path
    'https://api.mailgun.net@evil.example/v3',      // allowlisted name as userinfo
    'https://user:pw@api.mailgun.net/v3',           // credentials in the URL
    'https://api.mailgun.net:8443/v3',              // non-default port
    'https://api.mailgun.net/v3?x=1',               // query
    'https://api.mailgun.net/v4',                   // wrong path
    'https://api.mailgun.net',                      // no path
    'api.mailgun.net/v3',                           // not a URL
    'https://localhost/v3',
  ]) {
    it(`MAILGUN_BASE_URL: refuses ${bad}`, () => {
      assert.throws(() => parseConfig({ ...base, MAILGUN_BASE_URL: bad }), (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /MAILGUN_BASE_URL/);
        return true;
      });
    });
  }

  it('MAILGUN_BASE_URL reaches the Mailgun routes client: ensureRoute posts to the configured region', async () => {
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ route: { id: 'r1', expression: 'p' } }), { status: 200 });
    }) as typeof fetch;
    try {
      const config = parseConfig({ ...base, MAILGUN_BASE_URL: 'https://api.eu.mailgun.net/v3' });
      const adapter = createMailgunInbound({
        signingKey: 'k', authservId: 'mx.mailgun.org', maxSkewSeconds: 300, apiKey: 'key',
        apiBaseUrl: config.inbound.mailgunApiBaseUrl,
      });
      await adapter.ensureRoute({ pattern: 'p', forwardUrl: 'https://app.example/hooks/inbound/x' });
      assert.deepEqual(calls, ['https://api.eu.mailgun.net/v3/routes']);
    } finally { globalThis.fetch = realFetch; }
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

  // AMENDMENT (fix round 6B, backend-engineer, `docs/review/29-critic-final.md` S-3 gap 1): this
  // case originally asserted that a live provider with no alert sink only WARNS under
  // NODE_ENV=development. The critic's final pass named that gap directly — "the same build
  // turned an unverified assumption into a fail-closed interlock [C-1] and left the paging path
  // … as a log line" — so a live provider with no `OPERATOR_ALERT_EMAIL`/`_WEBHOOK_URL` now
  // FAILS FAST instead (see the new cases just below). The warning-only behavior survives only
  // for the narrower case the fix deliberately preserves: a non-loopback origin with every
  // provider still FAKE (no live provider actually capable of a paged-worthy anomaly) — that case
  // is covered by the untouched "S-3: production with no operator alerting configured" case above.
  it('S-3 gap 1: a live provider with no alert sink now REFUSES to boot, in any NODE_ENV', () => {
    for (const nodeEnv of ['development', 'production'] as const) {
      assert.throws(
        () => parseConfig({
          ...base, NODE_ENV: nodeEnv, PROVIDER_INBOUND: 'mailgun',
          MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
          SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
          INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
          DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
        }),
        (err: unknown) => {
          assert.ok(err instanceof ConfigError, `NODE_ENV=${nodeEnv}`);
          assert.match(err.message, /OPERATOR_ALERT_EMAIL or OPERATOR_ALERT_WEBHOOK_URL must be set/);
          return true;
        });
    }
  });

  it('S-3 gap 1: blank alert variables (a verbatim example file) count as NOT configured; a webhook alone satisfies the rule', () => {
    const live = {
      ...base, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example', PROVIDER_INBOUND: 'mailgun',
      MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    };
    assert.throws(
      () => parseConfig({ ...live, OPERATOR_ALERT_EMAIL: '', OPERATOR_ALERT_WEBHOOK_URL: '', OPERATOR_ALERT_WEBHOOK_SECRET: '' }),
      /OPERATOR_ALERT_EMAIL or OPERATOR_ALERT_WEBHOOK_URL must be set/);
    assert.throws(() => parseConfig({ ...live, OPERATOR_ALERT_EMAIL: '   ' }), /OPERATOR_ALERT_EMAIL or OPERATOR_ALERT_WEBHOOK_URL must be set/);
    const ok = parseConfig({
      ...live, OPERATOR_ALERT_EMAIL: '', OPERATOR_ALERT_WEBHOOK_URL: 'https://ops.example/hook', OPERATOR_ALERT_WEBHOOK_SECRET: 's3cr3t',
    });
    assert.equal(ok.alerts.operatorEmail, null);
    assert.equal(ok.alerts.webhookUrl, 'https://ops.example/hook');
  });

  it('S-3 gap 1: the same live provider boots fine once an alert sink is configured', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'development', PROVIDER_INBOUND: 'mailgun',
      MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real', MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
    });
    assert.ok(!config.warnings.some((w) => /operator alerting/.test(w)));
  });

  it('S-3 gap 1: fakes-only at a non-loopback origin still only WARNS — nothing live to page about', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'development', APP_BASE_URL: 'https://app.swenlly.com',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    });
    assert.ok(config.warnings.some((w) => /operator alerting/.test(w)),
      `expected a warning, not a fail-fast, when no provider is actually live: ${JSON.stringify(config.warnings)}`);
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

// N-6 (critic final pass, `docs/review/29-critic-final.md`): `isAnyProviderLive` is the exact
// "is any provider live" definition `scripts/create-tenant.ts` uses to refuse `--database`
// alongside a live provider — see `apps/api/test/integration/create-tenant-cli.test.ts` for the
// real-process end-to-end proof; this pins the helper itself against every one of the five
// provider fields, in isolation.
describe('N-6: isAnyProviderLive — the exact "is any provider live" definition create-tenant.ts uses', () => {
  const allFake = parseConfig({
    DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
    DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  }).providers;

  it('every provider fake (the ordinary default) is not live', () => {
    assert.equal(isAnyProviderLive(allFake), false);
  });

  for (const [field, live] of [
    ['inbound', 'mailgun'], ['outbound', 'brevo'], ['privateShare', 'gdrive'],
    ['publicLink', 'zoho'], ['blob', 's3'],
  ] as const) {
    it(`live via providers.${field} = '${live}' alone`, () => {
      assert.equal(isAnyProviderLive({ ...allFake, [field]: live }), true);
    });
  }
});

describe('subscription billing config (docs/06-prd-subscription-billing.md §7.1)', () => {
  const dbOnly = {
    DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
    DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  };

  it('defaults to billing ON with the fake provider and an 18% VAT rate in development', () => {
    const config = parseConfig({ ...dbOnly });
    assert.equal(config.billing.enabled, true);
    assert.equal(config.billing.paymentProvider, 'fake');
    assert.equal(config.billing.vatRateBp, 1800);
  });

  it('refuses production with billing on and the FAKE provider — it would suspend accounts and charge nobody', () => {
    assert.throws(
      () => parseConfig({ ...dbOnly, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example' }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /BILLING_ENABLED=true with PAYMENT_PROVIDER=fake/);
        return true;
      });
  });

  it('refuses PAYMENT_PROVIDER=upay in every environment until the adapter exists — never a pretend charge', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      assert.throws(
        () => parseConfig({ ...dbOnly, NODE_ENV, PAYMENT_PROVIDER: 'upay' }),
        (err: unknown) => {
          assert.ok(err instanceof ConfigError);
          assert.match(err.message, /UPAY adapter is not built yet/);
          return true;
        }, `NODE_ENV=${NODE_ENV}`);
    }
  });

  it('boots production with BILLING_ENABLED=false — the explicit "not billing yet" decision', () => {
    const config = parseConfig({
      ...dbOnly, NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
      SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
      INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
      DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
      BILLING_ENABLED: 'false',
      IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
    });
    assert.equal(config.billing.enabled, false);
  });
});
