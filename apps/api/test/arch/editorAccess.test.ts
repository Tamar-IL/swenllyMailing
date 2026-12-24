/**
 * apps/api/test/arch/editorAccess.test.ts — what a person who is not an owner may reach is a list, and the list is exact.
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
import { BOOKKEEPER_ROUTES, EDITOR_READS, EDITOR_WRITES, editorMay, mayReach, seesPeople, VIEWER_ROUTES, type EditorRoute, type RoleRoute } from '../../src/http/editorAccess.ts';
import { AREAS } from '../../src/domain/team/roles.ts';
import type { AnyRoute, DashboardRoute } from '../../src/http/kernel.ts';

const session = API_ROUTES.filter((r): r is DashboardRoute => r.auth === 'session');

export function editorListViolations(routes: readonly AnyRoute[], list: readonly RoleRoute[], src = (r: DashboardRoute) => r.handler.toString()): string[] {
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
    assert.match(kernel, /if \(!mayReach\(principal, route\.method, route\.url\)\) \{/);
  });

  it('a limited editor reaches a part of what an editor does, never more, and all the areas together are the whole of it', () => {
    const all = session.filter((r) => editorMay(r.method, r.url));
    const reach = (areas: readonly string[]) => session.filter((r) => mayReach({ role: 'member', areas }, r.method, r.url));
    for (const a of AREAS) {
      const part = reach([a]);
      assert.deepEqual(part.filter((r) => !all.includes(r)), [], a);
      assert.ok(part.length < all.length, `${a}: opens everything, so it limits nothing`);
    }
    assert.deepEqual(reach(AREAS), all);
    const open = session.filter((r) => mayReach({ role: 'member', areas: [] }, r.method, r.url)).map((r) => `${r.method} ${r.url}`);
    assert.deepEqual(open, session.filter((r) => mayReach({ role: 'member', areas: ['an-area-of-a-later-release'] }, r.method, r.url)).map((r) => `${r.method} ${r.url}`));
    assert.ok(!open.some((k) => /subscriber|broadcast|report|file|automation|template|picture/.test(k)), open.join(', '));
  });
  it('the viewer and the bookkeeper have real, reasoned lists that change nothing but their own session, and none of the owner\'s lines', () => {
    const OWN_WRITES = ['POST /api/businesses/switch', 'POST /api/businesses/join', 'POST /api/account/language', 'POST /api/notices/seen'];
    for (const [role, list] of [['viewer', VIEWER_ROUTES], ['bookkeeper', BOOKKEEPER_ROUTES]] as const) {
      assert.deepEqual(editorListViolations(API_ROUTES, list), [], role);
      assert.deepEqual(list.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`).filter((k) => !OWN_WRITES.includes(k)), [], role);
      for (const n of NEVER) {
        const open = session.filter((r) => n.match.test(`${r.method} ${r.url}`) && mayReach({ role, areas: null }, r.method, r.url)).map((r) => `${r.method} ${r.url}`);
        assert.deepEqual(open, role === 'bookkeeper' && n.what === 'money' ? ['GET /api/billing'] : [], `${role}: ${n.what}`);
      }
      assert.equal(seesPeople({ role, areas: null }), false, role);
    }
  });
  it('a role this release does not know reaches nothing at all', () => {
    for (const role of ['accountant', '', 'OWNER', 'Owner', 'member ']) assert.deepEqual(session.filter((r) => mayReach({ role, areas: null }, r.method, r.url)), [], role);
  });
  it('FAILS a stale, doubled, unexplained, public or owner-only entry', () => {
    const fx = (o: object): AnyRoute => ({ method: 'POST', url: '/api/x', auth: 'session', handler: async () => ({}), ...o }) as unknown as AnyRoute;
    const e: EditorRoute = { method: 'POST', url: '/api/x', area: 'everyone', why: 'w' };
    assert.deepEqual(editorListViolations([fx({})], [e]), []);
    assert.equal(editorListViolations([], [e]).length, 1);
    assert.equal(editorListViolations([fx({})], [e, e]).length, 1);
    assert.equal(editorListViolations([fx({})], [{ ...e, why: ' ' }]).length, 1);
    assert.equal(editorListViolations([fx({ auth: 'public' })], [e]).length, 1);
    assert.equal(editorListViolations([fx({})], [e], () => '(0,import_x.requireOwner)(ctx)').length, 1);
    for (const role of ['member', 'viewer', 'bookkeeper']) assert.equal(mayReach({ role, areas: null }, 'POST', '/api/a-route-nobody-listed'), false, role);
  });
});
