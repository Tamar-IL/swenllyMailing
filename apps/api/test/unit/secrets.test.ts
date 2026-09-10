/**
 * apps/api/test/unit/secrets.test.ts — the auth primitives, without a database.
 *
 * The cases here are the ones whose failure is invisible: a password hash that is not argon2id,
 * a code generator that never emits a leading zero, a comparison that short-circuits, a cookie
 * that silently drops `Secure` in production. None of these break a test that merely "logs in".
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LENGTH, codeHash, digestsMatch, hashPassword, isCodeShaped, MIN_PASSWORD_LENGTH,
  mintCode, mintSessionId, sessionKey, sha256Hex, verifyPassword,
} from '../../src/lib/secrets.ts';
import {
  clearSessionCookieHeader, csrfTokenFor, readCookie, sessionCookieHeader, SESSION_COOKIE,
} from '../../src/http/cookies.ts';
import { parseConfig } from '../../src/config.ts';
import { lockoutMs, LOCK_THRESHOLD } from '../../src/domain/auth/login.ts';

// NODE_ENV: 'test' — this helper only needs a Config object with a particular `appBaseUrl` to
// build a cookie against; it is not exercising config hardening at all. `'test'` (rather than the
// literal default `'development'`) keeps it exempt from must-fix 1's liveness-gated checks (a
// non-loopback `baseUrl` would otherwise demand real SESSION_SECRET/webhook-secret values that
// have nothing to do with what this file tests) — see `config.ts`'s `isLiveDeployment` doc
// comment for why `NODE_ENV==='test'` is the correct exemption, not a loophole.
const configFor = (baseUrl: string) => parseConfig({
  NODE_ENV: 'test',
  APP_BASE_URL: baseUrl,
  DATABASE_URL: 'postgres://app@/db',
  DATABASE_SYSTEM_URL: 'postgres://system@/db',
});

describe('secrets: passwords', () => {
  it('produces an argon2ID digest, not argon2i and not argon2d', async () => {
    const hash = await hashPassword('a-perfectly-fine-passphrase');
    // The variant is in the digest's own prefix. `@node-rs/argon2` exports the variant as an
    // ambient const enum that `verbatimModuleSyntax` cannot reference, so the numeric value is
    // passed literally in secrets.ts — this assertion is what keeps that literal honest.
    assert.match(hash, /^\$argon2id\$/);
    assert.match(hash, /m=19456,t=2,p=1/);
  });

  it('round-trips, and a wrong password is false rather than an exception', async () => {
    const hash = await hashPassword('a-perfectly-fine-passphrase');
    assert.equal(await verifyPassword('a-perfectly-fine-passphrase', hash), true);
    assert.equal(await verifyPassword('nearly-the-right-passphrase', hash), false);
  });

  it('a corrupt stored hash is a failed login, never a 500', async () => {
    // A 500 here would tell an attacker they found an account with an interesting row.
    assert.equal(await verifyPassword('anything', 'not-a-hash-at-all'), false);
    assert.equal(await verifyPassword('anything', ''), false);
  });

  it('refuses to hash a password below the minimum length', async () => {
    await assert.rejects(() => hashPassword('short'), /at least/);
    assert.equal(MIN_PASSWORD_LENGTH, 10);
  });

  it('two hashes of the same password differ — the salt is real', async () => {
    const [a, b] = await Promise.all([hashPassword('same-passphrase-twice'), hashPassword('same-passphrase-twice')]);
    assert.notEqual(a, b);
  });
});

describe('secrets: session ids and codes', () => {
  it('a session id is unguessable, and the stored key is its hash', () => {
    const ids = new Set(Array.from({ length: 200 }, () => mintSessionId()));
    assert.equal(ids.size, 200, 'no collisions in 200 draws');
    const raw = mintSessionId();
    assert.equal(sessionKey(raw), sha256Hex(raw));
    assert.match(sessionKey(raw), /^[0-9a-f]{64}$/, 'must match the sessions.id CHECK from 0003');
    assert.notEqual(sessionKey(raw), raw, 'a database read must not be able to mint a cookie');
  });

  it('a code is exactly six digits, leading zeros included', () => {
    const codes = Array.from({ length: 3000 }, () => mintCode());
    for (const code of codes) {
      assert.equal(code.length, CODE_LENGTH);
      assert.match(code, /^[0-9]{6}$/);
    }
    // The classic bug: `String(randomInt(...))` without padding never produces `0xxxxx`, which
    // quietly removes a tenth of the keyspace AND makes those codes untypeable.
    assert.ok(codes.some((c) => c.startsWith('0')), 'leading-zero codes must be reachable');
    assert.ok(new Set(codes).size > 2500, 'the distribution must not be degenerate');
  });

  it('code shape is validated before it is compared', () => {
    assert.equal(isCodeShaped('012345'), true);
    assert.equal(isCodeShaped(' 012345 '), true, 'a pasted code carries whitespace');
    assert.equal(isCodeShaped('12345'), false);
    assert.equal(isCodeShaped('abcdef'), false);
    assert.equal(isCodeShaped("' OR 1=1 --"), false);
  });

  it('code hashing ignores surrounding whitespace, because people paste', () => {
    assert.equal(codeHash('481203'), codeHash('  481203\n'));
    assert.notEqual(codeHash('481203'), codeHash('481204'));
  });

  it('digest comparison is length-safe and value-correct', () => {
    const a = codeHash('481203');
    assert.equal(digestsMatch(a, a), true);
    assert.equal(digestsMatch(a, codeHash('481204')), false);
    // `timingSafeEqual` throws on a length mismatch; the wrapper must answer false instead.
    assert.equal(digestsMatch(a, 'short'), false);
    assert.equal(digestsMatch('', ''), true);
  });
});

describe('the login lockout curve', () => {
  it('does not lock before the threshold, then backs off exponentially and caps at an hour', () => {
    assert.equal(lockoutMs(LOCK_THRESHOLD), 60_000, 'the first lock is one minute');
    assert.equal(lockoutMs(LOCK_THRESHOLD + 1), 120_000);
    assert.equal(lockoutMs(LOCK_THRESHOLD + 2), 240_000);
    assert.equal(lockoutMs(LOCK_THRESHOLD + 20), 3_600_000, 'capped, so an account is never bricked');
  });
});

describe('the session cookie', () => {
  it('is `__Host-` + Secure on an https origin — the architecture §7.1 shape', () => {
    const config = configFor('https://app.swenlly.com');
    assert.equal(SESSION_COOKIE(config), '__Host-swenlly_sid');
    const header = sessionCookieHeader(config, 'abc123', 3600);
    assert.match(header, /^__Host-swenlly_sid=abc123/);
    assert.match(header, /Secure/);
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Path=\//);
  });

  it('drops the prefix and Secure on http, because a browser would refuse the cookie outright', () => {
    const config = configFor('http://localhost:3000');
    assert.equal(SESSION_COOKIE(config), 'swenlly_sid');
    const header = sessionCookieHeader(config, 'abc123', 3600);
    assert.doesNotMatch(header, /Secure/);
    assert.doesNotMatch(header, /__Host-/);
    // Everything else is unchanged: the relaxation is exactly the browser's own rule, no more.
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
  });

  it('clearing expires the cookie by both mechanisms', () => {
    const header = clearSessionCookieHeader(configFor('https://app.swenlly.com'));
    assert.match(header, /Max-Age=0/);
    assert.match(header, /Expires=Thu, 01 Jan 1970/);
  });

  it('reads one cookie out of a crowded header, and nothing out of an empty one', () => {
    const header = '_ga=GA1.2.3; swenlly_sid=the-value; other=x';
    assert.equal(readCookie(header, 'swenlly_sid'), 'the-value');
    assert.equal(readCookie(header, 'missing'), null);
    assert.equal(readCookie(undefined, 'swenlly_sid'), null);
    assert.equal(readCookie('swenlly_sid=', 'swenlly_sid'), null, 'an empty value is no cookie');
    // A prefix must not match: `x_swenlly_sid` is a different cookie.
    assert.equal(readCookie('x_swenlly_sid=nope', 'swenlly_sid'), null);
    assert.equal(readCookie('swenlly_sid=a%2Bb', 'swenlly_sid'), 'a+b', 'values are URL-decoded');
  });
});

describe('the CSRF token', () => {
  it('is bound to its session and to the server secret', () => {
    const key = sessionKey(mintSessionId());
    const other = sessionKey(mintSessionId());
    assert.equal(csrfTokenFor(key, 's3cret'), csrfTokenFor(key, 's3cret'), 'stable for one session');
    assert.notEqual(csrfTokenFor(key, 's3cret'), csrfTokenFor(other, 's3cret'),
      'a token from one session must not be usable with another');
    assert.notEqual(csrfTokenFor(key, 's3cret'), csrfTokenFor(key, 'different-secret'));
  });

  it('does not leak the session key it is derived from', () => {
    const key = sessionKey(mintSessionId());
    const token = csrfTokenFor(key, 's3cret');
    assert.ok(!token.includes(key));
    assert.ok(!key.includes(token));
  });
});
