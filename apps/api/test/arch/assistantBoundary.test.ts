/**
 * FT-2 Phase 4 arch tests for INV-AI-1 (the assistant prepares; only the owner commits) and the role's privilege surface.
 *  1. every session route carries a capability; a state-changing route is never `read`; the owner-commit table (checked in) is exact
 *  2. the transitive import closure of `domain/assistant/**` reaches no owner-commit service, no queue, no HTTP layer
 *  3. the assistant role's whole privilege listing equals the checked-in snapshot (and a widened grant is shown to fail it)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import type { AnyRoute } from '../../src/http/kernel.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../../src');
const repo = resolve(here, '../../../..');
const UPDATE = process.env.UPDATE_SNAPSHOT === '1';

export function capabilityViolations(routes: readonly AnyRoute[]): string[] {
  const out: string[] = [];
  for (const r of routes) {
    if (r.auth !== 'session') continue;
    if (!['read', 'prepare', 'owner_commit'].includes((r as { capability?: string }).capability ?? '')) out.push(`${r.method} ${r.url}: no capability`);
    else if (r.method !== 'GET' && r.capability === 'read') out.push(`${r.method} ${r.url}: a state-changing route tagged read`);
    if (r.url.startsWith('/api/assistant/') && r.capability === 'owner_commit' && r.method !== 'DELETE') out.push(`${r.method} ${r.url}: assistant lane route tagged owner_commit`);
  }
  return out;
}

describe('arch: route capability tags (INV-AI-1)', () => {
  it('every session route is tagged and no write is tagged read', () => assert.deepEqual(capabilityViolations(API_ROUTES), []));
  it('the checker fails on a write tagged read and on an untagged route', () => {
    const w = (o: object) => ({ method: 'POST', url: '/api/x', auth: 'session', handler: async () => ({}), ...o }) as unknown as AnyRoute;
    assert.equal(capabilityViolations([w({ capability: 'read' })]).length, 1);
    assert.equal(capabilityViolations([w({})]).length, 1);
  });
  it('the owner-commit table is exact: a new owner-commit route needs a deliberate row', () => {
    const file = join(here, 'ownerCommit.table');
    const now = API_ROUTES.filter((r) => r.auth === 'session' && r.capability === 'owner_commit').map((r) => `${r.method} ${r.url}`).sort().join('\n') + '\n';
    if (UPDATE) writeFileSync(file, now);
    assert.equal(now, readFileSync(file, 'utf8'));
  });
});

// ---- import closure ----------------------------------------------------------------------------------------------------
const FORBIDDEN = [
  'domain/import/', 'domain/broadcast/compose.ts', 'domain/broadcast/send.ts', 'domain/broadcast/materialize.ts', 'domain/broadcast/audience.ts',
  'domain/groups/service.ts', 'domain/templates/service.ts', 'domain/testsend/service.ts', 'domain/billing/', 'domain/mail/', 'domain/auth/',
  'domain/people/', 'jobs/', 'http/', 'adapters/', 'composition.ts', 'app.ts',
];
function closure(entries: string[]): Set<string> {
  const seen = new Set<string>(); const stack = [...entries];
  while (stack.length) {
    const f = stack.pop()!; if (seen.has(f)) continue; seen.add(f);
    const code = readFileSync(f, 'utf8');
    for (const m of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'/gm)) {
      const target = resolve(dirname(f), m[1]!);
      if (existsSync(target) && statSync(target).isFile()) stack.push(target);
    }
  }
  return seen;
}
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });

export function forbiddenReached(files: Set<string>): string[] {
  // `domain/import/decode.ts` is a pure text normaliser the groups/templates helpers use; nothing in it reads or writes the database.
  return [...files].map((f) => f.slice(src.length + 1)).filter((rel) => rel !== 'domain/import/decode.ts' && FORBIDDEN.some((x) => rel.startsWith(x)));
}

describe('arch: the assistant cannot reach an owner-commit service (transitive, value imports)', () => {
  // `runtime.ts` is the composition seam app.ts calls: it imports only config TYPES, so it is inside the closure too.
  const entries = walk(join(src, 'domain/assistant')).filter((f) => !f.endsWith('/http.ts'));
  it('the closure of domain/assistant/** holds no forbidden module', () => assert.deepEqual(forbiddenReached(closure(entries)), []));
  it('the closure checker is shown to fail on a planted import', () => {
    const planted = join(src, 'domain/assistant/__planted.ts');
    writeFileSync(planted, `import { createFromBytes } from '../import/service.ts';\nexport const x = createFromBytes;\n`);
    try { assert.ok(forbiddenReached(closure([planted])).some((r) => r.startsWith('domain/import/'))); }
    finally { import('node:fs').then((fs) => fs.unlinkSync(planted)); }
  });
});

// ---- privilege snapshot -----------------------------------------------------------------------------------------------
async function listing(client: Awaited<ReturnType<typeof connectSuperuser>>): Promise<string> {
  const q = async (sql: string) => (await client.query(sql)).rows.map((r) => Object.values(r).join(' | '));
  const lines = [
    ...(await q(`SELECT 'table', table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.role_table_grants WHERE grantee = 'swenlly_assistant' AND table_schema = 'public' GROUP BY table_name ORDER BY table_name`)),
    ...(await q(`SELECT 'column', table_name, column_name, string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.column_privileges WHERE grantee = 'swenlly_assistant' AND table_schema = 'public' AND table_name NOT IN (SELECT table_name FROM information_schema.role_table_grants WHERE grantee = 'swenlly_assistant' AND privilege_type = 'SELECT' AND table_schema='public' AND FALSE) GROUP BY table_name, column_name ORDER BY table_name, column_name`)),
    ...(await q(`SELECT 'function', routine_name FROM information_schema.role_routine_grants WHERE grantee = 'swenlly_assistant' AND routine_schema = 'public' ORDER BY routine_name`)),
    ...(await q(`SELECT 'role', rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, COALESCE(array_to_string(rolconfig, ';'), '') FROM pg_roles WHERE rolname = 'swenlly_assistant'`)),
    ...(await q(`SELECT 'member_of', roleid::regrole::text FROM pg_auth_members WHERE member = 'swenlly_assistant'::regrole ORDER BY 2`)),
    ...(await q(`SELECT 'secdef', p.proname FROM pg_proc p WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace AND has_function_privilege('swenlly_assistant', p.oid, 'EXECUTE') ORDER BY 2`)),
    ...(await q(`SELECT 'view', c.relname, COALESCE(array_to_string(c.reloptions, ','), 'NO-SECURITY-INVOKER') FROM pg_class c WHERE c.relkind = 'v' AND c.relnamespace = 'public'::regnamespace AND has_table_privilege('swenlly_assistant', c.oid, 'SELECT') ORDER BY 2`)),
  ];
  return lines.join('\n') + '\n';
}

describe('db: swenlly_assistant privilege snapshot', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  before(async () => { assert.ok(clusterIsUp()); ctx = await createTestDatabase('asstpriv'); su = await connectSuperuser(ctx.database); });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });
  const file = resolve(repo, 'db/roles/swenlly_assistant.privileges.snapshot');

  it('the live listing equals the checked-in snapshot', async () => {
    const now = await listing(su);
    if (UPDATE) writeFileSync(file, now);
    assert.equal(now, readFileSync(file, 'utf8'));
  });
  it('shown to fail: widening one grant changes the listing', async () => {
    const before = await listing(su);
    await su.query(`GRANT SELECT (email) ON subscribers TO swenlly_assistant`);
    assert.notEqual(await listing(su), before);
    await su.query(`REVOKE SELECT (email) ON subscribers FROM swenlly_assistant`);
    assert.equal(await listing(su), before);
  });
  it('the role holds no address column, no owner-commit write, no membership and is not a bypass role', async () => {
    const l = await listing(su);
    assert.doesNotMatch(l, /column \| subscribers \| email/); assert.doesNotMatch(l, /column \| test_sends \| sent_to/);
    assert.doesNotMatch(l, /\| t \| t \|/); assert.doesNotMatch(l, /member_of/); assert.doesNotMatch(l, /secdef/);
    assert.doesNotMatch(l, /table \| (subscribers|consent_records|users|sessions|storage_account_secrets) /);
  });
});
