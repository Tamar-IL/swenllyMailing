/**
 * FT-2 Phase 4 fix round (review 82, H-1 / H-2 / L-2): the PII detector against hostile forms, a false-positive corpus,
 * property tests of the redact / tokenise / scrub invariants, and the one-map token API. Both the gate input path
 * (detectPii / hasPii) and the egress tripwire (egressHits) are driven by the same table.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectPii, hasPii, normalise } from '../../src/domain/assistant/piiDetect.ts';
import { redactText, egressHits, scrubItem } from '../../src/domain/assistant/egressGuard.ts';
import { tokenise, tokeniseFields, restore, restoreFields, refuseContacts } from '../../src/domain/assistant/piiTokens.ts';
import type { ResponsesParams } from '../../src/ports/llm.ts';

const kinds = (s: string): string[] => detectPii(s).map((x) => x.kind);
const params = (input: unknown[]): ResponsesParams => ({ input, tools: [] } as unknown as ResponsesParams);
const asUser = (text: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const asOutput = (text: string) => ({ type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ ok: true, subject: text }) });
const asModel = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const asArgs = (text: string) => ({ type: 'function_call', call_id: 'c2', name: 'update_draft', arguments: JSON.stringify({ subject: text }) });

const PHONES: [string, string][] = [
  ['plain', '0501234567'], ['hyphens', '050-123-4567'], ['spaces', '050 123 4567'], ['parens', '(050) 123-4567'],
  ['plus 972', '+972-50-123-4567'], ['00972', '00972501234567'],
  ['en dash', '050–1234567'], ['em dash', '050—123—4567'], ['maqaf', '050־1234567'], ['minus sign U+2212', '050−123−4567'],
  ['non-breaking hyphen U+2011', '050‑123‑4567'], ['figure dash U+2012', '050‒123‒4567'], ['fullwidth hyphen', '050－123－4567'],
  ['small hyphen', '050﹣123﹣4567'], ['slash', '050/1234567'], ['backslash', '050\\1234567'], ['underscore', '050_123_4567'],
  ['pipe', '050|123|4567'], ['middle dot', '050·123·4567'], ['bullet', '050•123•4567'], ['comma between digits', '050,123,4567'],
  ['newlines', '050\n123\n4567'], ['tabs', '050\t123\t4567'], ['no-break spaces', '050\u00a0123\u00a04567'],
  ['Arabic-Indic', '٠٥٠-١٢٣٤٥٦٧'], ['Extended Arabic-Indic', '۰۵۰۱۲۳۴۵۶۷'], ['Devanagari', '०५०१२३४५६७'], ['fullwidth', '０５０１２３４５６７'],
  ['mathematical bold (astral)', '𝟎𝟓𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕'], ['mathematical double-struck (astral)', '𝟘𝟝𝟘-𝟙𝟚𝟛𝟜𝟝𝟞𝟟'], ['mathematical monospace (astral)', '𝟶𝟻𝟶 𝟷𝟸𝟹𝟺𝟻𝟼𝟽'],
  ['circled digits', '⓪⑤⓪①②③④⑤⑥⑦'], ['superscript digits', '⁰⁵⁰¹²³⁴⁵⁶⁷'],
  ['zero-width spaces', '0\u200b5\u200b0 1234567'], ['zero-width joiner and BOM', '05\u200d0\ufeff1234567'], ['soft hyphen', '050\u00ad123\u00ad4567'],
  ['combining underline', '0\u03325\u03320\u03321\u03322\u03323\u03324\u03325\u03326\u03327\u0332'],
  ['keycap emoji', '0\ufe0f\u20e35\ufe0f\u20e30\ufe0f\u20e31\ufe0f\u20e32\ufe0f\u20e33\ufe0f\u20e34\ufe0f\u20e35\ufe0f\u20e36\ufe0f\u20e37\ufe0f\u20e3'],
  ['Hebrew word for dot between groups', '050 נקודה 1234567'],
  ['mixed scripts and separators', '٠5𝟎‑1٢3/4_5·67'],
  // Review 84 N-2 / 85 m10: any one or two symbols between digits once the chain holds 9, dingbat digits, blank fillers, 10-12 digits.
  ['asterisks', '050*123*4567'], ['colons', '050:123:4567'], ['semicolon', '050;1234567'], ['tilde', '050~1234567'], ['equals', '050=1234567'],
  ['apostrophes', "050'123'4567"], ['right quote and space', '050’ 1234567'], ['right double quotes', '050”123”4567'], ['two symbols', '050**1234567'],
  ['dingbat negative circled', '⓿❺⓿❶❷❸❹❺❻❼'], ['dingbat sans-serif circled', '⓿➎⓿➀➁➂➃➄➅➆'], ['dingbat sans-serif negative circled', '⓿➏⓿➊➋➌➍➎➏➐'], ['double circled', '⓿⓹⓿⓵⓶⓷⓸⓹⓺⓻'],
  ['negative circled 11-20', '⓿⓹⓿⓫⓬⓭⓮'],
  ['Hangul filler U+3164', '0\u31645\u31640 1234567'], ['Braille blank U+2800', '050\u28001234567'], ['Hangul choseong filler U+115F', '05\u115f01234567'],
  ['Hangul jungseong filler U+1160', '05\u11600 1234567'], ['halfwidth Hangul filler U+FFA0', '050\uffa01234567'],
  ['US number, spaces', '212 555 1234'], ['US number, hyphens, country code', '1-212-555-1234'], ['UK number', '44 20 7946 0958'], ['bare 12-digit run', '123456789012'], ['bare 10-digit run', '2125551234'],
];
const EMAILS: [string, string][] = [
  ['plain', 'moshe@gmail.com'], ['spaced both sides', 'moshe @ gmail.com'], ['space after', 'moshe@ gmail.com'], ['space before', 'moshe @gmail.com'],
  ['fullwidth', 'ｍｏｓｈｅ＠ｇｍａｉｌ．ｃｏｍ'], ['small commercial at', 'moshe﹫gmail.com'], ['(at)', 'moshe(at)gmail.com'], ['(at) spaced', 'moshe (at) gmail (dot) com'],
  ['[at]', 'moshe[at]gmail[dot]com'], ['{at}', 'moshe{at}gmail.com'], ['at and dot words', 'moshe at gmail dot com'], ['AT DOT upper', 'MOSHE AT GMAIL DOT COM'],
  ['at and a dotted domain', 'moshe at gmail.com'], ['Hebrew שטרודל and נקודה', 'משה שטרודל gmail נקודה com'], ['שטרודל, dotted domain', 'moshe שטרודל gmail.com'],
  ['percent-encoded', 'moshe%40gmail.com'], ['percent-encoded dot', 'moshe@gmail%2Ecom'], ['HTML entity', 'moshe&#64;gmail.com'], ['hex HTML entity', 'moshe&#x40;gmail.com'],
  ['zero-width inside', 'mo\u200bshe@gm\u200bail.com'], ['astral letters', '𝐦𝐨𝐬𝐡𝐞@gmail.com'], ['digits in local part', '0501234567@gmail.com'],
  ['mixed obfuscation', 'moshe%40gmail (dot) com'],
  ['-at- (84 N-2)', 'moshe-at-gmail.com'], ['_at_ (84 N-2)', 'moshe_at_gmail.com'], ['spaces round the dot', 'moshe @ gmail . com'], ['spaces round the dot, no spaced @', 'moshe@gmail . com'],
  ['(at) and a spaced dot', 'moshe (at) gmail . com'], ['two spaced dots', 'moshe@gmail . co . il'],
  ['letter by letter', 'm o s h e @ g m a i l . c o m'], ['letter by letter, tight @', 'm o s h e@g m a i l . c o m'],
];
const NOT_FLAGGED_TEXT = 'שלום, אפשר לשלוח את זה מחר בבוקר?';

describe('detectPii: hostile forms (H-1)', () => {
  for (const [label, v] of PHONES) {
    it(`phone, ${label}`, () => {
      assert.ok(kinds(`צרו קשר ${v} בבקשה`).length > 0, 'gate: detectPii');
      assert.ok(hasPii(v), 'hasPii');
      for (const [where, mk] of [['owner message', asUser], ['tool result', asOutput], ['model message', asModel], ['tool arguments', asArgs]] as const) {
        assert.ok(egressHits(params([mk(`צרו קשר ${v}`)])).length > 0, `egress: ${where}`);
      }
    });
  }
  for (const [label, v] of EMAILS) {
    it(`email, ${label}`, () => {
      assert.ok(kinds(`כתבו ל ${v} בבקשה`).includes('email'), 'gate: detectPii');
      assert.ok(hasPii(v), 'hasPii');
      for (const [where, mk] of [['owner message', asUser], ['tool result', asOutput], ['model message', asModel], ['tool arguments', asArgs]] as const) {
        assert.ok(egressHits(params([mk(`כתבו ל ${v}`)])).length > 0, `egress: ${where}`);
      }
    });
  }
  it('a contact detail used as an object key, or as a label value, is caught by the tripwire', () => {
    assert.equal(egressHits(params([{ type: 'function_call_output', call_id: 'c', output: JSON.stringify({ '0501234567': 1 }) }])).length, 1);
    assert.equal(egressHits(params([{ type: 'function_call', call_id: 'c', name: 'x', arguments: JSON.stringify({ 'a@b.co': 1 }) }])).length, 1);
    assert.equal(egressHits(params([{ type: 'mystery', '050-1234567': 'x' }])).length, 1);
    for (const v of ['0501234567', 'moshe at gmail dot com', 'moshe%40gmail.com', '050־1234567']) {
      assert.equal(egressHits(params([{ type: 'message', role: 'user', name: v, status: v, content: [] }])).length >= 1, true, `label key holding ${v}`);
    }
  });
  it('the paths name where, never the matched text', () => {
    const hits = egressHits(params([{ type: 'function_call_output', call_id: 'c', output: JSON.stringify({ '0501234567': 'ok' }) }]));
    assert.ok(!JSON.stringify(hits).includes('0501234567'));
  });
  it('labels and model names are still exempt', () => {
    const p = { model: 'gpt-6.2-sol', input: [{ type: 'message', role: 'user', status: 'completed', content: [{ type: 'input_text', text: NOT_FLAGGED_TEXT }] }, { type: 'function_call', call_id: 'c', name: 'create_draft', arguments: '{}' }], tools: [{ type: 'function', name: 'get_draft', description: 'x' }] };
    assert.deepEqual(egressHits(p as unknown as ResponsesParams), []);
  });
});

describe('detectPii: spans index the original string', () => {
  it('an astral digit run is covered whole, never cut between surrogates', () => {
    const t = 'א 𝟎𝟓𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕 ב';
    const [s] = detectPii(t);
    assert.equal(t.slice(s!.start, s!.end), '𝟎𝟓𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕');
    assert.equal(redactText(t), 'א ⟦טלפון⟧ ב');
  });
  it('dropped characters and rewritten spellings keep offsets on the original', () => {
    const t = 'שלום moshe\u200b (at) gmail (dot) com תודה';
    const [s] = detectPii(t);
    assert.equal(t.slice(s!.start, s!.end), 'moshe\u200b (at) gmail (dot) com');
    const u = 'x 0\u200b5\u200b0-1234567 y';
    const [p] = detectPii(u);
    assert.equal(u.slice(p!.start, p!.end), '0\u200b5\u200b0-1234567');
  });
  it('every \\p{Nd} code point maps to the right ASCII digit', () => {
    let blocks = 0;
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const ch = String.fromCodePoint(cp);
      if (!/^\p{Nd}$/u.test(ch)) continue;
      const prev = String.fromCodePoint(cp - 1);
      const want = /^\p{Nd}$/u.test(prev) ? (Number(normalise(prev)) + 1) % 10 : 0;
      assert.equal(normalise(ch), String(want), `U+${cp.toString(16)}`);
      if (want === 0) blocks++;
      const k = ch.normalize('NFKC');
      if (/^[0-9]$/.test(k)) assert.equal(normalise(ch), k, `NFKC agrees for U+${cp.toString(16)}`);
    }
    assert.ok(blocks > 50);
  });
});

describe('detectPii: overlap of an address and a number (H-2)', () => {
  const CASES: [string, string][] = [
    ['phone then an address that starts with digits', 'טל 050-1234567 24hours@shop.co.il'],
    ['phone, newline, address starting with digits', 'התקשרו 050-1234567\n24hours@shop.co.il'],
    ['phone, comma, address', '050-1234567, 2@x.co'],
    ['address then phone', '24hours@shop.co.il 050-1234567'],
    ['phone glued to a spelled-out address', '050-1234567 24hours at shop dot co dot il'],
    ['phone on both sides of an address', '050-1234567 a@b.co 052-7654321'],
  ];
  for (const [label, text] of CASES) {
    it(label, () => {
      const k = kinds(text);
      assert.ok(k.includes('email') && (k.includes('phone') || k.includes('id')), JSON.stringify(k));
      assert.deepEqual(detectPii(redactText(text)), []);
      assert.deepEqual(detectPii(tokenise(text).text), []);
      assert.deepEqual(egressHits(params([scrubItem(asModel(text))])), []);
    });
  }
  it('the trimmed number is judged on its own: the part outside the address is still a phone', () => {
    const t = 'טל 050-1234567 24hours@shop.co.il';
    const spans = detectPii(t);
    assert.equal(t.slice(spans[0]!.start, spans[0]!.end).trim(), '050-1234567');
    assert.equal(spans[0]!.kind, 'phone');
  });
});

describe('detectPii: what is and is not flagged (false-positive corpus)', () => {
  const CLEAN = [
    'נשלח ב-12 בחודש, 3 פעמים, מחיר 150 ש"ח', 'גרסה 2026', 'מחיר 1,234,567 ש"ח', 'ב-2026 נפתח סניף', '12 בחודש', '5 עד 10 איש',
    'גרסה 2.1.4 יצאה', 'version 10.2.3.4', 'הנחה של 20% עד 31.12', 'סכום 99.90 ש"ח', 'ת"ז 12345678', '1234 5678', '12345678',
    'שלחו ל-4580 איש 2000 נוספים 100000 עוד', 'מדף 3 קומה 4 חדר 12', 'ההזמנה בתאריך 12/05/2027', 'שעה 10:30 עד 12:00',
    // Option B, founder decision 2026-12-20 (review 94): a date with a clock time is not a number. These two were known over-captures.
    '05.01.2027 10:30', '05/01/2027 10:30',
    'zero five zero', 'one two three', NOT_FLAGGED_TEXT, 'להתראות, משה', 'a @ b', 'נפגש @ הבית', 'look at this', 'meet at five',
    'נקודה למחשבה', 'נקודה 3 ונקודה 4', 'נקודה', 'הכל בסדר (at) ?',
    'מזהה: 9485-6496', 'a-at-b', 'we sit at 5 sharp', 'look at this . Then', 'at home . Then', 'a (a) b', 'one thousand two hundred', 'the file.at.home', 'שלום . עולם', '3.5 * 2.5 * 4', '1*2*3*4*5', '12*34*56*78', 'a b c d e', 'אחד ב ג ד',
  ];
  for (const t of CLEAN) it(`not flagged: ${t}`, () => assert.deepEqual(kinds(t), []));
  it('a server UUID is not flagged by the egress tripwire only under an id key (the detector itself is unchanged)', () => {
    const uuid = '3f2a9485-6496-1a2b-8c3d-123456789012';
    assert.deepEqual(egressHits(params([{ type: 'function_call_output', call_id: 'c', output: JSON.stringify({ ok: true, group_id: uuid }) }])), []);
    assert.ok(egressHits(params([{ type: 'function_call_output', call_id: 'c', output: JSON.stringify({ ok: true, note: uuid }) }])).length > 0);
    assert.ok(hasPii(`מזהה ${uuid}`), 'in owner text it still blocks (the detector is not loosened)');
  });
  // Known, documented over-captures. They are asserted so that a change in either direction is a visible decision (M-1).
  const KNOWN_FLAGGED: [string, string][] = [
    ['הזמנה 123456789', 'id'], ['123,456,789', 'id'], ['1766052000000', 'card'], ['3f2a9485-6496-1a2b', 'id'],
    // New with the round-4 tightening (85 m10 / 84 N-2): a 10 to 12 digit run of any start, and symbols between digits.
    ['2026-12-18 10:30', 'phone'], ['1,234,567,890', 'phone'], ['10:30:45 12/05/2027', 'phone'], ['1:2:3:4:5:6:7:8:9', 'id'], ['100% 200% 300%', 'id'],
    ['meet at 10.30', 'email'], ['break-at-10.30 sharp', 'email'], ['2 @ 3.99 each', 'email'], ['meeting @ noon . Next', 'email'],
  ];
  for (const [t, k] of KNOWN_FLAGGED) it(`known over-capture (M-1, founder decision pending): ${t}`, () => assert.ok(kinds(t).includes(k), kinds(t).join()));
});

/** Deterministic generator (mulberry32), so a failure reproduces from the printed seed and index. */
const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const BASE = ['0', '1', '2', '3', '5', '7', '9', '0', '5', ' ', ' ', '\t', '\n', '@', '.', '-', '–', '־', 'a', 'b', 'x', 'm', 'א', 'ב', 'ש', '.co', 'x@y.co', '050', '1234567', '24'];
const WIDE = [...BASE, '/', '_', '·', ',', '(', ')', '+', '𝟓', '𝟎', '٥', '\u200b', '%40', '[at]', '(dot)', ' at ', ' dot ', 'שטרודל', 'נקודה', '⟦', '⟧', '⟦טלפון 1⟧', '＠', '−', '‑', '0\u0332', '٠٥٠',
  // Phase 6 (RT91-07): quotes and brackets at an @, symbol runs, spelled digits and lookalikes, entity and percent escapes, base64, `.at.`, `(a)`.
  '"', '(', '<', '***', ';;;', '🙂', 'zero ', 'five ', 'אפס ', 'חמש ', 'O', 'l', 'I', '%6d', '&#53;', '(a)', '.at.', ' אט ', ' דוט ', 'bW9zaGU=', 'MDUw', 'MTIzNDU2Nw==', ' . com'];
