/**
 * FT-2 Phase 4: the gateway, the egress tripwire, the PII detector and the wire interlock, against the REAL OpenAI adapter
 * with a recording fetch (no network). The AI-2 canary here covers what the gateway can see; the database-driven sweep over every
 * registered tool (rows, ledger, audit, queue, logs) is `integration/assistant-canary-sweep.test.ts`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiLlm } from '../../src/adapters/openai/llm.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { createRecordingFetch, okBody } from '../../src/adapters/fakes/recordingFetch.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import type { CallHooks } from '../../src/domain/assistant/gateway.ts';
import { AssistantError } from '../../src/domain/assistant/errors.ts';
import { detectPii } from '../../src/domain/assistant/piiDetect.ts';
import { egressHits, scrubItem, issuedIds, toolOutputHits, itemHits } from '../../src/domain/assistant/egressGuard.ts';
import { costMicros, DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import { ASSISTANT_TOOLS, DEVELOPER_MESSAGE } from '../../src/domain/assistant/prompt/index.ts';
import { checkResponsesParams } from '../../src/ports/llm.ts';
import type { ResponsesParams } from '../../src/ports/llm.ts';

const BASE = 'https://api.openai.com/v1';
const KEY = Buffer.alloc(32, 7).toString('base64');
const cfg = { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' };
const CANARY = { email: 'canary.person@seeded-recipient.example', phone: '054-7765432', phoneIntl: '+972 54 776 5432', card: '4111 1111 1111 1111', name: 'ZZCANARYNAME' };

const hooks = (log: string[] = []): CallHooks => ({
  controls: async () => { log.push('controls'); }, costCheck: async () => { log.push('cost'); },
  record: async (r) => { log.push(`record:${r.outcome}:${r.costMicros}`); }, onBlocked: (w) => { log.push(`blocked:${w}`); },
});
const mk = (replies = [{ status: 200, body: okBody('שלום') }]) => {
  const rf = createRecordingFetch([...replies]);
  const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'proj_1', orgId: null, timeoutMs: 5000, maxRetries: 2, fetch: rf });
  return { rf, gw: createGateway(llm, cfg) };
};
const user = (text: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const params = (gw: ReturnType<typeof createGateway>, text: string): ResponsesParams =>
  gw.build({ tenantId: 't-1', userId: 'u-1', input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: DEVELOPER_MESSAGE }] }, user(text)], tools: ASSISTANT_TOOLS as never });

describe('PII detector', () => {
  const hit = (s: string) => detectPii(s).map((x) => x.kind);
  it('finds addresses, phones, ids and cards in the forms an owner types', () => {
    assert.deepEqual(hit('כתבו ל- a.b@c.example בבקשה'), ['email']);
    assert.deepEqual(hit('050-1234567'), ['phone']);
    assert.deepEqual(hit('+972 54 776 5432'), ['phone']);
    assert.deepEqual(hit('٠٥٠-١٢٣٤٥٦٧'), ['phone']);                   // Arabic-Indic digits
    assert.deepEqual(hit('０５０１２３４５６７'), ['phone']);              // fullwidth digits
    assert.deepEqual(hit('4111 1111 1111 1111'), ['card']);
    assert.deepEqual(hit('אבי＠דוגמה.co.il'), ['email']);              // fullwidth @
  });
  it('does not flag ordinary numbers an owner writes', () => {
    assert.deepEqual(hit('נשלח ב-12 בחודש, 3 פעמים, מחיר 150 ש"ח'), []);
    assert.deepEqual(hit('גרסה 2026'), []);
  });
});

describe('egress guard', () => {
  const { gw } = mk();
  it('blocks a recipient phone/email/card in any text field, and names the path, never the value', () => {
    for (const v of [CANARY.email, CANARY.phone, CANARY.phoneIntl, CANARY.card]) {
      const hits = egressHits(params(gw, `תכתוב ל ${v}`));
      assert.equal(hits.length, 1, v);
      assert.doesNotMatch(JSON.stringify(hits), /canary|4111|776/);
    }
  });
  it('does not scan the provider-opaque fields: encrypted_content, and provider-shaped ids and call_ids (a Luhn-valid run there is not a hit)', () => {
    const p = params(gw, 'שלום');
    const input = [...p.input, { type: 'reasoning', id: 'rs_4111111111111111abcdef0123456789', encrypted_content: '4111111111111111 0541234567', summary: [] },
      { type: 'function_call', call_id: 'call_4111111111111111MZ4u2bGXkP', name: 'get_setup_state', arguments: '{}' }];
    assert.deepEqual(egressHits({ ...p, input }), []);
  });
  it('review 84 N-5: an id or call_id that is not identifier-shaped, or has no provider shape and holds a contact detail, is scanned', () => {
    const p = params(gw, 'שלום');
    for (const v of ['4111111111111111', '0541234567', 'a@b.co', '054 776 5432', 'rs_ 0541234567']) {
      assert.equal(egressHits({ ...p, input: [...p.input, { type: 'reasoning', id: v, summary: [] }] }).length, 1, `id ${v}`);
      assert.equal(egressHits({ ...p, input: [...p.input, { type: 'function_call', call_id: v, name: 'get_setup_state', arguments: '{}' }] }).length, 1, `call_id ${v}`);
    }
    for (const v of ['call_abc123', 'fc-1', 'rs_0a1b2c', 'msg_0123456789abcdef0123456789abcdef0123456789abcdef']) {
      assert.deepEqual(egressHits({ ...p, input: [...p.input, { type: 'function_call', call_id: v, name: 'get_setup_state', arguments: '{}' }] }), [], v);
    }
    assert.equal(scrubItem({ type: 'function_call', call_id: '0541234567', name: 'x', arguments: '{}' }).call_id.includes('0541234567'), false, 'the scrub rewrites a contact-shaped call_id');
    assert.equal(scrubItem({ type: 'function_call', call_id: 'call_abc123', name: 'x', arguments: '{}' }).call_id, 'call_abc123');
  });
  it('review 84 N-4: an object key holding 7 or more digits is scanned even when it is identifier-shaped', () => {
    const p = params(gw, 'שלום');
    for (const k of ['k0501234567', 'k050_123_4567', 'a050123456']) {
      assert.equal(egressHits({ ...p, input: [...p.input, { type: 'function_call_output', call_id: 'c', output: JSON.stringify({ [k]: 1 }) }] }).length, 1, k);
      assert.equal(egressHits({ ...p, input: [...p.input, { type: 'mystery', [k]: 1 }] }).length, 1, k);
    }
    assert.deepEqual(egressHits({ ...p, input: [...p.input, { type: 'function_call_output', call_id: 'c', output: JSON.stringify({ item_1: 1, group_2026: 2, ok: true }) }] }), [], 'ordinary keys are not scanned');
    assert.equal(Object.keys(scrubItem({ type: 'mystery', k0501234567: 1 })).some((k) => k.includes('0501234567')), false);
  });
  it('review 84 N-6: NUL and lone surrogates are dropped by the scrub (Postgres refuses them in jsonb)', () => {
    const out = scrubItem({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'a\u0000b\ud800c\udc00d\ud83d\ude00e' }], ['k\ud800']: 1 });
    assert.equal(out.content[0]!.text, 'abcd\ud83d\ude00e', 'a valid pair survives');
    assert.deepEqual(Object.keys(out).filter((k) => k.startsWith('k')), ['k']);
    const args = scrubItem({ type: 'function_call', call_id: 'c', name: 'x', arguments: JSON.stringify({ text: 'a\ud800b' }) }, new Set<string>());
    assert.equal(JSON.stringify(args).includes('ud800'), false);
  });
  it('an unknown item type is scanned whole', () => {
    const p = params(gw, 'שלום');
    assert.equal(egressHits({ ...p, input: [...p.input, { type: 'mystery', blob: CANARY.phone }] }).length, 1);
  });
  it('the shared prefix (developer message + tools) carries no PII-shaped bytes', () => {
    assert.deepEqual(egressHits(params(gw, 'שלום')), []);
  });
  it('a hit blocks only that request: the next, clean request goes through (no sticky state)', async () => {
    const { gw: g, rf } = mk();
    await assert.rejects(g.call(params(g, CANARY.phone), new AbortController().signal, hooks()), (e: unknown) => e instanceof AssistantError && e.code === 'egress_blocked');
    assert.equal(rf.requests.length, 0);
    await g.call(params(g, 'שלום'), new AbortController().signal, hooks());
    assert.equal(rf.requests.length, 1);
  });
});

describe('egress guard: server ids inside tool JSON (regression: a random UUID read as an identity number)', () => {
  const { gw } = mk();
  // A real group id from a flaky run: `9485-64961` joins into a 9-digit run, so the whole turn was egress_blocked by chance.
  const UNLUCKY = '21ff5ce7-1917-479f-9485-64961a959037';
  const OTHER = '0b4e2c1a-5521-4e3b-8123-456789012345';
  const withItems = (...items: unknown[]) => { const p = params(gw, 'שלום'); return { ...p, input: [...p.input, ...items] } as ResponsesParams; };
  const out = (o: unknown, callId = 'c1') => ({ type: 'function_call_output', call_id: callId, output: JSON.stringify(o) });
  const fcall = (args: unknown, callId = 'c2') => ({ type: 'function_call', call_id: callId, name: 'show_card', arguments: JSON.stringify(args) });

  it('the detector itself is NOT loosened: the bare UUID text still trips it', () => {
    assert.ok(detectPii(UNLUCKY).length > 0);
    assert.equal(egressHits(params(gw, `המזהה ${UNLUCKY}`)).length, 1, 'owner text holding the same string is still blocked');
  });
  it('a server UUID under an id key of a tool result is not a hit (top level, nested, arrays)', () => {
    assert.deepEqual(egressHits(withItems(out({ ok: true, group_id: UNLUCKY }))), []);
    assert.deepEqual(egressHits(withItems(out({ ok: true, groups: [{ group_id: UNLUCKY, member_count: 3, owner_saved: true, name: null }] }))), []);
    assert.deepEqual(egressHits(withItems(out({ ok: true, id: UNLUCKY }))), []);
  });
  it('everything else in a tool result is still scanned: names, a phone under an id key, a UUID under another key, non-JSON', () => {
    assert.equal(egressHits(withItems(out({ ok: true, groups: [{ group_id: UNLUCKY, name: CANARY.phone }] }))).length, 1, 'name is not label-exempt inside tool JSON');
    assert.equal(egressHits(withItems(out({ ok: true, group_id: CANARY.phone }))).length, 1, 'only an exact UUID is exempt');
    assert.equal(egressHits(withItems(out({ ok: true, id: `${UNLUCKY} ${CANARY.phone}` }))).length, 1);
    assert.equal(egressHits(withItems(out({ ok: true, label: UNLUCKY }))).length, 1, 'only under id / *_id');
    assert.equal(egressHits(withItems(out({ ok: true, group_id: UNLUCKY.toUpperCase() }))).length, 1, 'only the canonical lowercase form');
    assert.equal(egressHits(withItems({ type: 'function_call_output', call_id: 'c1', output: `not json ${CANARY.phone}` })).length, 1);
  });
  it('a model-written argument may carry an id unscanned ONLY if the server issued it in a tool result of the same request', () => {
    assert.deepEqual(egressHits(withItems(out({ ok: true, group_id: UNLUCKY }), fcall({ kind: 'composer', id: UNLUCKY }))), []);
    assert.equal(egressHits(withItems(fcall({ kind: 'composer', id: UNLUCKY }))).length, 1, 'an id the server never gave is scanned');
    assert.equal(egressHits(withItems(out({ ok: true, group_id: OTHER }), fcall({ kind: 'composer', id: UNLUCKY }))).length, 1);
    assert.equal(egressHits(withItems(out({ ok: true, group_id: UNLUCKY }), fcall({ subject: CANARY.phone, id: UNLUCKY }))).length, 1);
  });
  it('issuedIds collects only id-keyed UUIDs from tool results, never from owner text or arguments', () => {
    const p = withItems(out({ ok: true, groups: [{ group_id: UNLUCKY, name: OTHER }] }), fcall({ id: OTHER }));
    assert.deepEqual([...issuedIds(p.input)], [UNLUCKY]);
  });
  it('scrubItem keeps an issued id byte for byte, and still redacts a phone or an id the server never gave', () => {
    const issued = new Set([UNLUCKY]);
    const clean = fcall({ kind: 'composer', id: UNLUCKY });
    assert.deepEqual(scrubItem(clean, issued), clean, 'a clean call is stored byte for byte');
    const dirty = scrubItem(fcall({ kind: 'composer', id: UNLUCKY, note: CANARY.phone }), issued);
    assert.ok(!dirty.arguments.includes(CANARY.phone) && dirty.arguments.includes(UNLUCKY));
    assert.ok(!scrubItem(fcall({ id: UNLUCKY }), new Set()).arguments.includes(UNLUCKY), 'not issued: redacted as before');
    const msg = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `מזהה ${UNLUCKY}` }] };
    assert.ok(!JSON.stringify(scrubItem(msg, issued)).includes(UNLUCKY), 'model prose gets no id exemption');
  });
});

describe('gateway order and AI-2 canary against the real adapter', () => {
  it('runs controls, then the cost check, then sends, then records the ledger row', async () => {
    const { gw, rf } = mk(); const log: string[] = [];
    await gw.call(params(gw, 'שלום'), new AbortController().signal, hooks(log));
    assert.deepEqual(log.map((l) => l.split(':')[0]), ['controls', 'cost', 'record']);
    assert.equal(rf.requests.length, 1);
  });
  it('controls or the cost cap refusing means ZERO bytes sent', async () => {
    for (const [which, code] of [['controls', 'owner_off'], ['costCheck', 'cost_cap_upgrade']] as const) {
      const { gw, rf } = mk();
      const h = { ...hooks(), [which]: async () => { throw new AssistantError(code); } };
      await assert.rejects(gw.call(params(gw, 'שלום'), new AbortController().signal, h), (e: unknown) => e instanceof AssistantError && e.code === code);
      assert.equal(rf.requests.length, 0);
    }
  });
  it('seeded recipient data never appears in any request byte, including every retry', async () => {
    const { gw, rf } = mk([{ status: 503, body: { error: {} } }, { status: 429, body: { error: {} } }, { status: 200, body: okBody('בסדר') }]);
    // The tool-boundary form: the owner text was tokenised, so the model sees placeholders, never the values.
    await gw.call(params(gw, 'שלחו ל ⟦טלפון 1⟧ ול ⟦כתובת 1⟧'), new AbortController().signal, hooks());
    assert.ok(rf.requests.length >= 3, 'the retries were exercised');
    const wire = JSON.stringify(rf.requests);
    for (const v of Object.values(CANARY)) assert.ok(!wire.includes(v), `canary ${v} found on the wire`);
  });
  it('NEGATIVE CONTROL: with the egress guard bypassed the canary reaches the wire (the test can see a leak)', async () => {
    const { rf } = mk();
    const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'p', orgId: null, timeoutMs: 5000, fetch: rf });
    await llm.respond(params(createGateway(llm, cfg), `תכתוב ל ${CANARY.email}`), { signal: new AbortController().signal });   // the adapter alone, no gateway
    assert.ok(JSON.stringify(rf.requests).includes(CANARY.email));
  });
  it('wire: bearer key, project header, the configured host, and store:false', async () => {
    const { gw, rf } = mk(); await gw.call(params(gw, 'שלום'), new AbortController().signal, hooks());
    const r = rf.requests[0]!;
    assert.equal(r.url, `${BASE}/responses`); assert.equal(r.headers['authorization'], 'Bearer sk-test'); assert.equal(r.headers['openai-project'], 'proj_1');
    const body = JSON.parse(r.body);
    assert.equal(body.store, false); assert.match(body.safety_identifier, /^[0-9a-f]{64}$/); assert.match(body.prompt_cache_key, /^[0-9a-f]{64}$/);
    assert.ok(!r.body.includes('t-1') && !r.body.includes('u-1'), 'raw ids never leave');
  });
  it('a provider failure maps to a closed code and the message never surfaces', async () => {
    const { gw } = mk([{ status: 400, body: { error: { message: `bad ${CANARY.email}` } } }]);
    await assert.rejects(gw.call(params(gw, 'שלום'), new AbortController().signal, hooks()), (e: unknown) => e instanceof AssistantError && e.code === 'internal' && !String(e.message).includes('canary'));
  });
});

describe('81 L3 / 79 m8: providerIds never falls back when real keys are configured', () => {
  const llm = createOpenAiLlm({ apiKey: 'k', baseURL: BASE, projectId: null, orgId: null, timeoutMs: 5000, fetch: createRecordingFetch() });
  it('a recorded key id the configured set lacks throws, including the fixed "fake" id', () => {
    const gw = createGateway(llm, cfg);
    for (const id of ['k9', 'fake']) assert.throws(() => gw.providerIds('t', 'u', id), (e: unknown) => e instanceof AssistantError && e.code === 'internal');
    assert.ok(gw.providerIds('t', 'u', 'k1').safety_identifier);
  });
  it('no current key id with a non-empty key set throws; an EMPTY set (the scripted provider) still gets opaque ids', () => {
    assert.throws(() => createGateway(llm, { ...cfg, providerIdCurrentKeyId: null }).providerIds('t', 'u'), AssistantError);
    const fake = createGateway(llm, { ...cfg, providerIdKeys: {}, providerIdCurrentKeyId: null });
    assert.match(fake.providerIds('t', 'u').safety_identifier, /^[0-9a-f]{64}$/);
  });
});

describe('usage shape (verified against the live API)', () => {
  it('cache writes are read from input_tokens_details.cache_write_tokens_details.ttl_*', async () => {
    const { rf } = mk();
    rf.replies.unshift({ status: 200, body: okBody('x', { input_tokens: 5466, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 5451, cache_write_tokens_details: { ttl_12h_tokens: 5451, ttl_30m_tokens: 0 } } }) });
    const llm = createOpenAiLlm({ apiKey: 'k', baseURL: BASE, projectId: null, orgId: null, timeoutMs: 5000, fetch: rf });
    const r = await llm.respond(params(createGateway(llm, cfg), 'שלום'), { signal: new AbortController().signal });
    assert.equal(r.usage.cacheWrite12hTokens, 5451); assert.equal(r.usage.cacheWrite30mTokens, 0);
  });
});

describe('store:false interlock, two layers, each shown to fail', () => {
  it('layer (a): the gateway refuses params without store:false before any SDK call', async () => {
    const { gw, rf } = mk(); const p = params(gw, 'שלום') as Record<string, unknown>; delete p['store'];
    await assert.rejects(gw.call(p as unknown as ResponsesParams, new AbortController().signal, hooks()), (e: unknown) => e instanceof AssistantError && e.code === 'internal');
    assert.equal(rf.requests.length, 0);
  });
  it('layer (b): a request the gateway did not check is refused on the wire, with zero attempts reaching the transport', async () => {
    const { rf } = mk();
    const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'p', orgId: null, timeoutMs: 5000, maxRetries: 2, fetch: rf });
    const base = params(createGateway(llm, cfg), 'שלום') as Record<string, unknown>;
    for (const bad of [{ store: true }, { previous_response_id: 'resp_1' }, { tools: [{ type: 'web_search' }] }, { instructions: 'x' }, { metadata: { a: 'b' } }, { background: true }, { conversation: 'c' }]) {
      await assert.rejects(llm.respond({ ...base, ...bad } as unknown as ResponsesParams, { signal: new AbortController().signal }), /blocked_by_interlock/);
    }
    assert.equal(rf.requests.length, 0);
  });
  it('the fake provider records requests and is scripted', async () => {
    const f = createFakeLlm([{ kind: 'text', text: 'היי' }]);
    const gw = createGateway(f, cfg);
    await gw.call(params(gw, 'שלום'), new AbortController().signal, hooks());
    assert.equal(f.requests.length, 1);
  });
});

describe('prompt layer tool schemas satisfy strict mode', () => {
  it('every object is closed, every property required, no unsupported keyword; uuid+null is the documented nullable form', () => {
    const bad = new Set(['allOf', 'oneOf', 'not', 'patternProperties', 'minLength', 'maxLength', 'minItems', 'maxItems', 'dependencies']);
    const check = (s: Record<string, any>, at: string): void => {
      for (const k of Object.keys(s)) assert.ok(!bad.has(k), `${at}: unsupported keyword ${k}`);
      if (s['type'] === 'object') {
        assert.equal(s['additionalProperties'], false, at);
        assert.deepEqual([...(s['required'] ?? [])].sort(), Object.keys(s['properties'] ?? {}).sort(), `${at}: every property required`);
        for (const [k, v] of Object.entries(s['properties'] ?? {})) check(v as Record<string, any>, `${at}.${k}`);
      }
      if (s['items']) check(s['items'], `${at}[]`);
    };
    for (const t of ASSISTANT_TOOLS) { assert.equal(t.strict, true); check(t.parameters as Record<string, any>, t.name); }
  });
});


describe('review 82 L-3: the interlock checks strict:true and the registered tool set', () => {
  const { gw } = mk();
  const good = () => params(gw, 'שלום');
  const names = new Set(ASSISTANT_TOOLS.map((t) => t.name));
  it('the real request passes, with and without the tool-name set', () => {
    assert.equal(checkResponsesParams(good()), null);
    assert.equal(checkResponsesParams(good(), { toolNames: names }), null);
  });
  it('a tool without strict:true, or with strict:false, is refused (the provider would not validate the arguments)', () => {
    const [first, ...rest] = ASSISTANT_TOOLS as unknown as Record<string, unknown>[];
    const { strict: _s, ...noStrict } = first!;
    assert.equal(checkResponsesParams({ ...good(), tools: [noStrict, ...rest] }), 'tool_must_be_strict');
    assert.equal(checkResponsesParams({ ...good(), tools: [{ ...first, strict: false }, ...rest] }), 'tool_must_be_strict');
  });
  it('a tool name outside the registered set is refused when the set is given (the gateway always gives it)', () => {
    const rogue = { type: 'function', name: 'send_everything', description: 'x', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }, strict: true };
    const p = { ...good(), tools: [...(ASSISTANT_TOOLS as unknown as Record<string, unknown>[]), rogue] };
    assert.equal(checkResponsesParams(p, { toolNames: names }), 'unknown_tool');
    assert.equal(checkResponsesParams(p), null, 'without the set only the shape is judged (the wire layer has no registry)');
  });
  it('through the gateway: a rogue tool never reaches the wire', async () => {
    const { gw: g, rf } = mk();
    const rogue = { type: 'function', name: 'send_everything', description: 'x', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }, strict: true };
    const p = { ...params(g, 'שלום'), tools: [...ASSISTANT_TOOLS, rogue] } as unknown as ResponsesParams;
    await assert.rejects(g.call(p, new AbortController().signal, hooks()), (e: unknown) => e instanceof AssistantError && e.code === 'internal');
    assert.equal(rf.requests.length, 0);
  });
});

describe('review 82 L-4: audit paths name positions, never model-controlled keys', () => {
  const { gw } = mk();
  const withItem = (item: unknown) => { const p = params(gw, 'שלום'); return { ...p, input: [...p.input, item] } as ResponsesParams; };
  it('a contact detail used as a JSON key, and a hit under a hostile key, are reported by counter', () => {
    const KEYWORD = 'ZZKEYCANARY';
    const call = { type: 'function_call', call_id: 'c1', name: 'show_card', arguments: JSON.stringify({ [KEYWORD]: { [CANARY.email]: 1, nested: CANARY.phone } }) };
    const hits = egressHits(withItem(call));
    assert.ok(hits.length >= 2);
    const text = JSON.stringify(hits);
    assert.ok(!text.includes(KEYWORD) && !text.includes('canary') && !text.includes('nested'), text);
    assert.match(text, /\.#0/);
  });
  it('an unknown item type with hostile keys: the keys do not appear in the path either', () => {
    const hits = egressHits(withItem({ type: 'mystery', ZZHOSTILEKEY: CANARY.phone }));
    assert.equal(hits.length, 1);
    assert.ok(!hits[0]!.path.includes('ZZHOSTILEKEY'), hits[0]!.path);
  });
  it('the request envelope keeps readable names', () => {
    const hits = egressHits(params(gw, CANARY.phone));
    assert.match(hits[0]!.path, /^input\[1\]\.content\[0\]\.text$/);
  });
});

describe('review 82 M-3 / M-4: toolOutputHits and itemHits use the tripwire rule', () => {
  const UNLUCKY = '21ff5ce7-1917-479f-9485-64961a959037';
  it('a clean tool result passes, including server UUIDs under id keys', () => {
    assert.deepEqual(toolOutputHits({ ok: true, group_id: UNLUCKY, groups: [{ group_id: UNLUCKY, name: '⟦טלפון 1⟧' }], rule_ids: ['L-01'] }), []);
  });
  it('an address, a phone or a card in ANY string, a UUID under a non-id key, and a contact-shaped key are hits', () => {
    for (const v of [{ note: CANARY.email }, { a: { b: [CANARY.phone] } }, { ok: true, label: UNLUCKY }, { [CANARY.email]: 1 }, { n: CANARY.card }]) {
      assert.ok(toolOutputHits(v).length > 0, JSON.stringify(v));
    }
  });
  it('itemHits flags a context row that carries a digit run and not a clean one', () => {
    const row = (t: string) => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: t }] });
    assert.ok(itemHits(row('owner_display_name_data: "x 123456789"')).length > 0);
    assert.deepEqual(itemHits(row('owner_display_name_data: "חנות שלום"')), []);
  });
});

describe('review 85 M2 / 83 N-2 (orchestrator decision P4R4-1): what a failed call is charged', () => {
  type Row = { outcome: string; inputTokens: number; outputTokens: number; costMicros: number; usage: Parameters<typeof costMicros>[1] };
  const run = async (step: FakeStep, preAborted = false): Promise<{ rows: Row[]; code: string | null }> => {
    const gw = createGateway(createFakeLlm([step]), cfg); const rows: Row[] = [];
    const ctl = new AbortController(); if (preAborted) ctl.abort();
    const h: CallHooks = { ...hooks(), record: async (r) => { rows.push({ outcome: r.outcome, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, costMicros: r.costMicros, usage: r.usage }); } };
    try { await gw.call(params(gw, 'שלום'), ctl.signal, h); return { rows, code: null }; } catch (e) { return { rows, code: e instanceof AssistantError ? e.code : 'other' }; }
  };
  it('a timeout is charged the input estimate AND the full output cap', async () => {
    const r = await run({ kind: 'fail', code: 'timeout' });
    assert.deepEqual([r.code, r.rows.length, r.rows[0]!.outcome, r.rows[0]!.outputTokens], ['timeout', 1, 'timeout', 25000]);
    assert.ok(r.rows[0]!.inputTokens > 1000 && r.rows[0]!.costMicros > 0);
  });
  it('a cancel or deadline AFTER the request was sent is charged the full output cap', async () => {
    const r = await run({ kind: 'fail', code: 'cancelled' });
    assert.deepEqual([r.code, r.rows.length, r.rows[0]!.outcome, r.rows[0]!.outputTokens], ['cancelled', 1, 'cancelled', 25000]);
  });
  it('a connection error or a 5xx is charged the input estimate only: one row, zero output tokens (was: the full cap)', async () => {
    const r = await run({ kind: 'fail', code: 'provider_unavailable', retryable: true });
    assert.deepEqual([r.code, r.rows.length, r.rows[0]!.outcome, r.rows[0]!.outputTokens], ['provider_unavailable', 1, 'provider_unavailable', 0]);
    assert.ok(r.rows[0]!.inputTokens > 1000 && r.rows[0]!.costMicros > 0, 'still a row with a cost: the caps see it');
    const full = await run({ kind: 'fail', code: 'timeout' });
    // Prompt-length independent (a ratio drifted past its bound each time the prompt grew): the same
    // request is charged the same input, and the 5xx row differs from the timeout row by exactly the
    // 25,000-token output cap, which it is not charged.
    assert.equal(r.rows[0]!.inputTokens, full.rows[0]!.inputTokens, 'same request, same input estimate');
    assert.equal(full.rows[0]!.outputTokens - r.rows[0]!.outputTokens, 25000, 'the timeout alone pays the output cap');
    // The ledger amount is the pure cost function of the recorded usage, not merely "some positive, smaller number".
    const price = DEFAULT_PRICE_TABLE[cfg.model]!;
    assert.equal(r.rows[0]!.costMicros, costMicros(price, r.rows[0]!.usage), 'the 5xx row is costMicros(price, its usage)');
    assert.equal(full.rows[0]!.costMicros, costMicros(price, full.rows[0]!.usage), 'the timeout row is costMicros(price, its usage)');
    assert.ok(r.rows[0]!.costMicros < full.rows[0]!.costMicros, 'cheaper than a timeout');
  });
  it('a 429, an auth failure, a 4xx, and a cancel BEFORE the request is sent write no row', async () => {
    for (const code of ['rate_limited', 'auth', 'bad_request'] as const) assert.deepEqual((await run({ kind: 'fail', code })).rows, [], code);
    const pre = await run({ kind: 'text', text: 'x' }, true);
    assert.deepEqual([pre.code, pre.rows.length], ['cancelled', 0]);
  });
  it('a successful call with no usage block is still charged pessimistically (input estimate and the output cap)', async () => {
    const r = await run({ kind: 'text', text: 'x', usage: { inputTokens: 0, outputTokens: 0 } });
    assert.deepEqual([r.rows.length, r.rows[0]!.outcome, r.rows[0]!.outputTokens], [1, 'ok', 25000]);
  });
});

describe('review 83 N-1: the adapter built WITHOUT maxRetries makes exactly one attempt', () => {
  it('a 500 is one fetch, one failure, and (through the gateway) one ledger row', async () => {
    const rf = createRecordingFetch([{ status: 500, body: { error: { message: 'boom' } } }, { status: 200, body: okBody('should never be reached') }]);
    const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'proj_1', orgId: null, timeoutMs: 5000, fetch: rf });   // production passes no maxRetries
    const gw = createGateway(llm, cfg); const log: string[] = [];
    await assert.rejects(gw.call(params(gw, 'שלום'), new AbortController().signal, hooks(log)), (e: unknown) => e instanceof AssistantError && e.code === 'provider_unavailable');
    assert.equal(rf.requests.length, 1, 'the SDK default of 2 retries would send the same body again');
    assert.equal(log.filter((l) => l.startsWith('record:')).length, 1);
    assert.equal(rf.replies.length, 1, 'the second reply was never consumed');
  });
});
