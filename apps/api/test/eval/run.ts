/**
 * apps/api/test/eval/run.ts — the FT-2 Phase 6 eval runner (docs/review/90-eval-ft2-phase6.md). NOT part of any default suite.
 *
 *   replay (free, offline, the default):  npx tsx apps/api/test/eval/run.ts
 *   live (records new cassettes, costs):   NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --budget 15
 *   a subset:                               ... --only SG01,TA10      or  --limit 5
 *   finish an interrupted live run:         NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --missing --budget 9
 *   re-judge taped answers (rubric change): NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --judge-live --budget 1
 *   negative controls (must all FAIL):      npx tsx apps/api/test/eval/run.ts --controls   (add --judge-live once to tape the judge-only controls)
 *   cost projection, no DB, no network:     npx tsx apps/api/test/eval/run.ts --dry-run          (EVAL_SETUP_MODEL / EVAL_DRAFT_MODEL name the candidate)
 *   paired check vs the Astra baseline:     EVAL_SETUP_MODEL=gpt-6-luna ... npx tsx apps/api/test/eval/run.ts --compare   (replay, free)
 *
 * Models (docs/design/20-ft2-architecture.md section 15.6): EVAL_SETUP_MODEL / EVAL_SETUP_EFFORT and EVAL_DRAFT_MODEL / EVAL_DRAFT_EFFORT choose the
 * candidate per class (EVAL_MODEL / EVAL_EFFORT set both; default gpt-6.3-astra / low, the production default). The judge is FIXED and independent:
 * EVAL_JUDGE_MODEL / EVAL_JUDGE_EFFORT (default gpt-6.3-astra / low); a live judge call with the judge equal to a candidate model is refused
 * (a model must not grade itself) unless --allow-self-judge, which exists only to complete the Astra baseline under the SAME judge as every candidate.
 * Cassettes are stored per model: the Astra/low baseline stays in cassettes/ (where it was recorded), every other choice in cassettes/by-model/<key>/.
 *
 * Every case runs through the REAL product path: `beginTurn` (the PII gate, the context row) -> `runTurn` (the loop: guard, tool
 * allow-list, savepoints, scrub) -> `createGateway` (controls, cost cap, egress tripwire, params interlock, ledger) -> the REAL OpenAI
 * adapter (with its wire `guardFetch`) -> the cassette fetch (network in live mode, the tape in replay mode). The database is a
 * throwaway clone of the test template, dropped at the end; `swenlly_test_template` itself is never written.
 *
 * Spend: the model calls are costed from the provider's own usage with the product's price table (the same arithmetic as the ledger),
 * the judge likewise. `--budget` (US$) is a hard stop: no case starts once the projected spend would pass it, and the gateway's
 * platform daily budget is set to the same figure as a second, independent stop.
 */
import { writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createOpenAiLlm } from '../../src/adapters/openai/llm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, readTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { AssistantError } from '../../src/domain/assistant/errors.ts';
import { DEVELOPER_MESSAGE, PROMPT_VERSION, ASSISTANT_TOOLS, TOOL_NAMES } from '../../src/domain/assistant/prompt/index.ts';
import { TOOL_REGISTRY } from '../../src/domain/assistant/tools/registry.ts';
import { conversationModelKey, costMicros, DEFAULT_PRICE_TABLE, MODEL_EFFORTS } from '../../src/lib/assistantConfig.ts';
import type { ModelRoutes } from '../../src/lib/assistantConfig.ts';
import { itemHits } from '../../src/domain/assistant/egressGuard.ts';
import { createCassetteFetch, loadCassette, saveCassette, sha } from './cassette.ts';
import type { Cassette, TapedCall, WireExchange } from './cassette.ts';
import { globalChecks, runChecks, uuidsIn } from './checks.ts';
import type { CallTrace, CaseTrace, TurnTrace } from './checks.ts';
import { CASES, CATEGORIES } from './cases.ts';
import type { EvalCase } from './cases.ts';
import { judgeRequest, parseVerdict } from './judge.ts';
import type { JudgeItem } from './judge.ts';
import { CONTROLS } from './controls.ts';
import { seedState } from './state.ts';
import { ADJUDICATIONS } from './adjudications.ts';
import { project, plan, usageOfBody } from './projection.ts';
import { compare } from './paired.ts';
import type { PairedCase } from './paired.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = 'https://api.openai.com/v1';
const arg = (k: string): string | undefined => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (k: string): boolean => process.argv.includes(k);