function gen(rnd: () => number, alpha: string[]): string {
  const len = 2 + Math.floor(rnd() * 16); let s = '';
  for (let j = 0; j < len; j++) s += alpha[Math.floor(rnd() * alpha.length)];
  return s;
}
const SEED = 20261218;
const CASES = 100000;

function check(x: string, label: string): void {
  const spans = detectPii(x);
  let prev = 0;
  for (const s of spans) {
    assert.ok(s.start >= prev && s.start < s.end && s.end <= x.length, `${label} span order ${JSON.stringify(x)}`);
    prev = s.end;
    const hi = (c: number) => c >= 0xd800 && c <= 0xdbff;
    assert.ok(!(hi(x.charCodeAt(s.start - 1)) || (s.end < x.length && x.charCodeAt(s.end) >= 0xdc00 && x.charCodeAt(s.end) <= 0xdfff)), `${label} split surrogate ${JSON.stringify(x)}`);
  }
  assert.deepEqual(detectPii(redactText(x)), [], `${label} redact not idempotent: ${JSON.stringify(x)}`);
  const t = tokenise(x);
  assert.deepEqual(detectPii(t.text), [], `${label} tokenise not clean: ${JSON.stringify(x)}`);
  const r = restore(t.text, t.map);
  assert.ok(r.ok && r.text === x, `${label} round trip: ${JSON.stringify(x)} -> ${JSON.stringify(t.text)}`);
  assert.deepEqual(egressHits(params([scrubItem(asModel(x))])), [], `${label} scrubItem then egress: ${JSON.stringify(x)}`);
}

