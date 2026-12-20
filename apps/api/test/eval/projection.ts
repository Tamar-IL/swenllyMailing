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
  /** micro-USD, the recorded cases through the router: setup calls on `setup`, drafting calls (and one discarded setup call each) on `draft`. */
  routedMicros: number;
  /** micro-USD the recorded judge calls cost at `judgeModel`. */
  judgeMicros: number; judgedCases: number;
};

export function project(cassettes: readonly Cassette[], table: PriceTable, routes: ModelRoutes, judgeModel: string): Projection {
  const models = Object.keys(table);
  const perModelMicros: Record<string, number> = Object.fromEntries(models.map((m) => [m, 0]));
  let routed = 0; let calls = 0; let drafting = 0; let judge = 0; let judged = 0;
  for (const c of cassettes) {
    for (const call of c.calls) {
      if (call.status !== 200) continue;
      calls++;
      const u = usageOfBody(call.body);
      for (const m of models) perModelMicros[m]! += costMicros(price(table, m), u);
      if (callsDrafting(call.body)) { drafting++; routed += costMicros(price(table, routes.draft.model), u) + costMicros(price(table, routes.setup.model), u); }
      else routed += costMicros(price(table, routes.setup.model), u);
    }
    if (c.judge && c.judge.status === 200) { judged++; judge += costMicros(price(table, judgeModel), usageOfBody(c.judge.body)); }
  }
  return { recordedCases: cassettes.length, recordedModelCalls: calls, draftingCalls: drafting, perModelMicros, routedMicros: routed, judgeMicros: judge, judgedCases: judged };
}

export type CostPlan = { label: string; micros: number; note: string };

/**
 * The measurement plan's costs (doc 20 section 15.6). `total` cases in the set, `p` measured over the recorded ones; a case is assumed to cost the
 * recorded mean. `dearModel` is the baseline (Astra). All figures micro-USD.
 */
export function plan(p: Projection, o: { total: number; table: PriceTable; baseline: string; judgeModel: string; candidates: readonly string[]; routes?: ModelRoutes;
  /** True when the recorded Astra tapes were made under another prompt than the current one: they cannot be a paired baseline and must be re-recorded. */
  baselineStale?: boolean }): CostPlan[] {
  const mean = (m: number) => m / Math.max(1, p.recordedCases);
  const judgeMean = p.judgeMicros / Math.max(1, p.judgedCases);
  const out: CostPlan[] = [];
  const missing = o.total - p.recordedCases;
  const stale = o.baselineStale === true;
  out.push({ label: 'step 0a: re-judge the recorded Astra cases (the judged ones) (judge only)', micros: Math.round(judgeMean * p.judgedCases), note: `${p.judgedCases} judge calls at ${o.judgeModel}` });
  out.push({ label: 'step 0b: tape the 6 judge-only controls', micros: Math.round(judgeMean * 6), note: '6 judge calls' });
  if (stale) out.push({ label: `step 1a: re-record Astra on the ${p.recordedCases} recorded ids under the CURRENT prompt (model + judge)`, micros: Math.round((mean(p.perModelMicros[o.baseline] ?? 0) + judgeMean) * p.recordedCases),
    note: 'the recorded tapes are STALE (another prompt): a paired comparison needs the same prompt on both sides' });
  for (const m of o.candidates) {
    out.push({ label: `step 1 quick paired check: ${m} on the ${p.recordedCases} recorded ids (model + judge)`, micros: Math.round(mean(p.perModelMicros[m] ?? 0) * p.recordedCases + judgeMean * p.recordedCases), note: 'screen only: it can reject a candidate, never adopt one' });
  }
  out.push({ label: `step 1 baseline completion: Astra on the other ${missing} cases (model + judge)`, micros: Math.round((mean(p.perModelMicros[o.baseline] ?? 0) + judgeMean) * missing), note: 'needed once, for any candidate' });
  for (const m of o.candidates) {
    out.push({ label: `step 2 full paired: ${m} on all ${o.total} cases (model + judge)`, micros: Math.round((mean(p.perModelMicros[m] ?? 0) + judgeMean) * o.total), note: 'the adoption evidence (with the Astra baseline complete)' });
  }
  if (o.routes) out.push({ label: `routed ${o.routes.setup.model} + ${o.routes.draft.model} on all ${o.total} cases (model + judge)`, micros: Math.round((mean(p.routedMicros) + judgeMean) * o.total),
    note: `includes one discarded ${o.routes.setup.model} call per drafting call` });
  return out;
}
