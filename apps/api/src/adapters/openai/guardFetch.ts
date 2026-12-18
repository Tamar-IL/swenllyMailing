/**
 * apps/api/src/adapters/openai/guardFetch.ts — the wire-level interlock (doc 20 section 6.1).
 *
 * Wraps the `fetch` the SDK uses. Whatever the SDK or a future change builds, a request leaves only if it is a POST to
 * `{baseURL}/responses` whose URL is exactly that (no query string or fragment) and whose parsed body passes `checkResponsesParams` (notably `store:false`). Anything else is answered
 * with a synthetic 400 that the SDK must not retry, marked so the adapter maps it to `blocked_by_interlock`.
 */
import { checkResponsesParams } from '../../ports/llm.ts';

export const INTERLOCK_HEADER = 'x-swenlly-interlock';

const refuse = (reason: string): Response =>
  new Response(JSON.stringify({ error: { message: 'blocked', code: 'interlock' } }), {
    status: 400, headers: { 'content-type': 'application/json', 'x-should-retry': 'false', [INTERLOCK_HEADER]: reason },
  });

export function guardFetch(baseURL: string, inner: typeof fetch): typeof fetch {
  const target = `${baseURL.replace(/\/+$/, '')}/responses`;
  return (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return refuse('method');
    if (url !== target) return refuse('path');   // exactly the path: no query string, no fragment (a `?x=` or `#` could smuggle data past the body check)
    if (typeof init?.body !== 'string') return refuse('body_type');
    let parsed: unknown;
    try { parsed = JSON.parse(init.body); } catch { return refuse('body_json'); }
    const bad = checkResponsesParams(parsed);
    if (bad) return refuse(bad);
    // A 3xx would send the guarded body to a URL nobody checked: refuse to follow it (AppSec 81 L1).
    return inner(input as Parameters<typeof fetch>[0], { ...init, redirect: 'error' });
  }) as typeof fetch;
}
