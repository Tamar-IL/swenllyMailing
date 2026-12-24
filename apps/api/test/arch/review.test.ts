/**
 * apps/api/test/arch/review.test.ts — review-bound commits are enforced by the manifest (doc 20 4.1).
 *
 *   1. every state-changing route of the broadcast, group, template and test-send families
 *      declares `review` ('digest' or { none: why });
 *   2. every `digest` route's handler reads the echoed digest through `requireDigest(`;
 *   3. every `none` route that carries a broadcast / template / group / import id is on the
 *      allowlist, and the allowlist has no stale entries;
 *   4. the checker is shown to FAIL on fixture routes (a gate never seen to fail is untested).
 * No database needed: it reads the manifest.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { REVIEW_NONE_ALLOWLIST } from '../../src/http/reviewNone.allowlist.ts';
import type { AnyRoute, DashboardRoute } from '../../src/http/kernel.ts';

const FAMILY = /^\/api\/(broadcasts|campaigns|campaign-folders|groups|templates|test-sends|imports|subscribers\/manual)(\/|$)/;
const REVIEWED_KINDS = new Set(['broadcast', 'template', 'group', 'import']);
const MUTATING = new Set(['POST', 'PATCH', 'DELETE']);

const IMPORT_SERVICE = readFileSync(new URL('../../src/domain/import/service.ts', import.meta.url), 'utf8');
/** The text of one exported domain function, up to the next top-level export. */
export function domainBody(fn: string, src = IMPORT_SERVICE): string {
  const i = src.search(new RegExp(`export async function ${fn}\\b`));
  if (i < 0) return '';
  const rest = src.slice(i + 10);
  const j = rest.search(/\nexport /);
  return j < 0 ? rest : rest.slice(0, j);
}

type Allow = readonly { method: string; url: string }[];

export function reviewViolations(routes: readonly AnyRoute[], allow: Allow, handlerSource = (r: DashboardRoute) => r.handler.toString()): string[] {
  const out: string[] = [];
  for (const r of routes) {
    if (r.auth !== 'session' || !MUTATING.has(r.method) || !FAMILY.test(r.url)) continue;
    const key = `${r.method} ${r.url}`;
    if (r.review === undefined) { out.push(`${key}: no review policy`); continue; }
    if (r.review === 'digest' && !/requireDigest\(/.test(handlerSource(r))) out.push(`${key}: digest route never calls requireDigest`);
    if (typeof r.review === 'object' && 'digestInDomain' in r.review) {
      const fn = r.review.digestInDomain;
      if (!new RegExp(`\\b${fn}\\(`).test(handlerSource(r))) out.push(`${key}: digestInDomain names ${fn} but the handler never calls it`);
      if (!/(batchDigest|manualDigest)\(/.test(domainBody(fn))) out.push(`${key}: ${fn} never recomputes a digest`);
    } else if (typeof r.review === 'object') {
      if (!r.review.none.trim()) out.push(`${key}: none without a reason`);
      if (r.resource && REVIEWED_KINDS.has(r.resource) && !allow.some((a) => a.method === r.method && a.url === r.url)) {
        out.push(`${key}: none on a ${r.resource} route is not on the allowlist`);
      }
    }
  }
  return out;
}

const stub = async () => ({});
const fx = (o: Partial<DashboardRoute>): DashboardRoute =>
  ({ method: 'POST', url: '/api/groups/:id/x', auth: 'session', resource: 'group', resourceParam: 'id', handler: stub, ...o } as DashboardRoute);

describe('arch: review-bound commits', () => {
  it('the real manifest passes', () => {
    assert.deepEqual(reviewViolations(API_ROUTES, REVIEW_NONE_ALLOWLIST), []);
  });
  it('there are digest routes (the check is not vacuous)', () => {
    const n = API_ROUTES.filter((r) => r.auth === 'session' && r.review === 'digest').length;
    assert.ok(n >= 5, `only ${n} digest routes`);
  });
  it('FAILS a digest route whose handler never checks the digest', () => {
    assert.equal(reviewViolations([fx({ review: 'digest' })], []).length, 1);
  });
  it('passes a digest route that does', () => {
    const r = fx({ review: 'digest', handler: async () => { /* requireDigest(body) */ return {}; } });
    assert.deepEqual(reviewViolations([r], [], () => 'requireDigest(ctx.body)'), []);
  });
  it('FAILS a route with no review policy, and a none route that is not allow-listed', () => {
    assert.equal(reviewViolations([fx({})], []).length, 1);
    assert.equal(reviewViolations([fx({ review: { none: 'because' } })], []).length, 1);
    assert.deepEqual(reviewViolations([fx({ review: { none: 'because' } })], [{ method: 'POST', url: '/api/groups/:id/x' }]), []);
  });
  it('FAILS a digestInDomain route whose handler or domain function does not check a digest', () => {
    const r = fx({ review: { digestInDomain: 'noSuchFn' } });
    assert.equal(reviewViolations([r], [], () => 'noSuchFn(x)').length, 1, 'domain function missing');
    assert.equal(reviewViolations([r], [], () => 'other(x)').length, 2, 'handler never calls it');
  });
  it('the import routes are covered: every mutating one carries a review policy', () => {
    const imports = API_ROUTES.filter((r) => r.auth === 'session' && MUTATING.has(r.method) && /imports|subscribers\/manual/.test(r.url));
    assert.ok(imports.length >= 10);
    assert.ok(imports.every((r) => (r as DashboardRoute).review !== undefined));
  });
  it('the allowlist has no stale entries', () => {
    const live = new Set(API_ROUTES.filter((r) => r.auth === 'session').map((r) => `${r.method} ${r.url}`));
    const stale = REVIEW_NONE_ALLOWLIST.filter((a) => !live.has(`${a.method} ${a.url}`));
    assert.deepEqual(stale, []);
    for (const a of REVIEW_NONE_ALLOWLIST) {
      const r = API_ROUTES.find((x) => x.auth === 'session' && x.method === a.method && x.url === a.url);
      assert.ok(r && typeof (r as DashboardRoute).review === 'object' && 'none' in ((r as DashboardRoute).review as object), `${a.method} ${a.url} is allow-listed but is not review: none`);
    }
  });
});

describe('arch: one clock in the FT-2 modules', () => {
  const FILES = [
    'src/domain/groups/service.ts', 'src/domain/templates/service.ts', 'src/domain/testsend/service.ts',
    'src/domain/testsend/testsendPure.ts', 'src/domain/broadcast/audience.ts', 'src/jobs/handlers/sendOwnerTest.ts',
    'src/domain/broadcast/compose.ts',
  ];
  const BAD = /new Date\(\s*\)|Date\.now\(\)|\bnow\(\)\s*(?:,|\)|::|$)/m;
  const violations = (src: string) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && !/\/\*\*.*\*\/\s*$/.test(l)
    && (/new Date\(\s*\)|Date\.now\(\)/.test(l) || /['"`][^'"`]*\bnow\(\)/.test(l) && /\b(SELECT|UPDATE|INSERT|WHERE|SET|VALUES)\b/i.test(l)));
  for (const f of FILES) {
    it(`${f} reads no second clock`, () => {
      assert.deepEqual(violations(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')), []);
    });
  }
  it('the scanner catches a violation', () => {
    assert.equal(violations('const a = new Date();').length, 1);
    assert.equal(violations("tx.query('UPDATE t SET x = now()')").length, 1);
    assert.equal(violations('// new Date()').length, 0);
    void BAD;
  });
});
