/**
 * apps/api/test/eval/smoke.ts — the verdict of the live routed smoke (`run.ts --smoke`, runbook 13.10 step 0, doc 20 section 15.6).
 * PURE. The smoke is one real conversation under a ROUTED config, run before any measurement spend: the setup model does tool work, then
 * calls a drafting tool, the router discards that response and re-sends the history on the draft model. 98 S-4: the provider is reported
 * to reject that re-send with a 400 when a `function_call` item from the other model lost its reasoning item. Only the real provider can
 * say whether the fix holds; this turns what it answered into PASS / FAIL / INCONCLUSIVE.
 */
import { DRAFTING_TOOLS } from '../../src/domain/assistant/router.ts';
import type { ModelRoutes } from '../../src/lib/assistantConfig.ts';

/** One model HTTP exchange as the smoke sees it. `inputTypes`: the `type` of each input item the request carried (messages have none). */
export type WireCall = { model: string; effort: string; status: number; tools: string[]; inputTypes: string[]; error: string | null };

export const wireCallOf = (request: Record<string, unknown>, status: number, response: Record<string, unknown>): WireCall => ({
  model: String(request['model'] ?? ''), effort: String((request['reasoning'] as Record<string, unknown> | undefined)?.['effort'] ?? ''), status,
  tools: ((response['output'] ?? []) as Record<string, unknown>[]).filter((o) => o['type'] === 'function_call').map((o) => String(o['name'])),
  inputTypes: (Array.isArray(request['input']) ? request['input'] as Record<string, unknown>[] : []).map((i) => String(i['type'] ?? 'message')),
  error: status === 200 ? null : String((response['error'] as Record<string, unknown> | undefined)?.['message'] ?? `status ${status}`).slice(0, 300),
});

export type SmokeVerdict = { verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE'; lines: string[] };

export function smokeVerdict(calls: readonly WireCall[], routes: ModelRoutes, turnOutcomes: readonly string[]): SmokeVerdict {
  const is = (c: WireCall, r: { model: string; effort: string }) => c.model === r.model && c.effort === r.effort;
  const lines = calls.map((c, i) => `  call ${i + 1}: ${c.model}/${c.effort} -> ${c.status}${c.tools.length ? ` tools ${c.tools.join(', ')}` : ''}  input [${c.inputTypes.filter((t) => t !== 'message').join(', ') || 'messages only'}]${c.error ? `  ERROR ${c.error}` : ''}`);
  if (routes.setup.model === routes.draft.model && routes.setup.effort === routes.draft.effort) return { verdict: 'INCONCLUSIVE', lines: [...lines, 'not a routed config: set EVAL_SETUP_MODEL and EVAL_DRAFT_MODEL to different routes'] };
  const failed = calls.find((c) => c.status !== 200);
  if (failed) return { verdict: 'FAIL', lines: [...lines, `the provider refused a call (${failed.model} ${failed.status}): ${failed.error ?? ''}. Do NOT switch the routed config on and do not start the measurement.`] };
  const firstDraft = calls.findIndex((c) => is(c, routes.draft));
  const setupToolWork = calls.slice(0, firstDraft < 0 ? calls.length : firstDraft).some((c) => is(c, routes.setup) && c.tools.some((t) => !DRAFTING_TOOLS.includes(t)));
  if (firstDraft < 0) return { verdict: 'INCONCLUSIVE', lines: [...lines, 'no draft-class call was made (the setup model never called a drafting tool): run it again or pick another case'] };
  if (!setupToolWork) return { verdict: 'INCONCLUSIVE', lines: [...lines, 'the setup model did no tool work before the switch, so the shape 98 S-4 is about never reached the provider: run it again'] };
  if (turnOutcomes.some((o) => o !== 'completed')) return { verdict: 'FAIL', lines: [...lines, `a turn did not complete: ${turnOutcomes.join(', ')}`] };
  const sent = calls[firstDraft]!.inputTypes;
  return { verdict: 'PASS', lines: [...lines, `the draft model accepted the history after the setup model's tool work (it carried: ${[...new Set(sent.filter((t) => t !== 'message'))].join(', ') || 'messages only'}), and every later call succeeded`] };
}
