/**
 * The two languages say the same things. The type check already refuses a missing word; this holds what a type cannot: no extra
 * or missing keys in the open maps (`Record<string, …>`), the same `{slot}` names, lists of the same length, and no Hebrew in
 * English except the words that go into a message or a consent record.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hebrew } from '../src/i18n/index.ts';
import { english } from '../src/i18n/english.ts';
import { interpolate } from '../src/i18n/interpolate.ts';

/** Where English quotes Hebrew on purpose: mail text, consent words, and the words a reader replies with. */
const HEBREW_AS_IS = /^(main\.(imports\.(declare|invite)|importsPaste\.declare|files\.(fileLabel|audienceFiltered|audienceEmailOnly|replyInstruction))|account\.removal\.(words|sampleText)|designer\.rich\.fallbackDefault|growth\.kit\.(adText|signatureText|noticeText|buttonLabel|mailSubject)|forms\.(editor\.groups\.choiceDefault|share\.(whatsappText|printText))|writing\.preview\.sampleName|flows\.RECIPES\.\d+\.steps|assistantWords\.)/;
/** A Hebrew word quoted inside an English sentence: a reply word or the advertising label. */
const QUOTED = /[“"]?\[?(כן|לא ביקשתי|פרסומת|הסר|להסיר|ביטול|העדפות)\]?[”"]?/g;

type Problem = string;
const slots = (s: string): string => [...s.matchAll(/\{(\w+)(?::[^{}|]*\|[^{}|]*)?\}/g)].map((m) => m[1]!).sort().join(',');

function compare(he: unknown, en: unknown, path: string, out: Problem[]): void {
  if (typeof he === 'string') {
    if (typeof en !== 'string') { out.push(`${path}: not a string`); return; }
    if (slots(he) !== slots(en)) out.push(`${path}: slots {${slots(he)}} and {${slots(en)}}`);
    if (!HEBREW_AS_IS.test(path) && /[א-ת]/.test(en.replace(QUOTED, ''))) out.push(`${path}: Hebrew in English: ${en.slice(0, 60)}`);
    return;
  }
  if (typeof he === 'function') {
    if (typeof en !== 'function') out.push(`${path}: not a function`);
    return;
  }
  if (Array.isArray(he)) {
    if (!Array.isArray(en) || en.length !== he.length) { out.push(`${path}: list length`); return; }
    he.forEach((v, i) => compare(v, en[i], `${path}.${i}`, out));
    return;
  }
  if (he && typeof he === 'object') {
    const a = he as Record<string, unknown>; const b = (en ?? {}) as Record<string, unknown>;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) out.push(`${path}.${k}: only in English`);
      else if (!(k in b)) out.push(`${path}.${k}: missing in English`);
      else compare(a[k], b[k], `${path}.${k}`, out);
    }
  }
}

describe('Hebrew and English say the same things', () => {
  test('same keys, slots and lists in every dictionary, and no Hebrew left in English', () => {
    const out: Problem[] = [];
    for (const name of new Set([...Object.keys(hebrew), ...Object.keys(english)])) {
      compare((hebrew as Record<string, unknown>)[name], (english as Record<string, unknown>)[name], name, out);
    }
    assert.deepEqual(out, []);
  });

  test('what goes into a message or a consent record is the same in both, to the letter', () => {
    const he = hebrew.main; const en = english.main;
    assert.deepEqual([en.files.fileLabel, en.files.audienceFiltered, en.files.audienceEmailOnly, en.files.replyInstruction],
      [he.files.fileLabel, he.files.audienceFiltered, he.files.audienceEmailOnly, he.files.replyInstruction]);
    assert.deepEqual([en.imports.declare, en.importsPaste.declare, en.imports.invite],
      [he.imports.declare, he.importsPaste.declare, he.imports.invite]);
    assert.equal(english.forms.editor.groups.choiceDefault, hebrew.forms.editor.groups.choiceDefault);
    assert.equal(english.writing.preview.sampleName, hebrew.writing.preview.sampleName);
    assert.deepEqual(english.account.removal.words, hebrew.account.removal.words);
    assert.deepEqual(english.flows.RECIPES.map((r) => r.steps), hebrew.flows.RECIPES.map((r) => r.steps));
  });

  test('the comparison does catch a missing key, a lost slot and a left-over Hebrew word', () => {
    const out: Problem[] = [];
    compare({ a: 'שלום {name}', b: { c: 'כן' }, d: ['א'] }, { a: 'Hello', b: {}, d: ['שלום'] }, 'x', out);
    assert.equal(out.length, 3, out.join('\n'));
  });
});

