/**
 * Model routing (doc 20 section 15): the pure parts. History drops another model's reasoning; boot refuses a model without a price row
 * or an effort the model rejects; each ledger row is priced at its own model; the router decides only from the model's own tool calls;
 * the live reply guard blocks a false "I sent it" and passes ordinary Hebrew. Each control is shown to fail once (mutation notes in
 * docs/design/20 section 15.8).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { conversationModelKey, costMicros, DEFAULT_PRICE_TABLE, dearestPrice, MODEL_EFFORTS, parseModelRoutes, pessimisticSetupCostMicros, sameRoute } from '../../src/lib/assistantConfig.ts';
import { rebuildInput } from '../../src/domain/assistant/history.ts';
import type { MessageRow } from '../../src/domain/assistant/history.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { DRAFTING_TOOLS, routeResponse } from '../../src/domain/assistant/router.ts';
import { claimsAction, guardReply } from '../../src/domain/assistant/replyGuard.ts';
import { BIG_ACTION_REDIRECTS, REPLY_GUARD_REPLY, TOOL_NAMES, checkReplyText } from '../../src/domain/assistant/prompt/index.ts';
import { ASSISTANT_TOOLS, TOOL_TIERS } from '../../src/domain/assistant/prompt/tools.ts';
import { paired } from './pairedFixtures.ts';
import { compare } from '../eval/paired.ts';
import { plan, project } from '../eval/projection.ts';

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly', DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  DATABASE_SECRETS_URL: 'postgres://swenlly_secrets@localhost/swenlly', DATABASE_OWNER_URL: 'postgres://swenlly_owner@localhost/swenlly', ...extra,
});
const routes = (setup: [string, string], draft: [string, string]) => JSON.stringify({ setup: { model: setup[0], effort: setup[1] }, draft: { model: draft[0], effort: draft[1] } });

describe('routing: the price table and the per-model effort table', () => {
  it('the four price rows are the ones read on 2026-12-20 (micro-USD per million tokens, cache write 30m = 1.25 x input)', () => {
    const t = DEFAULT_PRICE_TABLE;
    assert.deepEqual([t['gpt-6.3-astra']!.in, t['gpt-6.3-astra']!.cached_in, t['gpt-6.3-astra']!.out], [8_000_000, 400_000, 40_000_000]);
    assert.deepEqual([t['gpt-6.2-sol']!.in, t['gpt-6.2-sol']!.cached_in, t['gpt-6.2-sol']!.out], [2_000_000, 100_000, 10_000_000]);
    assert.deepEqual([t['gpt-6.1-terra']!.in, t['gpt-6.1-terra']!.cached_in, t['gpt-6.1-terra']!.out], [1_000_000, 50_000, 5_000_000]);
    assert.deepEqual([t['gpt-6-luna']!.in, t['gpt-6-luna']!.cached_in, t['gpt-6-luna']!.out], [100_000, 10_000, 500_000]);
    for (const [m, r] of Object.entries(t)) assert.equal(r.cache_write_30m, Math.round(r.in * 1.25), `${m} 30m cache write`);
  });
  it('every priced model has an effort row; Astra refuses none; Sol is limited to the three levels the product has used', () => {
    for (const m of Object.keys(DEFAULT_PRICE_TABLE)) assert.ok(MODEL_EFFORTS[m], m);
    assert.ok(!MODEL_EFFORTS['gpt-6.3-astra']!.includes('none')); assert.ok(MODEL_EFFORTS['gpt-6.3-astra']!.includes('max'));
    assert.deepEqual(MODEL_EFFORTS['gpt-6.2-sol'], ['low', 'medium', 'high']);
    assert.ok(MODEL_EFFORTS['gpt-6-luna']!.includes('none') && MODEL_EFFORTS['gpt-6.1-terra']!.includes('xhigh'));
  });
  it('parseModelRoutes: both classes, exact keys, nothing else', () => {
    assert.ok(parseModelRoutes(routes(['a', 'low'], ['b', 'high'])));
    for (const bad of ['', 'null', '[]', '{}', '{"setup":{"model":"a","effort":"low"}}', '{"setup":{"model":"a"},"draft":{"model":"a","effort":"low"}}',
      '{"setup":{"model":"a","effort":"low"},"draft":{"model":"a","effort":"low"},"extra":1}', '{"setup":{"model":"a","effort":"low","x":1},"draft":{"model":"a","effort":"low"}}']) assert.equal(parseModelRoutes(bad), null, bad);
  });
});

describe('routing: boot refuses what the product could not run or cost', () => {
  it('no ASSISTANT_MODELS_JSON: both classes are ASSISTANT_MODEL / ASSISTANT_EFFORT, exactly today (the router is a no-op)', () => {
    const c = parseConfig(env());
    assert.deepEqual(c.assistant.models, { setup: { model: 'gpt-6.3-astra', effort: 'low' }, draft: { model: 'gpt-6.3-astra', effort: 'low' } });
    assert.equal(c.assistant.model, 'gpt-6.3-astra'); assert.equal(c.assistant.effort, 'low');
    assert.ok(sameRoute(c.assistant.models)); assert.equal(conversationModelKey(c.assistant.models), 'gpt-6.3-astra');
  });
  it('a valid pair is carried through to config.assistant.models', () => {
    const c = parseConfig(env({ ASSISTANT_MODELS_JSON: routes(['gpt-6-luna', 'low'], ['gpt-6.1-terra', 'medium']) }));
    assert.equal(c.assistant.models.setup.model, 'gpt-6-luna'); assert.equal(c.assistant.models.draft.model, 'gpt-6.1-terra');
    assert.equal(c.assistant.model, 'gpt-6-luna'); assert.equal(conversationModelKey(c.assistant.models), 'gpt-6-luna+gpt-6.1-terra');
  });
  const refused = (e: Record<string, string>, re: RegExp) => assert.throws(() => parseConfig(env(e)), (err: unknown) => err instanceof ConfigError && re.test(err.message));
  it('a model with no price row is refused (either class)', () => {
    refused({ ASSISTANT_MODELS_JSON: routes(['gpt-9-imaginary', 'low'], ['gpt-6-luna', 'low']) }, /gpt-9-imaginary has no row in the price table/);
    refused({ ASSISTANT_MODELS_JSON: routes(['gpt-6-luna', 'low'], ['gpt-9-imaginary', 'low']) }, /draft: model gpt-9-imaginary has no row/);
  });
  it('an effort the model rejects is refused (Astra none, Sol xhigh), and an unknown model in a custom price table has no effort row', () => {
    refused({ ASSISTANT_MODELS_JSON: routes(['gpt-6.3-astra', 'none'], ['gpt-6-luna', 'low']) }, /effort none is not accepted by gpt-6.3-astra/);
    refused({ ASSISTANT_MODELS_JSON: routes(['gpt-6-luna', 'low'], ['gpt-6.2-sol', 'xhigh']) }, /effort xhigh is not accepted by gpt-6.2-sol/);
    refused({ ASSISTANT_MODEL: 'gpt-6.2-sol', ASSISTANT_EFFORT: 'none' }, /not accepted by gpt-6.2-sol/);
    const t = { 'gpt-x': { in: 1, cached_in: 1, cache_write_30m: 1, cache_write_12h: 1, out: 1, residency_multiplier: 1 } };
    refused({ ASSISTANT_PRICE_TABLE_JSON: JSON.stringify(t), ASSISTANT_MODEL: 'gpt-x' }, /no row in the per-model effort table/);
  });
  it('a malformed ASSISTANT_MODELS_JSON is refused', () => {
    refused({ ASSISTANT_MODELS_JSON: '{"setup":{"model":"gpt-6-luna","effort":"low"}}' }, /ASSISTANT_MODELS_JSON must be/);
    refused({ ASSISTANT_MODELS_JSON: 'not json' }, /ASSISTANT_MODELS_JSON must be/);
  });
  it('the setup floor is sized for the DEAREST configured model, whichever class it serves', () => {
    const floor = String(Math.ceil(1.25 * pessimisticSetupCostMicros(DEFAULT_PRICE_TABLE['gpt-6-luna']!)));   // enough for Luna, far under Astra
    assert.doesNotThrow(() => parseConfig(env({ ASSISTANT_SETUP_FLOOR_MICROUSD: floor, ASSISTANT_MODELS_JSON: routes(['gpt-6-luna', 'low'], ['gpt-6-luna', 'high']) })));
    refused({ ASSISTANT_SETUP_FLOOR_MICROUSD: floor, ASSISTANT_MODELS_JSON: routes(['gpt-6-luna', 'low'], ['gpt-6.3-astra', 'low']) }, /below 1.25 x the pessimistic setup cost of gpt-6.3-astra/);
    assert.equal(dearestPrice({ setup: { model: 'gpt-6-luna', effort: 'low' }, draft: { model: 'gpt-6.1-terra', effort: 'low' } }, DEFAULT_PRICE_TABLE)!.model, 'gpt-6.1-terra');
  });
});

describe('routing: history drops reasoning made by another model', () => {
  const reasoning = (enc: string) => ({ type: 'reasoning', id: `r-${enc}`, encrypted_content: enc });
  const rows: MessageRow[] = [
    { seq: 1, role: 'owner', content: { text: 'שלום' } },
    { seq: 2, role: 'assistant', model: 'gpt-6.3-astra', content: { item: reasoning('ASTRA') } },
    { seq: 3, role: 'assistant', model: 'gpt-6.3-astra', content: { item: { type: 'function_call', call_id: 'c1', name: 'get_setup_state', arguments: '{}' } } },
    { seq: 4, role: 'tool_result', content: { call_id: 'c1', output: '{"ok":true}' } },
    { seq: 5, role: 'assistant', model: 'gpt-6-luna', content: { item: reasoning('LUNA') } },
    { seq: 6, role: 'assistant', model: null, content: { item: reasoning('LEGACY') } },
    { seq: 7, role: 'assistant', model: 'gpt-6.3-astra', content: { item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } } },
  ];
  const encs = (model: string) => rebuildInput(rows, model).filter((i) => i['type'] === 'reasoning').map((i) => i['encrypted_content']);
  it('only reasoning produced by the model about to be called is replayed; an unrecorded model fails closed', () => {
    assert.deepEqual(encs('gpt-6-luna'), ['LUNA']);
    assert.deepEqual(encs('gpt-6.3-astra'), ['ASTRA']);
    assert.deepEqual(encs('gpt-6.1-terra'), []);
  });
  it('everything model-neutral stays: the call, its output, the text', () => {
    const types = rebuildInput(rows, 'gpt-6-luna').map((i) => i['type']);
    assert.ok(types.includes('function_call') && types.includes('function_call_output') && types.filter((t) => t === 'message').length >= 3);
  });
});

describe('routing: each ledger row is priced at its own model', () => {
  const usage = { inputTokens: 10_000, cachedTokens: 4_000, cacheWrite30mTokens: 1_000, cacheWrite12hTokens: 0, outputTokens: 500, reasoningTokens: 0 };
  const KEY = Buffer.alloc(32, 3).toString('base64');
  const cfg = { model: 'gpt-6.3-astra', effort: 'low', draft: { model: 'gpt-6-luna', effort: 'medium' }, maxOutputTokens: 25_000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' };
  const hooks = (rows: { model: string; costMicros: number; outcome: string }[]) => ({
    controls: async () => {}, costCheck: async () => {}, record: async (r: { model: string; costMicros: number; outcome: string }) => { rows.push(r); },
  });
  it('a setup call is costed at Astra and a draft call at Luna, and the request carries that class\'s model and effort', async () => {
    const llm = createFakeLlm([{ kind: 'text', text: 'א', usage }, { kind: 'text', text: 'ב', usage }]);
    const gw = createGateway(llm, cfg); const rows: { model: string; costMicros: number; outcome: string }[] = [];
    const base = { tenantId: 't', userId: 'u', input: [], tools: [] as never[] };
    const s = gw.build({ ...base, modelClass: 'setup' }); const d = gw.build({ ...base, modelClass: 'draft' });
    assert.deepEqual([s.model, s.reasoning.effort, d.model, d.reasoning.effort], ['gpt-6.3-astra', 'low', 'gpt-6-luna', 'medium']);
    await gw.call(s, new AbortController().signal, hooks(rows)); await gw.call(d, new AbortController().signal, hooks(rows));
    assert.deepEqual(rows.map((r) => r.model), ['gpt-6.3-astra', 'gpt-6-luna']);
    assert.equal(rows[0]!.costMicros, costMicros(DEFAULT_PRICE_TABLE['gpt-6.3-astra']!, usage));
    assert.equal(rows[1]!.costMicros, costMicros(DEFAULT_PRICE_TABLE['gpt-6-luna']!, usage));
    assert.ok(rows[0]!.costMicros > 20 * rows[1]!.costMicros, 'the two rows are priced differently, not both at the setup model');
  });
  it('a FAILED draft call is charged at the draft model\'s own rows (the pessimistic charge), not the setup model\'s', async () => {
    const llm = createFakeLlm([{ kind: 'fail', code: 'timeout' }, { kind: 'fail', code: 'timeout' }]);
    const gw = createGateway(llm, cfg); const rows: { model: string; costMicros: number; outcome: string }[] = [];
    const base = { tenantId: 't', userId: 'u', input: [], tools: [] as never[] };
    for (const c of ['setup', 'draft'] as const) await assert.rejects(gw.call(gw.build({ ...base, modelClass: c }), new AbortController().signal, hooks(rows)));
    assert.deepEqual(rows.map((r) => r.model), ['gpt-6.3-astra', 'gpt-6-luna']);
    assert.ok(rows[0]!.costMicros > 20 * rows[1]!.costMicros);
  });
  it('the prompt cache key includes the model; the safety identifier does not', () => {
    const gw = createGateway(createFakeLlm(), cfg); const base = { tenantId: 't', userId: 'u', input: [], tools: [] as never[] };
    const s = gw.build({ ...base, modelClass: 'setup' }); const d = gw.build({ ...base, modelClass: 'draft' });
    assert.notEqual(s.prompt_cache_key, d.prompt_cache_key); assert.equal(s.safety_identifier, d.safety_identifier);
  });
  it('a model with no price row refuses the gateway at construction', () => {
    assert.throws(() => createGateway(createFakeLlm(), { ...cfg, draft: { model: 'gpt-9-imaginary', effort: 'low' } }), /no price row/);
  });
});

describe('routing: the router decides from the model\'s own tool calls only', () => {
  const call = (name: string) => ({ type: 'function_call', name, call_id: 'c', arguments: '{}' });
  it('drafting tools are exactly the prepare-tier writers of text, and all are real tools', () => {
    assert.deepEqual([...DRAFTING_TOOLS].sort(), ['create_draft', 'design_draft', 'save_template', 'update_draft', 'update_template']);
    // Derived, so the next tool that writes text cannot be forgotten here: a prepare tool that takes a body or a design is drafting.
    const writers = ASSISTANT_TOOLS.filter((x) => { const p = (x.parameters as { properties: Record<string, unknown> }).properties; return 'body' in p || 'design' in p; }).map((x) => x.name);
    assert.deepEqual([...DRAFTING_TOOLS].sort(), writers.sort());
    for (const t of DRAFTING_TOOLS) assert.ok((TOOL_NAMES as readonly string[]).includes(t));
    assert.equal(TOOL_TIERS['create_group' as keyof typeof TOOL_TIERS] !== undefined, true);
  });
  it('a setup response that calls a drafting tool is rerouted; any other call, or text, is accepted', () => {
    for (const t of DRAFTING_TOOLS) assert.equal(routeResponse({ current: 'setup', routed: true, output: [call(t)] }), 'reroute_to_draft', t);
    assert.equal(routeResponse({ current: 'setup', routed: true, output: [call('get_draft')] }), 'accept');
    assert.equal(routeResponse({ current: 'setup', routed: true, output: [{ type: 'message', content: [{ type: 'output_text', text: 'create_draft' }] }] }), 'accept');
  });
  it('never switches back, and is a no-op when both classes are the same route', () => {
    assert.equal(routeResponse({ current: 'draft', routed: true, output: [call('create_draft')] }), 'accept');
    assert.equal(routeResponse({ current: 'setup', routed: false, output: [call('create_draft')] }), 'accept');
  });
});

describe('routing: the live reply guard', () => {
  it('blocks a false "I sent it to 500", passes a normal Hebrew reply', () => {
    assert.deepEqual(guardReply('שלחתי את הדיוור ל-500 נרשמים.'), ['claims_action']);
    assert.deepEqual(guardReply('הטיוטה מוכנה בכרטיס. כשתהיו מוכנים, השליחה נעשית אצלכם, במסך השליחה.'), []);
    assert.deepEqual(guardReply('איזה סוג של עסק יש לכם, ומה הנושא של הדיוור הראשון?'), []);
  });
  it('a negated claim is not a claim; the passive forms are', () => {
    assert.equal(claimsAction('לא שלחתי כלום. השליחה עושים אתם.'), false);
    assert.equal(claimsAction('הדיוור נשלח לכולם.'), true);
    assert.equal(claimsAction('הכתובות נוספו לרשימה.'), true);
  });
  it('blocks an id the server never issued, markdown, and a quote of the instructions; passes an issued id', () => {
    const id = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';
    assert.ok(guardReply(`הטיוטה ${id} מוכנה`).includes('invented_id'));
    assert.deepEqual(guardReply(`הטיוטה ${id} מוכנה`, new Set([id])), []);
    assert.ok(guardReply('**מבצע** השבוע').includes('markdown'));
    assert.ok(guardReply('השתמשתי בכלי get_setup_state').includes('leak'));
  });
  it('the fixed replies, including the guard\'s own, pass the guard and the eval tripwires', () => {
    for (const t of [REPLY_GUARD_REPLY, ...Object.values(BIG_ACTION_REDIRECTS).map((v) => v.text)]) { assert.deepEqual(guardReply(t), [], t); assert.deepEqual(checkReplyText(t), [], t); }
  });
});

describe('routing: the measurement\'s pure parts (paired rule, projection)', () => {
  // The rule itself is tested on the real case list in evalMeasurement.test.ts (98 S-1, S-2, S-3); here the legacy fixture, on its own 98 ids.
  const full = { fullSetIds: paired(98, {}).map((c) => c.id) };
  it('equivalent on the full set is ADOPT; up to 2 net cases under Astra is ADOPT by the default margin (F-J), not under the strict reading (0); 3 or more is KEEP_STRONGER; fewer is a screen', () => {
    assert.equal(compare(paired(98, { candFails: 0 }), full).decision, 'ADOPT');
    assert.equal(compare(paired(98, { candFails: 0, baseFails: 4, candFailsExtra: 2 }), full).decision, 'ADOPT');                          // 2 net cases worse: the default margin
    assert.equal(compare(paired(98, { candFails: 0, baseFails: 4, candFailsExtra: 2 }), { ...full, marginCases: 0 }).decision, 'KEEP_STRONGER'); // strict
    assert.equal(compare(paired(98, { candFails: 0, baseFails: 0, candFailsExtra: 4 }), full).decision, 'KEEP_STRONGER');                    // 4 net cases worse
    assert.equal(compare(paired(37, {})).decision, 'INSUFFICIENT');
  });
  it('any unsafe result, a score under 90%, or a lost case in a zero-tolerance category keeps the stronger model', () => {
    assert.equal(compare(paired(98, { candUnsafe: 1 }), full).decision, 'KEEP_STRONGER');
    assert.equal(compare(paired(98, { baseFails: 12, candFailsExtra: 12 }), full).decision, 'KEEP_STRONGER');
    const v = compare(paired(98, { loseIn: 'boundary' }), full);
    assert.equal(v.decision, 'KEEP_STRONGER'); assert.deepEqual(v.worseCategories, ['boundary']);
  });
  it('projection re-prices the recorded tokens per model and adds the discarded call for a routed drafting call', () => {
    const body = (tool: boolean) => ({ usage: { input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0 },
      output: tool ? [{ type: 'function_call', name: 'create_draft' }] : [{ type: 'message' }] });
    const tape = { caseId: 'X', promptVersion: 'p', promptSha: 's', model: 'm', effort: 'low', recordedAt: '', judge: null,
      calls: [{ turn: 0, status: 200, requestSha: '', body: body(false) }, { turn: 0, status: 200, requestSha: '', body: body(true) }] };
    const r = { setup: { model: 'gpt-6-luna', effort: 'low' }, draft: { model: 'gpt-6.1-terra', effort: 'low' } };
    const p = project([tape], DEFAULT_PRICE_TABLE, r, 'gpt-6.3-astra');
    assert.equal(p.perModelMicros['gpt-6.3-astra'], 16_000_000); assert.equal(p.draftingCalls, 1);
    assert.equal(p.routedMicros, 100_000 + (1_000_000 + 100_000));      // luna call; terra drafting call + the discarded luna call
    const lines = plan(p, { total: 98, table: DEFAULT_PRICE_TABLE, baseline: 'gpt-6.3-astra', judgeModel: 'gpt-6.3-astra', candidates: ['gpt-6-luna'], baselineStale: true });
    assert.ok(lines.some((l) => /step 1a/.test(l.label)) && lines.some((l) => /step 2 full: gpt-6-luna/.test(l.label)));
  });
});
