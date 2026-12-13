/**
 * apps/api/test/arch/ownerOnly.test.ts — AppSec 72 L-4: every dashboard write route is owner-only
 * (its handler calls `requireOwner`) or on `ownerOnly.allowlist.ts`, and the allowlist has no stale entry.
 * The checker is shown to FAIL on fixture routes.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { OWNER_ONLY_ALLOWLIST } from '../../src/http/ownerOnly.allowlist.ts';
import type { AnyRoute, DashboardRoute } from '../../src/http/kernel.ts';

const WRITE = new Set(['POST', 'PATCH', 'DELETE']);
type Allow = readonly { method: string; url: string }[];

export function ownerOnlyViolations(routes: readonly AnyRoute[], allow: Allow, src = (r: DashboardRoute) => r.handler.toString()): string[] {
  const out: string[] = [];
  for (const r of routes) {
    if (r.auth !== 'session' || !WRITE.has(r.method)) continue;
    const owner = /requireOwner\)?\(/.test(src(r));
    const listed = allow.some((a) => a.method === r.method && a.url === r.url);
    if (!owner && !listed) out.push(`${r.method} ${r.url}: neither owner-only nor allow-listed`);
    if (owner && listed) out.push(`${r.method} ${r.url}: owner-only AND allow-listed (stale entry)`);
  }
  return out;
}

const fx = (o: Partial<DashboardRoute>): DashboardRoute =>
  ({ method: 'POST', url: '/api/x', auth: 'session', handler: async () => ({}), ...o } as DashboardRoute);

describe('arch: dashboard write routes are owner-only or allow-listed', () => {
  it('the real manifest passes', () => {
    assert.deepEqual(ownerOnlyViolations(API_ROUTES, OWNER_ONLY_ALLOWLIST), []);
  });
  it('the allowlist names only real routes', () => {
    const live = new Set(API_ROUTES.map((r) => `${r.method} ${r.url}`));
    assert.deepEqual(OWNER_ONLY_ALLOWLIST.filter((a) => !live.has(`${a.method} ${a.url}`)), []);
  });
  it('the FT-2 broadcast, group, template and test-send write routes are all owner-only', () => {
    const listed = new Set(OWNER_ONLY_ALLOWLIST.map((a) => `${a.method} ${a.url}`));
    const ft2 = API_ROUTES.filter((r) => r.auth === 'session' && WRITE.has(r.method) && /^\/api\/(groups|templates|test-sends)/.test(r.url));
    assert.ok(ft2.length >= 10);
    for (const r of ft2) assert.ok(!listed.has(`${r.method} ${r.url}`), `${r.method} ${r.url}`);
    for (const k of ['POST /api/broadcasts', 'PATCH /api/broadcasts/:id', 'POST /api/broadcasts/:id/schedule', 'POST /api/broadcasts/:id/acknowledge-warnings']) {
      assert.ok(!listed.has(k), k);
    }
  });
  it('FAILS a write route that is neither, and a route that is both', () => {
    assert.equal(ownerOnlyViolations([fx({})], []).length, 1);
    assert.equal(ownerOnlyViolations([fx({})], [{ method: 'POST', url: '/api/x' }]).length, 0);
    assert.equal(ownerOnlyViolations([fx({})], [], () => 'requireOwner(ctx)').length, 0);
    assert.equal(ownerOnlyViolations([fx({})], [{ method: 'POST', url: '/api/x' }], () => '(0,import_x.requireOwner)(ctx)').length, 1);
    assert.equal(ownerOnlyViolations([fx({ method: 'GET' })], []).length, 0, 'reads are not write routes');
  });
});