/** `1 warnings`, `1 אזהרות`: a number that counts one thing and a word that says several. */
describe('one thing is said as one, in both languages', () => {
  const MANY = { en: /(?<![\d.,:] ?|\d)\b1 (?:[a-z]+ )?(?!(?:is|was|has|uses|passes|this|less|yes|address|status|business|access)\b)[a-z]+s\b/, he: /(?<![\d.,/])\b1 [א-ת]+(?:ים|ות)(?![א-ת])/ };
  /** Not a count: the form for many, the plural of a pair (`textOne`), a limit or a setting that is never one, and "the last N of M", said only from two up. */
  const NOT_A_COUNT = new RegExp([
    'two|many|\\w+Many|text|full|limits|limit|limitReached|dailyLimit|max\\w+|tooMany\\w+|\\w*[oO]verCapacity|\\w+TooLong|\\w+_too_long|addressLong|capped|firstOf|expiry',
    'sheetNote|inviteGrace|manualAddedGrace|nowWhatBody|footnote|resetPasswordHelp|welcomeTextHelp|dimensions|usage|invitesToday|chooseAll|requestedOf|leftOf|bouncedOf|quiet|few',
  ].map((names) => `\\.(?:${names})$`).join('|') + '|\\.(?:removeTitle|whatsappText|expiredHeldOn)$|\\.integrations\\.\\w+\\.count$');
  type Found = { path: string; text: string };
  const say = (v: unknown, path: string, lang: 'he' | 'en', out: Found[]): void => {
    const check = (text: unknown) => { if (typeof text === 'string' && MANY[lang].test(text)) out.push({ path, text }); };
    if (NOT_A_COUNT.test(path)) return;
    if (typeof v === 'string') {
      const slots = Object.fromEntries([...v.matchAll(/\{(\w+)/g)].map((m) => [m[1]!, 1]));
      if (Object.keys(slots).length > 0) check(interpolate(v, slots).join(''));
    } else if (typeof v === 'function') { try { check((v as (...a: number[]) => unknown)(...Array.from({ length: Math.max(1, v.length) }, () => 1))); } catch { /* it wants something other than numbers */ } }
    else if (Array.isArray(v)) v.forEach((x, i) => say(x, `${path}.${i}`, lang, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) say(x, `${path}.${k}`, lang, out);
  };
  test('no sentence of the app counts one of anything in the plural', () => {
    const out: Found[] = [];
    say(hebrew, 'he', 'he', out); say(english, 'en', 'en', out);
    assert.deepEqual(out.map((x) => `${x.path}: ${x.text.slice(0, 120)}`), []);
  });
  test('the check does catch both languages, in a template and in a function', () => {
    const out: Found[] = [];
    say({ a: 'saved, with {n} warnings.', b: 'saved, with {n:1 warning|# warnings}.', c: (n: number) => `${n} pictures` }, 'x', 'en', out);
    say({ a: 'עם {n} אזהרות.', b: 'עם {n:אזהרה אחת|# אזהרות}.' }, 'y', 'he', out);
    assert.deepEqual(out.map((x) => x.path), ['x.a', 'x.c', 'y.a']);
    assert.equal(interpolate('with {n:1 warning|# warnings}.', { n: 12 }).join(''), 'with 12 warnings.');
  });
});

test('undoing a step is never said with the word that closes a dialog', () => {
  const undo: string[] = [], cancel = new Set<unknown>();
  const walk = (v: unknown, key: string): void => {
    if (/^undo$/i.test(key)) undo.push(String(v));
    if (/^cancel$/i.test(key)) cancel.add(v);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(hebrew, ''); walk(english, '');
  assert.ok(undo.length >= 4); assert.deepEqual(undo.filter((u) => cancel.has(u)), []);
});