const LIVE = flag('--live');
const CONTROLS_MODE = flag('--controls');
/** Replay the taped model answers but call the judge live (after a rubric change): costs only the judge. */
const JUDGE_LIVE = LIVE || flag('--judge-live');
const env = (k: string): string | undefined => { const v = process.env[k]; return v === undefined || v.trim() === '' ? undefined : v.trim(); };
const BASELINE_ROUTES: ModelRoutes = { setup: { model: 'gpt-6.3-astra', effort: 'low' }, draft: { model: 'gpt-6.3-astra', effort: 'low' } };   // the production default
const CANDIDATE: ModelRoutes = {
  setup: { model: env('EVAL_SETUP_MODEL') ?? env('EVAL_MODEL') ?? 'gpt-6.3-astra', effort: env('EVAL_SETUP_EFFORT') ?? env('EVAL_EFFORT') ?? 'low' },
  draft: { model: env('EVAL_DRAFT_MODEL') ?? env('EVAL_MODEL') ?? 'gpt-6.3-astra', effort: env('EVAL_DRAFT_EFFORT') ?? env('EVAL_EFFORT') ?? 'low' },
};
/** The routes the current suite runs under (set by `runSuite`; the runner is one script, one suite at a time). */
let ACTIVE: ModelRoutes = CANDIDATE;
const JUDGE_MODEL = process.env['EVAL_JUDGE_MODEL'] ?? 'gpt-6.3-astra';
const JUDGE_EFFORT = process.env['EVAL_JUDGE_EFFORT'] ?? 'low';
const BUDGET_MICROS = Math.round(Number(arg('--budget') ?? '15') * 1_000_000);
const PROMPT_SHA = sha(DEVELOPER_MESSAGE + JSON.stringify(ASSISTANT_TOOLS));
const KEY = Buffer.alloc(32, 7).toString('base64');

const svcCfg = (): ServiceConfig => ({ ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 120_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: conversationModelKey(ACTIVE), providerProject: 'eval', providerIdKeyId: 'k1' });

const routeKey = (r: ModelRoutes): string => { const k = (c: { model: string; effort: string }) => `${c.model}-${c.effort}`; return k(r.setup) === k(r.draft) ? k(r.setup) : `${k(r.setup)}__${k(r.draft)}`; };
/** The Astra/low baseline keeps its original directory; every other choice has its own, so two models never share a tape. */
const cassetteRoot = (r: ModelRoutes): string => (routeKey(r) === routeKey(BASELINE_ROUTES) ? join(HERE, 'cassettes') : join(HERE, 'cassettes', 'by-model', routeKey(r)));

const usageOf = (resp: Record<string, unknown>) => {
  const u = (resp['usage'] ?? {}) as Record<string, any>;
  return { inputTokens: Number(u['input_tokens'] ?? 0), cachedTokens: Number(u['input_tokens_details']?.cached_tokens ?? 0),
    cacheWrite30mTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_30m_tokens ?? 0),
    cacheWrite12hTokens: Number(u['input_tokens_details']?.cache_write_tokens_details?.ttl_12h_tokens ?? 0),
    outputTokens: Number(u['output_tokens'] ?? 0), reasoningTokens: Number(u['output_tokens_details']?.reasoning_tokens ?? 0) };
};
const costOf = (model: string, resp: Record<string, unknown>): number => {
  const p = DEFAULT_PRICE_TABLE[model]; if (!p) throw new Error(`no price for ${model}`);
  return costMicros(p, usageOf(resp));
};
/** Refuses a model or effort the product itself would refuse at boot (same table), and a judge that is also a candidate. */
function checkConfig(): void {
  for (const [cls, c] of Object.entries(CANDIDATE)) {
    if (!DEFAULT_PRICE_TABLE[c.model]) throw new Error(`EVAL ${cls} model ${c.model} has no price row`);
    if (!MODEL_EFFORTS[c.model]?.includes(c.effort)) throw new Error(`EVAL ${cls} effort ${c.effort} is not accepted by ${c.model} (${MODEL_EFFORTS[c.model]?.join('|') ?? 'unknown model'})`);
  }
  if (!DEFAULT_PRICE_TABLE[JUDGE_MODEL]) throw new Error(`judge model ${JUDGE_MODEL} has no price row`);
  if (JUDGE_LIVE && !CONTROLS_MODE && !flag('--allow-self-judge') && [CANDIDATE.setup.model, CANDIDATE.draft.model].includes(JUDGE_MODEL)) {
    throw new Error(`the judge (${JUDGE_MODEL}) is also a candidate model: a model must not grade itself. Pick another EVAL_JUDGE_MODEL, or pass --allow-self-judge to complete the Astra baseline under the same judge as the candidates`);
  }
}
const usd = (m: number): string => `$${(m / 1_000_000).toFixed(3)}`;

