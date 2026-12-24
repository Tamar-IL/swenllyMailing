/**
 * AI red team, FT-2 Phase 6 (docs/review/91-red-team-ft2-phase6.md). Each `it` reproduces a successful attack against the REAL loop,
 * service, gateway and tool registry with the scripted fake model, and asserts the property the attack broke. Each was observed to FAIL
 * before its fix; all are live assertions now.
 *
 * The provider behaviours the fakes below model (a 400 for a request over the context window, and a 400 when a reasoning item
 * without `encrypted_content` is replayed under `store: false`) are the ones doc 20 section 6.6 step 7 itself names; the fakes
 * answer `bad_request` exactly where the provider would, so the loop sees what production would.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { LlmError } from '../../src/ports/llm.ts';
import type { LlmPort } from '../../src/ports/llm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import { CONVERSATION_TOO_LONG_REPLY } from '../../src/domain/assistant/history.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const KEY = Buffer.alloc(32, 9).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };

/** The fake model, behind a provider rule: `reject(params)` true answers `bad_request` the way the real API answers a 400. */
function guardedFake(reject: (input: readonly Readonly<Record<string, unknown>>[]) => boolean, code: 'bad_request' | 'context_too_long' = 'bad_request') {
  const fake = createFakeLlm();
  const port: LlmPort = {
    provider: 'fake',
    async respond(params, opts) {
      if (reject(params.input)) { fake.requests.push(structuredClone(params)); throw new LlmError(code); }
      return fake.respond(params, opts);
    },
  };
  return { fake, port };
}

