/**
 * apps/web/test/helpers/dom.tsx — a real DOM (happy-dom), a scripted `fetch`, and Testing Library,
 * for the FT-2 Phase 2 screens. Import this module FIRST in a test file: the globals have to exist
 * before any component module is evaluated.
 */
import { Window } from 'happy-dom';

const win = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLFormElement', 'Element', 'SVGElement', 'AbortController', 'KeyboardEvent', 'FocusEvent', 'InputEvent'] as const) {
  Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'requestAnimationFrame', { value: (f: () => void) => setTimeout(f, 0), configurable: true });
(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

export const rtl = await import('@testing-library/react');
/**
 * Tests wait for a state, and this is only how long until we say it will not come. The library's one second is less than the
 * first drawing of the whole app takes on a busy machine; a longer limit changes no answer, it only makes a real failure slower.
 */
rtl.configure({ asyncUtilTimeout: 15_000 });
export const React = await import('react');
export const router = await import('react-router-dom');
export const hooks = await import('../../src/lib/hooks.tsx');
export const he = await import('../../src/i18n/he.ts');

export const me = {
  user: { id: 'u1', email: 'o@example.com', displayName: 'בעלים', role: 'owner' },
  tenant: { id: 't1', slug: 'shop', displayName: 'חנות', ownerEmail: 'o@example.com', consentMode: 'double_opt_in', assistantEnabled: false },
  addresses: { subscribe: 's@x', bare: 'b@x' }, csrfToken: 'csrf',
};

import { checkFixture } from './contract.ts';

export type Reply = { status?: number; json: unknown };
export type Handler = (req: { method: string; body: Record<string, unknown> | undefined; path: string; csrf: string | undefined; business?: string | undefined }) => Reply | Promise<Reply>;
export type Call = { path: string; method: string; body: Record<string, unknown> | undefined; headers: Record<string, string> };

/**
 * Routes are keyed `METHOD /path` (query ignored) or `/path` (any method). A request with no route
 * is a 404, so a screen that calls something unexpected fails loudly instead of silently.
 */
/** `live`: routes added to the object later are found too. */
export function installFetch(routes: Record<string, Handler>, live = false): Call[] {
  const log: Call[] = [];
  const all: Record<string, Handler> = live ? routes : { '/api/auth/me': () => ({ json: me }), ...routes };
  (globalThis as Record<string, unknown>)['fetch'] = async (input: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    const full = String(input);
    const path = full.split('?')[0]!;
    log.push({ path: full, method, body, headers: init?.headers ?? {} });
    const handler = all[`${method} ${full}`] ?? all[`${method} ${path}`] ?? all[path];
    if (!handler) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    const out = await handler({ method, body, path: full, csrf: init?.headers?.['x-swenlly-csrf'], business: init?.headers?.['x-swenlly-business'] });
    // Fixtures are checked against what the server really answers (helpers/contract.ts), but only
    // successful answers: an error body is a test of the error path.
    if ((out.status ?? 200) < 400 && typeof out.json !== 'string') checkFixture(method, path, out.json);
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return log;
}

export const calls = (log: Call[], method: string, path: string): Call[] =>
  log.filter((c) => c.method === method && c.path.split('?')[0] === path);

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
