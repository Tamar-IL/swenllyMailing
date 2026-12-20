/**
 * Critic 93 m-1: the input-token estimator must be an upper bound, MEASURED against a real tokenizer on a fixed corpus (offline:
 * `js-tiktoken`, encoding `o200k_base`, the closest known encoding to the 6.x models; a devDependency, never imported by src/).
 * Also critic 93 m-2: `boundToolOutput` keeps a maximum-size draft from filling the history budget.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getEncoding } from 'js-tiktoken';
import { estimateInputTokens, FRAMING_ALLOWANCE_TOKENS } from '../../src/domain/assistant/gateway.ts';
import { boundToolOutput, developerItem, ownerItem, TOOL_TEXT_EXCERPT_CHARS } from '../../src/domain/assistant/history.ts';
import { ASSISTANT_TOOLS, DEVELOPER_MESSAGE } from '../../src/domain/assistant/prompt/index.ts';

const enc = getEncoding('o200k_base');
const tokens = (s: string): number => enc.encode(s, 'all').length;
const rep = (s: string, n: number): string => s.repeat(n);
const cp = (from: number, n: number, step: number, span: number): string =>
  Array.from({ length: n }, (_, i) => String.fromCodePoint(from + ((i * step) % span))).join('');

/** Fixed corpus (no randomness): ordinary text first, then the adversarial classes that broke `characters / 2`. */
const CORPUS: Record<string, string> = {
  'owner Hebrew prose': rep('שלום, אני רוצה לשלוח מייל ללקוחות שלי על מבצע חנוכה בחנות. תוכל לעזור לי לכתוב טיוטה?\n', 30),
  'Hebrew draft': rep('מבצע חנוכה בחנות. ', 150),
  'Hebrew with niqqud': rep('מִבְצָע חֲנֻכָּה בַּחֲנוּת שֶׁלָּנוּ. ', 100),
  'Hebrew digits and latin': rep('מבצע 25% עד 31.12.2026 בחנות Shop-24, קוד: AB12-345 מחיר ₪149.90\n', 40),
  'mixed RTL and LTR with urls': rep('בקרו באתר https://example.com/sale?id=123&x=ש חנות www.shop.co.il\n', 40),
  'emoji and ZWJ sequences': rep('🎉🕎✨🔥👨‍👩‍👧‍👦🇮🇱 ', 100),
  'digits': rep('1234567890', 300),
  'Hebrew presentation forms': rep('ﬡﬢﬣﬤﬥﬦﬧﬨ﬩שׁשׂאַאָאּ', 100),
  'json escapes': JSON.stringify(rep('"\\\n\t״׳ ', 200)),
  'arabic and cyrillic': rep('مرحبا بالعالم Привет мир ', 60),
  'cjk': rep('你好世界こんにちは', 100),
  'ascii punctuation': rep('{"a":[1,2,3],"b":null}', 100),
  'rare BMP symbols': cp(0x2200, 600, 37, 900),
  'rare astral symbols': cp(0x1d400, 300, 13, 600),
  'developer message': DEVELOPER_MESSAGE,
  'tool schemas': JSON.stringify(ASSISTANT_TOOLS),
  'tool result (draft JSON)': JSON.stringify({ ok: true, subject: 'מבצע חנוכה', body: rep('מבצע חנוכה בחנות. ', 100), content_version: 3, lint_status: 'warn', rule_ids: ['R1'], has_rich_body: false }),
};

describe('the input-token estimator is an upper bound (critic 93 m-1)', () => {
  for (const [name, text] of Object.entries(CORPUS)) {
    it(`bounds the real token count: ${name}`, () => {
      const real = tokens(text);
      assert.ok(estimateInputTokens(text) >= real + FRAMING_ALLOWANCE_TOKENS - 1, `${name}: estimate ${estimateInputTokens(text)} < real ${real}`);
      // Whole request shape too (what the gateway actually measures).
      const req = { input: [developerItem(), ownerItem(text)], tools: ASSISTANT_TOOLS };
      assert.ok(estimateInputTokens(req) >= tokens(JSON.stringify(req)), `${name}: request estimate under real tokens`);
    });
  }

  it('negative control: the old rule (characters / 2) was FALSE on this corpus', () => {
    const under = Object.entries(CORPUS).filter(([, t]) => Math.ceil(JSON.stringify(t).length / 2) < tokens(t)).map(([n]) => n);
    assert.ok(under.length >= 3, `characters / 2 under-estimated ${under.length} samples: ${under.join(', ')}`);
    assert.ok(under.includes('Hebrew with niqqud') && under.includes('emoji and ZWJ sequences'));
  });
});

describe('a tool result is bounded once, when it is written (critic 93 m-2)', () => {
  const draft = (body: string): string => JSON.stringify({ ok: true, subject: 'מבצע', body, content_version: 2, lint_status: 'ok', rule_ids: [], has_rich_body: false });

  it('a short body is returned byte for byte', () => {
    const o = draft('שלום');
    assert.equal(boundToolOutput(o), o);
  });
  it('a 60,000-character body is cut to the excerpt, with the real length and a flag', () => {
    const out = JSON.parse(boundToolOutput(draft(rep('א', 60_000)))) as Record<string, unknown>;
    assert.equal(Array.from(out['body'] as string).length, TOOL_TEXT_EXCERPT_CHARS);
    assert.equal(out['body_truncated'], true);
    assert.equal(out['body_chars'], 60_000);
    assert.equal(out['content_version'], 2);
  });
  it('never splits a surrogate pair', () => {
    const out = JSON.parse(boundToolOutput(draft(rep('😀', 10_000)))) as { body: string };
    assert.equal(out.body, rep('😀', TOOL_TEXT_EXCERPT_CHARS));
  });
  it('non-object and bodyless outputs pass through', () => {
    for (const o of ['not json', '[1]', '"x"', JSON.stringify({ ok: false, error: 'not_found' })]) assert.equal(boundToolOutput(o), o);
  });
  it('three bounded reads of a maximum draft fit the history budget with the prefix, even for niqqud-dense text', () => {
    const one = boundToolOutput(draft(rep('בְּ', 30_000)));          // 60,000 characters of niqqud-dense Hebrew
    const req = { input: [developerItem(), ownerItem('תקרא'), one, one, one], tools: ASSISTANT_TOOLS };
    assert.ok(estimateInputTokens(req) < 100_000, `estimate ${estimateInputTokens(req)}`);
  });
});
