/**
 * apps/api/src/lib/assistantConfig.ts — the pure, config-time facts about the assistant's model (FT-2 Phase 4,
 * docs/design/20-ft2-architecture.md §6.6, §6.8, §8; advisor addendum D.1 to D.4).
 *
 * PURE and dependency-free so `config.ts` can use it at boot and `domain/assistant/cost.ts` at run time without either
 * importing the other. Prices are micro-USD per million tokens (so a token costs `price / 1_000_000` micro-USD).
 */

export type PriceRow = {
  in: number;
  cached_in: number;
  cache_write_30m: number;
  cache_write_12h: number;
  out: number;
  /** 1.10 for an EU-resident project, 1.0 for the US default (founder F-G). */
  residency_multiplier: number;
};
export type PriceTable = Readonly<Record<string, PriceRow>>;

const usd = (v: number): number => Math.round(v * 1_000_000);
const row = (inn: number, cached: number, w30: number, w12: number, out: number): PriceRow => ({
  in: usd(inn), cached_in: usd(cached), cache_write_30m: usd(w30), cache_write_12h: usd(w12), out: usd(out), residency_multiplier: 1,
});

/** Standard-tier list prices the advisor read on 2026-12-13 (doc 20 §6.8). Overridden by `ASSISTANT_PRICE_TABLE_JSON`. */
export const DEFAULT_PRICE_TABLE: PriceTable = Object.freeze({
  'gpt-6.3-astra': row(8.0, 0.4, 10.0, 20.0, 40.0),
  'gpt-6.2-sol': row(2.0, 0.1, 2.5, 5.0, 10.0),
  'gpt-6.1-terra': row(1.0, 0.05, 1.25, 2.5, 5.0),
  'gpt-6-luna': row(0.1, 0.01, 0.125, 0.25, 0.5),
});

/**
 * Which `reasoning.effort` each model accepts (doc 20 section 15.3). From OpenAI's model pages as read on 2026-12-20: Astra low | medium |
 * high | xhigh | max (it refuses `none`); Terra and Luna none | low | medium | high | xhigh | max. UNVERIFIED for Sol: the docs say only that it
 * refuses `none`, so the table allows the three levels the product has always used and no more; a level outside the table is refused at
 * boot, never sent. A model with no row here is refused at boot too (the table is the allow-list, not a hint).
 */
export const MODEL_EFFORTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6.2-sol': ['low', 'medium', 'high'],
  'gpt-6.1-terra': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6-luna': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
});

/** Every effort value the product can name (a superset of every row of `MODEL_EFFORTS`). */
export const EFFORT_VALUES = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** One model and the reasoning effort it is called with. */
export type ModelChoice = { readonly model: string; readonly effort: string };
/** The two classes of call (doc 20 section 15): `setup` (reading, asking, tools that only read or show) and `draft` (writing a draft or template). */
export type ModelRoutes = { readonly setup: ModelChoice; readonly draft: ModelChoice };
export type ModelClass = keyof ModelRoutes;

/** The router is a no-op when both classes name the same model AND the same effort: nothing would change on a switch. */
export const sameRoute = (r: ModelRoutes): boolean => r.setup.model === r.draft.model && r.setup.effort === r.draft.effort;

/**
 * What a conversation's `model` column holds: the model name when both classes use one (exactly today's value, so nothing archives at
 * deploy), else `setup+draft`. A change of either archives the conversation, as a change of `ASSISTANT_MODEL` always did.
 */
export const conversationModelKey = (r: ModelRoutes): string => (r.setup.model === r.draft.model ? r.setup.model : `${r.setup.model}+${r.draft.model}`);

/**
 * Parses `ASSISTANT_MODELS_JSON`: `{"setup":{"model","effort"},"draft":{"model","effort"}}`, both classes required, nothing else allowed
 * (an unknown key is a typo that would silently not apply). `null` when the shape is wrong; the price and effort checks are the caller's.
 */
