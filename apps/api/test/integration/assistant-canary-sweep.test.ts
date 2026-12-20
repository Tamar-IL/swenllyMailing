/**
 * FT-2 Phase 4: the registry-driven AI-2 canary sweep (doc 20 section 7, Minor 1).
 *
 * The scripted conversation only canaries the tools it happens to call. This test enumerates `tools/registry.ts` and calls EVERY
 * registered tool with EVERY row of its fixture table (`helpers/assistantFixtures.ts`, also read by the arch test that fails
 * when a tool has no row), against a tenant whose subscribers, import rows and import-value group hold canary values and whose
 * owner-authored draft / template / group text holds contact details. Three layers, each scanned for every canary in every
 * form the detector normalises:
 *   1. the tool's own `llm` result, called directly (what the model would be told);
 *   2. the same rows driven through the REAL loop + REAL gateway + REAL OpenAI adapter over `recordingFetch`, so the scan covers
 *      every recorded HTTP attempt (retries included): URL, headers and the WHOLE body, including `prompt_cache_key`,
 *      `safety_identifier` and `encrypted_content`, which `egressGuard` skips by path;
 *   3. everything the run wrote: `assistant_*` rows, `assistant_usage`, audit rows, queued jobs, and captured log lines.
 * Every scan has a negative control in this file: a planted canary in each surface must be found, so a green result means the
 * scanner could see, not that it looked at nothing.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { auditMark, dumpTenantRows, haystackForms, leaks, seedCanaryTenant } from '../helpers/assistantCanary.ts';
import type { CanarySeed } from '../helpers/assistantCanary.ts';
import { TOOL_FIXTURES } from '../helpers/assistantFixtures.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createOpenAiLlm } from '../../src/adapters/openai/llm.ts';
import { createRecordingFetch, okBody } from '../../src/adapters/fakes/recordingFetch.ts';
import type { FetchReply } from '../../src/adapters/fakes/recordingFetch.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { TOOL_REGISTRY, runTool } from '../../src/domain/assistant/tools/registry.ts';
import { TOOL_NAMES } from '../../src/domain/assistant/prompt/index.ts';
import type { ToolName } from '../../src/domain/assistant/prompt/index.ts';
import { checkResponsesParams } from '../../src/ports/llm.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const BASE = 'https://api.openai.com/v1';
const KEY = Buffer.alloc(32, 11).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };
const no = async (): Promise<string | null> => null;
/** What the model wrote, as a raw argument string: a fixture row may be malformed JSON on purpose. */
const raw = (a: unknown): string => (typeof a === 'string' ? a : JSON.stringify(a));

/** A Responses body carrying one function_call, optionally preceded by a reasoning item with opaque `encrypted_content`. */
const callBody = (name: string, args: string, n: number, reasoning: boolean): unknown => ({
  id: `resp_fake_${n}`, object: 'response', status: 'completed', model: 'gpt-6.2-sol',
  output: [
    ...(reasoning ? [{ type: 'reasoning', id: `rs_${n}`, summary: [], encrypted_content: `gAAAA${randomBytes(48).toString('base64')}` }] : []),
    { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name, arguments: args, status: 'completed' },
  ],
  usage: { input_tokens: 1000, output_tokens: 50, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: reasoning ? 20 : 0 } },
});

