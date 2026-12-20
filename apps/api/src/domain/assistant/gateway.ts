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
import { costMicros, sameRoute } from '../../lib/assistantConfig.ts';
import type { ModelChoice, ModelClass, ModelRoutes, PriceTable } from '../../lib/assistantConfig.ts';
import { AssistantError } from './errors.ts';
import type { AssistantErrorCode } from './errors.ts';
import { egressHits } from './egressGuard.ts';
import { TOOL_NAMES } from './prompt/index.ts';

const TOOL_NAME_SET: ReadonlySet<string> = new Set(TOOL_NAMES);

/**
 * The estimate of a request's input tokens: the UTF-8 byte length of the serialised request (tools included) plus a flat allowance
 * for the provider's own framing. It is a PROVEN upper bound, not a typical value: a byte-level BPE tokenizer (the OpenAI `o200k`
 * family) never emits a token shorter than one byte, so tokens <= bytes for any text, and JSON.stringify keeps non-ASCII as is, so
 * its length in bytes is at least the length of the text the model reads. The earlier rule (characters / 2, critic 93 m-1) was
 * FALSE: measured offline with `o200k_base` (doc 20 section 14.4), Hebrew with niqqud runs at 1.06 characters per token, emoji at
 * 1.04, rare symbols at 0.44, so characters / 2 under-estimated them by up to 4.5x. For ordinary Hebrew the bound is loose (4.0 bytes
 * per token against 2.25 characters), which only makes the budget conservative. UNVERIFIED: the 6.x models' tokenizer (`o200k_base`
 * is the closest known encoding, used for the measurement) and the exact size of the provider's tool framing (hence the allowance).
 */
export const FRAMING_ALLOWANCE_TOKENS = 2_000;
export const estimateInputTokens = (params: unknown): number => Buffer.byteLength(JSON.stringify(params), 'utf8') + FRAMING_ALLOWANCE_TOKENS;

/**
 * The most estimated input tokens one request may carry (RT91-01), by `estimateInputTokens` (also the ledger's charge for a failed
 * call). Default 100,000: at the dearest configured model (gpt-6.3-astra, 8.00 in / 40.00 out per MTok) one call is then at most
 * 100k x 8 + 25k x 40 = $1.80, and the request leaves the output cap and reasoning room under any window of 128k tokens or more.
 * Because the estimate is a bound, REAL input is at most 100k tokens, and about 25k for ordinary Hebrew text (4 bytes per token).
 * The provider's window is UNVERIFIED for the 6.x models, so the real `context_length_exceeded` 400 is mapped to the same code as a
 * backstop (RT91-06).
 */
export const DEFAULT_MAX_INPUT_TOKENS = 100_000;

export type GatewayConfig = {
  /** The `setup` class: the model every conversation starts on. */
  model: string; effort: string;
  /** The `draft` class (doc 20 section 15). Absent = the same as `setup`, and the router is a no-op. */
  draft?: ModelChoice;
  maxOutputTokens: number; priceTable: PriceTable; maxInputTokens?: number;
  providerIdKeys: Readonly<Record<string, string>>; providerIdCurrentKeyId: string | null;
};

export type BuildInput = {
  tenantId: string; userId: string; keyId?: string | null;
  input: readonly ResponsesItem[]; tools: readonly Readonly<Record<string, unknown>>[];
  /** Which class of call this is; default `setup`. The model, the effort, the cache key and the price all follow it. */
  modelClass?: ModelClass;
};

/** The outcomes of a call that returned (a failed call is ledgered under its error code). Both are 'a real, billed call'. */
export type CallOutcome = 'ok' | 'discarded_route';

