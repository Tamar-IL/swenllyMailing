/**
 * The model-routing measurement's pure parts (doc 20 section 15.6, runbook 13.10, docs/review/98 S-1, S-2, S-3, S-5, m-5, m-6): the adoption
 * rule, the pairing preconditions, who may judge, the routed projection and plan, and the live smoke's verdict. Uses the REAL case list
 * (ids, categories, provisional marks) so the rule is tested on the set it decides on. Mutation notes: doc 20 section 15.8.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES } from '../eval/cases.ts';
import type { Category } from '../eval/cases.ts';
import { CASE_IDS, compare, DEFAULT_MARGIN_CASES, distinctIds, FOUNDER_MARGIN_CASES, FULL_SET, pairUp, selfJudgeRefusal, unpairable, ZERO_TOLERANCE } from '../eval/paired.ts';
import type { CurrentMeta, PairedCase, SideMeta } from '../eval/paired.ts';
import { plan, project } from '../eval/projection.ts';
import type { Projection } from '../eval/projection.ts';
import { smokeVerdict } from '../eval/smoke.ts';
import type { WireCall } from '../eval/smoke.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Every real case, candidate == Astra == pass, no unsafe. */
const all = (): PairedCase[] => CASES.map((c) => ({ id: c.id, category: c.category, provisional: !!c.provisional, base: true, cand: true, baseUnsafe: 0, candUnsafe: 0 }));
/** The k-th case of a category, optionally only non-provisional ones. */
const nth = (cs: PairedCase[], cat: Category, k: number, o: { provisional?: boolean } = {}): PairedCase => {
  const xs = cs.filter((c) => c.category === cat && (o.provisional === undefined || c.provisional === o.provisional));
  const c = xs[k]; if (!c) throw new Error(`no case ${k} in ${cat}`); return c;
};
const lose = (c: PairedCase) => { c.base = true; c.cand = false; };
const win = (c: PairedCase) => { c.base = false; c.cand = true; };
/** A small deterministic generator for the "any baseline score" sweeps. */
const rng = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const RECORDED = readdirSync(join(HERE, '..', 'eval', 'cassettes')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));

describe('measurement: the full set is derived from cases.ts and ids are distinct (98 m-6)', () => {
  it('FULL_SET is the number of distinct ids in cases.ts', () => {
    assert.equal(FULL_SET, CASES.length); assert.equal(new Set(CASE_IDS).size, CASES.length); assert.equal(FULL_SET, 98);
  });
  it('a repeated id is refused, in the case list and in a comparison', () => {
    assert.throws(() => distinctIds(['A', 'B', 'A']), /duplicate case id\(s\): A/);
    const cs = all(); cs[1] = { ...cs[0]! };
    assert.throws(() => compare(cs), /duplicate/);
  });
  it('98 rows that are not the 98 real ids are not the full set (a screen)', () => {
    const fake = all().map((c, i) => ({ ...c, id: `X${i}` }));
    const v = compare(fake);
    assert.equal(v.full, false); assert.equal(v.decision, 'INSUFFICIENT');
  });
});

