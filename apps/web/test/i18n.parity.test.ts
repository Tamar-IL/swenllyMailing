/**
 * The two languages say the same things. The type check already refuses a missing word; this holds what a type cannot: no extra
 * or missing keys in the open maps (`Record<string, …>`), the same `{slot}` names, lists of the same length, and no Hebrew in
 * English except the words that go into a message or a consent record.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hebrew } from '../src/i18n/index.ts';
import { english } from '../src/i18n/english.ts';

/** Where English quotes Hebrew on purpose: mail text, consent words, and the words a reader replies with. */
const HEBREW_AS_IS = /^(main\.(imports\.(declare|invite)|importsPaste\.declare|files\.(fileLabel|audienceFiltered|audienceEmailOnly|replyInstruction))|account\.removal\.(words|sampleText)|designer\.rich\.fallbackDefault|growth\.kit\.(adText|signatureText|noticeText|buttonLabel|mailSubject)|forms\.(editor\.groups\.choiceDefault|share\.(whatsappText|printText))|writing\.preview\.sampleName|flows\.RECIPES\.\d+\.steps|assistantWords\.)/;
/** A Hebrew word quoted inside an English sentence: a reply word or the advertising label. */
const QUOTED = /[“"]?\[?(כן|לא ביקשתי|פרסומת|הסר|להסיר|ביטול|העדפות)\]?[”"]?/g;

type Problem = string;
const slots = (s: string): string => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort().join(',');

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
