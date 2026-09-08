/**
 * apps/api/test/helpers/dashboard.ts — sign in and drive the API the way a browser does.
 *
 * `signIn` goes through the REAL `POST /api/auth/login`: argon2 verification, the session row,
 * the `Set-Cookie` header, the derived CSRF token. Nothing about authentication is stubbed,
 * because the AC-D2 test's whole claim is "a signed-in customer of tenant A cannot reach tenant
 * B", and a fabricated session would prove something weaker.
 *
 * `api()` then sends every request with that cookie and that CSRF header, so a route which
 * forgot either fails here rather than in a browser.
 */
import type { TestApp, TestTenant } from './app.ts';
import { createOwnerUser } from '../../src/domain/auth/login.ts';

export type Session = {
  userId: string;
  email: string;
  password: string;
  cookie: string;
  csrfToken: string;
  tenantId: string;
};

export type ApiResponse<T = unknown> = { status: number; body: T };

export const OWNER_PASSWORD = 'correct-horse-battery-staple';

/** Create an owner for a tenant and sign them in through the real login route. */
export async function signIn(
  t: TestApp, tenant: TestTenant,
  opts: { email?: string; password?: string; displayName?: string } = {},
): Promise<Session> {
  const email = opts.email ?? `owner@${tenant.slug}.example`;
  const password = opts.password ?? OWNER_PASSWORD;
  const userId = await createOwnerUser(t.db, {
    tenantId: tenant.id, email, password,
    displayName: opts.displayName ?? `${tenant.slug} owner`,
  });

  const res = await t.app.http.inject({
    method: 'POST', url: '/api/auth/login',
    headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' },
    payload: JSON.stringify({ email, password }),
  });
  if (res.statusCode !== 200) {
    throw new Error(`login failed: ${res.statusCode} ${res.body}`);
  }
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!raw) throw new Error('login returned no Set-Cookie');
  const cookie = raw.split(';')[0]!;
  const csrfToken = (JSON.parse(res.body) as { csrfToken: string }).csrfToken;
  return { userId, email, password, cookie, csrfToken, tenantId: tenant.id };
}

/** One authenticated request. `body` is JSON-encoded; GET sends none. */
export async function api<T = unknown>(
  t: TestApp, session: Session | null,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown,
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (session) {
    headers['cookie'] = session.cookie;
    headers['x-swenlly-csrf'] = session.csrfToken;
  }
  const res = await t.app.http.inject({
    method, url, headers,
    ...(method === 'GET' ? {} : { payload: JSON.stringify(body ?? {}) }),
  });
  let parsed: unknown = res.body;
  try { parsed = JSON.parse(res.body); } catch { /* an HTML or empty body is a valid outcome */ }
  return { status: res.statusCode, body: parsed as T };
}
