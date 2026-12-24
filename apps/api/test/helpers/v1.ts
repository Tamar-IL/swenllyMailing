/** Drive the public API the way a program does: a key in the header, no cookie. */
import { readFileSync } from 'node:fs';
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
  hold(method, path, res.statusCode, parsed);
  return { status: res.statusCode, body: parsed as T, headers: res.headers };
}

export const CONSENT = { attest: true, basis: 'existing_customers' };

// Every answer a test sees is also held to `docs/api/openapi-v1.json`, so the document cannot drift from what is really sent.
type Schema = { $ref?: string; anyOf?: Schema[]; const?: unknown; enum?: unknown[]; type?: string; format?: string; required?: string[]; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; items?: Schema };
const spec = JSON.parse(readFileSync(new URL('../../../../docs/api/openapi-v1.json', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, { responses: Record<string, { content: { 'application/json': { schema: Schema } } }> }>>; components: { schemas: Record<string, Schema> };
};
function problem(v: unknown, s: Schema, at = 'body'): string | null {
  if (s.$ref) return problem(v, spec.components.schemas[s.$ref.split('/').at(-1)!]!, at);
  if (s.anyOf) return s.anyOf.some((x) => problem(v, x, at) === null) ? null : `${at} fits nothing: ${JSON.stringify(v)}`;
  if ('const' in s) return v === s.const ? null : `${at} is ${JSON.stringify(v)}`;
  if (s.enum && !s.enum.includes(v)) return `${at} is ${JSON.stringify(v)}`;
  if (s.type === 'null') return v === null ? null : `${at} is not null`;
  if (s.type === 'integer') return Number.isInteger(v) ? null : `${at} is ${JSON.stringify(v)}`;
  if (s.type === 'boolean' || s.type === 'string') {
    if (typeof v !== s.type) return `${at} is ${JSON.stringify(v)}`;
    if (s.format === 'uuid' && !/^[0-9a-f-]{36}$/.test(v as string)) return `${at} is no uuid`;
    return s.format === 'date-time' && new Date(v as string).toISOString() !== v ? `${at} is no time` : null;
  }
  if (s.type === 'array') return Array.isArray(v) ? v.map((x, i) => problem(x, s.items!, `${at}[${i}]`)).find((x) => x) ?? null : `${at} is no list`;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return `${at} is no object`;
  const o = v as Record<string, unknown>, missing = s.required?.find((k) => !(k in o));
  if (missing) return `${at}.${missing} is missing`;
  for (const [k, x] of Object.entries(o)) {
    const p = s.properties?.[k] ?? (typeof s.additionalProperties === 'object' ? s.additionalProperties : undefined);
    if (!p) { if (s.additionalProperties === false) return `${at}.${k} is not in the document`; continue; }
    const bad = problem(x, p, `${at}.${k}`); if (bad) return bad;
  }
  return null;
}
function hold(method: string, path: string, status: number, body: unknown): void {
  const route = Object.keys(spec.paths).filter((p) => new RegExp(`^${p.replace(/\{\w+\}/g, '[^/]+')}$`).test(path.split('?')[0]!)).find((p) => spec.paths[p]![method.toLowerCase()]);
  if (!route) return;
  const answer = spec.paths[route]![method.toLowerCase()]!.responses[String(status)];
  const bad = answer ? problem(body, answer.content['application/json'].schema) : `status ${status} is not in the document`;
  if (bad) throw new Error(`${method} ${route}: ${bad}`);
}
