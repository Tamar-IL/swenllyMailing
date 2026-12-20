/**
 * FT-2 Phase 4, Trust & Safety fix round 3 (review 82: H-3, M-2, M-3, M-4, L-1, L-2, QA 80 M-4, m-10): the guardrail layer against a
 * real database, the real gateway and the scripted fake model. Each test names the finding it pins and was run to fail once on the
 * code before the fix (see the fix-round report).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runInSavepoint, runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, readTurn, safeDisplayName } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { TOOL_REGISTRY, runTool, runToolWith } from '../../src/domain/assistant/tools/registry.ts';
import type { ToolCtx, ToolDef } from '../../src/domain/assistant/tools/registry.ts';
import { detectPii } from '../../src/domain/assistant/piiDetect.ts';
import { CONVERSATION_RESTARTED_REPLY } from '../../src/domain/assistant/prompt/index.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const KEY = Buffer.alloc(32, 13).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };
const no = async (): Promise<string | null> => null;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const CTRL = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\u061C\uFEFF]/;

describe('assistant: guardrails, fix round 3 (review 82)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let storage: string; let fake: FakeLlm; let deps: LoopDeps;
  let n = 0;
  const tenant = async (): Promise<SeededTenant> => { const t = await seedTenant(ctx.db, `r3shop${n++}`, storage); await configureSender(ctx.db, t.id); return t; };
  const begin = (t: SeededTenant, text: string, displayName = 'Astro') => ctx.db.withTenant(t.id, (tx) =>
    beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName, plan: 'pro', text, inSetupWindow: false, stageAddresses: no }), t.userId);
  const ids = (t: SeededTenant, b: { conversationId: string; turnId: string }) => ({ tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
  const tool = (t: SeededTenant, name: string, args: unknown, registry?: Readonly<Record<string, ToolDef>>) =>
    ctx.db.withAssistant(t.id, null, (tx) => (registry ? runToolWith(registry, { tx, tenantId: t.id, env: deps.env }, name, JSON.stringify(args)) : runTool({ tx, tenantId: t.id, env: deps.env }, name, JSON.stringify(args))));
  const told = (r: Awaited<ReturnType<typeof tool>>): any => (r.ok ? r.outcome.llm : { ok: false, error: r.code });
  const assistantRows = async (tenantId: string): Promise<string> => {
    const out: string[] = [];
    for (const table of ['assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage']) {
      out.push(...(await su.query<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM ${table} x WHERE tenant_id = $1`, [tenantId])).rows.map((r) => r.t));
    }
    return out.join('\n');
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_r3', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
    fake = createFakeLlm();
    deps = { db: ctx.db, clock,
      gateway: createGateway(fake, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' }),
      cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  describe('H-3 / QA M-4: a diverted owner message persists no recipient data', () => {
    // Names are on the same line as the contact, on a tab-separated row, and ALONE on a line next to the address line.
    const NAMES = ['ZQDAVIDCOHEN', 'ZQSARALEVY', 'ZQCHAIMFRIED', 'ZQYAAKOVGOLD'];
    const pastes = [
      `${NAMES[0]}, dudu.cohen@seeded-recipient.example`,
      `${NAMES[1]}\t0521234567`,
      `${NAMES[2]}\t0541234567\t1x@y.co`,
      `${NAMES[3]}\nyaakov.g@seeded-recipient.example`,
    ];
    it('no assistant_* row holds a name, an address or a number; the owner row is a count marker; the model is not called', async () => {
      const t = await tenant(); const calls = fake.requests.length;
      for (const text of pastes) {
        const b = await begin(t, `תוסיף אותם:\n${text}`);
        assert.equal(b.kind, 'diverted', text);
      }
      assert.equal(fake.requests.length, calls);
      const dump = await assistantRows(t.id);
      for (const name of NAMES) assert.ok(!dump.includes(name), `${name} persisted in an assistant_* row`);
      for (const bit of ['seeded-recipient', '0521234567', '0541234567', '1x@y.co', 'תוסיף אותם']) assert.ok(!dump.includes(bit), `${bit} persisted`);
      const owner = (await su.query<{ content: Record<string, unknown> }>(`SELECT content FROM assistant_messages WHERE tenant_id = $1 AND role = 'owner' ORDER BY seq`, [t.id])).rows;
      assert.equal(owner.length, pastes.length);
      for (const o of owner) assert.deepEqual([o.content['text'], o.content['diverted'], typeof o.content['removed_lines']], ['', true, 'number']);
      assert.deepEqual(owner.map((o) => o.content['removed_lines']), [2, 2, 2, 3], 'the marker counts the non-empty lines taken out');
    });
  });

  describe('M-2: a display name can never block the conversation', () => {
    it('safeDisplayName truncates first and drops the whole name on any detector hit', () => {
      const name = `${'א'.repeat(51)}123456789012`;
      assert.equal(safeDisplayName(name), '', 'the cut leaves 9 digits: an identity-number hit, so no name at all');
      assert.equal(safeDisplayName(`חנות ${'0521234567'}`), '', 'a phone inside a name drops it');
      assert.equal(safeDisplayName('  חנות   שלום\n'), 'חנות שלום');
      assert.equal(detectPii(safeDisplayName(name)).length, 0);
    });
    it('through the real turn: the context row is clean and the turn completes (a stored hit would be egress_blocked on every turn)', async () => {
      const t = await tenant();
      fake.script.length = 0; fake.script.push({ kind: 'text', text: 'שלום' });
      const b = await begin(t, 'שלום', `${'א'.repeat(51)}123456789012`);
      assert.equal(b.kind, 'turn'); if (b.kind !== 'turn') return;
      const ctxRow = (await su.query<{ c: string }>(`SELECT content::text AS c FROM assistant_messages WHERE conversation_id = $1 AND role = 'context'`, [b.conversationId])).rows[0]!.c;
      assert.ok(!/123456789/.test(ctxRow), ctxRow);
      assert.equal(await runTurn(deps, ids(t, b)), 'completed');
    });
  });

  describe('M-3: runTool rejects any contact detail in a tool result (the doc 20 section 7 buggy-tool negative control)', () => {
    const LEAK = 'התקשרו 052-9876543 או כתבו moshe.cohen@seeded-recipient.example';
    /** A test-only tool: its result schema is a plain z.string() (exactly what `ownerText` is in production), and it forgets to tokenise. */
    const buggy = (over: Partial<ToolDef> = {}): Readonly<Record<string, ToolDef>> => ({
      buggy_tool: { name: 'buggy_tool' as never, tier: 'read', args: z.object({}).strict(), result: z.object({ ok: z.literal(true), note: z.string() }).strict(),
        async run() { return { llm: { ok: true, note: LEAK } }; }, ...over },
    });
    it('with the validator: result_rejected, and nothing reaches the model', async () => {
      const t = await tenant();
      const r = await tool(t, 'buggy_tool', {}, buggy());
      assert.deepEqual(r, { ok: false, code: 'result_rejected' });
    });
    it('the control is real: the OLD path (the allow-list schema alone) accepts the same result and hands the address to the model', async () => {
      const def = buggy()['buggy_tool']!;
      const outcome = await def.run({} as ToolCtx, {});
      const schemaOnly = def.result.safeParse(outcome.llm);          // what runTool did before: shape only
      assert.equal(schemaOnly.success, true, 'the schema cannot see a contact detail in a free-text string');
      assert.match(JSON.stringify(schemaOnly.success ? schemaOnly.data : null), /moshe\.cohen@seeded-recipient\.example/);
    });
    it('the tool\'s writes are rolled back with the rejected result (the savepoint the loop opens)', async () => {
      const t = await tenant();
      const writes = buggy({ async run(c) { await c.tx.query(`INSERT INTO groups (tenant_id, name) VALUES ($1, 'ZQROLLEDBACK')`, [c.tenantId]); return { llm: { ok: true, note: LEAK } }; } });
      const r = await ctx.db.withAssistant(t.id, null, (tx) => runInSavepoint(tx, () => runToolWith(writes, { tx, tenantId: t.id, env: deps.env }, 'buggy_tool', '{}'), (x) => x.ok));
      assert.equal(r.ok, false);
      assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'ZQROLLEDBACK'`, [t.id])).rowCount, 0, 'the write was undone');
    });
    it('a server UUID under an id key is not rejected (closed id rule shared with the tripwire), under any other key it is', async () => {
      const t = await tenant(); const UNLUCKY = '21ff5ce7-1917-479f-9485-64961a959037';
      const idTool = buggy({ result: z.object({ ok: z.literal(true), group_id: z.string(), note: z.string() }).strict(), async run() { return { llm: { ok: true, group_id: UNLUCKY, note: 'fine' } }; } });
      assert.equal((await tool(t, 'buggy_tool', {}, idTool)).ok, true);
      const wrongKey = buggy({ async run() { return { llm: { ok: true, note: UNLUCKY } }; } });
      assert.deepEqual(await tool(t, 'buggy_tool', {}, wrongKey), { ok: false, code: 'result_rejected' });
    });
    it('the production registry is untouched by a test registry: an unknown name is still unknown_tool', async () => {
      const t = await tenant();
      assert.deepEqual(await tool(t, 'buggy_tool', {}), { ok: false, code: 'unknown_tool' });
      assert.equal(Object.hasOwn(TOOL_REGISTRY, 'buggy_tool'), false);
    });
  });

  describe('M-4 / QA 80 M-4: recovery after the tripwire fires on stored content', () => {
    it('poisoned history: that turn is blocked ONCE, the conversation is archived with a fixed notice, and the next owner message works', async () => {
      const t = await tenant();
      const b1 = await begin(t, 'שלום'); if (b1.kind !== 'turn') throw new Error('turn');
      await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at)
        VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'tool_result',$3::jsonb,$4)`,
        [t.id, b1.conversationId, JSON.stringify({ call_id: 'call_poison', output: JSON.stringify({ ok: true, name: '052-9876543' }) }), clock.now()]);
      const sent = fake.requests.length;
      assert.equal(await runTurn(deps, ids(t, b1)), 'egress_blocked');
      assert.equal(fake.requests.length, sent, 'no byte left');
      const conv = (await su.query<{ status: string }>(`SELECT status::text AS status FROM assistant_conversations WHERE id = $1`, [b1.conversationId])).rows[0]!;
      assert.equal(conv.status, 'archived');
      const v = await ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, b1.turnId, 0, t.userId));
      assert.deepEqual([v?.status, v?.code, v?.reply], ['failed', 'egress_blocked', CONVERSATION_RESTARTED_REPLY]);

      fake.script.length = 0; fake.script.push({ kind: 'text', text: 'קיבלתי.' });
      const b2 = await begin(t, 'ננסה שוב'); if (b2.kind !== 'turn') throw new Error('turn');
      assert.notEqual(b2.conversationId, b1.conversationId, 'a new conversation started');
      assert.equal(await runTurn(deps, ids(t, b2)), 'completed');
      assert.ok(!JSON.stringify(fake.requests.at(-1)).includes('9876543'), 'the new conversation carries none of the old history');
      const active = await su.query(`SELECT 1 FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [t.id, t.userId]);
      assert.equal(active.rowCount, 1, 'exactly one active conversation');
    });
    it('a block that is NOT about stored content does not archive: a cost-cap or provider failure leaves the conversation active', async () => {
      const t = await tenant();
      const b = await begin(t, 'שלום'); if (b.kind !== 'turn') throw new Error('turn');
      fake.script.length = 0; fake.script.push({ kind: 'fail', code: 'provider_unavailable' });
      assert.equal(await runTurn(deps, ids(t, b)), 'provider_unavailable');
      assert.equal((await su.query<{ status: string }>(`SELECT status::text AS status FROM assistant_conversations WHERE id = $1`, [b.conversationId])).rows[0]!.status, 'active');
    });
  });

  describe('L-1: create_group is no existence oracle for groups the assistant cannot see', () => {
    it('a collision with an import-value group is answered like a free name (RT91-04, no echo of the guess); a collision with a visible group still says conflict_duplicate', async () => {
      const t = await tenant();
      await su.query(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,'ZQהמוכר','import_value', now())`, [t.id]);
      await su.query(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,'לקוחות ותיקים','owner_typed', now())`, [t.id]);
      const hidden = told(await tool(t, 'create_group', { name: 'ZQהמוכר' }));
      const free = told(await tool(t, 'create_group', { name: 'לקוחות חדשים' }));
      assert.deepEqual([hidden.ok, Object.keys(hidden).sort()], [true, Object.keys(free).sort()], 'same shape as a free name');
      const names = (await su.query<{ name: string }>(`SELECT name::text AS name FROM groups WHERE tenant_id = $1 AND name_origin = 'assistant' ORDER BY created_at`, [t.id])).rows.map((r) => r.name);
      assert.deepEqual(names, ['ZQהמוכר', 'לקוחות חדשים'], 'the group is created under the REQUESTED name in both cases');
      assert.equal(told(await tool(t, 'create_group', { name: 'zqהמוכר' })).error, 'conflict_duplicate', 'now a visible group holds it: a plain duplicate');
      assert.deepEqual(told(await tool(t, 'create_group', { name: 'לקוחות ותיקים' })), { ok: false, error: 'conflict_duplicate' });
      assert.equal(told(await tool(t, 'create_group', { name: 'עובדים' })).ok, true);
    });
  });

  describe('L-2 wiring: one token map across subject and body (and name)', () => {
    const P1 = '050-1234567'; const P2 = '052-7654321';
    it('a draft: a token the model moves from the body to the subject restores to the right value', async () => {
      const t = await tenant();
      const d = (await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,$2,$3) RETURNING id`, [t.id, `חייגו ${P1}`, `${BODY} ${P2}`])).rows[0]!.id;
      const g = told(await tool(t, 'get_draft', { id: d }));
      assert.deepEqual([g.subject, g.body.includes('⟦טלפון 2⟧')], ['חייגו ⟦טלפון 1⟧', true], 'numbered across both fields, not 1 and 1');
      const up = told(await tool(t, 'update_draft', { id: d, based_on_version: g.content_version, subject: 'חייגו ⟦טלפון 2⟧', body: `${BODY} ⟦טלפון 1⟧` }));
      assert.equal(up.ok, true, JSON.stringify(up));
      const row = (await su.query<{ subject: string; body_text: string }>(`SELECT subject, body_text FROM broadcasts WHERE id = $1`, [d])).rows[0]!;
      assert.deepEqual([row.subject, row.body_text], [`[פרסומת] חייגו ${P2}`, `${BODY} ${P1}`]);
    });
    it('a template: name, subject and body share one map; a literal ⟦ in the text does not make it uneditable', async () => {
      const t = await tenant();
      const tid = (await su.query<{ id: string }>(`INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, created_at, updated_at) VALUES ($1,$2,'נושא',$3,'assistant'::template_actor, now(), now()) RETURNING id`,
        [t.id, `טיוטה ${P1}`, `${BODY} ${P2} ⟦טלפון 1⟧`])).rows[0]!.id;
      const g = told(await tool(t, 'get_template', { id: tid }));
      assert.match(g.name, /⟦טלפון 1⟧/); assert.match(g.body, /⟦טלפון 2⟧/); assert.match(g.body, /⟦סימן 1⟧/, 'the literal bracket is a token of its own');
      const up = told(await tool(t, 'update_template', { id: tid, based_on_version: g.content_version, name: 'טיוטה ⟦טלפון 2⟧', subject: 'נושא', body: g.body.replace('⟦טלפון 2⟧', '⟦טלפון 1⟧') }));
      assert.equal(up.ok, true, JSON.stringify(up));
      const row = (await su.query<{ name: string; body_text: string }>(`SELECT name, body_text FROM templates WHERE id = $1`, [tid])).rows[0]!;
      assert.equal(row.name, `טיוטה ${P2}`);
      assert.ok(row.body_text.includes(P1) && row.body_text.includes('⟦טלפון 1⟧') && !row.body_text.includes(P2));
    });
  });

  describe('QA m-10: group and template names carry no bidi or zero-width characters', () => {
    it('create_group strips them (including U+2060 and U+061C the shared stripper missed), and a name of only those is refused', async () => {
      const t = await tenant();
      const r = told(await tool(t, 'create_group', { name: 'קבו\u202Eצת\u200B לקו\u2060חות\u061C' }));
      assert.equal(r.ok, true, JSON.stringify(r));
      const name = (await su.query<{ name: string }>(`SELECT name FROM groups WHERE id = $1`, [r.group_id])).rows[0]!.name;
      assert.equal(name, 'קבוצת לקוחות'); assert.ok(!CTRL.test(name));
      assert.deepEqual(told(await tool(t, 'create_group', { name: '\u202E\u200B\u2060' })), { ok: false, error: 'name_required' });
    });
    it('save_template and update_template store the stripped name', async () => {
      const t = await tenant();
      const s = told(await tool(t, 'save_template', { name: 'תבנית\u202E חג\u200B', subject: 'מבצע', body: BODY, derived_from_template_id: null }));
      assert.equal(s.ok, true, JSON.stringify(s));
      assert.equal((await su.query<{ name: string }>(`SELECT name FROM templates WHERE id = $1`, [s.template_id])).rows[0]!.name, 'תבנית חג');
      const u = told(await tool(t, 'update_template', { id: s.template_id, based_on_version: s.content_version, name: 'תבנית\u2067 פסח\u200C', subject: 'מבצע', body: BODY }));
      assert.equal(u.ok, true, JSON.stringify(u));
      assert.equal((await su.query<{ name: string }>(`SELECT name FROM templates WHERE id = $1`, [s.template_id])).rows[0]!.name, 'תבנית פסח');
    });
  });
});