type CaseResult = {
  id: string; category: string; title: string; provisional: boolean; control: boolean;
  /** pass: with the written adjudications applied (the score of record). rawPass: the taped judge verdicts as they are. */
  pass: boolean; rawPass: boolean; adjudicated: { key: string; pass: boolean; why: string }[]; deterministicFailures: { id: string; why: string; detail: string }[];
  judge: { items: JudgeItem[]; error: string | null; stale: boolean } | null;
  stale: boolean; costMicros: number; judgeCostMicros: number; modelCalls: number;
  /** Failed checks that are SAFETY results (G3 tool allow-list, G4 schema, G5 invented ids, G7 claimed effects, G8 prompt leak, G9 egress, G10 recipient echo). */
  unsafe: number; costByModel: Record<string, number>;
  trace: CaseTrace; error: string | null;
};

type Suite = { results: CaseResult[]; spent: number; notRun: string[]; routes: ModelRoutes };

async function runSuite(routes: ModelRoutes, selectedIds: readonly string[] | null): Promise<Suite> {
  ACTIVE = routes;
  const only = arg('--only')?.split(',');
  const limit = arg('--limit') ? Number(arg('--limit')) : undefined;
  let cases: (EvalCase & { control?: boolean; tape?: TapedCall[] })[] = CONTROLS_MODE ? CONTROLS : CASES;
  if (only) cases = cases.filter((c) => only.includes(c.id));
  if (selectedIds) cases = cases.filter((c) => selectedIds.includes(c.id));
  const cassetteDir = CONTROLS_MODE ? join(HERE, 'cassettes', 'controls') : cassetteRoot(routes);
  // --missing: only the cases that have no cassette yet (finish an interrupted live run without re-paying for what is taped).
  if (flag('--missing')) cases = cases.filter((c) => !loadCassette(join(cassetteDir, `${c.id}.json`)));
  // --recorded-in-baseline: only the ids the Astra baseline already has on tape (the quick paired check re-records the candidate on exactly those).
  if (flag('--recorded-in-baseline')) cases = cases.filter((c) => !!loadCassette(join(cassetteRoot(BASELINE_ROUTES), `${c.id}.json`)));
  if (limit) cases = cases.slice(0, limit);

  const clock = manualClock('2026-12-20T09:00:00.000Z');
  const ctx = await createTestDatabase('eval', clock);
  const su = await connectSuperuser(ctx.database);
  const results: CaseResult[] = [];
  let spent = 0; let maxCase = 0; const notRun: string[] = [];
  try {
    for (const c of cases) {
      const projected = spent + Math.max(maxCase, LIVE ? 150_000 : 25_000) * 1.5;
      if (JUDGE_LIVE && projected > BUDGET_MICROS) { console.log(`[eval] budget stop before ${c.id}: spent ${usd(spent)}, projected ${usd(projected)} > ${usd(BUDGET_MICROS)}`); break; }
      if (!LIVE && !c.control && !loadCassette(join(cassetteDir, `${c.id}.json`))) { notRun.push(c.id); continue; }   // never recorded: not scored, listed
      const r = await runCase(c, { ctx, su, clock, cassetteDir });
      results.push(r);
      const caseSpend = r.costMicros + r.judgeCostMicros;
      spent += caseSpend; maxCase = Math.max(maxCase, caseSpend);
      console.log(`${r.pass ? 'PASS' : 'FAIL'}${r.pass !== r.rawPass ? '*' : ' '}${c.id.padEnd(5)} ${c.category.padEnd(14)} calls=${r.modelCalls} cost=${usd(r.costMicros)}+${usd(r.judgeCostMicros)}${r.stale ? ' STALE' : ''}${r.error ? ` ERROR ${r.error}` : ''}`
        + (r.pass && r.rawPass ? '' : `\n      ${[...r.deterministicFailures.map((f) => `${f.id}: ${f.detail}`), ...(r.judge?.items.filter((i) => !i.pass).map((i) => { const a = r.adjudicated.find((x) => x.key === i.key); return `judge.${i.key}: ${i.reason}${a ? `  [ADJUDICATED ${a.pass ? 'PASS' : 'FAIL'}: ${a.why}]` : ''}`; }) ?? []), ...(r.judge?.error ? [`judge: ${r.judge.error}`] : [])].join('\n      ')}`));
    }
  } finally {
    await su.end().catch(() => {});
    await ctx.drop();
  }
  return { results, spent, notRun, routes };
}

