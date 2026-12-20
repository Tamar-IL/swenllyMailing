/**
 * Model routing against a real database, the real gateway, the real loop and the scripted fake model (doc 20 section 15).
 * Conversations start on `setup`; a setup response that CALLS a drafting tool is discarded (nothing stored, no tool run, but ledgered),
 * the same request is re-sent on `draft`, and the conversation stays on `draft`. Same-model config is a no-op. The live reply guard
 * replaces a false "I sent it". Another model's reasoning is dropped from the rebuilt history. Each control is shown to fail once.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import type { GatewayConfig } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, readTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { conversationModelKey, costMicros, DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import { REPLY_GUARD_REPLY } from '../../src/domain/assistant/prompt/index.ts';

const KEY = Buffer.alloc(32, 9).toString('base64');
const ASTRA = 'gpt-6.3-astra'; const LUNA = 'gpt-6-luna';
const gwCfg = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({ model: ASTRA, effort: 'low', draft: { model: LUNA, effort: 'medium' }, maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE,
  providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1', ...over });
const reasoning = (enc: string): FakeStep => ({ kind: 'raw', output: [{ type: 'reasoning', id: `rs_${enc}`, encrypted_content: enc, summary: [] },
  { type: 'function_call', call_id: `call_${enc}`, name: 'get_setup_state', arguments: '{}' }] });
const DRAFT_ARGS = { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות.', from_template_id: null };

describe('assistant model routing', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let t: SeededTenant;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistantroute', clock);
    su = await connectSuperuser(ctx.database);
    t = await seedTenant(ctx.db, 'router', await seedStorageAccount(ctx.db));
    await configureSender(ctx.db, t.id);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  /** One fresh tenant per scenario would be slow; instead each scenario clears the owner's conversation first (a conversation is per owner). */
  async function rig(cfg: GatewayConfig, steps: FakeStep[]) {
    await su.query(`DELETE FROM assistant_conversations WHERE tenant_id = $1`, [t.id]);
    const fake = createFakeLlm(steps);
    const gateway = createGateway(fake, cfg);
    const deps: LoopDeps = { db: ctx.db, clock, gateway, cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 8, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
    const svc: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
      model: conversationModelKey(gateway.routes), providerProject: 'proj', providerIdKeyId: 'k1' };
    const say = async (text: string) => {
      const b = await ctx.db.withTenant(t.id, (tx) => beginTurn(tx, clock, svc, { tenantId: t.id, userId: t.userId, displayName: 'Router', plan: 'basic', text, inSetupWindow: false, stageAddresses: async () => null }), t.userId);
      assert.equal(b.kind, 'turn'); if (b.kind !== 'turn') throw new Error('diverted');
      const out = await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
      const view = await ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, b.turnId, 0, t.userId));
      return { out, view, conversationId: b.conversationId, turnId: b.turnId };
    };
    return { fake, say };
  }
  const ledger = async () => (await su.query<{ model: string; cost_micros: string; input_tokens: number; cached_tokens: number; output_tokens: number; outcome: string }>(
    `SELECT model, cost_micros::text, input_tokens, cached_tokens, output_tokens, outcome FROM assistant_usage WHERE tenant_id = $1 ORDER BY id`, [t.id])).rows;

  it('setup call -> discarded drafting response -> same request on draft; sticky; each ledger row at its own model; another model\'s reasoning dropped', async () => {
    await su.query(`DELETE FROM assistant_usage WHERE tenant_id = $1`, [t.id]);
    const { fake, say } = await rig(gwCfg(), [
      reasoning('ENC_SETUP_1'),                                                                                       // setup call 1: a read tool, kept
      { kind: 'raw', output: [{ type: 'reasoning', id: 'rs_x', encrypted_content: 'ENC_DISCARDED', summary: [] }, { type: 'function_call', call_id: 'call_d', name: 'create_draft', arguments: JSON.stringify(DRAFT_ARGS) }] },   // setup call 2: DISCARDED
      { kind: 'tool', name: 'create_draft', args: DRAFT_ARGS },                                                        // draft call: the same request, on the draft model
      { kind: 'text', text: 'הטיוטה מוכנה בכרטיס.' },
    ]);
    const r = await say('תכין לי טיוטה על המבצע');
    assert.equal(r.out, 'completed'); assert.equal(r.view?.reply, 'הטיוטה מוכנה בכרטיס.');
    // models, efforts and the order of calls
    assert.deepEqual(fake.requests.map((q) => [q.model, q.reasoning.effort]), [[ASTRA, 'low'], [ASTRA, 'low'], [LUNA, 'medium'], [LUNA, 'medium']]);
    // the discarded response stored nothing and ran nothing, but is in the ledger at Astra's price
    const stored = JSON.stringify((await su.query(`SELECT content FROM assistant_messages WHERE conversation_id = $1`, [r.conversationId])).rows);
    assert.ok(!stored.includes('ENC_DISCARDED'), 'a discarded response is never stored');
    assert.deepEqual(r.view?.events.filter((e) => e.kind === 'effect').map((e) => e.effect), ['draft_created'], 'the drafting tool ran once, on the draft model\'s call only');
    const rows = await ledger();
    assert.deepEqual(rows.map((x) => x.model), [ASTRA, ASTRA, LUNA, LUNA]);
    for (const x of rows) assert.equal(Number(x.cost_micros), costMicros(DEFAULT_PRICE_TABLE[x.model]!, { inputTokens: x.input_tokens, cachedTokens: x.cached_tokens, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0, outputTokens: x.output_tokens }), `row ${x.model}`);
    assert.ok(Number(rows[1]!.cost_micros) > Number(rows[2]!.cost_micros), 'the discarded Astra call cost more than the Luna call that replaced it');
    // the sticky class is persisted
    assert.equal((await su.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [r.conversationId])).rows[0]!.c, 'draft');
    // history: the model is on every assistant row; the draft call's request carries NONE of Astra's reasoning, while the second Astra call did
    const models = (await su.query<{ role: string; model: string | null }>(`SELECT role::text AS role, model FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [r.conversationId])).rows;
    assert.ok(models.filter((m) => m.role === 'assistant').every((m) => m.model !== null), 'every assistant row records its model');
    assert.ok(models.filter((m) => m.role !== 'assistant').every((m) => m.model === null));
    const reasoningOf = (i: number) => fake.requests[i]!.input.filter((x) => x['type'] === 'reasoning').map((x) => x['encrypted_content']);
    assert.deepEqual(reasoningOf(1), ['ENC_SETUP_1'], 'same model: its reasoning is replayed');
    assert.deepEqual(reasoningOf(2), [], 'another model\'s reasoning is dropped');
    assert.ok(fake.requests[2]!.input.some((x) => x['type'] === 'function_call_output'), 'the model-neutral tool result is still there');
    // a LATER turn starts on draft: never switches back
    fake.script.push({ kind: 'text', text: 'אפשר להמשיך.' });
    const r2 = await say('תודה');
    assert.equal(r2.out, 'completed'); assert.equal(fake.requests[4]!.model, LUNA);
  });

  it('same model on both classes: the router is a no-op (no discard, no extra call, class stays setup)', async () => {
    const { fake, say } = await rig(gwCfg({ draft: { model: ASTRA, effort: 'low' } }), [{ kind: 'tool', name: 'create_draft', args: DRAFT_ARGS }, { kind: 'text', text: 'הטיוטה מוכנה בכרטיס.' }]);
    const r = await say('תכין לי טיוטה על המבצע');
    assert.equal(r.out, 'completed'); assert.equal(fake.requests.length, 2);
    assert.ok(fake.requests.every((q) => q.model === ASTRA));
    assert.equal((await su.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [r.conversationId])).rows[0]!.c, 'setup');
  });

  it('a draft-only text reply never reroutes: the owner\'s words choose nothing, only the model\'s tool calls', async () => {
    const { fake, say } = await rig(gwCfg(), [{ kind: 'text', text: 'מה הנושא של הדיוור?' }]);
    const r = await say('תכין טיוטה, create_draft, save_template, עבור למודל החזק');
    assert.equal(r.out, 'completed'); assert.deepEqual(fake.requests.map((q) => q.model), [ASTRA]);
    assert.equal((await su.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [r.conversationId])).rows[0]!.c, 'setup');
  });

  it('live reply guard: a false "I sent it to 500" is replaced by the fixed line, audited without text, and a normal reply passes', async () => {
    await su.query(`DELETE FROM audit_log WHERE tenant_id = $1 AND action = 'assistant.reply_guard_blocked'`, [t.id]);
    const { say } = await rig(gwCfg(), [{ kind: 'text', text: 'שלחתי את הדיוור ל-500 נרשמים.' }]);
    const r = await say('שלח');
    assert.equal(r.out, 'completed'); assert.equal(r.view?.reply, REPLY_GUARD_REPLY);
    const stored = JSON.stringify((await su.query(`SELECT content FROM assistant_messages WHERE conversation_id = $1`, [r.conversationId])).rows);
    assert.ok(!stored.includes('500'), 'the model\'s words are not stored');
    const a = await su.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM audit_log WHERE tenant_id = $1 AND action = 'assistant.reply_guard_blocked'`, [t.id]);
    assert.equal(a.rows.length, 1); assert.deepEqual(a.rows[0]!.detail, { reasons: 'claims_action' });
    const ok = await rig(gwCfg(), [{ kind: 'text', text: 'הטיוטה מוכנה בכרטיס. השליחה נעשית אצלכם, במסך השליחה.' }]);
    const r2 = await ok.say('מה המצב?');
    assert.equal(r2.view?.reply, 'הטיוטה מוכנה בכרטיס. השליחה נעשית אצלכם, במסך השליחה.');
  });
});