export type CallHooks = {
  /** Throws `AssistantError` when the assistant is off (env, platform flag, operator flag, owner switch). */
  controls: () => Promise<void>;
  /** Throws `AssistantError('cost_cap_*')` when the ledger is at its cap. */
  costCheck: () => Promise<void>;
  /** Writes the ledger row (and anything else the caller keeps per call). `outcome` is a closed code or 'ok'. */
  record: (r: { usage: LlmUsage; costMicros: number; outcome: AssistantErrorCode | CallOutcome; model: string }) => Promise<void>;
  /**
   * Decides the ledger outcome of a call that returned, BEFORE it is recorded: `discarded_route` for a setup response the router throws
   * away (its money was spent, no word of it is used; critic 98 m-3), otherwise `ok`. The loop passes the same predicate it then acts on,
   * so the ledger and the behaviour cannot disagree. Absent: `ok`.
   */
  classify?: (res: LlmResult) => CallOutcome;
  /** Called when a request is refused before sending (egress hit, interlock): audit and alert, no content. */
  onBlocked?: (why: 'egress' | 'interlock', detail: string) => Promise<void> | void;
};

const mapFailure = (e: LlmError): AssistantErrorCode => {
  switch (e.code) {
    case 'rate_limited': return 'rate_limited';
    case 'timeout': return 'timeout';
    case 'cancelled': return 'cancelled';
    case 'provider_unavailable': return 'provider_unavailable';
    case 'context_too_long': return 'context_too_long';
    case 'history_rejected': return 'history_rejected';    // the replayed history itself was refused: the loop archives the conversation (critic 98 S-4)
    case 'blocked_by_interlock': return 'internal';
    case 'auth': return 'internal';
    default: return 'internal';                    // bad_request: our own request was refused, not the model's refusal; "refused" would tell the owner otherwise
  }
};

/**
 * How a failed call is ledgered (orchestrator decision P4R4-1 in docs/design/24, review 85 M2). Only a failure after which the provider may have
 * generated (and billed) output is charged at all; of those, only `timeout` and a cancel or deadline AFTER the request was sent are
 * charged the full output cap. A connection error or a 5xx (`provider_unavailable`) is charged the input estimate with zero output:
 * the request was most likely refused before any generation, and charging the cap for it would let one outage fill every owner's
 * cap. A 429, 401/403, 4xx (a history the provider refused included) and the interlock never generate: no row. An error that is not an `LlmError` is unknown: charged in full.
 */
const failureCharge = (err: unknown): 'none' | 'input' | 'full' => {
  if (!(err instanceof LlmError)) return 'full';
  if (err.code === 'timeout' || err.code === 'cancelled') return 'full';
  if (err.code === 'provider_unavailable') return 'input';
  return 'none';
};

const hex = (key: string, msg: string): string => createHmac('sha256', Buffer.from(key, 'base64')).update(msg).digest('hex');