describe('property tests (seeded, deterministic)', () => {
  it(`redact, tokenise, restore and scrubItem hold over ${CASES} strings of the base alphabet`, () => {
    const rnd = rng(SEED);
    for (let i = 0; i < CASES; i++) check(gen(rnd, BASE), `base#${i}`);
  });
  it(`the same over ${CASES / 2} strings of the wide alphabet (all the new forms)`, () => {
    const rnd = rng(SEED + 1);
    for (let i = 0; i < CASES / 2; i++) check(gen(rnd, WIDE), `wide#${i}`);
  });
});

describe('piiTokens: one map across fields, literal brackets (L-2)', () => {
  const draft = { subject: 'שלום 050-1234567', body: 'כתבו ל a@b.co או 050-1234567 או 052-7654321' };
  it('numbers tokens across the fields, in order', () => {
    const t = tokeniseFields(draft);
    assert.equal(t.fields.subject, 'שלום ⟦טלפון 1⟧');
    assert.equal(t.fields.body, 'כתבו ל ⟦כתובת 1⟧ או ⟦טלפון 2⟧ או ⟦טלפון 3⟧');
    assert.equal(t.map.size, 4);
  });
  it('a token moved from the body to the subject restores to its value; a drop, a duplicate or an invention is refused', () => {
    const t = tokeniseFields(draft);
    const moved = restoreFields({ subject: 'שלום ⟦טלפון 2⟧', body: 'כתבו ל ⟦כתובת 1⟧ או ⟦טלפון 1⟧ או ⟦טלפון 3⟧' }, t.map);
    assert.ok(moved.ok && moved.fields.subject === 'שלום 050-1234567');
    const back = restoreFields(t.fields, t.map);
    assert.ok(back.ok && back.fields.subject === draft.subject && back.fields.body === draft.body);
    for (const bad of [
      { subject: 'שלום', body: t.fields.body },
      { subject: t.fields.subject, body: `${t.fields.body} ⟦טלפון 1⟧` },
      { subject: t.fields.subject, body: `${t.fields.body} ⟦טלפון 9⟧` },
    ]) assert.deepEqual(restoreFields(bad, t.map), { ok: false, code: 'placeholder_changed' });
    assert.deepEqual(restoreFields({ subject: t.fields.subject, body: `${t.fields.body} 050-7654321` }, t.map), { ok: false, code: 'contact_detail_in_text' });
  });
  it('a literal ⟦ or ⟧ in owner text becomes a token of its own and cannot forge a placeholder', () => {
    const text = 'מחיר ⟦טלפון 1⟧ ⟧ ו 050-1234567';
    const lit = 'מחיר ⟦טלפון 1⟧ ⟧';
    const t = tokenise(text);
    assert.ok(!/⟦(?!(?:כתובת|טלפון|מספר|סימן) \d+⟧)/.test(t.text), t.text);
    assert.equal([...t.text.matchAll(/⟦/g)].length, [...t.map.keys()].length);
    const r = restore(t.text, t.map);
    assert.ok(r.ok && r.text === text);
    // a model text that tries to use the owner's literal as a token is refused, and an unedited text restores
    assert.deepEqual(restore(lit, tokenise(lit).map).ok, false, 'the owner literal is not a token of the map');
    const map = new Map([['⟦טלפון 1⟧', 'x']]);
    assert.deepEqual(restore('מחיר ⟦טלפון 1⟧', map), { ok: true, text: 'מחיר x' }, 'sanity: a token of the map is restored');
    assert.deepEqual(restore(lit, map), { ok: false, code: 'placeholder_changed' }, 'a stray bracket is a misspelled placeholder, never text');
  });
  it('a bracket inside an address is covered by the address token', () => {
    const t = tokenise('⟦x⟧@y.co');
    assert.equal(t.text, '⟦כתובת 1⟧');
    assert.deepEqual(restore(t.text, t.map), { ok: true, text: '⟦x⟧@y.co' });
  });
  it('refuseContacts still refuses contacts and placeholders in a new text', () => {
    assert.deepEqual(refuseContacts('050-1234567'), { ok: false, code: 'contact_detail_in_text' });
    assert.deepEqual(refuseContacts('⟦טלפון 1⟧'), { ok: false, code: 'placeholder_changed' });
    assert.deepEqual(refuseContacts('שלום'), { ok: true, text: 'שלום' });
  });
});


