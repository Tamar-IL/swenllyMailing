/**
 * Review 94: the detector must not divert the numeric content a shop, a shiur or a hesed organisation sends every week (hours, prayer
 * times, prices, dates, sizes, order numbers), and must still divert real phone, ID and card numbers.
 *
 * Today the detector diverts 39 of the 227 messages in the corpus (17%). Narrowing it loosens a safety rule, which needs the founder's
 * approval (M-1 / 84 N-3), so those cases are `todo`: they FAIL by design and are listed in `KNOWN_DIVERTED`. Every other message is a
 * normal test, so a NEW false positive fails the build, and the controls prove the corpus is not trivially clean.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectPii } from '../../src/domain/assistant/piiDetect.ts';
import { ALL_MARKET, KNOWN_DIVERTED, REAL_NUMBERS } from '../eval/marketCorpus.ts';

const FOUNDER = 'founder decision pending: narrowing the detector (review 94, 93 M-3, 84 N-3)';

describe('market content is not diverted (review 94)', () => {
  for (const { type, text } of ALL_MARKET) {
    const known = KNOWN_DIVERTED.has(text);
    it(`[${type}] ${text.replace(/\n/g, ' / ').slice(0, 60)}`, { todo: known ? FOUNDER : false }, () => {
      assert.deepEqual(detectPii(text), []);
    });
  }
  it('every KNOWN_DIVERTED entry is still diverted (the list is exact: remove an entry when a narrowing lands)', () => {
    const texts = new Set(ALL_MARKET.map((m) => m.text));
    for (const k of KNOWN_DIVERTED) {
      assert.ok(texts.has(k), `not in the corpus: ${k}`);
      assert.ok(detectPii(k).length > 0, `no longer diverted, delete it from KNOWN_DIVERTED: ${k}`);
    }
  });
  it('controls: real phone, ID and card numbers are diverted', () => {
    for (const t of REAL_NUMBERS) assert.ok(detectPii(t).length > 0, t);
  });
  it('the corpus holds at least 200 messages in 14 types', () => {
    assert.ok(ALL_MARKET.length >= 200);
    assert.equal(new Set(ALL_MARKET.map((m) => m.type)).size, 14);
  });
});
