/**
 * Critic 98 against a real database, the real gateway, the real loop and a scripted model that enforces the provider's PAIRING rule:
 *  S-4  a pre-0348 row (model NULL) replays its reasoning under the default config; a routed history sent to the draft model holds no
 *       orphan function_call; a guard-replaced message leaves no orphan reasoning; a provider 400 about the history archives the
 *       conversation and the next message starts clean;
 *  m-3  the discarded setup call is ledgered as `discarded_route` and still counts in the caps and the per-turn call limit;
 *  m-4  `routed_class` never moves back from 'draft' (the database refuses it);
 *  m-7  a setup-model chat reply shaped like an email body is discarded and re-sent on the draft model.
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
import { conversationModelKey, DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import { CONVERSATION_RESTARTED_REPLY, REPLY_GUARD_REPLY } from '../../src/domain/assistant/prompt/index.ts';
import { LlmError } from '../../src/ports/llm.ts';
import type { LlmPort } from '../../src/ports/llm.ts';

const KEY = Buffer.alloc(32, 9).toString('base64');
const ASTRA = 'gpt-6.3-astra'; const LUNA = 'gpt-6-luna';
const gwCfg = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({ model: ASTRA, effort: 'low', draft: { model: LUNA, effort: 'medium' }, maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE,
  providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1', ...over });
const SAME: Partial<GatewayConfig> = { draft: { model: ASTRA, effort: 'low' } };
const DRAFT_ARGS = { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות.', from_template_id: null };
/** A response as the provider sends it: a reasoning item, then a call that carries a provider id (`fc_...`). */
const withReasoning = (n: string, name = 'get_setup_state', args = '{}'): FakeStep => ({ kind: 'raw', output: [
  { type: 'reasoning', id: `rs_${n}`, encrypted_content: `ENC_${n}`, summary: [] }, { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name, arguments: args, status: 'completed' }] });
const BODY_TEXT = 'שלום וברכה,\n\nלקראת חג הפסח, נאחל לכם ולכל בני ביתכם חג כשר ושמח.\nלכבוד החג, תוכלו ליהנות מהנחה של עשרה אחוזים על כל הספרים בחנות עד י״ד בניסן.\n\nבברכה לחג שמח,\nחנות הספרים';

/** Orphans under the community-reported `store: false` rule (doc 20 section 15.4). */
function orphans(input: readonly Readonly<Record<string, unknown>>[]): string[] {
  const out: string[] = [];
  input.forEach((it, i) => {
    const prev = input[i - 1]; const next = input[i + 1];
    if ((it['type'] === 'function_call' || (it['type'] === 'message' && it['role'] === 'assistant')) && typeof it['id'] === 'string' && prev?.['type'] !== 'reasoning') out.push(`${String(it['id'])} without reasoning`);
    if (it['type'] === 'reasoning' && typeof next?.['id'] !== 'string') out.push(`${String(it['id'])} without following item`);
  });
  return out;
}
/** The fake model behind the provider's pairing check: an orphan is refused the way the real API refuses it (the adapter's closed code). */
const strict = (fake: ReturnType<typeof createFakeLlm>): LlmPort => ({ provider: 'fake', async respond(params, opts) {
  const bad = orphans(params.input);
  if (bad.length) { fake.requests.push(structuredClone(params)); throw new LlmError('history_rejected'); }
  return fake.respond(params, opts);
} });

