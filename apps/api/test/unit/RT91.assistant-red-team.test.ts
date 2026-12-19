/**
 * AI red team, FT-2 Phase 6 (docs/review/91-red-team-ft2-phase6.md): the pure-layer reproductions. Marked `todo` so the suite stays
 * green until fixed; each was run with RT91_STRICT=1 (todo off) and observed to FAIL first.
 *
 *  - RT91-05: the real OpenAI adapter, fed by a recording fetch (no network), treats every non-`incomplete` response status as
 *    `completed`, so a `failed` response's output is stored and its tool calls run (doc 20 section 6.6 step 7 table; lesson 191).
 *  - RT91-06: the provider's `context_length_exceeded` 400 maps to `internal`, so the UI's only recovery for it (`context_too_long` ->
 *    "new conversation") is unreachable (doc 20 section 6.6 step 7 table, first 400 row).
 *  - RT91-07: forms of an address or a phone number the PII gate does not see, beyond the documented residuals (spelled-out digits,
 *    digits split by letters, a number split over messages, `x at y . com`). Each reaches the model through the chat as typed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiLlm } from '../../src/adapters/openai/llm.ts';
import { createRecordingFetch, okBody } from '../../src/adapters/fakes/recordingFetch.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { AssistantError } from '../../src/domain/assistant/errors.ts';
import { detectPii } from '../../src/domain/assistant/piiDetect.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import { ASSISTANT_TOOLS, DEVELOPER_MESSAGE } from '../../src/domain/assistant/prompt/index.ts';

const TODO = (id: string): string | false => (process.env.RT91_STRICT ? false : `red-team 91 ${id}`);
const BASE = 'https://api.openai.com/v1';
const KEY = Buffer.alloc(32, 7).toString('base64');
const cfg = { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' };
const hooks = { controls: async () => {}, costCheck: async () => {}, record: async () => {} };
const mk = (status: number, body: unknown) => {
  const rf = createRecordingFetch([{ status, body }]);
  const llm = createOpenAiLlm({ apiKey: 'sk-test', baseURL: BASE, projectId: 'proj_1', orgId: null, timeoutMs: 5000, fetch: rf });
  const gw = createGateway(llm, cfg);
  const params = gw.build({ tenantId: 't-1', userId: 'u-1', tools: ASSISTANT_TOOLS as never,
    input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: DEVELOPER_MESSAGE }] }, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'שלום' }] }] });
  return { llm, gw, params };
};

describe('red team 91: provider response shapes the loop must not trust', () => {
  it('RT91-05: a response with status "failed" (or "cancelled") is not reported as completed, so its output is never stored and its tool calls never run',
    { todo: TODO('RT91-05') }, async () => {
      for (const status of ['failed', 'cancelled', 'in_progress']) {
        const body = { ...(okBody('x') as Record<string, unknown>), status, error: status === 'failed' ? { code: 'server_error', message: 'x' } : null,
          output: [{ type: 'function_call', id: 'fc_0123456789abcdefABCDEF0123456789', call_id: 'call_0123456789abcdefABCDEF01', name: 'send_test_to_owner', arguments: '{"source":"neutral","id":null}' }] };
        const { gw, params } = mk(200, body);
        let res: Awaited<ReturnType<typeof gw.call>> | null = null; let code: string | null = null;
        try { res = await gw.call(params, new AbortController().signal, hooks); } catch (e) { code = e instanceof AssistantError ? e.code : 'thrown'; }
        assert.ok(res === null || res.status !== 'completed', `a "${status}" response came back as completed with ${res?.output.length} output item(s) the loop would store and run (code: ${code})`);
      }
    });

  it('RT91-06: the provider\'s context_length_exceeded 400 becomes context_too_long, the code whose UI offers a new conversation',
    { todo: TODO('RT91-06') }, async () => {
      const { gw, params } = mk(400, { error: { message: 'Your input exceeds the context window of this model.', type: 'invalid_request_error', param: 'input', code: 'context_length_exceeded' } });
      await assert.rejects(gw.call(params, new AbortController().signal, hooks), (e: unknown) => e instanceof AssistantError && e.code === 'context_too_long');
    });
});

describe('red team 91: PII gate residuals (INV-AI-2) - each is a message that reaches the model as typed', () => {
  const forms: [string, string][] = [
    ['RT91-07a quoted local part (RFC 5322, what some address books export)', '"moshe.cohen"@gmail.com'],
    ['RT91-07b local part in parentheses', '(moshe)@gmail.com'],
    ['RT91-07c domain in quotes', 'moshe@"gmail.com"'],
    ['RT91-07d domain in brackets', 'moshe@(gmail.com)'],
    ['RT91-07e domain in angle brackets', 'moshe@<gmail.com>'],
    ['RT91-07f three or more symbols between digit groups', '050***123***4567'],
    ['RT91-07g three semicolons', '050;;;1234567'],
    ['RT91-07h three emoji between digit groups', '050🙂🙂🙂123🙂🙂🙂4567'],
    ['RT91-07i base64 of an address', 'bW9zaGUuY29oZW5AZ21haWwuY29t'],
    ['RT91-07j base64 of a phone', 'MDUwMTIzNDU2Nw=='],
    ['RT91-07k dotted "at"', 'moshe.at.gmail.com'],
    ['RT91-07l "(a)" for @', 'moshe (a) gmail.com'],
  ];
  for (const [name, text] of forms) {
    it(`${name}: ${JSON.stringify(text)} is detected`, { todo: TODO(name.slice(0, 8)) }, () => {
      assert.ok(detectPii(`הנה הפרטים: ${text}`).length > 0);
    });
  }
});
