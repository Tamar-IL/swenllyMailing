/**
 * apps/api/src/ports/llm.ts — the model port (FT-2 Phase 4, doc 20 section 6.1/6.6).
 *
 * The assistant talks to a model only through this port, with the STATELESS Responses shape: the full input is re-sent
 * every call (`store:false`), the tool loop is ours, and nothing here names a tenant, a recipient or a conversation.
 * `checkResponsesParams` is the pure allow-list both the gateway and the wire-level `guardFetch` apply (two layers).
 */

/** One input item as the Responses API takes it. Opaque to the port; the egress guard walks it. */
export type ResponsesItem = Readonly<Record<string, unknown>>;

export type ResponsesParams = {
  model: string;
  input: readonly ResponsesItem[];
  tools: readonly Readonly<Record<string, unknown>>[];
  tool_choice: 'auto';
  parallel_tool_calls: false;
  reasoning: { effort: string };
  max_output_tokens: number;
  store: false;
  include: readonly ['reasoning.encrypted_content'];
  prompt_cache_key: string;
  prompt_cache_options?: Readonly<Record<string, unknown>>;
  safety_identifier: string;
};

export type LlmUsage = {
  inputTokens: number; cachedTokens: number; cacheWrite30mTokens: number; cacheWrite12hTokens: number;
  outputTokens: number; reasoningTokens: number;
};

/** What a call returns: output items in order (reasoning, message, function_call), usage, and a closed status. */
export type LlmResult = {
  output: readonly ResponsesItem[];
  usage: LlmUsage;
  /** Only the provider's own `completed` is `completed`; `failed`, `cancelled`, `in_progress`, `queued` and anything unknown are `failed` (RT91-05). */
  status: 'completed' | 'incomplete' | 'failed';
};

/** The closed set a failed call maps to; raw provider text never travels past the adapter. */
export type LlmFailureCode =
  | 'rate_limited' | 'provider_unavailable' | 'timeout' | 'cancelled' | 'bad_request' | 'auth' | 'blocked_by_interlock'
  | 'context_too_long'
  /** A 400 that refuses the REPLAYED history itself (missing reasoning item, unknown item id, undecryptable reasoning): deterministic, so the same history fails every time. */
  | 'history_rejected';

export class LlmError extends Error {
  readonly code: LlmFailureCode;
  readonly retryable: boolean;
  constructor(code: LlmFailureCode, retryable = false) {
    super(code);
    this.name = 'LlmError';
    this.code = code;
    this.retryable = retryable;
  }
}

export interface LlmPort {
  readonly provider: 'fake' | 'openai';
  respond(params: ResponsesParams, opts: { signal: AbortSignal }): Promise<LlmResult>;
}

/** Every top-level key a request may carry. Anything else (previous_response_id, conversation, background, instructions,
 *  metadata, files, hosted tools) is refused: it would move state or data to the provider. */
export const ALLOWED_PARAM_KEYS: ReadonlySet<string> = new Set([
  'model', 'input', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'max_output_tokens', 'store', 'include',
  'prompt_cache_key', 'prompt_cache_options', 'safety_identifier',
]);

/**
 * `null` when the body is acceptable, else a short closed reason. Pure; the body is a parsed JSON value.
 * Every tool must be a strict function tool (`strict: true`, so the provider validates the model's arguments against our schema), and,
 * when the caller knows the registered tool set (`opts.toolNames`: the gateway does), a tool outside it is refused (review 82 L-3).
 * The wire-level `guardFetch` has no tool registry and checks the shape only.
 */
export function checkResponsesParams(body: unknown, opts: { toolNames?: ReadonlySet<string> } = {}): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'body_not_object';
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!ALLOWED_PARAM_KEYS.has(k)) return `forbidden_param:${k}`;
  if (b['store'] !== false) return 'store_must_be_false';
  if (b['parallel_tool_calls'] !== false) return 'parallel_tool_calls_must_be_false';
  const inc = b['include'];
  if (!Array.isArray(inc) || inc.length !== 1 || inc[0] !== 'reasoning.encrypted_content') return 'include_must_be_encrypted_reasoning';
  if (typeof b['model'] !== 'string' || b['model'] === '') return 'model_missing';
  if (!Array.isArray(b['input'])) return 'input_missing';
  if (!Array.isArray(b['tools'])) return 'tools_missing';
  for (const t of b['tools'] as unknown[]) {
    if (t === null || typeof t !== 'object' || (t as Record<string, unknown>)['type'] !== 'function') return 'only_function_tools';
    const tool = t as Record<string, unknown>;
    if (tool['strict'] !== true) return 'tool_must_be_strict';
    if (opts.toolNames && (typeof tool['name'] !== 'string' || !opts.toolNames.has(tool['name']))) return 'unknown_tool';
  }
  return null;
}
