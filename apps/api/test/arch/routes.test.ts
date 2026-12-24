/**
 * apps/api/test/arch/routes.test.ts — the route manifest is the whole API, and nothing else is.
 *
 * Architecture §5 makes the AC-D2 isolation test "table-driven over the route manifest, **so a
 * new route without the check fails**". That promise only holds if the manifest and the running
 * server cannot diverge. This file is what makes them unable to:
 *
 *   1. every `/api/**` route Fastify serves appears in the manifest, and vice versa;
 *   2. every route whose URL carries a `:param` declares that param and its resource kind, so
 *      the AC-D2 test knows what id of ANOTHER tenant to probe it with;
 *   3. no route under `/api/` is public except the six authentication endpoints, listed here by
 *      name — adding a fifth is a deliberate edit to this test, not an accident in a route file.
 *
 * It needs no database: it reads Fastify's own route table after `createApp`.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { API_ROUTES, routeKeys } from '../../src/http/routes.manifest.ts';
import { V1_ROUTES, v1RouteKeys } from '../../src/http/v1/routes.manifest.ts';

/** The only endpoints under /api/ that may be reached without a session. */
const PUBLIC_ALLOWLIST = [
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/reset/request',
  'POST /api/auth/reset/confirm',
  // Holding an invitation's code is the proof here; both answer one refusal for every miss (`routes/team.ts`).
  'POST /api/auth/invite/check',
  'POST /api/auth/invite/accept',
];

describe('arch: the route manifest (§5, §8)', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'archroutes' });
    await t.app.http.ready();
  });
  after(async () => { await t?.drop(); });

  it('every /api route Fastify serves is in the manifest, and every manifest entry is served', () => {
    // Read from the server's own onRoute collector, not from `printRoutes()`: that renders a
    // radix TREE whose child rows carry only the suffix, so parsing it would mean guessing.
    const served = new Set(
      t.app.http.registeredRoutes
        .filter((r) => r.url.startsWith('/api/') && r.method !== 'HEAD' && r.method !== 'OPTIONS')
        .map((r) => `${r.method} ${r.url}`));
    // Two lists, two doors: signed-in screens, and API keys. `/api/v1` is only ever the second.
    assert.deepEqual(routeKeys().filter((r) => r.includes(' /api/v1')), []);
    const declared = new Set([...routeKeys(), ...v1RouteKeys()]);

    const undeclared = [...served].filter((r) => !declared.has(r));
    assert.deepEqual(undeclared, [],
      'a route is registered without a manifest entry, so the AC-D2 isolation test never drives it');

    const unserved = [...declared].filter((r) => !served.has(r));
    assert.deepEqual(unserved, [], 'a manifest entry names a route the server does not serve');
  });

  it('every parameterised route declares its resource param and kind', () => {
    const problems: string[] = [];
    for (const route of API_ROUTES) {
      const params = [...route.url.matchAll(/:([a-zA-Z0-9_]+)/g)].map((m) => m[1]!);
      if (params.length === 0) continue;
      if (route.auth !== 'session') {
        problems.push(`${route.method} ${route.url}: a public route must not carry a resource id`);
        continue;
      }
      if (!route.resourceParam || !route.resource) {
        problems.push(`${route.method} ${route.url}: missing resourceParam/resource — AC-D2 cannot probe it`);
        continue;
      }
      if (!params.includes(route.resourceParam)) {
        problems.push(`${route.method} ${route.url}: resourceParam "${route.resourceParam}" is not in the path`);
      }
    }
    assert.deepEqual(problems, []);
  });

  it('an API key route names its permission, only reads or prepares, and its resource', () => {
    for (const r of V1_ROUTES) {
      const at = `${r.method} ${r.url}`;
      assert.ok(r.url.startsWith('/api/v1/') && r.auth === 'key', at);
      assert.equal(r.capability, r.method === 'GET' ? 'read' : 'prepare', at);
      assert.equal(r.scope === 'read', r.method === 'GET', `${at}: a write needs a write permission`);
      if (r.url.includes(':')) assert.ok(r.resourceParam && r.resource, at);
      assert.doesNotMatch(r.url, /send|schedule|activate|approve|resume|suppress|import|key|webhook|settings/, `${at}: the owner commits, in the dashboard`);
    }
  });

  it('only the six authentication endpoints are public', () => {
    const publicRoutes = API_ROUTES
      .filter((r) => r.auth === 'public')
      .map((r) => `${r.method} ${r.url}`)
      .sort();
    assert.deepEqual(publicRoutes, [...PUBLIC_ALLOWLIST].sort(),
      'a new unauthenticated /api route must be a deliberate change to this allowlist');
  });

  it('a session route rejects an anonymous caller with 401, not with data', async () => {
    for (const route of API_ROUTES.filter((r) => r.auth === 'session')) {
      const url = route.url.replace(/:[a-zA-Z0-9_]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await t.app.http.inject({
        method: route.method, url,
        headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'anonymous' },
        ...(route.method === 'GET' ? {} : { payload: '{}' }),
      });
      assert.equal(res.statusCode, 401, `${route.method} ${route.url} answered ${res.statusCode} to an anonymous caller`);
    }
  });

  it('a state-changing request without the CSRF header is refused', async () => {
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'a@b.example', password: 'x' }),
    });
    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).error, 'csrf_missing');
  });
});