export function parseModelRoutes(json: string): ModelRoutes | null {
  try {
    const v = JSON.parse(json) as unknown;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).sort().join(',') !== 'draft,setup') return null;
    const one = (x: unknown): ModelChoice | null => {
      if (x === null || typeof x !== 'object' || Array.isArray(x)) return null;
      const r = x as Record<string, unknown>;
      if (Object.keys(r).sort().join(',') !== 'effort,model') return null;
      if (typeof r['model'] !== 'string' || r['model'].trim() === '' || typeof r['effort'] !== 'string') return null;
      return { model: r['model'].trim(), effort: r['effort'] };
    };
    const setup = one(o['setup']); const draft = one(o['draft']);
    return setup && draft ? { setup, draft } : null;
  } catch { return null; }
}

/** The dearest configured model by output price, then input price: the one the setup floor and the per-call ceiling are sized for. */
export function dearestPrice(routes: ModelRoutes, table: PriceTable): { model: string; price: PriceRow } | null {
  const rows = [routes.setup.model, routes.draft.model].flatMap((m) => (table[m] ? [{ model: m, price: table[m]! }] : []));
  rows.sort((a, b) => (b.price.out - a.price.out) || (b.price.in - a.price.in));
  return rows[0] ?? null;
}

/** `null` when the JSON is not a table of complete, non-negative numeric rows. */
export function parsePriceTable(json: string | undefined): PriceTable | null {
  if (json === undefined || json.trim() === '') return DEFAULT_PRICE_TABLE;
  try {
    const v = JSON.parse(json) as unknown;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, PriceRow> = {};
    for (const [model, r] of Object.entries(v as Record<string, unknown>)) {
      if (r === null || typeof r !== 'object') return null;
      const o = r as Record<string, unknown>;
      const keys = ['in', 'cached_in', 'cache_write_30m', 'cache_write_12h', 'out', 'residency_multiplier'] as const;
      for (const k of keys) if (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number) || (o[k] as number) < 0) return null;
      out[model] = {
        in: o.in as number, cached_in: o.cached_in as number, cache_write_30m: o.cache_write_30m as number,
        cache_write_12h: o.cache_write_12h as number, out: o.out as number, residency_multiplier: o.residency_multiplier as number,
      };
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch { return null; }
}

/** The advisor's setup mix (addendum D.3), tokens per setup conversation. */
export const SETUP_MIX = Object.freeze({ cacheReadTokens: 630_000, write30mTokens: 105_000, write12hTokens: 9_000, outputTokens: 18_000 });

/**
 * The pessimistic setup cost, micro-USD (doc 20 §6.8: "caching broken, twice the turns"). Reading used: every token the
 * normal mix reads from cache is billed as plain input, the turns are doubled, and the output doubles with them:
 * `2 x (630k x in + 18k x out)`. For Astra that is $11.52, matching the advisor's "about $12"; the floor's boot check is
 * 1.25 x this (about $14.40, under the $15 default). The advisor does not state the formula, so this is a reading, not a
 * quotation: see the report's design gaps.
 */
export function pessimisticSetupCostMicros(p: PriceRow): number {
  const base = SETUP_MIX.cacheReadTokens * p.in / 1_000_000 + SETUP_MIX.outputTokens * p.out / 1_000_000;
  return Math.ceil(2 * base * p.residency_multiplier);
}

/** The ledger cost of one call, micro-USD, rounded UP (never under-count). Doc 20 §6.6 step 6 / addendum D.4. */
export function costMicros(
  p: PriceRow,
  u: { inputTokens: number; cachedTokens: number; cacheWrite30mTokens: number; cacheWrite12hTokens: number; outputTokens: number },
): number {
  const written = u.cacheWrite30mTokens + u.cacheWrite12hTokens;
  const uncached = Math.max(0, u.inputTokens - u.cachedTokens - written);
  const raw = uncached * p.in + u.cachedTokens * p.cached_in + u.cacheWrite30mTokens * p.cache_write_30m
    + u.cacheWrite12hTokens * p.cache_write_12h + u.outputTokens * p.out;
  return Math.ceil(raw * p.residency_multiplier / 1_000_000);
}

export const OPENAI_HOSTS: readonly string[] = ['api.openai.com', 'eu.api.openai.com'];

/** Two env vars the `openai` SDK reads that no client option can override (doc 20 §6.10). */
export const SDK_REFUSED_ENV: readonly string[] = ['OPENAI_CUSTOM_HEADERS', 'OPENAI_ADMIN_KEY'];