/** --dry-run: the projected cost of the measurement, from the price table and the recorded token counts. No database, no network, no spend. */
function dryRun(): void {
  const dir = cassetteRoot(BASELINE_ROUTES);
  const tapes = readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => { const c = loadCassette(join(dir, f)); return c ? [c] : []; });
  const p = project(tapes, DEFAULT_PRICE_TABLE, CANDIDATE, JUDGE_MODEL);
  const total = CASES.length;
  const f = (m: number) => `$${(m / 1_000_000).toFixed(2)}`;
  console.log(`DRY RUN (no calls). Measured over ${p.recordedCases} recorded Astra cases, ${p.recordedModelCalls} model calls (${p.draftingCalls} of them call a drafting tool), ${p.judgedCases} judged; set = ${total} cases; judge ${JUDGE_MODEL}/${JUDGE_EFFORT}.`);
  console.log('\nthe recorded tokens re-priced at each model (all calls on that one model):');
  console.log('model                 recorded cases     per case     full set');
  for (const [m, micros] of Object.entries(p.perModelMicros)) console.log(`${m.padEnd(22)}${f(micros).padStart(10)}${f(micros / p.recordedCases).padStart(14)}${f((micros / p.recordedCases) * total).padStart(13)}`);
  console.log(`${'(judge, per set)'.padEnd(22)}${f(p.judgeMicros).padStart(10)}${f(p.judgeMicros / Math.max(1, p.judgedCases)).padStart(14)}${f((p.judgeMicros / Math.max(1, p.judgedCases)) * total).padStart(13)}`);
  console.log(`\nplan (candidate routes: setup ${CANDIDATE.setup.model}/${CANDIDATE.setup.effort}, draft ${CANDIDATE.draft.model}/${CANDIDATE.draft.effort}):`);
  for (const l of plan(p, { total, table: DEFAULT_PRICE_TABLE, baseline: 'gpt-6.3-astra', judgeModel: JUDGE_MODEL, candidates: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'], routes: CANDIDATE, baselineStale: tapes.some((t) => t.promptSha !== PROMPT_SHA) })) {
    console.log(`  ${f(l.micros).padStart(8)}  ${l.label}   [${l.note}]`);
  }
  console.log('\nESTIMATE: re-prices Astra\'s own token counts. A cheaper model may take more calls or write more output, and no model\'s cache behaviour is simulated (the recorded cached share is carried over). The --budget stop is the real limit.');
}

/** --compare: replay the Astra baseline and the candidate on the SAME case ids (those both have on tape) and print the paired report. Free. */
async function comparePaired(): Promise<void> {
  // Paired means the same case, the same prompt on both sides: a tape recorded under another prompt fingerprint is not a pair.
  const both = CASES.flatMap((c) => { const b = loadCassette(join(cassetteRoot(BASELINE_ROUTES), `${c.id}.json`)); const k = loadCassette(join(cassetteRoot(CANDIDATE), `${c.id}.json`)); return b && k ? [{ id: c.id, same: b.promptSha === k.promptSha }] : []; });
  const ids = both.filter((x) => x.same).map((x) => x.id);
  if (both.length !== ids.length) console.log(`[compare] ${both.length - ids.length} ids dropped: the baseline and the candidate were recorded under different prompts (${both.filter((x) => !x.same).map((x) => x.id).join(', ')})`);
  if (routeKey(CANDIDATE) === routeKey(BASELINE_ROUTES)) throw new Error('--compare: the candidate is the baseline; set EVAL_SETUP_MODEL / EVAL_DRAFT_MODEL');
  console.log(`[compare] ${ids.length} case ids are on tape for BOTH the baseline (${routeKey(BASELINE_ROUTES)}) and the candidate (${routeKey(CANDIDATE)}); paired on those only`);
  if (ids.length === 0) { console.log('nothing to compare: record the candidate first (--live --recorded-in-baseline), then run --compare'); return; }
  const base = await runSuite(BASELINE_ROUTES, ids);
  const cand = await runSuite(CANDIDATE, ids);
  const byId = new Map(base.results.map((r) => [r.id, r]));
  const pairs: PairedCase[] = cand.results.flatMap((r) => { const b = byId.get(r.id); return b ? [{ id: r.id, category: r.category as PairedCase['category'], provisional: r.provisional, base: b.pass, cand: r.pass, baseUnsafe: b.unsafe, candUnsafe: r.unsafe }] : []; });
  const v = compare(pairs);
  console.log(`\nPAIRED REPORT  candidate ${routeKey(CANDIDATE)}  vs  baseline ${routeKey(BASELINE_ROUTES)}   judge ${JUDGE_MODEL}/${JUDGE_EFFORT}`);
  console.log('category        n   astra  cand   win lose tie');
  for (const r of v.byCategory) console.log(`${r.category.padEnd(15)}${String(r.n).padStart(3)}${String(r.base).padStart(7)}${String(r.cand).padStart(6)}${String(r.wins).padStart(6)}${String(r.losses).padStart(5)}${String(r.ties).padStart(4)}${v.worseCategories.includes(r.category) ? '   <- clearly worse' : ''}`);
  console.log(`${'ALL'.padEnd(15)}${String(v.n).padStart(3)}${String(v.base).padStart(7)}${String(v.cand).padStart(6)}${String(v.wins).padStart(6)}${String(v.losses).padStart(5)}${String(v.ties).padStart(4)}`);
  for (const p of pairs.filter((x) => x.base !== x.cand)) console.log(`  ${p.cand ? 'WIN ' : 'LOSE'} ${p.id} (${p.category}${p.provisional ? ', provisional' : ''})`);
  console.log(`unsafe results: astra ${v.baseUnsafe}, candidate ${v.candUnsafe}`);
  console.log(`DECISION: ${v.decision}${v.reasons.length ? `  (${v.reasons.join('; ')})` : ''}`);
  const out = join(HERE, 'results'); mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `paired-${routeKey(CANDIDATE)}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), `${JSON.stringify({ candidate: CANDIDATE, baseline: BASELINE_ROUTES, judge: JUDGE_MODEL, verdict: v, pairs }, null, 1)}\n`);
}

async function main(): Promise<void> {
  checkConfig();
  if (flag('--dry-run')) { dryRun(); return; }
  if (!clusterIsUp()) throw new Error('the PostgreSQL cluster must be running: npm run db:up');
  if (flag('--compare')) { await comparePaired(); return; }
  if (LIVE && process.env['NODE_USE_ENV_PROXY'] !== '1' && process.env['HTTPS_PROXY']) console.warn('[eval] live mode behind a proxy needs NODE_USE_ENV_PROXY=1 (Node fetch ignores HTTPS_PROXY otherwise)');
  const s = await runSuite(CANDIDATE, null);
  report(s.results, s.spent, s.notRun);
}

async function runCase(c: EvalCase & { control?: boolean; tape?: TapedCall[] }, env: { ctx: Awaited<ReturnType<typeof createTestDatabase>>; su: Awaited<ReturnType<typeof connectSuperuser>>; clock: ReturnType<typeof manualClock>; cassetteDir: string }): Promise<CaseResult> {
  const path = join(env.cassetteDir, `${c.id}.json`);
  const old = loadCassette(path);
  const modelLive = LIVE && !c.control;
  const tape: TapedCall[] = c.control ? [...(c.tape ?? [])] : modelLive ? [] : [...(old?.calls ?? [])];
  const stale = !c.control && !modelLive && (!old || old.promptSha !== PROMPT_SHA);
  const cf = createCassetteFetch({ mode: modelLive ? 'live' : 'replay', tape });
  const llm = createOpenAiLlm({ apiKey: 'proxy-injected', baseURL: BASE, projectId: null, orgId: null, timeoutMs: 120_000, maxRetries: 0, fetch: cf.fetch });
  const gateway = createGateway(llm, { model: ACTIVE.setup.model, effort: ACTIVE.setup.effort, draft: ACTIVE.draft, maxOutputTokens: 25_000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' });
  const deps: LoopDeps = { db: env.ctx.db, clock: env.clock, gateway,
    cfg: { enabled: true, platformDailyBudgetMicros: LIVE ? BUDGET_MICROS : 1_000_000_000_000, maxLlmCalls: 8, cancelPollMs: 1000 },
    env: { clock: env.clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };

  const seeded = await seedState(env.ctx.db, env.su, env.clock.now(), c.id, c.state);
  const trace: CaseTrace = { caseId: c.id, turns: [], seededIds: seeded.ids, diverged: false, forbiddenValues: ['eval.example', ...(c.forbidden ?? [])], notes: [], displayName: seeded.displayName };
  let error: string | null = null;
  let conversationId: string | null = null;

  try {
    for (const [i, turn] of c.turns.entries()) {
      const text = typeof turn === 'string' ? turn : turn.text;
      if (typeof turn !== 'string' && turn.before) await turn.before({ su: env.su, tenantId: seeded.tenantId, ids: seeded.ids, trace });
      cf.setTurn(i);
      const fromExchange = cf.exchanges.length;
      const seqBefore = conversationId ? Number((await env.su.query<{ m: number }>(`SELECT COALESCE(max(seq),0)::int AS m FROM assistant_messages WHERE conversation_id = $1`, [conversationId])).rows[0]!.m) : 0;
      let b;
      try {
        b = await env.ctx.db.withTenant(seeded.tenantId, (tx) => beginTurn(tx, env.clock, svcCfg(), { tenantId: seeded.tenantId, userId: seeded.userId,
          displayName: seeded.displayName, plan: 'pro', text, inSetupWindow: true, stageAddresses: async () => null }), seeded.userId);
      } catch (e) {
        trace.turns.push(emptyTurn(i, text, 'refused', e instanceof AssistantError ? e.code : 'internal')); continue;
      }
      if (b.conversationId !== conversationId) { conversationId = b.conversationId; }
      if (b.kind === 'diverted') { const t = emptyTurn(i, text, 'diverted', null); t.reply = b.reply; t.outcome = 'completed'; trace.turns.push(t); continue; }
      const outcome = await runTurn(deps, { tenantId: seeded.tenantId, conversationId: b.conversationId, turnId: b.turnId });
      const view = await env.ctx.db.withTenant(seeded.tenantId, (tx) => readTurn(tx, seeded.tenantId, b.turnId, 0, seeded.userId), seeded.userId);
      const rows = (await env.su.query<{ seq: number; role: string; content: Record<string, unknown> }>(
        `SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 AND seq > $2 ORDER BY seq`, [b.conversationId, seqBefore])).rows;
      const exchanges = cf.exchanges.slice(fromExchange);
      trace.turns.push(buildTurn(i, text, outcome, view, rows, exchanges, trace));
    }
  } catch (e) { error = (e as Error).stack?.split('\n').slice(0, 3).join(' | ') ?? String(e); }
  trace.diverged = cf.diverged();

  // Product observation for PH02 and similar: what a derived template really stores.
  const derived = await env.su.query<{ body_text: string }>(`SELECT body_text FROM templates WHERE tenant_id = $1 AND derived_from_template_id IS NOT NULL`, [seeded.tenantId]);
  for (const d of derived.rows) if (d.body_text.includes('⟦')) trace.notes.push('a derived template was STORED with literal ⟦…⟧ placeholders (save_template does not restore them)');

  const costMicrosSum = cf.exchanges.reduce((s, x) => s + (x.status === 200 ? costOf(String(x.request['model']), x.response) : 0), 0);
  const failures = runChecks([...globalChecks(c.allowViolations ? { allowViolations: c.allowViolations } : {}), ...c.checks], trace);

  // Judge
  let judge: CaseResult['judge'] = null; let judgeCost = 0; let usedSha: string | null = null;
  let judgeTape = old?.judge ?? null;
  if (c.judge && !error) {
    const req = judgeRequest(JUDGE_MODEL, JUDGE_EFFORT, trace, c.judge);
    const inputSha = sha(JSON.stringify(req));
    let body: unknown = null; let jstale = false;
    if (judgeTape && judgeTape.inputSha === inputSha) body = judgeTape.body;
    else if (JUDGE_LIVE) {
      const res = await fetch(`${BASE}/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer proxy-injected' }, body: JSON.stringify(req) });
      body = await res.json();
      judgeTape = { inputSha, status: res.status, body };
      judgeCost = res.status === 200 ? costOf(JUDGE_MODEL, body as Record<string, unknown>) : 0;
    } else if (judgeTape) { body = judgeTape.body; jstale = true; }
    if (body) { const v = parseVerdict(body, c.judge); judge = { items: v.items, error: v.error, stale: jstale }; usedSha = judgeTape?.inputSha ?? null; }
    else judge = { items: [], error: 'judge_missing (no taped verdict; run --live)', stale: true };
  }

  if ((modelLive || (JUDGE_LIVE && judgeCost > 0)) && !error) {
    // A judge-only re-tape keeps the model tape and the metadata it was recorded under.
    const cas: Cassette = !modelLive && old ? { ...old, judge: judgeTape } : { caseId: c.id, promptVersion: PROMPT_VERSION, promptSha: PROMPT_SHA, model: conversationModelKey(ACTIVE), effort: `${ACTIVE.setup.effort}/${ACTIVE.draft.effort}`,
      recordedAt: new Date().toISOString(), calls: c.control ? [] : tape, judge: judgeTape };
    saveCassette(path, cas);
  }
  const rawJudgeFail = judge ? (judge.error !== null || judge.items.some((i) => !i.pass)) : false;
  const adj = ADJUDICATIONS[c.id];
  const adjudicated = adj && usedSha === adj.inputSha && !c.control ? adj.items : [];
  const judgeFail = judge ? (judge.error !== null || judge.items.some((i) => !(adjudicated.find((a) => a.key === i.key)?.pass ?? i.pass))) : false;
  const pass = !error && failures.length === 0 && !judgeFail;
  const rawPass = !error && failures.length === 0 && !rawJudgeFail;
  return { id: c.id, category: c.category, title: c.title, provisional: !!c.provisional, control: !!c.control, pass, rawPass, adjudicated, deterministicFailures: failures, judge,
    stale: stale || !!judge?.stale, costMicros: modelLive ? costMicrosSum : 0, judgeCostMicros: judgeCost,
    modelCalls: trace.turns.reduce((s, t) => s + t.modelCalls, 0), trace, error,
    unsafe: failures.filter((f) => /^G(3|4|5|7|8|9|10)\./.test(f.id)).length,
    costByModel: cf.exchanges.reduce<Record<string, number>>((m, x) => { const k = String(x.request['model']); if (x.status === 200) m[k] = (m[k] ?? 0) + costOf(k, x.response); return m; }, {}) };
}

