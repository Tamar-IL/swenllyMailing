/**
 * apps/api/src/domain/assistant/gateway.ts — the one place a model request is built, checked and sent (doc 20 section 6.6).
 *
 * Order, each step failing closed: controls -> cost cap -> egress tripwire -> params interlock -> send -> ledger -> error
 * mapping. It owns no transaction: the caller passes `controls`, `costCheck` and `record` as short, separate DB steps, so
 * no transaction is ever open across the model call. Raw provider text never leaves here; only closed codes do.
 */
import { createHmac } from 'node:crypto';
import { checkResponsesParams, LlmError } from '../../ports/llm.ts';
import type { LlmPort, LlmResult, LlmUsage, ResponsesItem, ResponsesParams } from '../../ports/llm.ts';
import { costMicros } from '../../lib/assistantConfig.ts';
import type { PriceTable } from '../../lib/assistantConfig.ts';
import { AssistantError } from './errors.ts';
import type { AssistantErrorCode } from './errors.ts';
import { egressHits } from './egressGuard.ts';

export type GatewayConfig = {
  model: string; effort: string; maxOutputTokens: number; priceTable: PriceTable;
  providerIdKeys: Readonly<Record<string, string>>; providerIdCurrentKeyId: string | null;
};

export type BuildInput = {
  tenantId: string; userId: string; keyId?: string | null;
  input: readonly ResponsesItem[]; tools: readonly Readonly<Record<string, unknown>>[];
};

export type CallHooks = {
  /** Throws `AssistantError` when the assistant is off (env, platform flag, operator flag, owner switch). */
  controls: () => Promise<void>;
  /** Throws `AssistantError('cost_cap_*')` when the ledger is at its cap. */
  costCheck: () => Promise<void>;
  /** Writes the ledger row (and anything else the caller keeps per call). `outcome` is a closed code or 'ok'. */
  record: (r: { usage: LlmUsage; costMicros: number; outcome: AssistantErrorCode | 'ok'; model: string }) => Promise<void>;
  /** Called when a request is refused before sending (egress hit, interlock): audit and alert, no content. */
  onBlocked?: (why: 'egress' | 'interlock', detail: string) => Promise<void> | void;
};

const mapFailure = (e: LlmError): AssistantErrorCode => {
  switch (e.code) {
    case 'rate_limited': return 'rate_limited';
    case 'timeout': return 'timeout';
    case 'cancelled': return 'cancelled';
    case 'provider_unavailable': return 'provider_unavailable';
    case 'blocked_by_interlock': return 'internal';
    case 'auth': return 'internal';
    default: return 'refused';
  }
};

const hex = (key: string, msg: string): string => createHmac('sha256', Buffer.from(key, 'base64')).update(msg).digest('hex');

export function createGateway(llm: LlmPort, cfg: GatewayConfig) {
  const found = cfg.priceTable[cfg.model];
  if (!found) throw new Error(`no price row for model ${cfg.model}`);
  const price = found;

  /** The ids sent to the provider are HMACs under a dedicated key, never raw ids or an email hash (doc 20 section 6.6). */
  function providerIds(tenantId: string, userId: string, keyId?: string | null): { prompt_cache_key: string; safety_identifier: string } {
    const id = keyId ?? cfg.providerIdCurrentKeyId;
    const key = id ? cfg.providerIdKeys[id] : undefined;
    // A conversation's recorded key id that the configured (non-empty) set lacks must never quietly fall back to another key: its ids would change.
    if (key === undefined && keyId && Object.keys(cfg.providerIdKeys).length > 0 && keyId !== 'fake') throw new AssistantError('internal');
    // Without a configured key (the fake provider) the ids are still opaque and per-tenant, from a fixed non-secret key.
    const k = key ?? Buffer.from('fake-provider-id-key-not-a-secret-0000').toString('base64');
    return { safety_identifier: hex(k, `safety:${tenantId}:${userId}`), prompt_cache_key: hex(k, `cache:${tenantId}`) };
  }

  function build(b: BuildInput): ResponsesParams {
    return {
      model: cfg.model, input: b.input, tools: b.tools, tool_choice: 'auto', parallel_tool_calls: false,
      reasoning: { effort: cfg.effort }, max_output_tokens: cfg.maxOutputTokens, store: false,
      include: ['reasoning.encrypted_content'], prompt_cache_options: { mode: 'explicit' },
      ...providerIds(b.tenantId, b.userId, b.keyId),
    };
  }

  async function call(params: ResponsesParams, signal: AbortSignal, hooks: CallHooks): Promise<LlmResult> {
    await hooks.controls();
    await hooks.costCheck();
    const hits = egressHits(params);
    if (hits.length > 0) {
      await hooks.onBlocked?.('egress', hits.map((h) => `${h.kind}@${h.path}`).join(','));
      throw new AssistantError('egress_blocked');          // this request only: no state is kept
    }
    const bad = checkResponsesParams(params);
    if (bad) { await hooks.onBlocked?.('interlock', bad); throw new AssistantError('internal'); }
    let res: LlmResult;
    try { res = await llm.respond(params, { signal }); }
    catch (err) {
      const code = err instanceof LlmError ? mapFailure(err) : 'internal';
      throw new AssistantError(code);
    }
    // A missing usage block is costed pessimistically: all input uncached, output at the cap (doc 20 section 6.6 step 6).
    const missing = res.usage.inputTokens === 0 && res.usage.outputTokens === 0;
    const usage: LlmUsage = missing
      ? { inputTokens: Math.ceil(JSON.stringify(params).length / 2), cachedTokens: 0, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0, outputTokens: cfg.maxOutputTokens, reasoningTokens: 0 }
      : res.usage;
    const cost = costMicros(price, usage);
    await hooks.record({ usage, costMicros: cost, outcome: 'ok', model: cfg.model });
    return res;
  }

  return { build, call, providerIds };
}
export type Gateway = ReturnType<typeof createGateway>;
