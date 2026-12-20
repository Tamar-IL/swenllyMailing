/**
 * apps/api/src/adapters/openai/llm.ts — the REAL OpenAI adapter (Responses API, stateless; doc 20 section 6.1).
 *
 * The client is built from explicit options only (the SDK would otherwise read OPENAI_* from the environment; config refuses
 * the two that cannot be overridden). `fetch` is always wrapped by `guardFetch`. Errors are mapped to a closed set here, so
 * provider text never travels further. Retries: the SDK's own (`maxRetries`), each of which would re-send the SAME body that
 * already passed the guard. DEFAULT 0: each provider call is exactly one cost-ledger row (AppSec 81 M2), so no hidden attempt can
 * bill unseen; a transient failure ends the turn with a closed code and the owner re-sends.
 */
import OpenAI, { APIConnectionTimeoutError, APIError, APIUserAbortError, APIConnectionError } from 'openai';
import { LlmError } from '../../ports/llm.ts';
import type { LlmPort, LlmResult, ResponsesItem, ResponsesParams } from '../../ports/llm.ts';
import { guardFetch, INTERLOCK_HEADER } from './guardFetch.ts';

export type OpenAiLlmOptions = {
  apiKey: string; baseURL: string; projectId: string | null; orgId: string | null;
  timeoutMs: number; maxRetries?: number; fetch?: typeof fetch;
};

export function createOpenAiLlm(o: OpenAiLlmOptions): LlmPort {
  const client = new OpenAI({
    apiKey: o.apiKey, baseURL: o.baseURL, organization: o.orgId, project: o.projectId, logLevel: 'off',
    fetch: guardFetch(o.baseURL, o.fetch ?? fetch), maxRetries: o.maxRetries ?? 0, timeout: o.timeoutMs,
  });
  return {
    provider: 'openai',
    async respond(params: ResponsesParams, { signal }): Promise<LlmResult> {
      try {
        const r = await client.responses.create(params as never, { signal });
        const u = (r.usage ?? {}) as unknown as Record<string, any>;
        const cached = Number(u['input_tokens_details']?.cached_tokens ?? 0);
        return {
          output: (r.output ?? []) as unknown as ResponsesItem[],
          status: r.status === 'completed' ? 'completed' : r.status === 'incomplete' ? 'incomplete' : 'failed',
          usage: {
            inputTokens: Number(u['input_tokens'] ?? 0), cachedTokens: cached,
            cacheWrite30mTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_30m_tokens ?? 0),
            cacheWrite12hTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_12h_tokens ?? 0),
            outputTokens: Number(u['output_tokens'] ?? 0), reasoningTokens: Number(u['output_tokens_details']?.reasoning_tokens ?? 0),
          },
        };
      } catch (err) { throw mapError(err, signal); }
    },
  };
}

/**
 * The 400s that mean "the history we replayed is itself the problem" (critic 98 S-4). Under `store: false` the provider checks the pairing
 * of the items we send back: "Item 'fc_...' of type 'function_call' was provided without its required 'reasoning' item", "Item 'rs_...' of
 * type 'reasoning' was provided without its required following item", "Item with id 'rs_...' not found. Items are not persisted when
 * `store` is set to false", and reasoning it cannot decrypt (code `invalid_encrypted_content`). The history is append-only, so every later
 * turn would send the same items and fail the same way: the loop archives the conversation instead of leaving it broken. Wording is the
 * community-reported shape (doc 20 section 15.4), not a documented contract; the codes are the part to trust, hence both are tested.
 */
export function isHistoryRejection(err: { code?: string | null | undefined; message?: string | undefined }): boolean {
  if (err.code === 'invalid_encrypted_content') return true;
  const m = err.message ?? '';
  return /was provided without its required/i.test(m)
    || /Item with id ['"]?[\w-]+['"]? not found/i.test(m)
    || /Items are not persisted when [`'"]?store[`'"]? is set to false/i.test(m)
    || /encrypted content .{0,80}(could not be|cannot be|failed to be) (verified|decrypted|decoded)/i.test(m);
}

function mapError(err: unknown, signal: AbortSignal): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof APIUserAbortError || signal.aborted) return new LlmError('cancelled');
  if (err instanceof APIConnectionTimeoutError) return new LlmError('timeout', true);
  if (err instanceof APIConnectionError) return new LlmError('provider_unavailable', true);
  if (err instanceof APIError) {
    if (err.headers?.get?.(INTERLOCK_HEADER)) return new LlmError('blocked_by_interlock');
    const s = err.status ?? 0;
    if (s === 429) return new LlmError('rate_limited', true);
    if (s === 401 || s === 403) return new LlmError('auth');
    if (s >= 500) return new LlmError('provider_unavailable', true);
    // Doc 20 section 6.6 step 7: the one 400 with a recovery of its own. The owner's only way out is a new conversation (RT91-06).
    if (s === 400 && err.code === 'context_length_exceeded') return new LlmError('context_too_long');
    if (s === 400 && isHistoryRejection(err)) return new LlmError('history_rejected');
    return new LlmError('bad_request');
  }
  return new LlmError('provider_unavailable');
}