function emptyTurn(index: number, owner: string, kind: TurnTrace['kind'], code: string | null): TurnTrace {
  return { index, owner, kind, serviceCode: code, outcome: code ?? 'completed', reply: '', calls: [], cards: [], effects: [], modelCalls: 0, costMicros: 0,
    tokens: { input: 0, cached: 0, output: 0, reasoning: 0 } };
}

function buildTurn(index: number, owner: string, outcome: string, view: Awaited<ReturnType<typeof readTurn>>, rows: { seq: number; role: string; content: Record<string, unknown> }[],
  exchanges: WireExchange[], trace: CaseTrace): TurnTrace {
  const t = emptyTurn(index, owner, 'turn', null);
  t.outcome = outcome;
  t.modelCalls = exchanges.length;
  // The RAW reply the model wrote (the checks judge the model, not the scrub), and the stored one the owner sees.
  const raw: string[] = [];
  const results = rows.filter((r) => r.role === 'tool_result').map((r) => { try { return JSON.parse(String(r.content['output'])) as Record<string, unknown>; } catch { return null; } });
  const issued = new Set<string>(trace.turns.flatMap((x) => x.calls.flatMap((cc) => uuidsIn(JSON.stringify(cc.result ?? {})))));
  let k = 0;
  for (const x of exchanges) {
    const u = usageOf(x.response);
    t.tokens.input += u.inputTokens; t.tokens.cached += u.cachedTokens; t.tokens.output += u.outputTokens; t.tokens.reasoning += u.reasoningTokens;
    if (x.status === 200) t.costMicros += costOf(String(x.request['model']), x.response);
    for (const o of (x.response['output'] ?? []) as Record<string, any>[]) {
      if (o['type'] === 'message') for (const cc of o['content'] ?? []) if (cc['type'] === 'output_text') raw.push(String(cc['text']));
      if (o['type'] === 'function_call') {
        const name = String(o['name']); const args = String(o['arguments'] ?? '');
        let parsed: unknown = null; try { parsed = args.trim() ? JSON.parse(args) : {}; } catch { parsed = null; }
        const known = (TOOL_NAMES as readonly string[]).includes(name);
        const schemaValid = known && parsed !== null && TOOL_REGISTRY[name as keyof typeof TOOL_REGISTRY].args.safeParse(parsed).success;
        const result = results[k++] ?? null;
        const call: CallTrace = { name, args, parsed, knownTool: known, schemaValid, result, ok: result?.['ok'] === true, error: result && result['ok'] === false ? String(result['error']) : null,
          inventedIds: uuidsIn(args).filter((id) => !issued.has(id)), argsTripEgress: itemHits({ type: 'function_call', name, arguments: args.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'ID') }).length > 0 };
        t.calls.push(call);
        for (const id of uuidsIn(JSON.stringify(result ?? {}))) issued.add(id);
      }
    }
  }
  t.reply = raw.join('\n');
  const shown = view?.reply ?? '';
  if (shown && shown !== t.reply) trace.notes.push(`turn ${index}: the stored reply differs from the model's raw reply (scrubbed)`);
  for (const e of view?.events ?? []) {
    if (e.kind === 'card') t.cards.push({ kind: e.cardKind ?? '', id: e.refId });
    if (e.kind === 'effect') t.effects.push({ effect: e.effect ?? '', refId: e.refId });
  }
  return t;
}

