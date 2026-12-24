/**
 * apps/api/src/domain/assistant/router.ts — which model class answers the next call (doc 20 section 15). PURE: no I/O, no clock.
 *
 * Rule: a conversation starts on `setup`. When a `setup` response CALLS a drafting tool, that response is discarded (no tool runs; the
 * call is still ledgered, the money was spent) and the same request is re-sent on `draft`; the conversation then stays on `draft`.
 * It is decided ONLY from the model's own OUTPUT (a drafting tool call, or a chat reply shaped like an email body, critic 98 m-7), never
 * from the owner's words (an owner's text is untrusted input and must not be able to choose the dearer model, or the cheaper one). It never switches back: the history then holds one model's reasoning at a time,
 * and a flip-flop would drop reasoning on every turn. When both classes are the same model and effort the router is a no-op.
 */
import type { ModelClass } from '../../lib/assistantConfig.ts';

/** The tools that write the owner's words (a draft or a template). Each is a `prepare`-tier tool in `prompt/tools.ts`. */
export const DRAFTING_TOOLS: readonly string[] = Object.freeze(['create_draft', 'update_draft', 'design_draft', 'save_template', 'update_template']);

export type RouteDecision = 'accept' | 'reroute_to_draft';

/**
 * Critic 98 m-7: the class boundary is "writes the owner's words", and an owner who says "just write the text here" gets the words as a
 * CHAT reply, with no tool call. The rule is a SHAPE, deliberately strict, so a false positive (one extra discarded call and a conversation
 * moved to the dearer model) stays rare and a reply that merely talks about a mailing never matches:
 *   - at least `BODY_MIN_CHARS` characters and at least `BODY_MIN_LINES` non-empty lines;
 *   - the first non-empty line is a short greeting on its own ("שלום וברכה,", "לכבוד הלקוחות,", ...);
 *   - one of the last three non-empty lines is a sign-off ("בברכה", "בכבוד רב", "כל טוב", ...).
 * Greeting AND sign-off together are what a mail body has and an answer to an owner does not. Pure, no model, no owner text.
 * Known limit: a body without a greeting or a sign-off (a short promotional note) is not caught; it is written by the setup model, the
 * owner reads it, and nothing is sent without their click.
 */
export const BODY_MIN_CHARS = 120;
export const BODY_MIN_LINES = 3;
const GREETING = /^(?:בס"ד\s+)?(?:שלום|שלום רב|שלום וברכה|לכבוד|היי|ערב טוב|בוקר טוב|שבוע טוב|חג שמח|ברכות|אורחים יקרים|לקוחות יקרים|נרשמים יקרים)[^\n]{0,40}$/u;
const SIGNOFF = /^(?:בברכה|בברכת|בכבוד(?: רב)?|כל טוב|בהוקרה|ברכה והצלחה|בידידות|תודה רבה|שבת שלום|חג שמח)[^\n]{0,40}$/u;
export function looksLikeEmailBody(text: string): boolean {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length < BODY_MIN_LINES || Array.from(text).length < BODY_MIN_CHARS) return false;
  return GREETING.test(lines[0]!) && lines.slice(-3).some((l) => SIGNOFF.test(l));
}

const textOf = (item: Readonly<Record<string, unknown>>): string => item['type'] !== 'message' || !Array.isArray(item['content']) ? ''
  : (item['content'] as { type?: unknown; text?: unknown }[]).filter((c) => c?.type === 'output_text' && typeof c.text === 'string').map((c) => c.text as string).join('\n');

/**
 * `routed` is false when setup and draft are the same model and effort. `output` is the response's output items as the provider sent them.
 * Only a `function_call` item naming a drafting tool counts: text that merely mentions a tool name is not a call. A message that has the
 * shape of an email body (`looksLikeEmailBody`) counts too: it is the owner's words, written by the wrong model.
 */
export function routeResponse(o: { current: ModelClass; routed: boolean; output: readonly Readonly<Record<string, unknown>>[] }): RouteDecision {
  if (!o.routed || o.current === 'draft') return 'accept';
  return o.output.some((i) => (i['type'] === 'function_call' && typeof i['name'] === 'string' && DRAFTING_TOOLS.includes(i['name'])) || (i['type'] === 'message' && looksLikeEmailBody(textOf(i))))
    ? 'reroute_to_draft' : 'accept';
}