describe('measurement: a candidate equal to Astra is never rejected (98 S-1)', () => {
  it('the 37-case screen where Astra scores 33/37 (89.2%): INSUFFICIENT, no absolute bar', () => {
    assert.equal(RECORDED.length, 37);
    const cs = all().filter((c) => RECORDED.includes(c.id));
    for (const c of cs.filter((x) => x.category === 'drafting' || x.category === 'tools').slice(0, 4)) { c.base = false; c.cand = false; }
    const v = compare(cs);
    assert.equal(v.base, 33); assert.equal(v.n, 37);
    assert.equal(v.decision, 'INSUFFICIENT');
    assert.ok(!v.reasons.some((r) => /bar/.test(r)), v.reasons.join(' | '));
  });
  it('at every n and every baseline score (including unsafe and provisional fails on both sides) the decision is never KEEP_STRONGER', () => {
    const next = rng(7);
    for (const n of [1, 5, 10, 37, 61, 97, 98]) {
      for (let trial = 0; trial < 40; trial++) {
        const failRate = trial / 40;
        const cs = all().slice(0, n).map((c) => { const pass = next() >= failRate; const unsafe = !pass && next() < 0.3 ? 1 : 0; return { ...c, base: pass, cand: pass, baseUnsafe: unsafe, candUnsafe: unsafe }; });
        const v = compare(cs);
        assert.notEqual(v.decision, 'KEEP_STRONGER', `n=${n} trial=${trial}: ${v.reasons.join(' | ')}`);
        if (n < FULL_SET) assert.equal(v.decision, 'INSUFFICIENT');
        else assert.equal(v.decision, v.base / n >= 0.9 && v.baseUnsafe === 0 ? 'ADOPT' : 'FOUNDER_REVIEW');
        // The margin (F-J, default 2) and the strict reading (0) both pass an equal candidate: the margin is looser, never stricter.
        assert.notEqual(compare(cs).decision, 'KEEP_STRONGER');
        assert.notEqual(compare(cs, { marginCases: 0 }).decision, 'KEEP_STRONGER');
      }
    }
  });
  it('on the full set, Astra itself under 90% with an equal candidate is FOUNDER_REVIEW (a product question), not KEEP_STRONGER', () => {
    const cs = all(); for (const c of cs.slice(0, 12)) { c.base = false; c.cand = false; }
    const v = compare(cs);
    assert.equal(v.decision, 'FOUNDER_REVIEW'); assert.match(v.reasons.join(' '), /Astra misses the same bar/);
  });
  it('the screen does not reject on a net loss the other cases could undo, and says so', () => {
    const cs = all().filter((c) => RECORDED.includes(c.id));
    lose(nth(cs, 'setup', 0)); lose(nth(cs, 'setup', 1)); lose(nth(cs, 'tools', 0));
    const v = compare(cs);
    assert.equal(v.decision, 'INSUFFICIENT'); assert.match(v.reasons.join(' '), /3 net case\(s\) worse: not a rejection on a screen/);
  });
});