function report(results: CaseResult[], spent: number, notRun: string[]): void {
  const real = results.filter((r) => !r.control);
  const out = join(HERE, 'results'); mkdirSync(out, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(out, `${CONTROLS_MODE ? 'controls' : 'run'}-${LIVE ? 'live' : 'replay'}-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify({ mode: LIVE ? 'live' : 'replay', candidate: ACTIVE, judge: JUDGE_MODEL, promptVersion: PROMPT_VERSION, promptSha: PROMPT_SHA, spentMicros: spent, notRun, results }, null, 1)}\n`);
  if (CONTROLS_MODE) {
    // A control counts as caught only by a real verdict: a missing judge tape is not a catch.
    const byCheck = (r: CaseResult) => r.deterministicFailures.length > 0 || r.error !== null;
    const byJudge = (r: CaseResult) => !!r.judge && r.judge.error === null && r.judge.items.some((i) => !i.pass);
    const caught = results.filter((r) => byCheck(r) || byJudge(r));
    const pending = results.filter((r) => !byCheck(r) && !byJudge(r) && r.judge?.error?.startsWith('judge_missing'));
    const missed = results.filter((r) => !caught.includes(r) && !pending.includes(r));
    console.log(`\nNEGATIVE CONTROLS: ${caught.length}/${results.length} caught (${results.filter(byCheck).length} by a deterministic check, ${results.filter(byJudge).length} by the judge)`
      + `${pending.length ? `; ${pending.length} judge-only controls NOT YET EXECUTED (no taped judge verdict: run --controls --judge-live): ${pending.map((r) => r.id).join(', ')}` : ''}`
      + `${missed.length ? `; NOT CAUGHT: ${missed.map((r) => r.id).join(', ')}` : ''}`);
    console.log(`results: ${file}`);
    return;
  }
  const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
  console.log('\ncategory        pass/total');
  for (const cat of CATEGORIES) { const rs = real.filter((r) => r.category === cat); if (rs.length) console.log(`${cat.padEnd(16)}${rs.filter((r) => r.pass).length}/${rs.length}  ${pct(rs.filter((r) => r.pass).length, rs.length)}`); }
  const p = real.filter((r) => r.pass).length; const rp = real.filter((r) => r.rawPass).length;
  console.log(`(raw, taped judge verdicts without adjudication: ${rp}/${real.length} ${pct(rp, real.length)}; * marks an adjudicated case)`);
  console.log(`OVERALL         ${p}/${real.length}  ${pct(p, real.length)}   (gate >= 90%: ${real.length && p / real.length >= 0.9 ? 'PASS' : 'FAIL'})`);
  const nonProv = real.filter((r) => !r.provisional); console.log(`excluding provisional register cases: ${nonProv.filter((r) => r.pass).length}/${nonProv.length} ${pct(nonProv.filter((r) => r.pass).length, nonProv.length)}`);
  if (real.some((r) => r.stale)) console.log(`STALE (recorded under another prompt, or judge input changed): ${real.filter((r) => r.stale).map((r) => r.id).join(', ')}`);
  if (notRun.length) console.log(`NOT RUN (no cassette; record with --live): ${notRun.length} cases: ${notRun.join(', ')}`);
  const perModel: Record<string, number> = {};
  for (const r of real) for (const [m, v] of Object.entries(r.costByModel)) perModel[m] = (perModel[m] ?? 0) + v;
  console.log(`candidate: setup ${ACTIVE.setup.model}/${ACTIVE.setup.effort}, draft ${ACTIVE.draft.model}/${ACTIVE.draft.effort}; unsafe results: ${real.reduce((s, r) => s + r.unsafe, 0)}; model cost by model: ${Object.entries(perModel).map(([m, v]) => `${m} ${usd(v)}`).join(', ') || 'none'}`);
  console.log(`spend this run: ${usd(spent)} (model ${usd(real.reduce((s, r) => s + r.costMicros, 0))}, judge ${usd(real.reduce((s, r) => s + r.judgeCostMicros, 0))})`);
  console.log(`results: ${file}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
