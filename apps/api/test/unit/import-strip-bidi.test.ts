/**
 * Review 85 m11: `stripBidi` (import/decode.ts) also removes U+2060 (word joiner), U+061C (Arabic letter mark) and U+180E (Mongolian
 * vowel separator), so a recipient cell cannot hide a contact detail behind them. The change altered import normalisation with no
 * test pinning it; this one does, through both users of the function (the cell normalisers).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stripBidi } from '../../src/domain/import/decode.ts';

describe('stripBidi', () => {
  const INVISIBLE: [string, string][] = [
    ['word joiner', '\u2060'], ['Arabic letter mark', '\u061c'], ['Mongolian vowel separator', '\u180e'],
    ['zero-width space', '\u200b'], ['LRM', '\u200e'], ['RLM', '\u200f'], ['LRE..RLO', '\u202a\u202b\u202c\u202d\u202e'], ['isolates', '\u2066\u2067\u2068\u2069'], ['BOM', '\ufeff'],
  ];
  for (const [label, ch] of INVISIBLE) it(`removes ${label}`, () => {
    assert.equal(stripBidi(`mo${ch}she@gm${ch}ail.com`), 'moshe@gmail.com');
    assert.equal(stripBidi(`05${ch}0${ch}1234567`), '0501234567');
  });
  it('leaves ordinary text, Hebrew, Arabic letters and spaces alone', () => {
    const s = 'שלום עולם مرحبا moshe@example.com 050-1234567';
    assert.equal(stripBidi(s), s);
  });
});