describe('linear time (review 85 M1, 84 N-1): the detector runs on every stored byte on every request', () => {
  const N = 60000;
  /** Wall time of `fn`, best of two (one cold run can pay for the regex compiler and the GC). */
  // Processor time, not the clock on the wall: on a busy machine the wall clock measures the neighbours.
  const ms = (fn: () => unknown): number => { let best = Infinity; for (let i = 0; i < 3; i++) { const t = process.cpuUsage(); fn(); const u = process.cpuUsage(t); best = Math.min(best, (u.user + u.system) / 1000); } return best; };
  const BOUND = 200;
  const SHAPES: [string, string][] = [
    ["60,000 'a'", 'a'.repeat(N)], ["60,000 '-'", '-'.repeat(N)], ["60,000 'ש'", 'ש'.repeat(N)], ["'1.1.' x 15,000", '1.1.'.repeat(N / 4)],
    ['a long URL', 'https://example.com/' + 'a/'.repeat(N / 2)], ['60,000 digits', '1'.repeat(N)], ["'1-' x 30,000", '1-'.repeat(N / 2)],
    ["'a@' x 30,000", 'a@'.repeat(N / 2)], ["' @' x 30,000", ' @'.repeat(N / 2)], ["'a at ' x 12,000", 'a at '.repeat(N / 5)], ["'a-at-' x 12,000", 'a-at-'.repeat(N / 5)],
    ["'a dot ' x 10,000", 'a dot '.repeat(N / 6)], ["'%4' x 30,000", '%4'.repeat(N / 2)], ["'&#' x 30,000", '&#'.repeat(N / 2)], ["'(at)' x 15,000", '(at)'.repeat(N / 4)],
    ['spaces then an unfinished (dot', ' '.repeat(N) + '(dot'], ['spaces then an unfinished (at', ' '.repeat(N) + '(at'], ["'x ' x 30,000 with a final @", 'x '.repeat(N / 2) + '@'],
    ["'1*' x 30,000", '1*'.repeat(N / 2)], ["'1 *' x 20,000", '1 *'.repeat(N / 3)], ["'a b ' x 15,000 around an @", 'a b '.repeat(N / 8) + '@ ' + 'c d '.repeat(N / 8)],
    ["a 60,000-char token holding one @", 'x'.repeat(N / 2) + '@' + 'y'.repeat(N / 2)],
  ];
  for (const [label, v] of SHAPES) it(`detectPii over ${label} runs in under ${BOUND} ms`, () => {
    const t = ms(() => detectPii(v));
    assert.ok(t < BOUND, `${label}: ${t.toFixed(0)} ms`);
  });
  for (const [label, v] of [SHAPES[0]!, SHAPES[2]!, SHAPES[3]!, SHAPES[4]!, SHAPES[5]!]) it(`tokeniseFields over ${label} runs in under ${BOUND} ms`, () => {
    const t = ms(() => tokeniseFields({ body: v }));
    assert.ok(t < BOUND, `${label}: ${t.toFixed(0)} ms`);
  });
  it("tokeniseFields over '⟦ ' x 30,000 (every character a literal bracket) runs in under 400 ms (was 1.5 s)", () => {
    const t = ms(() => tokeniseFields({ body: '⟦ '.repeat(N / 2) }));
    assert.ok(t < 400, `${t.toFixed(0)} ms`);
  });
  it('the work is linear, not just fast on this machine: four times the input is less than eight times the work', () => {
    for (const unit of ['a', '1.1.', '⟦ ', 'a@']) {
      const small = ms(() => tokeniseFields({ body: unit.repeat(20000) })); const big = ms(() => tokeniseFields({ body: unit.repeat(80000) }));
      // Linear is x4 and quadratic x16: far enough apart that a busy machine cannot turn one into the other (x2 against x4 could).
      assert.ok(big < Math.max(small * 8, 25), `${JSON.stringify(unit)}: ${small.toFixed(1)} -> ${big.toFixed(1)} ms`);
    }
  });
  it('a bounded address: an @ with 100,000 characters on each side is one span of at most 320 on each side, found at once', () => {
    const v = 'x'.repeat(100000) + '@' + 'y'.repeat(100000);
    const spans = detectPii(v);
    assert.equal(spans.length, 1);
    assert.ok(spans[0]!.end - spans[0]!.start <= 641);
  });
});