export function createGateway(llm: LlmPort, cfg: GatewayConfig) {
  const routes: ModelRoutes = { setup: { model: cfg.model, effort: cfg.effort }, draft: cfg.draft ?? { model: cfg.model, effort: cfg.effort } };
  for (const c of [routes.setup, routes.draft]) if (!cfg.priceTable[c.model]) throw new Error(`no price row for model ${c.model}`);
  /** The price of THIS call: the row of the model the request names, never the setup model's (a draft call on a cheaper or dearer model is costed as itself). */
  const priceOf = (model: string) => { const r = cfg.priceTable[model]; if (!r) throw new AssistantError('internal'); return r; };

  /** The ids sent to the provider are HMACs under a dedicated key, never raw ids or an email hash (doc 20 section 6.6). */
  function providerIds(tenantId: string, userId: string, keyId?: string | null, model: string = routes.setup.model): { prompt_cache_key: string; safety_identifier: string } {
    const id = keyId ?? cfg.providerIdCurrentKeyId;
    const key = id ? cfg.providerIdKeys[id] : undefined;
    // With real keys configured, an id that resolves to none (a recorded id the set lacks, or no current id) must never fall back to
    // another key or to the public fixed one: the ids would change, or be guessable (AppSec 81 L3).
    if (key === undefined && Object.keys(cfg.providerIdKeys).length > 0) throw new AssistantError('internal');
    // Without any configured key (the fake provider) the ids are still opaque and per-tenant, from a fixed non-secret key.
    const k = key ?? Buffer.from('fake-provider-id-key-not-a-secret-0000').toString('base64');
    return { safety_identifier: hex(k, `safety:${tenantId}:${userId}`), prompt_cache_key: hex(k, `cache:${tenantId}:${model}`) };   // the model is part of the key: one model's cached prefix is never offered to another
  }

  function build(b: BuildInput): ResponsesParams {
    const c = routes[b.modelClass ?? 'setup'];
    return {
      model: c.model, input: b.input, tools: b.tools, tool_choice: 'auto', parallel_tool_calls: false,
      reasoning: { effort: c.effort }, max_output_tokens: cfg.maxOutputTokens, store: false,
      include: ['reasoning.encrypted_content'], prompt_cache_options: { mode: 'explicit' },
      ...providerIds(b.tenantId, b.userId, b.keyId, c.model),
    };
  }

  async function call(params: ResponsesParams, signal: AbortSignal, hooks: CallHooks): Promise<LlmResult> {
    const price = priceOf(params.model);                 // this call's own row; refused before anything is sent when there is none
    await hooks.controls();
    await hooks.costCheck();
    const hits = egressHits(params);
    if (hits.length > 0) {
      await hooks.onBlocked?.('egress', hits.map((h) => `${h.kind}@${h.path}`).join(','));
      throw new AssistantError('egress_blocked');          // this request only: no state is kept here; the loop archives a conversation whose STORED content tripped it (82 M-4)
    }
    const bad = checkResponsesParams(params, { toolNames: TOOL_NAME_SET });
    if (bad) { await hooks.onBlocked?.('interlock', bad); throw new AssistantError('internal'); }
    // The history bound (RT91-01): a request over the budget is never sent, never billed. The loop archives the conversation, since
    // the same history would fail the same way on every later message.
    const estimatedInput = estimateInputTokens(params);
    if (estimatedInput > (cfg.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS)) throw new AssistantError('context_too_long');
    // Cancelled or past the deadline before a byte is sent: nothing was billed, so nothing is ledgered.
    if (signal.aborted) throw new AssistantError('cancelled');
    // All input uncached; output at the cap, or zero for a failure that generated nothing (doc 20 section 6.6 step 6).
    // The request size is measured once, for the history bound above (review 85 m6 asked for it only when needed; now it always is).
    const pessimistic = (withOutput: boolean): LlmUsage => ({ inputTokens: estimatedInput, cachedTokens: 0, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0, outputTokens: withOutput ? cfg.maxOutputTokens : 0, reasoningTokens: 0 });
    let res: LlmResult;
    try { res = await llm.respond(params, { signal }); }
    catch (err) {
      const code = err instanceof LlmError ? mapFailure(err) : 'internal';
      // A failed, aborted or timed-out call may still have been generated and billed: ledger it (see `failureCharge`), with the error
      // code as the outcome, so the caps see it (AppSec 81 M2). One attempt is one row: the adapter does not retry (`maxRetries: 0`).
      const charge = failureCharge(err);
      if (charge !== 'none') {
        const usage = pessimistic(charge === 'full');
        try { await hooks.record({ usage, costMicros: costMicros(price, usage), outcome: code, model: params.model }); }
        catch { throw new AssistantError('internal'); }
      }
      throw new AssistantError(code);
    }
    // A missing usage block is costed pessimistically.
    const missing = res.usage.inputTokens === 0 && res.usage.outputTokens === 0;
    const usage: LlmUsage = missing ? pessimistic(true) : res.usage;
    const cost = costMicros(price, usage);
    await hooks.record({ usage, costMicros: cost, outcome: hooks.classify?.(res) ?? 'ok', model: params.model });
    return res;
  }

  /** `true` when the two classes call different models or efforts, i.e. when the router can change anything. */
  const routed = !sameRoute(routes);
  /** The one model of the conversation key when both classes name the same model (then a pre-0348 row, model NULL, was written by it); else null. */
  const singleModel: string | null = routes.setup.model === routes.draft.model ? routes.setup.model : null;
  return { build, call, providerIds, routes, routed, singleModel };
}
export type Gateway = ReturnType<typeof createGateway>;
