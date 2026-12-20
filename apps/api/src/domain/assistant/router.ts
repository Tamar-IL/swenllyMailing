/**
 * apps/api/src/domain/assistant/router.ts — which model class answers the next call (doc 20 section 15). PURE: no I/O, no clock.
 *
 * Rule: a conversation starts on `setup`. When a `setup` response CALLS a drafting tool, that response is discarded (no tool runs; the
 * call is still ledgered, the money was spent) and the same request is re-sent on `draft`; the conversation then stays on `draft`.
 * It is decided ONLY from the model's own tool calls, never from the owner's words (an owner's text is untrusted input and must not be
 * able to choose the dearer model, or the cheaper one). It never switches back: the history then holds one model's reasoning at a time,
 * and a flip-flop would drop reasoning on every turn. When both classes are the same model and effort the router is a no-op.
 */
import type { ModelClass } from '../../lib/assistantConfig.ts';

/** The tools that write the owner's words (a draft or a template). Each is a `prepare`-tier tool in `prompt/tools.ts`. */
export const DRAFTING_TOOLS: readonly string[] = Object.freeze(['create_draft', 'update_draft', 'save_template', 'update_template']);

export type RouteDecision = 'accept' | 'reroute_to_draft';

/**
 * `routed` is false when setup and draft are the same model and effort. `output` is the response's output items as the provider sent them.
 * Only a `function_call` item naming a drafting tool counts: text that merely mentions a tool name is not a call.
 */
export function routeResponse(o: { current: ModelClass; routed: boolean; output: readonly Readonly<Record<string, unknown>>[] }): RouteDecision {
  if (!o.routed || o.current === 'draft') return 'accept';
  return o.output.some((i) => i['type'] === 'function_call' && typeof i['name'] === 'string' && DRAFTING_TOOLS.includes(i['name']))
    ? 'reroute_to_draft' : 'accept';
}
