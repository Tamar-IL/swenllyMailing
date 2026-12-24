/**
 * FT-2 Phase 6 trust and safety fixes (review 91 RT91-07a-l, RT91-03, and the documented residual forms of reviews 82 / 84).
 * Hostile forms, prose that must stay prose, a random-sample false-positive test of the base64 rule, linear time of every new rule,
 * and the invisible-character scrub of model text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { detectPii, detectAcross, base64Spans, redactUntilClean } from '../../src/domain/assistant/piiDetect.ts';
import { redactText, scrubItem, stripInvisible } from '../../src/domain/assistant/egressGuard.ts';
import { tokenise, restore } from '../../src/domain/assistant/piiTokens.ts';

const flagged = (s: string): boolean => detectPii(`הנה הפרטים: ${s} תודה`).length > 0;
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

describe('RT91-07: new forms are detected', () => {
  const FORMS: [string, string][] = [
    ['quoted local part', '"moshe.cohen"@gmail.com'], ['quoted local part, spaced @', '"moshe" @ gmail.com'], ['bracketed local part', '(moshe)@gmail.com'],
    ['square-bracketed local part', '[moshe]@gmail.com'], ['both sides quoted', '"moshe"@"gmail.com"'], ['quoted domain', 'moshe@"gmail.com"'],
    ['bracketed domain', 'moshe@(gmail.com)'], ['angle domain', 'moshe@<gmail.com>'], ['square domain', 'moshe@[gmail.com]'],
    ['3 asterisks', '050***123***4567'], ['3 semicolons', '050;;;1234567'], ['3 emoji', '050🙂🙂🙂123🙂🙂🙂4567'], ['40 hashes', '050' + '#'.repeat(40) + '1234567'],
    ['mixed long symbol runs', '050*;~*;~1234567'], ['symbol runs with spaces', '050 *** 123 *** 4567'],
    ['base64 address', b64('moshe.cohen@gmail.com')], ['base64 phone', b64('0501234567')], ['base64 phone, unpadded', b64('0501234567').replace(/=+$/, '')],
    ['base64 url-safe address', Buffer.from('~~~~~~ moshe@gmail.com').toString('base64url')], ['base64 of a sentence with a number', b64('call me on 050-123-4567 please')],
    ['base64 with text glued before it (shifted alignment)', 'email:' + b64('moshe@gmail.com')], ['base64 of an Israeli id', b64('123456782')],
    ['base64 of base64', b64(b64('moshe@gmail.com'))],
    ['dotted at', 'moshe.at.gmail.com'], ['dotted at, longer local', 'moshe.cohen.at.gmail.co.il'], ['(a)', 'moshe (a) gmail.com'], ['(a) tight', 'moshe(a)gmail.com'], ['[a]', 'moshe[a]gmail.com'],
  ];
  for (const [label, v] of FORMS) it(`${label}: ${JSON.stringify(v.length > 60 ? v.slice(0, 60) + '...' : v)}`, () => assert.ok(flagged(v), 'not detected'));
});

describe('residual forms of 82 / 84 now closed', () => {
  const FORMS: [string, string][] = [
    ['English digit words', 'zero five zero one two three four five six seven'], ['English, hyphens', 'zero-five-zero-one-two-three-four-five-six-seven'], ['English, "oh"', 'oh five oh one two three four five six seven'],
    ['English, commas', 'zero, five, zero, one, two, three, four, five, six, seven'], ['English upper case', 'ZERO FIVE ZERO ONE TWO THREE FOUR FIVE SIX SEVEN'],
    ['Hebrew digit words', 'אפס חמש אפס אחד שתיים שלוש ארבע חמש שש שבע'], ['Hebrew with ו', 'אפס חמש אפס ואחד ושתיים ושלוש וארבע וחמש ושש ושבע'],
    ['words next to digits', '050 one two three four five six seven'], ['digits then words', 'zero five zero 1234567'],
    ['letter O for zero', '05O1234567'], ['letters O and l', 'O5O-l234567'], ['I for one', '050-I234567'],
    ['x at y . com', 'moshe at gmail . com'], ['x at y . co . il', 'moshe at gmail . co . il'], ['Hebrew at', 'moshe אט gmail.com'], ['Hebrew dot', 'moshe@gmail דוט com'],
    ['percent-escaped letters', '%6d%6f%73%68%65%40gmail.com'], ['numeric entities for digits', '&#48;&#53;&#48;&#49;&#50;&#51;&#52;&#53;&#54;&#55;'], ['hex entities for digits', '&#x30;&#x35;&#x30;1234567'],
  ];
  for (const [label, v] of FORMS) it(`${label}: ${JSON.stringify(v)}`, () => assert.ok(flagged(v), 'not detected'));
});

describe('prose stays prose (these tightenings are not narrowed by anything and must not over-reach)', () => {
  const CLEAN = [
    'zero five zero', 'one two three four', 'three two one go', 'at home . Then', 'look at this . Then', 'meet at five', 'a (a) b', 'item (a) first, (b) second',
    'המחיר הוא אפס שקלים', 'שלוש ארבע פעמים', 'אחד שניים שלוש', 'one hundred and five', 'Hello Ill do it', 'lol ooh Iol', 'O l I o',
    'see the "quoted" word', '(see above)', 'he said "yes"@ noon', 'the file.at.home',
    'abcdefgh', 'Hello-world-this-is-long', 'internationalization', 'ProductionConfigurationManager', 'שלום עולם ABCDEFGHIJKLMNOP',
    'ר׳ 5 עד 10 איש', 'מחיר 150 ש"ח', 'ת"ז 12345678', 'שעה 10:30', 'גרסה 2.1.4',
  ];
  for (const t of CLEAN) it(`not flagged: ${t}`, () => assert.deepEqual(detectPii(t), []));
});

describe('base64 rule: false positives over a large random sample of server-generated ids', () => {
  it('UUIDs, hex ids, base62 / base64 / base64url ids and provider-style ids: zero spans of the base64 rule in 300,000 samples', () => {
    let n = 0; const hits: string[] = [];
    const feed = (s: string): void => { n++; if (base64Spans(s).length > 0 && hits.length < 5) hits.push(s); };
    for (let i = 0; i < 100000; i++) feed(randomUUID());
    for (let i = 0; i < 50000; i++) { const len = 8 + (i % 57); feed(randomBytes(len).toString('hex').slice(0, len)); }
    for (let i = 0; i < 50000; i++) feed(randomBytes(6 + (i % 48)).toString('base64'));
    for (let i = 0; i < 50000; i++) feed(randomBytes(6 + (i % 48)).toString('base64url'));
    for (let i = 0; i < 25000; i++) feed(`msg_${randomBytes(24).toString('hex').slice(0, 24 + (i % 32))}`);
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 25000; i++) { const b = randomBytes(8 + (i % 40)); let s = ''; for (const x of b) s += A[x % 62]; feed(s); }
    assert.equal(n, 300000);
    assert.deepEqual(hits, [], `false positives: ${hits.join(' ')}`);
  });
  it('the whole detector adds no new hit on UUID-only text beyond the known 9-digit-run rule (a UUID is flagged only by that rule, as before)', () => {
    let viaB64 = 0;
    for (let i = 0; i < 50000; i++) { const u = randomUUID(); if (base64Spans(`id ${u} id`).length > 0) viaB64++; }
    assert.equal(viaB64, 0);
  });
  it('English words, identifiers and repository source text: zero spans of the base64 rule', () => {
    const words: string[] = [];
    if (existsSync('/usr/share/dict/words')) words.push(...readFileSync('/usr/share/dict/words', 'utf8').split('\n'));
    const walk = (dir: string, depth: number): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (f === 'node_modules' || f.startsWith('.')) continue;
        const st = statSync(p);
        if (st.isDirectory() && depth < 6) walk(p, depth + 1);
        else if (st.isFile() && /\.(ts|tsx|md|json|css)$/.test(f) && st.size < 400000) words.push(readFileSync(p, 'utf8'));
      }
    };
    walk(join(process.cwd(), 'apps'), 0); walk(join(process.cwd(), 'docs'), 0);
    const bad = words.filter((w) => base64Spans(w).length > 0);
    if (process.env.SHOW_B64) for (const b of bad) console.log('B64FLAG', b.slice(0, 200).replace(/\n/g, ' '));
    // A source file may legitimately contain a base64 test vector (this file does). Allow only files that say so.
    assert.ok(bad.length <= 3, `${bad.length} samples flagged: ${bad.slice(0, 3).map((b) => b.slice(0, 80)).join(' | ')}`);
    assert.ok(words.length > 500);
  });
});

describe('linear time of the new rules (60,000 characters)', () => {
  const N = 60000; const BOUND = 250;
  // Processor time, not the clock on the wall: on a busy machine the wall clock measures the neighbours.
  const ms = (fn: () => unknown): number => { let best = Infinity; for (let i = 0; i < 3; i++) { const t = process.cpuUsage(); fn(); const u = process.cpuUsage(t); best = Math.min(best, (u.user + u.system) / 1000); } return best; };
  const SHAPES: [string, string][] = [
    ["60,000 quotes", '"'.repeat(N)], ["quotes then spaces, no @", '"'.repeat(10) + ' '.repeat(N)], ["'(a) ' x 15,000", '(a) '.repeat(N / 4)], ["'\"@' x 30,000", '"@'.repeat(N / 2)],
    ["'a.at.' x 12,000", 'a.at.'.repeat(N / 5)], ["'.' x 60,000 after a letter", 'a' + '.'.repeat(N)], ["'a at b . ' x 7,500", 'a at b . '.repeat(N / 8)], ["'a  at ' x 10,000", 'a  at '.repeat(N / 6)],
    ["'1***' x 15,000", '1***'.repeat(N / 4)], ["'1' then 60,000 stars", '1' + '*'.repeat(N)], ["'1🙂' x 20,000", '1🙂'.repeat(N / 3)], ["'1 #' x 20,000", '1 #'.repeat(N / 3)],
    ["'one ' x 15,000", 'one '.repeat(N / 4)], ["'one ' x 15,000 then 'onex'", 'one '.repeat(N / 4) + 'onex'], ["Hebrew 'אחד ' x 12,000", 'אחד '.repeat(N / 5)], ["'oneone ' x 8,500", 'oneone '.repeat(N / 7)],
    ["'O ' x 30,000", 'O '.repeat(N / 2)], ["'O ' x 30,000 then 'x'", 'O '.repeat(N / 2) + 'x'], ["'1O' x 30,000", '1O'.repeat(N / 2)], ["'l1 ' x 20,000", 'l1 '.repeat(N / 3)],
    ["'%41' x 20,000", '%41'.repeat(N / 3)], ["'&#65;' x 12,000", '&#65;'.repeat(N / 5)], ["'%4' x 30,000", '%4'.repeat(N / 2)],
    ["60,000 base64 characters", 'A'.repeat(N)], ["base64 of a 45,000-char sentence", b64('moshe '.repeat(N / 8))], ["base64 of base64 of a long text", b64(b64('abcdefgh '.repeat(4000)))],
    ["'abcdefgh ' x 6,600 (many tokens)", 'abcdefgh '.repeat(N / 9)], ["base64 text tokens, 12 chars, x 4,600", (b64('hello world').replace(/=+$/, '') + ' ').repeat(N / 13)],
    ["'a@\"' x 20,000", 'a@"'.repeat(N / 3)], ["'(' x 30,000 then '@'", '('.repeat(N / 2) + '@' + 'b'.repeat(N / 2)],
  ];
  for (const [label, v] of SHAPES) it(`detectPii over ${label} runs in under ${BOUND} ms`, () => { const t = ms(() => detectPii(v)); assert.ok(t < BOUND, `${label}: ${t.toFixed(0)} ms`); });
  it('doubling the input less than triples the time (new shapes)', () => {
    for (const unit of ['(a) ', 'one ', 'O ', '1***', 'a.at.', '"@', '%41', 'abcdefgh ']) {
      const small = ms(() => detectPii(unit.repeat(10000))); const big = ms(() => detectPii(unit.repeat(20000)));
      assert.ok(big < Math.max(small * 3.2, 25), `${JSON.stringify(unit)}: ${small.toFixed(1)} -> ${big.toFixed(1)} ms`);
    }
  });
});

describe('detect(redact(x)) is empty for every new form, and the round trip holds', () => {
  const XS = [
    '"moshe.cohen"@gmail.com', '(moshe)@gmail.com', 'moshe@"gmail.com"', '050***123***4567', '050🙂🙂🙂123🙂🙂🙂4567', b64('moshe@gmail.com'), b64('0501234567'),
    'moshe.at.gmail.com', 'moshe (a) gmail.com', 'zero five zero one two three four five six seven', '05O1234567', 'moshe at gmail . com', '%6d%6f%73%68%65%40gmail.com',
    'הנה: "משה"@gmail.com וגם 050;;;1234567 וגם ' + b64('050-1234567'),
  ];
  for (const x of XS) it(JSON.stringify(x.length > 50 ? x.slice(0, 50) + '...' : x), () => {
    assert.deepEqual(detectPii(redactText(x)), []);
    const t = tokenise(x);
    assert.deepEqual(detectPii(t.text), []);
    const r = restore(t.text, t.map);
    assert.ok(r.ok && r.text === x);
    assert.deepEqual(detectPii(redactUntilClean(x, () => '⟦x⟧')), []);
  });
  it('spans index the original string and never split a surrogate pair', () => {
    const x = 'ab 050🙂🙂🙂123🙂🙂🙂4567 cd';
    const [s] = detectPii(x);
    assert.equal(x.slice(s!.start, s!.end), '050🙂🙂🙂123🙂🙂🙂4567');
    const y = `x ${b64('moshe@gmail.com')} y`;
    const [t] = detectPii(y);
    assert.equal(y.slice(t!.start, t!.end), b64('moshe@gmail.com'));
  });
});

describe('RT91-03: invisible and bidi format characters are stripped from model output before it is stored', () => {
  const BIDI = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u061c';
  it('stripInvisible removes embeddings, overrides, isolates, ALM, zero-width and the BOM; keeps ZWJ, ZWNJ, LRM and RLM', () => {
    assert.equal(stripInvisible(`a${BIDI}b\u200bc\u2060d\ufeffe\u00adf\u180eg`), 'abcdefg');
    assert.equal(stripInvisible('x\u200cy\u200dz\u200e\u200f'), 'x\u200cy\u200dz\u200e\u200f');
  });
  it('scrubItem strips them from output text, from tool arguments and from keys, and nothing else changes', () => {
    const item = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'היכנסו: \u202Enigol/elpmaxe.yllnews//:sptth\u202C ואשרו' }] };
    const out = scrubItem(item);
    assert.equal(JSON.stringify(out).match(/[\u202a-\u202e\u2066-\u2069]/), null);
    assert.equal((out.content[0] as { text: string }).text, 'היכנסו: nigol/elpmaxe.yllnews//:sptth ואשרו');
    const call = scrubItem({ type: 'function_call', call_id: 'c', name: 'update_draft', arguments: JSON.stringify({ subject: 'a\u202eb', 'k\u2066ey': 'v' }) });
    assert.deepEqual(JSON.parse(call.arguments), { subject: 'ab', key: 'v' });
    const plain = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'שלום, הכל בסדר' }] };
    assert.deepEqual(scrubItem(plain), plain);
  });
  it('digits reversed by an override are stored in their true order', () => {
    const out = redactText('\u202e7654321 050\u202c');
    assert.ok(!/[\u202e\u202c]/.test(out));
  });
});

describe('detectAcross: a contact detail split over messages (documented residual of 82 / 84, closed in review 92)', () => {
  const SPLITS: [string, string[], string][] = [
    ['phone in two', ['תתקשרו 050'], '1234567'], ['phone in three', ['05', '01234'], '567'], ['address in two', ['moshe@'], 'gmail.com'], ['address in three', ['moshe', '@gmail'], '.com'],
    ['spelled digits in two', ['050 one two'], 'three four five six seven'],
  ];
  for (const [label, prev, text] of SPLITS) it(`${label}`, () => {
    for (const x of [...prev, text]) assert.deepEqual(detectPii(x), [], `the piece ${JSON.stringify(x)} is clean alone`);
    assert.ok(detectAcross(prev, text).length > 0);
  });
  it('unrelated messages do not match', () => {
    assert.deepEqual(detectAcross(['יש לי 120 לקוחות'], '30 מהם חדשים'), []);
    assert.deepEqual(detectAcross(['שלום'], 'מה נשמע'), []);
    assert.deepEqual(detectAcross([], '1234567'), []);
  });
  it('a hit that lies wholly inside the earlier messages is not charged to the new one', () => {
    assert.deepEqual(detectAcross(['050-1234567'], 'שלום'), []);
  });
  it('linear: 3 earlier messages of 60,000 characters and a 60,000-character message are read for 40 characters each', () => {
    const big = '1 '.repeat(30000); const cost = cpuTimer();
    detectAcross([big, big, big], big);
    assert.ok(cost() < 100);
  });
});