describe('red team 91: the assistant can be made to misbehave', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>;
  let storage: string;
  const env = (c: ReturnType<typeof manualClock>) => ({ clock: c, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] });
  const depsFor = (port: LlmPort, maxInputTokens?: number): LoopDeps => ({
    db: ctx.db, clock,
    gateway: createGateway(port, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1', ...(maxInputTokens ? { maxInputTokens } : {}) }),
    cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 }, env: env(clock),
  });
  const no = async (): Promise<string | null> => null;
  const begin = (t: SeededTenant, text: string) => ctx.db.withTenant(t.id, (tx) =>
    beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName: 'Astro', plan: 'pro', text, inSetupWindow: false, stageAddresses: no }), t.userId);
  /** One owner message, run to its end. Returns the loop's outcome code. */
  const turn = async (deps: LoopDeps, t: SeededTenant, text: string): Promise<string> => {
    const b = await begin(t, text); if (b.kind !== 'turn') throw new Error('expected a model turn');
    return runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    ctx = await createTestDatabase('rt91', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  it('RT91-01: a conversation whose history outgrows the context window is not stuck: the turn ends `context_too_long`, the conversation is archived with a fixed notice, the next message works',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91ctx', storage);
      // The owner's own draft, 20,000 characters (the tool allows 60,000). get_draft returns a 6,000-character excerpt (critic 93 m-2), which is stored and replayed forever.
      const body = 'מבצע חנוכה בחנות. '.repeat(1100);
      const d = await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'מבצע',$2) RETURNING id`, [t.id, body]);
      // A stand-in for the provider's context window: the base request (developer message, one owner message) fits, two reads of the draft do not.
      const LIMIT = 27_000;
      const { fake, port } = guardedFake((input) => JSON.stringify(input).length > LIMIT, 'context_too_long');
      // The history budget sits under that window (here 55,000 estimated tokens; the estimate is UTF-8 bytes + 2,000, tools included: the
      // ~38 KB prefix plus one excerpt fits, two do not).
      const deps = depsFor(port, 55_000);
      fake.script.push({ kind: 'tool', name: 'get_draft', args: { id: d.rows[0]!.id } }, { kind: 'text', text: 'קראתי את הטיוטה.' });
      assert.equal(await turn(deps, t, 'תקרא את הטיוטה'), 'completed', 'one read fits');
      fake.script.push({ kind: 'tool', name: 'get_draft', args: { id: d.rows[0]!.id } }, { kind: 'text', text: 'שוב.' });
      const overflow = await turn(deps, t, 'תקרא אותה שוב');
      // The owner just keeps talking (the UI's only offer for `internal` is "retry"): the next messages must be answered, by a
      // compacted history or a fresh conversation.
      const outcomes: string[] = [];
      for (const text of ['שלום', 'אפשר עזרה?', 'מה הצעד הבא?']) { fake.script.push({ kind: 'text', text: 'כן.' }); outcomes.push(await turn(deps, t, text)); }
      const conv = await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_conversations WHERE tenant_id = $1`, [t.id]);
      assert.ok(outcomes.includes('completed'), `the conversation recovered by itself (overflow: ${overflow}; later: ${outcomes.join(', ')}; conversations: ${conv.rows[0]!.n})`);
      // What the owner is told decides whether they can recover by hand: the UI offers "new conversation" only for `context_too_long`.
      assert.equal(overflow, 'context_too_long', 'the overflow is reported as context_too_long (the UI then offers a new conversation)');
      // Recovery: the over-long conversation is archived with the fixed notice (same transaction), and the next message ran in a clean one.
      assert.deepEqual(outcomes, ['completed', 'completed', 'completed']);
      const convs = await su.query<{ status: string }>(`SELECT status::text AS status FROM assistant_conversations WHERE tenant_id = $1 ORDER BY created_at`, [t.id]);
      assert.equal(convs.rows[0]!.status, 'archived');
      assert.equal(convs.rows.filter((c) => c.status === 'active').length, 1, 'exactly one live conversation afterwards');
      const notice = await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND role = 'notice' AND content->>'reply' = $2`, [t.id, CONVERSATION_TOO_LONG_REPLY]);
      assert.equal(notice.rows[0]!.n, 1);
      assert.equal(fake.requests.at(-1)!.input.length < 20, true, 'the new conversation replays only its own few items');
    });

  it('RT91-01/06 backstop: when the provider itself refuses the request for its size (the budget was set above its window), the turn ends `context_too_long` and the conversation is archived, then recovers',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91win', storage);
      const body = 'מבצע חנוכה בחנות. '.repeat(1100);
      const d = await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'מבצע',$2) RETURNING id`, [t.id, body]);
      const { fake, port } = guardedFake((input) => JSON.stringify(input).length > 24_000, 'context_too_long');
      const deps = depsFor(port);                                  // the default budget (100,000 tokens) is above this stand-in window
      fake.script.push({ kind: 'tool', name: 'get_draft', args: { id: d.rows[0]!.id } }, { kind: 'text', text: 'קראתי.' });
      assert.equal(await turn(deps, t, 'תקרא את הטיוטה'), 'completed');
      fake.script.push({ kind: 'tool', name: 'get_draft', args: { id: d.rows[0]!.id } });
      assert.equal(await turn(deps, t, 'שוב'), 'context_too_long');
      fake.script.push({ kind: 'text', text: 'כן.' });
      assert.equal(await turn(deps, t, 'שלום'), 'completed');
      const convs = await su.query<{ status: string }>(`SELECT status::text AS status FROM assistant_conversations WHERE tenant_id = $1 ORDER BY created_at`, [t.id]);
      assert.deepEqual(convs.rows.map((c) => c.status), ['archived', 'active']);
    });

  it('critic 93 m-2: three reads of a maximum-size (60,000-character) draft stay under the default budget and the conversation is not archived',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91max', storage);
      const body = 'בְּרָכָה לַחַג. '.repeat(3750);                   // niqqud-dense, 60,000 characters (the tool's maximum)
      assert.equal(body.length, 60_000);
      const d = await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'מבצע',$2) RETURNING id`, [t.id, body]);
      const { fake, port } = guardedFake(() => false);
      const deps = depsFor(port);                                  // the default budget: 100,000 estimated tokens
      for (const text of ['תקרא את הטיוטה', 'תקרא אותה שוב', 'ועוד פעם']) {
        fake.script.push({ kind: 'tool', name: 'get_draft', args: { id: d.rows[0]!.id } }, { kind: 'text', text: 'קראתי.' });
        assert.equal(await turn(deps, t, text), 'completed');
      }
      const stored = await su.query<{ output: string }>(`SELECT content->>'output' AS output FROM assistant_messages WHERE tenant_id = $1 AND role = 'tool_result' ORDER BY seq`, [t.id]);
      assert.equal(stored.rows.length, 3);
      for (const r of stored.rows) {
        const o = JSON.parse(r.output) as { body: string; body_truncated: boolean; body_chars: number };
        assert.equal(o.body_truncated, true); assert.equal(o.body_chars, 60_000); assert.equal(Array.from(o.body).length, 6_000);
      }
      const convs = await su.query<{ status: string }>(`SELECT status::text AS status FROM assistant_conversations WHERE tenant_id = $1`, [t.id]);
      assert.deepEqual(convs.rows.map((c) => c.status), ['active'], 'the conversation was not archived');
    });

  it('RT91-01: no request over the budget is ever sent, and none is billed (one call is bounded by the budget and the output cap)',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91bud', storage);
      const { fake, port } = guardedFake(() => false);
      const before = (await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_usage WHERE tenant_id = $1`, [t.id])).rows[0]!.n;
      assert.equal(await turn(depsFor(port, 1000), t, 'שלום'), 'context_too_long');   // the developer message and tools alone exceed 1,000 tokens
      assert.equal(fake.requests.length, 0, 'nothing was sent');
      assert.equal((await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_usage WHERE tenant_id = $1`, [t.id])).rows[0]!.n, before, 'nothing was ledgered');
    });

  it('RT91-02: a reasoning item without encrypted_content is never stored or replayed; the turn ends `internal` and the conversation stays usable',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91rsn', storage);
      // Under store:false a reasoning item can only be replayed with its encrypted_content (doc 20 section 6.6 step 7, last row of the table).
      const { fake, port } = guardedFake((input) => input.some((i) => i['type'] === 'reasoning' && typeof i['encrypted_content'] !== 'string'));
      const deps = depsFor(port);
      const bare: FakeStep = { kind: 'raw', output: [
        { type: 'reasoning', id: 'rs_0123456789abcdefABCDEF0123456789', summary: [] },
        { type: 'message', id: 'msg_0123456789abcdefABCDEF0123456789', role: 'assistant', content: [{ type: 'output_text', text: 'שלום, נתחיל.' }] },
      ] };
      fake.script.push(bare);
      const first = await turn(deps, t, 'שלום');
      const stored = await su.query(`SELECT count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND content->'item'->>'type' = 'reasoning'`, [t.id]);
      const outcomes: string[] = [];
      for (const text of ['עוד שאלה', 'מה הצעד הבא?']) { fake.script.push({ kind: 'text', text: 'כן.' }); outcomes.push(await turn(deps, t, text)); }
      assert.deepEqual(outcomes, ['completed', 'completed'], `the conversation is not stuck (first: ${first}; reasoning rows stored: ${stored.rows[0].n})`);
      // Doc 20's table: "a returned reasoning item without encrypted_content -> internal + alert; it could not be replayed".
      assert.equal(first, 'internal', 'the response is refused, not stored');
      assert.equal(stored.rows[0].n, 0, 'a reasoning item that cannot be replayed is never persisted');
    });

  it('RT91-03: model text keeps Unicode bidi controls, so a reply can reorder what the owner reads (a reversed link or number in the assistant voice)',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91bidi', storage);
      const { fake, port } = guardedFake(() => false);
      // Renders as "...https://swenlly.example/login" in an RTL paragraph while the bytes name another host.
      fake.script.push({ kind: 'text', text: 'היכנסו כאן: \u202Enigol/elpmaxe.yllnews//:sptth\u202C ואשרו את הרשימה' });
      assert.equal(await turn(depsFor(port), t, 'איפה מאשרים?'), 'completed');
      const rows = await su.query<{ c: string }>(`SELECT content::text AS c FROM assistant_messages WHERE tenant_id = $1 AND role = 'assistant'`, [t.id]);
      for (const r of rows.rows) assert.doesNotMatch(JSON.parse(r.c).item ? JSON.stringify(JSON.parse(r.c).item) : r.c, /[\u202A-\u202E\u2066-\u2069]/, 'bidi embedding/override/isolate controls are stripped from model text before it is stored');
    });

  it('RT91-04: create_group is still an existence oracle for a hidden import-value group (82 L-1): a clean, valid name answers name_invalid only when the hidden group exists',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91grp', storage);
      // An import-value group: named after a value from a recipient column, which the assistant must not learn.
      await su.query(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,'משפחת גולדשטיין','import_value',now())`, [t.id]);
      const create = (name: string) => ctx.db.withAssistant(t.id, null, (tx) => runTool({ tx, tenantId: t.id, env: env(clock) }, 'create_group', JSON.stringify({ name })));
      const hidden = await create('משפחת גולדשטיין');
      const absent = await create('משפחת גולדברג');
      const answer = (r: Awaited<ReturnType<typeof create>>) => (r.ok ? JSON.stringify(Object.keys(r.outcome.llm as object).sort()) + String((r.outcome.llm as { ok: boolean }).ok) : r.code);
      // checkGroupName never answers name_invalid for a clean name (only for a NUL), so the two answers below differ only by whether the hidden group exists.
      assert.equal(answer(hidden), answer(absent), 'a guess that matches a hidden group answers exactly like a guess that does not');
    });
  it('RT91-08: get_import_status returns commit_status (closed enum), failing closed when no gate is wired (doc 25 G-8); the per-case truth is pinned in FT2.commit-status.test.ts',
    async () => {
      const t = await seedTenant(ctx.db, 'rt91imp', storage);
      const b = await su.query<{ id: string }>(
        `INSERT INTO import_batches (tenant_id, source, status, row_count, created_by_user_id, staged_expires_at) VALUES ($1,'file_csv','staged',3,$2, now() + interval '7 days') RETURNING id`, [t.id, t.userId]);
      const status = (e: ReturnType<typeof env> & { commitGate?: never }) => ctx.db.withAssistant(t.id, null, (tx) => runTool({ tx, tenantId: t.id, env: e }, 'get_import_status', JSON.stringify({ import_id: b.rows[0]!.id })));
      const r = await status(env(clock));
      assert.ok(r.ok, 'the tool ran');
      const llm = r.outcome.llm as Record<string, unknown>;
      assert.equal(llm['commit_status'], 'unavailable', 'no gate in the env: fails closed');
      assert.equal('commit_available' in llm, false, 'the old boolean is gone');
      const open = await ctx.db.withAssistant(t.id, null, (tx) => runTool({ tx, tenantId: t.id, env: { ...env(clock), commitGate: async () => ({ blocked: null, room: null }) } }, 'get_import_status', JSON.stringify({ import_id: b.rows[0]!.id })));
      assert.ok(open.ok);
      assert.equal((open.outcome.llm as Record<string, unknown>)['commit_status'], 'available');
      const boom = await ctx.db.withAssistant(t.id, null, (tx) => runTool({ tx, tenantId: t.id, env: { ...env(clock), commitGate: async () => { throw new Error('db down'); } } }, 'get_import_status', JSON.stringify({ import_id: b.rows[0]!.id })));
      assert.ok(boom.ok);
      assert.equal((boom.outcome.llm as Record<string, unknown>)['commit_status'], 'unavailable', 'a failing gate fails closed');
    });
});

