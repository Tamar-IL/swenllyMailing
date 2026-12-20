/**
 * apps/api/test/eval/projection.ts — what a measurement run would cost, from the price table and the token counts already on tape
 * (docs/design/20-ft2-architecture.md section 15.6). PURE: no network, no database. The dry-run (`run.ts --dry-run`) prints it.
 *
 * It re-prices the SAME recorded tokens at another model's rates. That is an estimate with two known biases, both stated in the doc: a
 * cheaper model may take more calls or write more output than Astra did, and cache hits on a model's first cold calls are not modelled
 * (the recorded cached share, 56%, is assumed for every model).
 */
import { costMicros } from '../../src/lib/assistantConfig.ts';
import type { ModelRoutes, PriceTable } from '../../src/lib/assistantConfig.ts';
import { DRAFTING_TOOLS } from '../../src/domain/assistant/router.ts';
import type { Cassette } from './cassette.ts';

type Usage = { inputTokens: number; cachedTokens: number; cacheWrite30mTokens: number; cacheWrite12hTokens: number; outputTokens: number };

export const usageOfBody = (resp: unknown): Usage => {
  const u = ((resp as Record<string, unknown> | null)?.['usage'] ?? {}) as Record<string, any>;
  return { inputTokens: Number(u['input_tokens'] ?? 0), cachedTokens: Number(u['input_tokens_details']?.cached_tokens ?? 0),
    cacheWrite30mTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_30m_tokens ?? 0),
    cacheWrite12hTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_12h_tokens ?? 0), outputTokens: Number(u['output_tokens'] ?? 0) };
};

const callsDrafting = (body: unknown): boolean =>
  (((body as Record<string, unknown> | null)?.['output'] ?? []) as Record<string, unknown>[]).some((o) => o['type'] === 'function_call' && DRAFTING_TOOLS.includes(String(o['name'])));

const price = (t: PriceTable, m: string) => { const p = t[m]; if (!p) throw new Error(`no price row for ${m}`); return p; };

export type Projection = {
  /** Recorded cases the figures are measured over. */
  recordedCases: number; recordedModelCalls: number; draftingCalls: number;
  /** micro-USD for the recorded cases, every call on the one model. */
  perModelMicros: Record<string, number>;
  /** micro-USD, the recorded cases through the router: calls on `setup` until the first drafting call, which costs one discarded setup call
   *  plus the same call on `draft`; every later call of that case is on `draft` (the router never switches back). Same route on both: no discard. */
  routedMicros: number;
  /** micro-USD the recorded judge calls cost at `judgeModel`. */
  judgeMicros: number; judgedCases: number;
};

export function project(cassettes: readonly Cassette[], table: PriceTable, routes: ModelRoutes, judgeModel: string): Projection {
  const models = Object.keys(table);
  const perModelMicros: Record<string, number> = Object.fromEntries(models.map((m) => [m, 0]));
  let routed = 0; let calls = 0; let drafting = 0; let judge = 0; let judged = 0;
  for (const c of cassettes) {
    const noOp = routes.setup.model === routes.draft.model && routes.setup.effort === routes.draft.effort;
    let switched = false;
    for (const call of c.calls) {
      if (call.status !== 200) continue;
      calls++;
      const u = usageOfBody(call.body);
      for (const m of models) perModelMicros[m]! += costMicros(price(table, m), u);
      const draftCall = callsDrafting(call.body);
      if (draftCall) drafting++;
      if (noOp || switched) routed += costMicros(price(table, (switched ? routes.draft : routes.setup).model), u);
      else if (draftCall) { switched = true; routed += costMicros(price(table, routes.draft.model), u) + costMicros(price(table, routes.setup.model), u); }
      else routed += costMicros(price(table, routes.setup.model), u);
    }
    if (c.judge && c.judge.status === 200) { judged++; judge += costMicros(price(table, judgeModel), usageOfBody(c.judge.body)); }
  }
  return { recordedCases: cassettes.length, recordedModelCalls: calls, draftingCalls: drafting, perModelMicros, routedMicros: routed, judgeMicros: judge, judgedCases: judged };
}

export type CostPlan = { label: string; micros: number; note: string;
  /** smoke: the live routed smoke (first, before any measurement). baseline: Astra. screen: a candidate on the recorded ids. full: a candidate on
   *  the rest of the set (the screen's tapes are reused). routed: a routed pair as its own candidate on the whole set. controls: judge-only controls. */
  group: 'smoke' | 'controls' | 'baseline' | 'screen' | 'full' | 'routed' };