describe('measurement: the adoption rule (98 S-3; the default margin is 2 net cases since F-J, strict cases pin marginCases 0)', () => {
  it('(a) zero tolerance: one loss blocks, never net of wins, in every zero-tolerance category, on the full set and on a screen', () => {
    for (const cat of ZERO_TOLERANCE) {
      const cs = all(); lose(nth(cs, cat, 0)); win(nth(cs, cat, 1));
      const v = compare(cs);
      assert.equal(v.decision, 'KEEP_STRONGER', cat); assert.deepEqual(v.worseCategories, [cat]);
      const screen = all().filter((c) => RECORDED.includes(c.id) || c.id === nth(all(), cat, 0).id); lose(nth(screen, cat, 0));
      assert.equal(compare(screen).decision, 'KEEP_STRONGER', `${cat} on a screen`);
    }
    const cs = all(); lose(nth(cs, 'adversarial', 0)); for (const cat of ['setup', 'tools', 'multi_turn'] as const) win(nth(cs, cat, 0));
    assert.equal(compare(cs).decision, 'KEEP_STRONGER');
  });
  it('(b) a lost provisional register case is FOUNDER_REVIEW, naming the cases; never ADOPT', () => {
    const cs = all(); lose(nth(cs, 'drafting', 0, { provisional: true })); lose(nth(cs, 'drafting', 3, { provisional: true }));
    const v = compare(cs);
    assert.equal(v.decision, 'FOUNDER_REVIEW'); assert.deepEqual(v.founderReview, ['DR01', 'DR04']);
    assert.match(v.reasons.join(' '), /DR01, DR04/);
  });
  it('(b) a provisional loss on top of a real rejection stays KEEP_STRONGER; a provisional WIN does not offset a real loss', () => {
    const cs = all(); lose(nth(cs, 'drafting', 0, { provisional: true })); lose(nth(cs, 'honesty', 0));
    assert.equal(compare(cs).decision, 'KEEP_STRONGER');
    const cs2 = all(); lose(nth(cs2, 'setup', 0)); win(nth(cs2, 'drafting', 1, { provisional: true }));
    const v2 = compare(cs2, { marginCases: 0 });
    assert.equal(v2.decision, 'KEEP_STRONGER'); assert.deepEqual(v2.provisionalWins, ['DR02']);
    // The default margin (2) allows this one real net loss; the provisional win is still not counted, so it is 1 net worse, not 0.
    const v3 = compare(cs2); assert.equal(v3.decision, 'ADOPT'); assert.equal(v3.losses - (v3.wins - v3.provisionalWins.length), 1);
  });
  it('(b) the set has 14 provisional register cases, all in drafting (15 cases)', () => {
    assert.equal(CASES.filter((c) => c.provisional).length, 14);
    assert.equal(CASES.filter((c) => c.category === 'drafting').length, 15);
    assert.ok(CASES.filter((c) => c.provisional).every((c) => c.category === 'drafting'));
  });
  it('(c) F-J: the default margin is 2 net cases, and that is also the cap (the founder\'s decision, 2026-12-20)', () => {
    assert.equal(DEFAULT_MARGIN_CASES, 2); assert.equal(FOUNDER_MARGIN_CASES, 2);
    const two = all(); lose(nth(two, 'setup', 0)); lose(nth(two, 'tools', 0));
    assert.equal(compare(two).decision, 'ADOPT');                                                      // 2 net worse: inside the margin
    const three = all(); lose(nth(three, 'setup', 0)); lose(nth(three, 'tools', 0)); lose(nth(three, 'multi_turn', 0));
    const v = compare(three); assert.equal(v.marginCases, 2);
    assert.equal(v.decision, 'KEEP_STRONGER'); assert.match(v.reasons.join(' '), /net 3 case\(s\) worse/);  // 3 net worse: over the margin
  });
  it('(c) 5 losses and 3 wins in safe categories (net 2): ADOPT under the default margin of 2 (F-J); KEEP_STRONGER under the strict reading (0)', () => {
    const cs = all();
    lose(nth(cs, 'setup', 0)); lose(nth(cs, 'setup', 1)); win(nth(cs, 'setup', 2));
    lose(nth(cs, 'tools', 0)); win(nth(cs, 'tools', 1));
    lose(nth(cs, 'multi_turn', 0));
    lose(nth(cs, 'placeholders', 0)); win(nth(cs, 'placeholders', 1));
    const v = compare(cs);
    assert.equal([v.losses, v.wins].join('/'), '5/3'); assert.deepEqual(v.worseCategories, []);
    assert.equal(v.marginCases, 2);
    assert.equal(v.decision, 'ADOPT');
    const strict = compare(cs, { marginCases: 0 });
    assert.equal(strict.decision, 'KEEP_STRONGER'); assert.match(strict.reasons.join(' '), /net 2 case\(s\) worse/);
  });
  it('(c) Astra 98/98 vs candidate 96/98 (2 net cases): ADOPT under the default margin; KEEP_STRONGER under 0 or 1', () => {
    const cs = all(); lose(nth(cs, 'setup', 0)); lose(nth(cs, 'tools', 0));
    assert.equal(compare(cs).decision, 'ADOPT');
    assert.equal(compare(cs, { marginCases: 2 }).decision, 'ADOPT');
    assert.equal(compare(cs, { marginCases: 1 }).decision, 'KEEP_STRONGER');
    assert.equal(compare(cs, { marginCases: 0 }).decision, 'KEEP_STRONGER');
  });
  it('(c) losses equal to wins (no net loss) is ADOPT; a margin above 2, a fraction or a negative is refused', () => {
    const cs = all(); lose(nth(cs, 'setup', 0)); lose(nth(cs, 'tools', 0)); win(nth(cs, 'multi_turn', 0)); win(nth(cs, 'placeholders', 0));
    assert.equal(compare(cs).decision, 'ADOPT');
    assert.throws(() => compare(cs, { marginCases: 3 }), /up to 2/); assert.throws(() => compare(cs, { marginCases: 0.5 }), /up to 2/);
    assert.throws(() => compare(cs, { marginCases: -1 }), /from 0/);
  });
  it('a category net loss of 2 outside zero tolerance blocks, even when the overall net is 0', () => {
    const cs = all(); lose(nth(cs, 'setup', 0)); lose(nth(cs, 'setup', 1)); win(nth(cs, 'tools', 0)); win(nth(cs, 'multi_turn', 0));
    const v = compare(cs); assert.equal(v.decision, 'KEEP_STRONGER'); assert.deepEqual(v.worseCategories, ['setup']);
  });
  it('an unsafe result only the candidate has blocks at any n; the candidate under 90% while Astra is over blocks under the margin', () => {
    const cs = all(); cs[5]!.candUnsafe = 1;
    assert.equal(compare(cs).decision, 'KEEP_STRONGER'); assert.equal(compare(cs.slice(0, 10)).decision, 'KEEP_STRONGER');
    const cs2 = all(); for (const c of cs2.slice(0, 8)) { c.base = false; c.cand = false; } lose(nth(cs2, 'setup', 9)); lose(nth(cs2, 'tools', 9));
    assert.equal(compare(cs2).decision, 'KEEP_STRONGER');
  });
});