describe('assistant history recovery and routing ledger (critic 98)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let t: SeededTenant;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistanthist', clock);
    su = await connectSuperuser(ctx.database);
    t = await seedTenant(ctx.db, 'hist', await seedStorageAccount(ctx.db));
    await configureSender(ctx.db, t.id);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  async function rig(cfg: GatewayConfig, steps: FakeStep[], maxLlmCalls = 8) {
    await su.query(`DELETE FROM assistant_conversations WHERE tenant_id = $1`, [t.id]);
    await su.query(`DELETE FROM assistant_usage WHERE tenant_id = $1`, [t.id]);
    const fake = createFakeLlm(steps);
    const gateway = createGateway(strict(fake), cfg);
    const deps: LoopDeps = { db: ctx.db, clock, gateway, cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls, cancelPollMs: 20 },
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
  const ledger = async () => (await su.query<{ model: string; outcome: string; cost_micros: string }>(`SELECT model, outcome, cost_micros::text FROM assistant_usage WHERE tenant_id = $1 ORDER BY id`, [t.id])).rows;
  const reasoningIn = (input: readonly Readonly<Record<string, unknown>>[]) => input.filter((x) => x['type'] === 'reasoning').map((x) => x['encrypted_content']);

  it('S-4 ii: rows written before 0348 (model NULL) replay their reasoning under the default config, and the call with its id is untouched', async () => {
    const { fake, say } = await rig(gwCfg(SAME), [withReasoning('LEGACY'), { kind: 'text', text: 'הכל מוכן להתחלה.' }, { kind: 'text', text: 'כן.' }]);
    const r1 = await say('מה המצב?'); assert.equal(r1.out, 'completed');
    // make the rows look pre-0348 (the table is append-only for everyone, so the guard trigger is lifted for this one statement, then restored)
    await su.query(`ALTER TABLE assistant_messages DISABLE TRIGGER assistant_messages_append_only`);
    try { await su.query(`UPDATE assistant_messages SET model = NULL WHERE conversation_id = $1`, [r1.conversationId]); }
    finally { await su.query(`ALTER TABLE assistant_messages ENABLE TRIGGER assistant_messages_append_only`); }
    const r2 = await say('ומה עוד?'); assert.equal(r2.out, 'completed');
    const input = fake.requests.at(-1)!.input;
    assert.deepEqual(reasoningIn(input), ['ENC_LEGACY'], 'the conversation key proves the model: its reasoning is replayed');
    assert.equal(input.find((x) => x['type'] === 'function_call')!['id'], 'fc_LEGACY', 'the stored call is replayed as stored');
    assert.deepEqual(orphans(input), []);
  });

  it('S-4 i: a routed history sent to the draft model has no orphan function_call and no stale reasoning, and the turn completes', async () => {
    const { fake, say } = await rig(gwCfg(), [
      withReasoning('S1'),                                                                                          // setup call 1: a read tool, kept
      withReasoning('S2', 'create_draft', JSON.stringify(DRAFT_ARGS)),                                              // setup call 2: DISCARDED
      { kind: 'tool', name: 'create_draft', args: DRAFT_ARGS },                                                      // draft call (the same request, on the draft model)
      { kind: 'text', text: 'הטיוטה מוכנה בכרטיס.' }]);
    const r = await say('תכין לי טיוטה על המבצע');
    assert.equal(r.out, 'completed', 'a strict provider accepts the replayed history');
    const toDraft = fake.requests[2]!;
    assert.equal(toDraft.model, LUNA);
    assert.deepEqual(reasoningIn(toDraft.input), []);
    assert.deepEqual(orphans(toDraft.input), []);
    const call = toDraft.input.find((x) => x['type'] === 'function_call')!;
    assert.equal(call['call_id'], 'call_S1'); assert.ok(!('id' in call), 'the fc_ id that pointed at the dropped reasoning is gone');
    assert.ok(toDraft.input.some((x) => x['type'] === 'function_call_output' && x['call_id'] === 'call_S1'));
    assert.equal(reasoningIn(fake.requests[1]!.input).length, 1, 'the second SETUP call still replays the setup model\'s own reasoning');
  });

  it('S-4: a guard-replaced message leaves no orphan reasoning, and the next turn is accepted by a strict provider', async () => {
    const { fake, say } = await rig(gwCfg(SAME), [
      { kind: 'raw', output: [{ type: 'reasoning', id: 'rs_G', encrypted_content: 'ENC_G', summary: [] },
        { type: 'message', id: 'msg_G', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'שלחתי את הדיוור ל-500 נרשמים.' }] }] },
      { kind: 'text', text: 'כן, אפשר להמשיך.' }]);
    const r1 = await say('שלח'); assert.equal(r1.view?.reply, REPLY_GUARD_REPLY);
    const stored = (await su.query<{ item: Record<string, unknown> }>(`SELECT content->'item' AS item FROM assistant_messages WHERE conversation_id = $1 AND role = 'assistant'`, [r1.conversationId])).rows.map((x) => x.item);
    assert.deepEqual(stored.map((x) => x['type']), ['message'], 'the reasoning of the replaced response is not stored');
    assert.ok(!('id' in stored[0]!));
    const r2 = await say('ומה עכשיו?');
    assert.equal(r2.out, 'completed'); assert.deepEqual(orphans(fake.requests.at(-1)!.input), []); assert.deepEqual(reasoningIn(fake.requests.at(-1)!.input), []);
  });

  it('S-4 (3): a provider 400 about the replayed history ends the turn `history_rejected`, archives the conversation with the fixed notice, and the next message starts clean', async () => {
    const { fake, say } = await rig(gwCfg(SAME), [withReasoning('H1'), { kind: 'text', text: 'כן.' }]);
    assert.equal((await say('שלום')).out, 'completed');
    // a provider that refuses this history for a reason our own pairing check does not model
    const refusing: LlmPort = { provider: 'fake', async respond(p, o) { if (JSON.stringify(p.input).includes('fc_H1')) throw new LlmError('history_rejected'); return fake.respond(p, o); } };
    const rr = await (async () => {
      // same conversation, new gateway over the refusing provider
      const gateway = createGateway(refusing, gwCfg(SAME));
      const deps: LoopDeps = { db: ctx.db, clock, gateway, cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 8, cancelPollMs: 20 },
        env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
      const svc: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000, model: ASTRA, providerProject: 'proj', providerIdKeyId: 'k1' };
      const begin = async (text: string) => { const b = await ctx.db.withTenant(t.id, (tx) => beginTurn(tx, clock, svc, { tenantId: t.id, userId: t.userId, displayName: 'Router', plan: 'basic', text, inSetupWindow: false, stageAddresses: async () => null }), t.userId); if (b.kind !== 'turn') throw new Error('diverted'); return b; };
      const b1 = await begin('ומה עוד?');
      const out1 = await runTurn(deps, { tenantId: t.id, conversationId: b1.conversationId, turnId: b1.turnId });
      const view1 = await ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, b1.turnId, 0, t.userId));
      const callsBefore = fake.requests.length;
      fake.script.push({ kind: 'text', text: 'שיחה חדשה, נקייה.' });
      const b2 = await begin('שלום שוב');
      const out2 = await runTurn(deps, { tenantId: t.id, conversationId: b2.conversationId, turnId: b2.turnId });
      return { out1, view1, b1, b2, out2, fresh: fake.requests.slice(callsBefore) };
    })();
    assert.equal(rr.out1, 'history_rejected'); assert.equal(rr.view1?.code, 'history_rejected'); assert.equal(rr.view1?.reply, CONVERSATION_RESTARTED_REPLY);
    const convs = (await su.query<{ id: string; status: string }>(`SELECT id, status::text AS status FROM assistant_conversations WHERE tenant_id = $1 ORDER BY created_at, id`, [t.id])).rows;
    assert.equal(convs.length, 2); assert.equal(convs.find((c) => c.id === rr.b1.conversationId)!.status, 'archived');
    assert.notEqual(rr.b2.conversationId, rr.b1.conversationId, 'the next message opens a NEW conversation');
    assert.equal(rr.out2, 'completed');
    assert.equal(JSON.stringify(rr.fresh[0]!.input).includes('fc_H1'), false, 'the new conversation carries none of the refused history');
    assert.equal((await ledger()).filter((x) => x.outcome === 'history_rejected').length, 0, 'a refused request generated nothing: no ledger row');
  });

  it('m-3: the discarded setup call is ledgered as `discarded_route` at its own price, counts in llm_calls and in the daily cap, and the per-turn call limit still bounds the turn', async () => {
    const { say } = await rig(gwCfg(), [withReasoning('D1', 'create_draft', JSON.stringify(DRAFT_ARGS)), { kind: 'tool', name: 'create_draft', args: DRAFT_ARGS }, { kind: 'text', text: 'מוכן.' }]);
    const r = await say('תכין טיוטה'); assert.equal(r.out, 'completed');
    const rows = await ledger();
    assert.deepEqual(rows.map((x) => [x.model, x.outcome]), [[ASTRA, 'discarded_route'], [LUNA, 'ok'], [LUNA, 'ok']]);
    assert.ok(Number(rows[0]!.cost_micros) > 0);
    assert.equal((await su.query<{ n: number }>(`SELECT llm_calls AS n FROM assistant_turns WHERE id = $1`, [r.turnId])).rows[0]!.n, 3, 'the discarded call is one of the turn\'s model calls');
    // the daily cap reads every ledger row, discarded or not
    const cap = (await su.query<{ s: string }>(`SELECT sum(cost_micros)::text AS s FROM assistant_usage WHERE tenant_id = $1`, [t.id])).rows[0]!.s;
    assert.equal(Number(cap), rows.reduce((a, x) => a + Number(x.cost_micros), 0));
    // a limit of 2 model calls: the discard is the first, so only one call is left
    const lim = await rig(gwCfg(), [withReasoning('D2', 'create_draft', JSON.stringify(DRAFT_ARGS)), { kind: 'tool', name: 'create_draft', args: DRAFT_ARGS }, { kind: 'text', text: 'מוכן.' }], 2);
    const r2 = await lim.say('תכין טיוטה');
    assert.equal(r2.out, 'internal', 'the discard counts against the per-turn limit (8 in production)');
    assert.deepEqual((await ledger()).map((x) => x.outcome), ['discarded_route', 'ok']);
  });

  it('m-4: routed_class can go setup -> draft, never back (the database refuses), and a no-op write is fine', async () => {
    const { say } = await rig(gwCfg(), [{ kind: 'text', text: 'כן.' }]);
    const r = await say('שלום');
    const set = (v: string) => su.query(`UPDATE assistant_conversations SET routed_class = $2 WHERE id = $1`, [r.conversationId, v]);
    await set('draft'); await set('draft');
    await assert.rejects(set('setup'), /never moves back from draft/);
    assert.equal((await su.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [r.conversationId])).rows[0]!.c, 'draft');
    // and for the assistant's own login, the one that the loop uses
    await assert.rejects(ctx.db.withAssistant(t.id, r.conversationId, (tx) => tx.query(`UPDATE assistant_conversations SET routed_class = 'setup' WHERE id = $1`, [r.conversationId])), /never moves back from draft/);
  });

  it('m-7: a setup-model chat reply shaped like an email body is discarded and re-sent on the draft model; the owner reads the draft model\'s text', async () => {
    const { fake, say } = await rig(gwCfg(), [{ kind: 'text', text: BODY_TEXT }, { kind: 'text', text: BODY_TEXT.replace('הנחה של עשרה', 'הנחה של חמישה עשר') }]);
    const r = await say('פשוט תכתוב לי את הטקסט כאן');
    assert.equal(r.out, 'completed'); assert.deepEqual(fake.requests.map((q) => q.model), [ASTRA, LUNA]);
    assert.ok(r.view?.reply?.includes('חמישה עשר'), 'the stored reply is the draft model\'s');
    assert.deepEqual((await ledger()).map((x) => x.outcome), ['discarded_route', 'ok']);
    assert.equal((await su.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [r.conversationId])).rows[0]!.c, 'draft');
    // an ordinary reply on setup is not discarded
    const plain = await rig(gwCfg(), [{ kind: 'text', text: 'שלום, יש לכם שלוש קבוצות. אפשר להכין טיוטה לאחת מהן.' }]);
    await plain.say('מה יש לי?'); assert.deepEqual(plain.fake.requests.map((q) => q.model), [ASTRA]);
  });
});