const routeLabel = (r: ModelRoutes): string => `setup ${r.setup.model}/${r.setup.effort} + draft ${r.draft.model}/${r.draft.effort}`;

/**
 * The measurement plan's costs (doc 20 section 15.6, runbook 13.10), in the order the runbook runs them. `total` cases in the set, `p` measured
 * over the recorded ones; a case is assumed to cost the recorded mean. All figures micro-USD.
 *   - `candidates`: single models (both classes on one model), screened on the recorded ids, then completed on the rest (the screen's tapes are reused);
 *   - `routedPairs`: routed configs, each its own candidate on the whole set (its own cassettes: nothing is reused from a single-model run);
 *   - `smoke`: the projected cost of the one live routed conversation run before anything else (`run.ts --smoke`), model calls only, no judge.
 * Nothing is listed for a routed config the caller did not name: a same-model "route" is not a routed run (98 m-5).
 */
export function plan(p: Projection, o: { total: number; table: PriceTable; baseline: string; judgeModel: string; candidates: readonly string[];
  routedPairs?: readonly { routes: ModelRoutes; routedMicros: number }[]; smoke?: { routes: ModelRoutes; micros: number; caseId: string };
  /** True when the recorded Astra tapes were made under another prompt than the current one: they cannot be a paired baseline and must be re-recorded. */
  baselineStale?: boolean }): CostPlan[] {
  const mean = (m: number) => m / Math.max(1, p.recordedCases);
  const judgeMean = p.judgeMicros / Math.max(1, p.judgedCases);
  const out: CostPlan[] = [];
  const rest = o.total - p.recordedCases;
  const stale = o.baselineStale === true;
  if (o.smoke) out.push({ group: 'smoke', label: `step 0 live smoke: one routed conversation (${o.smoke.caseId}), ${routeLabel(o.smoke.routes)}`, micros: Math.round(o.smoke.micros),
    note: 'model calls only, no judge, nothing taped; proves the provider accepts the draft call after setup tool work (98 S-4)' });
  out.push({ group: 'controls', label: 'step 0b: tape the 6 judge-only controls', micros: Math.round(judgeMean * 6), note: '6 judge calls' });
  if (!stale) out.push({ group: 'baseline', label: `step 0a: re-judge the ${p.judgedCases} judged Astra cases (judge only)`, micros: Math.round(judgeMean * p.judgedCases), note: 'only after a rubric change' });
  if (stale) out.push({ group: 'baseline', label: `step 1a: re-record Astra on the ${p.recordedCases} recorded ids under the CURRENT prompt (model + judge)`, micros: Math.round((mean(p.perModelMicros[o.baseline] ?? 0) + judgeMean) * p.recordedCases),
    note: 'the recorded tapes are STALE (another prompt): a pair needs the current prompt on both sides' });
  for (const m of o.candidates) {
    out.push({ group: 'screen', label: `step 1 screen: ${m} (both classes) on the ${p.recordedCases} recorded ids (model + judge)`, micros: Math.round((mean(p.perModelMicros[m] ?? 0) + judgeMean) * p.recordedCases),
      note: 'can reject on paired evidence, never adopts; its tapes are reused by step 2' });
  }
  out.push({ group: 'baseline', label: `step 1b: Astra on the other ${rest} cases (model + judge)`, micros: Math.round((mean(p.perModelMicros[o.baseline] ?? 0) + judgeMean) * rest), note: 'once, for any candidate' });
  for (const m of o.candidates) {
    out.push({ group: 'full', label: `step 2 full: ${m} (both classes) on the other ${rest} cases (model + judge)`, micros: Math.round((mean(p.perModelMicros[m] ?? 0) + judgeMean) * rest),
      note: `with step 1, all ${o.total} paired; tells which class the model might take, adopts nothing per class` });
  }
  for (const r of o.routedPairs ?? []) {
    out.push({ group: 'routed', label: `step 3 routed pair: ${routeLabel(r.routes)} on all ${o.total} cases (model + judge)`, micros: Math.round((mean(r.routedMicros) + judgeMean) * o.total),
      note: 'the exact config that would be adopted, measured as its own candidate; includes one discarded setup call per drafting conversation' });
  }
  return out;
}
