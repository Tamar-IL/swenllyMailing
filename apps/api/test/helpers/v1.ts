/** Drive the public API the way a program does: a key in the header, no cookie. */
import type { TestApp } from './app.ts';
import { api, type Session } from './dashboard.ts';

export type V1Response<T = Record<string, unknown>> = { status: number; body: T; headers: Record<string, unknown> };

export async function makeKey(t: TestApp, s: Session, scopes: string[], extra: Record<string, unknown> = {}): Promise<{ id: string; secret: string }> {
  const r = await api<{ key: { id: string }; secret: string }>(t, s, 'POST', '/api/api-keys', { name: 'CRM', scopes, ...extra });
  if (r.status !== 200) throw new Error(`makeKey: ${r.status} ${JSON.stringify(r.body)}`);
  return { id: r.body.key.id, secret: r.body.secret };
}

export async function v1<T = Record<string, unknown>>(
  t: TestApp, secret: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, headers: Record<string, string> = {},
): Promise<V1Response<T>> {
  const res = await t.app.http.inject({
    method, url: `/api/v1${path}`, headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...headers },
    ...(method === 'GET' || body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
  let parsed: unknown = res.body;
  try { parsed = JSON.parse(res.body); } catch { /* not JSON */ }
  return { status: res.statusCode, body: parsed as T, headers: res.headers };
}

export const CONSENT = { attest: true, basis: 'existing_customers' };
