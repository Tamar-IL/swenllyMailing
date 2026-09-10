/**
 * RT3-06 (AI Red Team, pass 3) — **the fix-round-5 liveness gate has exactly one hole left, and
 * it is the one the fix explicitly carved out: `NODE_ENV=test`.**
 *
 * Code-review-2 must-fix 1 is genuinely closed for the case it named: an explicit
 * `NODE_ENV=development` with a real `APP_BASE_URL` is now refused (case 2 below proves it, so
 * this file also serves as the "the fix did not regress" check pass 3 was asked for). But every
 * widened check is written `e.NODE_ENV === 'production' || (isLive && e.NODE_ENV !== 'test')`,
 * and `isLiveDeployment`'s doc comment justifies the exclusion like this:
 *
 *   > no live provider can ever be reached under `NODE_ENV=test`, so there is no secret here
 *   > worth protecting with a fail-fast in test runs.
 *
 * That reasons about PROVIDER reachability. The values being protected are not provider
 * credentials: `INBOUND_WEBHOOK_PATH_SECRET` and `DELIVERY_WEBHOOK_PATH_SECRET` are the "32-byte
 * random path segment" architecture §6.1 step 7 names as the webhook's ONLY access control, and
 * `MAILGUN_INBOUND_AUTHSERV_ID` is the entire §6.2 auth-results defense. A deployment reachable
 * at a real public origin has a real dashboard in front of real subscriber PII and real consent
 * records whether or not its providers are fakes — a staging/demo environment stood up with
 * `NODE_ENV=test` (which is exactly what a deployer copying the CI env would produce) boots with
 * every one of those at its published default and says nothing.
 *
 * A CORRECTION TO CODE-REVIEW-2, on the record: that review said a known `SESSION_SECRET` means
 * "an attacker can forge a valid session cookie for any user (full auth bypass)". Reading
 * `http/cookies.ts`, that is NOT what this secret does — sessions are opaque random ids resolved
 * against a database row, and `sessionSecret` is used only by `csrfTokenFor` to DERIVE a CSRF
 * token from an already-known session key. Knowing the secret alone forges nothing. The fix is
 * still right; the stated impact was not. The webhook path secrets and the authserv-id are the
 * values that actually matter here.
 *
 * SEVERITY: MEDIUM — a misconfiguration, but precisely the class of misconfiguration the
 * liveness gate exists to make impossible, left open by a carve-out whose rationale does not
 * cover what it is guarding.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';

const base = {
  DATABASE_URL: 'postgres://swenlly_app:x@localhost:5432/d',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system:x@localhost:5432/d',
  PLATFORM_MAIL_DOMAIN: 'mg.swenlly.com',
};

describe('RT3-06: the liveness gate\'s NODE_ENV=test carve-out', () => {
  it('case 1 (VULNERABLE): a publicly-reachable origin under NODE_ENV=test boots on every default', () => {
    const config = parseConfig({
      ...base, NODE_ENV: 'test', APP_BASE_URL: 'https://app.swenlly.com',
    } as never);

    assert.equal(config.inbound.webhookPathSecret, 'dev-inbound-hook',
      'VULNERABLE: the webhook\'s only access control (§6.1 step 7) is the documented dev default');
    assert.equal(config.delivery.webhookPathSecret, 'dev-delivery-hook');
    assert.equal(config.inbound.authservId, 'mx.mailgun.org',
      'VULNERABLE: RT-01\'s "an operator must type it, not inherit it silently" is skipped');
    assert.ok(config.sessionSecret.startsWith('development-'));
  });

  it('case 2 (fix did not regress): the same config under NODE_ENV=development is refused', () => {
    assert.throws(
      () => parseConfig({ ...base, NODE_ENV: 'development', APP_BASE_URL: 'https://app.swenlly.com' } as never),
      /SESSION_SECRET must be set[\s\S]*INBOUND_WEBHOOK_PATH_SECRET/,
      'code-review-2 must-fix 1 stays closed');
  });

  it('case 3 (fix did not regress): a live provider under NODE_ENV=development is refused', () => {
    assert.throws(
      () => parseConfig({
        ...base, NODE_ENV: 'development', APP_BASE_URL: 'http://localhost:3000',
        PROVIDER_INBOUND: 'mailgun', MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k',
      } as never),
      /MAILGUN_INBOUND_AUTHSERV_ID must be explicitly set/,
      'liveness is inferred from the provider, not the label');
  });

  it('case 4 (innocent traffic): the ordinary loopback dev loop still boots untouched', () => {
    const config = parseConfig({ ...base, NODE_ENV: 'development', APP_BASE_URL: 'http://localhost:3000' } as never);
    assert.equal(config.appBaseUrl, 'http://localhost:3000');
  });

  // Backend-engineer's own negative case (fix round 6B, `docs/design/13-orchestrator-decisions.md`
  // Round 11): the fix this finding actually asked for — "NODE_ENV=test + non-loopback origin +
  // any live provider must refuse to boot" — turns out to ALREADY hold at HEAD, and more broadly
  // than asked: `crossFieldChecks`' `if (e.NODE_ENV === 'test') { for (live) push problem }`
  // block (config.ts, just above `isLiveDeployment`) rejects ANY live provider under
  // `NODE_ENV=test` unconditionally, before `APP_BASE_URL`'s loopback status is even consulted.
  // That is why case 1 above is legitimately unchanged: it configures NO live provider (fakes
  // only), which is the one combination the harness's non-loopback fixture needs to keep working,
  // and which this finding never asked to close. These two cases pin the actually-required
  // boundary directly, across two different live-provider kinds (not just mailgun, so the fix is
  // confirmed to be provider-generic, not a mailgun-specific check).
  it('case 5 (backend-engineer, FIX CONTRACT): NODE_ENV=test + non-loopback + a live provider refuses to boot', () => {
    assert.throws(
      () => parseConfig({
        ...base, NODE_ENV: 'test', APP_BASE_URL: 'https://app.swenlly.com',
        PROVIDER_INBOUND: 'mailgun', MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k',
        MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      } as never),
      /LIVE provider and NODE_ENV=test/,
      'a live inbound provider under NODE_ENV=test refuses to boot even at a real public origin');

    assert.throws(
      () => parseConfig({
        ...base, NODE_ENV: 'test', APP_BASE_URL: 'https://app.swenlly.com',
        PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 'k',
      } as never),
      /LIVE provider and NODE_ENV=test/,
      'not mailgun-specific: any of the five live provider modes trips the same refusal');
  });

  it('case 6 (backend-engineer, defense in depth): the same refusal holds even at a loopback origin', () => {
    assert.throws(
      () => parseConfig({
        ...base, NODE_ENV: 'test', APP_BASE_URL: 'http://localhost:3000',
        PROVIDER_INBOUND: 'mailgun', MAILGUN_WEBHOOK_SIGNING_KEY: 'k', MAILGUN_API_KEY: 'k',
        MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
      } as never),
      /LIVE provider and NODE_ENV=test/,
      'the refusal is not conditioned on the origin at all — a live provider and NODE_ENV=test '
      + 'never coexist, loopback or not');
  });
});
