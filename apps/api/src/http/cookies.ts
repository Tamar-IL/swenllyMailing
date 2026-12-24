/**
 * apps/api/src/http/cookies.ts — the session cookie, hand-rolled.
 *
 * No cookie plugin: this application sets exactly one cookie and reads exactly one, and a
 * dependency whose job is `split(';')` is a dependency whose upgrades we would have to track.
 * Everything security-relevant about the cookie is a flag, and the flags are here where a
 * reviewer can read them in one screen.
 *
 * **The `__Host-` prefix and why it is conditional.** Architecture §7.1 names
 * `__Host-swenlly_sid`. A browser refuses a `__Host-` cookie that is not `Secure`, and refuses a
 * `Secure` cookie over plain http — so on a development or test origin the documented name
 * cannot be set at all, and hard-coding it would mean the login flow works everywhere except the
 * machine it is developed on. The name and the `Secure` flag therefore follow the configured
 * origin: `https` → `__Host-swenlly_sid; Secure`, which is the production shape and the one the
 * architecture specifies; otherwise the plain name. The prefix is a browser-enforced guarantee
 * (host-only, path `/`, secure), so this is the one place in the codebase where a value differs
 * between environments *because the browser's rules differ*, not because we relaxed something.
 *
 * `SameSite=Lax` is half of the CSRF story; the other half is the `X-Swenlly-CSRF` header
 * enforced in `kernel.ts`. Lax alone would still permit a top-level cross-site GET to carry the
 * cookie, which is fine — no GET in this API changes state.
 */
import { createHmac } from 'node:crypto';
import type { Config } from '../config.ts';

const SECURE_NAME = '__Host-swenlly_sid';
const PLAIN_NAME = 'swenlly_sid';

export const isSecureOrigin = (config: Config): boolean =>
  config.appBaseUrl.startsWith('https://');

export const SESSION_COOKIE = (config: Config): string =>
  (isSecureOrigin(config) ? SECURE_NAME : PLAIN_NAME);

/** Read one cookie out of a raw `Cookie:` header. Returns null for absent or empty. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    if (value.length === 0) return null;
    try { return decodeURIComponent(value); } catch { return null; }   // not one of ours: the same as no cookie
  }
  return null;
}

export function sessionCookieHeader(
  config: Config, rawSessionId: string, maxAgeSeconds: number,
): string {
  const secure = isSecureOrigin(config);
  const parts = [
    `${SESSION_COOKIE(config)}=${encodeURIComponent(rawSessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Expire the cookie. `Max-Age=0` plus an epoch `Expires` covers every client we care about. */
export function clearSessionCookieHeader(config: Config): string {
  const parts = [
    `${SESSION_COOKIE(config)}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isSecureOrigin(config)) parts.push('Secure');
  return parts.join('; ');
}

/**
 * The CSRF token, DERIVED rather than stored: `HMAC(sessionSecret, sessionKey)`.
 *
 * There is no second table and no second cookie to keep in sync, and the token is worthless
 * without the session it is bound to — an attacker who somehow learned a token for one session
 * cannot use it with another. It is safe to hand to the page (it goes out in the `/api/auth/me`
 * body, not in a cookie) because knowing it grants nothing without the `HttpOnly` session
 * cookie, and the whole point of the pair is that a cross-site attacker can obtain neither.
 *
 * It is also bound to the BUSINESS the page was opened in. Somebody who switches business in one tab leaves other tabs showing
 * the old one; without this, saving there would write one business's words into another.
 */
export function csrfTokenFor(sessionKey: string, secret: string, tenantId = ''): string {
  return createHmac('sha256', secret).update(tenantId === '' ? `csrf:${sessionKey}` : `csrf:${sessionKey}:${tenantId}`).digest('base64url');
}