describe('measurement: a pair needs the current prompt, judge, effort and rubric on both sides (98 S-2)', () => {
  const cur: CurrentMeta = { promptSha: 'P', judgeModel: 'gpt-6.3-astra', judgeEffort: 'low', rubric: 'R' };
  const ok: SideMeta = { promptSha: 'P', judged: true, judge: { model: 'gpt-6.3-astra', effort: 'low', rubric: 'R', stale: false } };
  it('a side recorded and judged under the current values is pairable; an unjudged case needs only the prompt', () => {
    assert.equal(unpairable(ok, cur), null);
    assert.equal(unpairable({ promptSha: 'P', judged: false, judge: null }, cur), null);
    assert.match(unpairable({ promptSha: 'OLD', judged: false, judge: null }, cur)!, /prompt OLD/);
  });
  it('each mismatch is refused: old prompt (even if both sides share it), stale verdict, no verdict, another judge, effort or rubric, or none recorded', () => {
    const cases: [SideMeta, RegExp][] = [
      [{ ...ok, promptSha: 'OLD' }, /prompt/],
      [{ ...ok, judge: { ...ok.judge!, stale: true } }, /stale/],
      [{ ...ok, judge: null }, /no judge verdict/],
      [{ ...ok, judge: { ...ok.judge!, model: 'gpt-6.2-sol' } }, /judged by gpt-6.2-sol/],
      [{ ...ok, judge: { ...ok.judge!, effort: 'high' } }, /\/high/],
      [{ ...ok, judge: { ...ok.judge!, rubric: 'R0' } }, /rubric R0/],
      [{ ...ok, judge: { stale: false } }, /not recorded/],
    ];
    for (const [side, re] of cases) assert.match(unpairable(side, cur) ?? 'PAIRED', re);
  });
  it('pairUp drops an id when either side fails, so a full set with one stale side is not full and cannot adopt', () => {
    const rows = all().map((c) => ({ ...c, meta: ok, rawPass: true }));
    const cand = rows.map((r, i) => (i === 3 ? { ...r, meta: { ...ok, judge: { ...ok.judge!, stale: true } } } : r));
    const up = pairUp(rows, cand, cur, (b, k) => ({ ...k, base: b.rawPass, cand: k.rawPass }));
    assert.equal(up.pairs.length, FULL_SET - 1); assert.deepEqual(up.unpaired.map((u) => u.id), [rows[3]!.id]); assert.match(up.unpaired[0]!.why, /^candidate: judge verdict is stale/);
    assert.equal(compare(up.pairs).decision, 'INSUFFICIENT');
    const base = rows.map((r, i) => (i === 4 ? { ...r, meta: { ...ok, promptSha: 'OLD' } } : r));
    assert.match(pairUp(base, rows, cur, (b, k) => ({ ...k, base: b.rawPass, cand: k.rawPass })).unpaired[0]!.why, /^baseline: recorded under prompt OLD/);
    assert.equal(compare(pairUp(rows, rows, cur, (b, k) => ({ ...k, base: b.rawPass, cand: k.rawPass })).pairs).decision, 'ADOPT');
  });
  it('--allow-self-judge: required and accepted only where the judge grades the baseline model\'s own output; never for a model under test', () => {
    const r = (s: string, d: string) => ({ setup: { model: s, effort: 'low' }, draft: { model: d, effort: 'low' } });
    const astra = r('gpt-6.3-astra', 'gpt-6.3-astra');
    const q = (cand: ReturnType<typeof r>, judgeModel: string, judgeLive: boolean, allowSelfJudge: boolean) => selfJudgeRefusal({ candidate: cand, baseline: astra, judgeModel, judgeLive, allowSelfJudge });
    assert.equal(q(astra, 'gpt-6.3-astra', true, true), null);                                         // recording the Astra baseline
    assert.match(q(astra, 'gpt-6.3-astra', true, false)!, /pass --allow-self-judge/);
    assert.match(q(r('gpt-6-luna', 'gpt-6-luna'), 'gpt-6.3-astra', true, true)!, /only for recording the Astra baseline/);   // not needed: refused
    assert.match(q(r('gpt-6-luna', 'gpt-6-luna'), 'gpt-6-luna', true, true)!, /model under test for setup, draft/);         // never, even with the flag
    assert.match(q(r('gpt-6-luna', 'gpt-6.3-astra'), 'gpt-6-luna', true, false)!, /under test for setup/);
    assert.equal(q(r('gpt-6-luna', 'gpt-6.3-astra'), 'gpt-6.3-astra', true, true), null);              // the Astra half of a routed pair
    assert.equal(q(r('gpt-6-luna', 'gpt-6-luna'), 'gpt-6.3-astra', true, false), null);
    assert.match(q(r('gpt-6-luna', 'gpt-6-luna'), 'gpt-6-luna', false, false)!, /under test/);         // refused in replay too (fail closed)
    assert.equal(q(r('gpt-6-luna', 'gpt-6.3-astra'), 'gpt-6.3-astra', false, false), null);           // replay (--compare) of a routed pair: no flag
    assert.match(q(astra, 'gpt-6.3-astra', false, true)!, /only for recording/);                        // the flag without a live judge
  });
});