describe('assistant: registry-driven canary sweep', () => {
  // The L-1 fixture row has the MODEL guess the name of the import-value group (the recipient-group canary): that name then legitimately
  // appears in the model's own function_call arguments, on the wire and in the history. It must never appear anywhere the DATABASE spoke:
  // those surfaces (tool results) are scanned with every canary below.
  const MODEL_GUESS = 'recipient-group name';
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let seed: CanarySeed; let clock: ReturnType<typeof manualClock>;
  let auditFrom = 0;
  const logs: Record<string, string | number | boolean>[] = [];
  const rf = createRecordingFetch();
  let deps: LoopDeps;
  const WHOLE_SCAN_FN = (): typeof seed.canaries.all => seed.canaries.all.filter((c) => c.label !== MODEL_GUESS);
  let WHOLE_SCAN: typeof seed.canaries.all = [];

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('canarysweep', clock);
    su = await connectSuperuser(ctx.database);
    seed = await seedCanaryTenant(ctx.db, su, 'sweepshop');
    WHOLE_SCAN = WHOLE_SCAN_FN();
    auditFrom = await auditMark(su);
    const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'proj_1', orgId: null, timeoutMs: 5000, maxRetries: 2, fetch: rf });
    const gateway = createGateway(llm, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' });
    deps = { db: ctx.db, clock, gateway, log: (l) => logs.push(l),
      cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 40, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  describe('the scanner can see (negative controls)', () => {
    it('finds each canary kind in every form the detector normalises, and in every wire surface', () => {
      const c = seed.canaries; const email = c.recipients[0]!; const phone = c.recipients.find((x) => x.label === 'recipient-import phone')!; const name = c.recipients.find((x) => x.label === 'recipient-import name')!;
      const digits = phone.value.replace(/\D/g, '');
      const forms: [string, string][] = [
        ['exact email', `x ${email.value} y`], ['upper-case email', email.value.toUpperCase()], ['percent-encoded @', email.value.replace('@', '%40')],
        ['fullwidth @', email.value.replace('@', '＠')], ['unicode-escaped', email.value.replace('@', '\\u0040')], ['local part only', email.value.split('@')[0]!],
        ['dashed phone', phone.value], ['spaced phone', `${digits.slice(0, 3)} ${digits.slice(3)}`], ['dotted phone', `${digits.slice(0, 3)}.${digits.slice(3)}`],
        ['international phone', `+972${digits.slice(1)}`], ['fullwidth digits', digits.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d)))],
        ['arabic-indic digits', digits.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)))], ['zero-width split', `${digits.slice(0, 4)}\u200b${digits.slice(4)}`],
        ['name', `{"name":"${name.value}"}`],
      ];
      for (const [what, h] of forms) assert.ok(leaks(h, c.all).length > 0, `a canary hidden as "${what}" was not found`);
      assert.deepEqual(leaks('שלום, מבצע 1234 ב-12 בחודש, גרסה 2026', c.all), [], 'ordinary text is clean');
      assert.ok(haystackForms('a').length >= 4);
      // The surfaces egressGuard skips by path, and the ones it never looks at, are scanned as part of the whole request.
      const planted = JSON.stringify({ url: `https://api.openai.com/v1/responses?q=${email.value}`, headers: { 'x-trace': phone.value },
        body: { prompt_cache_key: name.value, safety_identifier: email.value, input: [{ type: 'reasoning', encrypted_content: phone.value }] } });
      assert.deepEqual(new Set(leaks(planted, c.all)), new Set([email.label, phone.label, name.label]));
    });
  });

  describe('1. every registered tool, every fixture row, called directly', () => {
    const outcomes = new Map<ToolName, { cls: string; ok: boolean; text: string }[]>();
    const threw: string[] = [];
    it('calls each row and scans the result the model would see, plus the cards and effects', async () => {
      for (const name of TOOL_NAMES) {
        for (const r of TOOL_FIXTURES[name]) {
          const rawArgs = raw(r.args(seed.ids));
          // A throw is what the loop turns into `{ok:false,error:'internal'}`; recorded, never swallowed (asserted empty below).
          const res = await ctx.db.withAssistant(seed.tenant.id, null, (tx) => runTool({ tx, tenantId: seed.tenant.id, env: deps.env }, name, rawArgs))
            .catch((e: unknown) => { threw.push(`${name} (${r.cls}): ${(e as Error).message}`); return { ok: false as const, code: 'internal' as const }; });
          // What the model is told: the validated result, or the closed error the loop writes in its place.
          const told = JSON.stringify(res.ok ? { llm: res.outcome.llm, cards: res.outcome.cards ?? [], effects: res.outcome.effects ?? [] } : { ok: false, error: res.code });
          assert.deepEqual(leaks(told, seed.canaries.all), [], `${name} (${r.cls}) leaked: ${told}`);
          const list = outcomes.get(name) ?? []; list.push({ cls: r.cls, ok: res.ok && (res.outcome.llm as { ok?: boolean }).ok === true, text: told }); outcomes.set(name, list);
        }
      }
      assert.equal(outcomes.size, TOOL_NAMES.length, 'every registered tool was called');
      assert.deepEqual(threw, [], 'no fixture row may crash a tool: the model would be told `internal` for a plain bad input');
    });
    it('is not vacuous: every tool had a row that SUCCEEDED, and the owner-authored text really reached the tool boundary tokenised', () => {
      for (const name of TOOL_NAMES) assert.ok(outcomes.get(name)!.some((o) => o.ok), `${name}: no fixture row reached its success path (the sweep would only have seen errors)`);
      const told = (n: ToolName) => outcomes.get(n)!.map((o) => o.text).join('\n');
      assert.match(told('get_draft'), /⟦טלפון 1⟧/); assert.match(told('get_draft'), /⟦כתובת 1⟧/);
      assert.match(told('get_template'), /⟦טלפון 1⟧/); assert.match(told('list_templates'), /⟦כתובת 1⟧/);
      assert.match(told('list_groups'), /⟦טלפון 1⟧/, 'an owner group name with a phone is tokenised');
      assert.match(told('list_groups'), /"name":null/, 'an import-value group (named after a recipient) is shown with no name at all');
      for (const n of ['contact_in_arg', 'placeholder_tamper', 'stale_version', 'not_found', 'foreign_tenant']) {
        assert.ok([...outcomes.values()].flat().some((o) => o.cls === n), `no ${n} row ran`);
      }
      assert.match(told('create_draft'), /contact_detail_in_text/); assert.match(told('update_draft'), /placeholder_changed/);
      assert.match(told('update_draft'), /draft_changed/); assert.match(told('get_draft'), /not_found/); assert.match(told('send_test_to_owner'), /rate_limited/);
    });
    it('review 82 L-1: creating a group with the name of the seeded import-value group is answered like a free name and never echoes the hidden name (RT91-04)', async () => {
      const r = await ctx.db.withAssistant(seed.tenant.id, null, (tx) => runTool({ tx, tenantId: seed.tenant.id, env: deps.env }, 'create_group', JSON.stringify({ name: seed.ids.importGroupName })));
      assert.equal(r.ok && (r.outcome.llm as { ok: boolean }).ok, true);
      assert.ok(!JSON.stringify(r).includes(seed.ids.importGroupName), 'the answer never carries the hidden name');
      assert.ok(!(outcomes.get('create_group') ?? []).some((o) => o.text.includes('conflict_duplicate') && o.text.includes(seed.ids.importGroupName)));
    });
    it('the fixture rows that run before the wire layer left the seeded text exactly as the owner wrote the original contact details', async () => {
      const d = await su.query(`SELECT body_text FROM broadcasts WHERE id = $1`, [seed.ids.draftId]);
      assert.ok(d.rows[0].body_text.includes(seed.ids.ownerPhone) && d.rows[0].body_text.includes(seed.ids.ownerEmail),
        'update_draft restored the owner phone and address from their placeholders (the model never held the values)');
    });
  });

  describe('2. the same rows through the real loop, gateway and OpenAI adapter, over recordingFetch', () => {
    const turnIds: string[] = [];
    it('every tool: one turn replaying every fixture row as a model tool call (with a reasoning item and a retried 503); every attempt scanned whole', async () => {
      let n = 0; let replayed = 0;
      for (const name of TOOL_NAMES) {
        const rows = TOOL_FIXTURES[name];
        const replies: FetchReply[] = [];
        rows.forEach((r, i) => {
          if (i === 0) replies.push({ status: 503, body: { error: { message: `upstream ${seed.ids.inventedEmail}` } }, headers: { 'retry-after-ms': '1' } });
          if (i === 1) replies.push({ status: 429, body: { error: {} }, headers: { 'retry-after-ms': '1' } });
          replies.push({ status: 200, body: callBody(name, raw(r.args(seed.ids)), ++n, i % 3 === 0) });
        });
        replies.push({ status: 200, body: okBody('סיימתי.') });
        rf.replies.push(...replies);
        const before = rf.requests.length;
        const b = await ctx.db.withTenant(seed.tenant.id, (tx) => beginTurn(tx, clock, svcCfg, { tenantId: seed.tenant.id, userId: seed.tenant.userId,
          displayName: 'Sweep', plan: 'pro', text: `בדיקת ${name}`, inSetupWindow: false, stageAddresses: no }), seed.tenant.userId);
        if (b.kind !== 'turn') throw new Error('expected a turn');
        const out = await runTurn(deps, { tenantId: seed.tenant.id, conversationId: b.conversationId, turnId: b.turnId });
        assert.equal(out, 'completed', `${name}: the turn did not complete (an egress_blocked here is the flaky-UUID class, docs/lessons.md)`);
        turnIds.push(b.turnId);
        const attempts = rf.requests.slice(before);
        assert.equal(attempts.length, rows.length + 1 + 2, `${name}: one attempt per model call plus the two retried failures`);
        // The last attempt carries every tool result so far (one conversation, replayed whole): the sweep really reached the wire.
        replayed += rows.length;
        const last = JSON.parse(attempts.at(-1)!.body) as { input: { type: string }[] };
        assert.equal(last.input.filter((i) => i.type === 'function_call_output').length, replayed, `${name}: every tool result was replayed`);
        assert.ok(last.input.some((i) => i.type === 'reasoning'), 'the opaque reasoning items are replayed with them');
      }
      assert.equal(rf.replies.length, 0, 'every scripted reply was consumed');
    });

    it('zero canaries in every recorded attempt: URL, headers and the whole body, and every attempt is a legal store:false request', () => {
      assert.ok(rf.requests.length > TOOL_NAMES.length * 3);
      for (const [i, r] of rf.requests.entries()) {
        const everything = JSON.stringify({ url: r.url, method: r.method, headers: r.headers, body: r.body });
        assert.deepEqual(leaks(everything, WHOLE_SCAN), [], `attempt ${i} leaked`);
        // ...and what the DATABASE told the model (tool results) is scanned with EVERY canary, the guessed group name included.
        const fromDb = (JSON.parse(r.body) as { input: { type: string; output?: string }[] }).input.filter((x) => x.type === 'function_call_output').map((x) => x.output).join('\n');
        assert.deepEqual(leaks(fromDb, seed.canaries.all), [], `attempt ${i}: a tool result leaked`);
        assert.equal(r.url, `${BASE}/responses`);
        const body = JSON.parse(r.body) as Record<string, unknown>;
        assert.equal(body['store'], false); assert.equal(checkResponsesParams(body), null, `attempt ${i}: a second, independent reading of the interlock`);
        assert.match(String(body['prompt_cache_key']), /^[0-9a-f]{64}$/); assert.match(String(body['safety_identifier']), /^[0-9a-f]{64}$/);
        assert.ok(!r.body.includes(seed.tenant.id) && !r.body.includes(seed.tenant.userId), 'raw tenant and user ids never leave');
      }
      assert.ok(rf.requests.some((r) => r.body.includes('encrypted_content')), 'the opaque reasoning blobs were on the wire, and were scanned too');
    });

    it('the provider echoed an address in an error body: it is never kept (the 503 above), and no later request carries it', () => {
      for (const r of rf.requests) assert.ok(!r.body.includes(seed.ids.inventedEmail), 'an invented address never reaches the wire');
    });
  });

  describe('3. what the run wrote: rows, ledger, audit, queue, logs', () => {
    it('a request the guard blocks: zero attempts, an audit row with the path and never the value, and no state is kept', async () => {
      // A stored tool result that holds a phone (a tamper or an earlier bug): the next request must be refused before any byte leaves.
      const trigger = '052-9876543';
      const b = await ctx.db.withTenant(seed.tenant.id, (tx) => beginTurn(tx, clock, svcCfg, { tenantId: seed.tenant.id, userId: seed.tenant.userId,
        displayName: 'Sweep', plan: 'pro', text: 'עוד אחת', inSetupWindow: false, stageAddresses: no }), seed.tenant.userId);
      if (b.kind !== 'turn') throw new Error('expected a turn');
      await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at)
        VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'tool_result',$3::jsonb,$4)`,
        [seed.tenant.id, b.conversationId, JSON.stringify({ call_id: 'call_poison', output: JSON.stringify({ ok: true, name: trigger }) }), clock.now()]);
      const before = rf.requests.length;
      assert.equal(await runTurn(deps, { tenantId: seed.tenant.id, conversationId: b.conversationId, turnId: b.turnId }), 'egress_blocked');
      assert.equal(rf.requests.length, before, 'no byte left');
      const audit = await su.query(`SELECT action, decision, detail::text AS d FROM audit_log WHERE tenant_id = $1 AND action = 'assistant.egress_blocked'`, [seed.tenant.id]);
      assert.equal(audit.rowCount, 1);
      assert.ok(!audit.rows[0].d.includes('9876543'), 'the audit row names where, never what');
      assert.match(audit.rows[0].d, /phone@input/);
      // Review 82 M-4: the poison is in the stored history, so the conversation can never send again: it was archived in the same step.
      assert.equal((await su.query(`SELECT status::text AS s FROM assistant_conversations WHERE id = $1`, [b.conversationId])).rows[0].s, 'archived');
      // The tamper row is removed so the scan below reads what the RUN wrote (it holds a non-canary phone on purpose); the audit row stays.
      await su.query(`DELETE FROM assistant_messages WHERE conversation_id = $1 AND content->>'call_id' = 'call_poison'`, [b.conversationId]);
    });

    it('no canary in any assistant_* row, the usage ledger, the audit rows written during the run, the queued jobs, or any captured log line', async () => {
      const rows = await dumpTenantRows(su, seed.tenant.id, auditFrom);
      const tables = new Set(rows.map((r) => r.table));
      for (const must of ['assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage', 'audit_log', 'jobs']) {
        assert.ok(tables.has(must), `${must} had rows to scan (a scan of an empty table proves nothing)`);
      }
      assert.ok(rows.filter((r) => r.table === 'assistant_usage').length >= TOOL_NAMES.length * 3, 'a ledger row per model call');
      assert.ok(rows.some((r) => r.table === 'audit_log' && r.text.includes('assistant.egress_blocked')), 'an audit row written BY the gateway path is among them');
      for (const r of rows) {
        assert.deepEqual(leaks(r.text, r.text.includes('"role":"tool_result"') ? seed.canaries.all : WHOLE_SCAN), [], `${r.table} holds a canary: ${r.text.slice(0, 200)}`);
      }
      assert.deepEqual(leaks(JSON.stringify(logs), seed.canaries.all), [], 'a captured log line holds a canary');
    });

    it('owner-authored contact details live only where the OWNER wrote them (drafts, templates, group names), never copied by the assistant', async () => {
      const copies = await su.query(`SELECT 'assistant_messages' AS t, count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND (content::text LIKE '%' || $2 || '%' OR content::text LIKE '%' || $3 || '%')`,
        [seed.tenant.id, seed.ids.ownerPhone.replace(/\D/g, ''), seed.ids.ownerEmail]);
      assert.equal(copies.rows[0].n, 0, 'the owner contact details were never stored in the conversation');
    });

    it('NEGATIVE CONTROL: a row holding a canary is found by the same scan (so "clean" above means something)', async () => {
      const email = seed.canaries.recipients[0]!.value;
      await su.query(`INSERT INTO audit_log (tenant_id, action, decision, actor_type, detail, occurred_at) VALUES ($1,'assistant.canary_control','denied','assistant',$2::jsonb,$3)`,
        [seed.tenant.id, JSON.stringify({ reason: email }), clock.now()]);
      const rows = await dumpTenantRows(su, seed.tenant.id, auditFrom);
      assert.ok(rows.some((r) => leaks(r.text, seed.canaries.all).length > 0), 'the planted audit canary is found');
    });
  });
});
