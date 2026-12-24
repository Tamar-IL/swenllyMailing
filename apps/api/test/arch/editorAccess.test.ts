/**
 * apps/api/test/arch/editorAccess.test.ts — what an editor may reach is a list, and the list is exact.
 *
 * The kernel refuses an editor every session route that `editorAccess.ts` does not name, so nothing here has to prove that a
 * handler checks. What this file proves is that the list stays honest: it names only real routes, no listed route is also
 * owner-only in its handler (a dead entry), and the lines that may never be opened are not in it. The behaviour itself is
 * proved over HTTP by `acceptance/TEAM.route-walk.test.ts`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { EDITOR_READS, EDITOR_WRITES, editorMay, type EditorRoute } from '../../src/http/editorAccess.ts';
import type { AnyRoute, DashboardRoute } from '../../src/http/kernel.ts';

const session = API_ROUTES.filter((r): r is DashboardRoute => r.auth === 'session');

export function editorListViolations(routes: readonly AnyRoute[], list: readonly EditorRoute[], src = (r: DashboardRoute) => r.handler.toString()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const a of list) {
    const key = `${a.method} ${a.url}`;
    if (seen.has(key)) out.push(`${key}: listed twice`);
    seen.add(key);
    if (a.why.trim() === '') out.push(`${key}: no reason`);
    const r = routes.find((x) => x.method === a.method && x.url === a.url);
    if (!r) out.push(`${key}: no such route`);
    else if (r.auth !== 'session') out.push(`${key}: not a signed-in route`);
    else if (/requireOwner\)?\(/.test(src(r))) out.push(`${key}: its handler is owner-only`);
  }
  return out;
}

/** The task's own words: an editor may prepare, but not send, approve, export, or change consent, settings, money or the team. */
const NEVER: { what: string; match: RegExp }[] = [
  { what: 'send or stop a message', match: /^(POST|DELETE) \/api\/broadcasts\/:id\/(schedule|send-lock|return|acknowledge-warnings|cancel|resend-missed)$/ },
  { what: 'send a test', match: /^POST \/api\/(test-sends|self-test)/ },
  { what: 'switch an automation on or off, or delete it', match: /^(POST \/api\/automations\/:id\/(activate|pause)|DELETE \/api\/automations\/:id)$/ },
  { what: 'export', match: /export|consent-proof/ },
  { what: 'change who is on the list', match: /^(POST|PATCH|DELETE) \/api\/(subscribers|imports)/ },
  { what: 'change who is in a group', match: /^(POST|PATCH|DELETE) \/api\/(groups|group-rules)/ },
  { what: 'the inbox and its approvals', match: /\/api\/inbound/ },
  { what: 'settings', match: /^(POST|PATCH|DELETE) \/api\/(settings|setup)/ },
  { what: 'money', match: /\/api\/billing/ },
  { what: 'the team', match: /\/api\/team/ },
  { what: 'connections', match: /\/api\/(integrations|api-keys|webhooks)/ },
  { what: 'the sign-up forms', match: /\/api\/forms/ },
  { what: 'the assistant', match: /\/api\/assistant/ },
];

describe('arch: what an editor may reach', () => {
  it('names only real, signed-in routes, once each, with a reason, and none that its handler refuses anyway', () => {
    assert.deepEqual(editorListViolations(API_ROUTES, [...EDITOR_READS, ...EDITOR_WRITES]), []);
  });
  it('reads are in the list of reads and writes in the list of writes', () => {
    assert.ok(EDITOR_READS.every((r) => r.method === 'GET'));
    assert.ok(EDITOR_WRITES.every((r) => (r.method as string) !== 'GET'));
  });
  it('never opens a line that belongs to the owner, and each of those lines still names a real route', () => {
    for (const n of NEVER) {
      const real = session.filter((r) => n.match.test(`${r.method} ${r.url}`));
      assert.ok(real.length > 0, `${n.what}: matches no route, so it guards nothing`);
      assert.deepEqual(real.filter((r) => editorMay(r.method, r.url)).map((r) => `${r.method} ${r.url}`), [], n.what);
    }
  });
  it('the kernel asks the list on every session route, before a handler can run', () => {
    const kernel = readFileSync(new URL('../../src/http/kernel.ts', import.meta.url), 'utf8');
    assert.match(kernel, /principal\.role !== 'owner' && !editorMay\(route\.method, route\.url\)/);
  });
  it('FAILS a stale, doubled, unexplained, public or owner-only entry', () => {
    const fx = (o: object): AnyRoute => ({ method: 'POST', url: '/api/x', auth: 'session', handler: async () => ({}), ...o }) as unknown as AnyRoute;
    const e: EditorRoute = { method: 'POST', url: '/api/x', why: 'w' };
    assert.deepEqual(editorListViolations([fx({})], [e]), []);
    assert.equal(editorListViolations([], [e]).length, 1);
    assert.equal(editorListViolations([fx({})], [e, e]).length, 1);
    assert.equal(editorListViolations([fx({})], [{ ...e, why: ' ' }]).length, 1);
    assert.equal(editorListViolations([fx({ auth: 'public' })], [e]).length, 1);
    assert.equal(editorListViolations([fx({})], [e], () => '(0,import_x.requireOwner)(ctx)').length, 1);
    assert.equal(editorMay('POST', '/api/a-route-nobody-listed'), false);
  });
});