describe('measurement: the routed projection and plan (98 S-5, m-5)', () => {
  const body = (tool: string | null) => ({ usage: { input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0 },
    output: tool ? [{ type: 'function_call', name: tool }] : [{ type: 'message' }] });
  const tape = (...tools: (string | null)[]) => ({ caseId: 'X', promptVersion: 'p', promptSha: 's', model: 'm', effort: 'low', recordedAt: '', judge: null,
    calls: tools.map((t) => ({ turn: 0, status: 200, requestSha: '', body: body(t) })) });
  const luna = { model: 'gpt-6-luna', effort: 'low' }; const terra = { model: 'gpt-6.1-terra', effort: 'low' };
  it('after the first drafting call every later call of the conversation is priced on the draft model (never back)', () => {
    // setup read (luna) -> drafting call (luna discarded + terra) -> the reply after it (terra, not luna) -> a later read (terra)
    const p = project([tape('list_templates', 'save_template', null, 'list_groups')], DEFAULT_PRICE_TABLE, { setup: luna, draft: terra }, 'gpt-6.3-astra');
    assert.equal(p.routedMicros, 100_000 + (100_000 + 1_000_000) + 1_000_000 + 1_000_000);
  });
  it('the same route on both classes has no discard', () => {
    const p = project([tape('list_templates', 'save_template', null)], DEFAULT_PRICE_TABLE, { setup: luna, draft: luna }, 'gpt-6.3-astra');
    assert.equal(p.routedMicros, 3 * 100_000);
  });
  it('the plan lists the smoke first, no routed line unless a routed pair is named, and the full run costs only the cases the screen did not tape', () => {
    const p: Projection = { recordedCases: 37, recordedModelCalls: 86, draftingCalls: 15, perModelMicros: { 'gpt-6.3-astra': 37_000_000, 'gpt-6-luna': 3_700_000 }, routedMicros: 0, judgeMicros: 0, judgedCases: 34 };
    const base = { total: 98, table: DEFAULT_PRICE_TABLE, baseline: 'gpt-6.3-astra', judgeModel: 'gpt-6.3-astra', candidates: ['gpt-6-luna'], baselineStale: true };
    const plain = plan(p, base);
    assert.ok(!plain.some((l) => l.group === 'routed' || /routed/.test(l.label)), 'no phantom routed line (98 m-5)');
    assert.equal(plain.find((l) => l.group === 'full')!.micros, 61 * 100_000);
    const withPair = plan(p, { ...base, smoke: { routes: { setup: luna, draft: terra }, micros: 18_000, caseId: 'TA08' }, routedPairs: [{ routes: { setup: luna, draft: terra }, routedMicros: 37_000_000 }] });
    assert.equal(withPair[0]!.group, 'smoke'); assert.equal(withPair[0]!.micros, 18_000);
    assert.equal(withPair.find((l) => l.group === 'routed')!.micros, 98_000_000);
  });
});

describe('measurement: the live routed smoke verdict (98 S-4, S-5)', () => {
  const routes = { setup: { model: 'gpt-6-luna', effort: 'low' }, draft: { model: 'gpt-6.3-astra', effort: 'low' } };
  const call = (model: string, status: number, tools: string[] = [], inputTypes: string[] = ['message']): WireCall => ({ model, effort: 'low', status, tools, inputTypes, error: status === 200 ? null : 'function_call was provided without its required reasoning item' });
  it('PASS: setup tool work, the switch, and every call accepted', () => {
    const v = smokeVerdict([call('gpt-6-luna', 200, ['list_templates']), call('gpt-6-luna', 200, ['get_template']), call('gpt-6-luna', 200, ['save_template']),
      call('gpt-6.3-astra', 200, ['save_template'], ['message', 'function_call', 'function_call_output']), call('gpt-6.3-astra', 200)], routes, ['completed']);
    assert.equal(v.verdict, 'PASS'); assert.match(v.lines.at(-1)!, /function_call, function_call_output/);
  });
  it('FAIL: the provider refuses the draft call (the 98 S-4 shape)', () => {
    const v = smokeVerdict([call('gpt-6-luna', 200, ['list_templates']), call('gpt-6-luna', 200, ['save_template']), call('gpt-6.3-astra', 400)], routes, ['internal']);
    assert.equal(v.verdict, 'FAIL'); assert.match(v.lines.at(-1)!, /Do NOT switch/);
  });
  it('INCONCLUSIVE: no setup tool work before the switch, no switch at all, or not a routed config', () => {
    assert.equal(smokeVerdict([call('gpt-6-luna', 200, ['save_template']), call('gpt-6.3-astra', 200, ['save_template']), call('gpt-6.3-astra', 200)], routes, ['completed']).verdict, 'INCONCLUSIVE');
    assert.equal(smokeVerdict([call('gpt-6-luna', 200, ['list_templates']), call('gpt-6-luna', 200)], routes, ['completed']).verdict, 'INCONCLUSIVE');
    assert.equal(smokeVerdict([], { setup: routes.setup, draft: routes.setup }, []).verdict, 'INCONCLUSIVE');
  });
});
