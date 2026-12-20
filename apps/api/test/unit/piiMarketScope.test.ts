/**
 * Review 94: the detector must not divert the numeric content a shop, a shiur or a hesed organisation sends every week (hours, prayer
 * times, prices, dates, sizes, order numbers), and must still divert real phone, ID and card numbers.
 *
 * Before the narrowing the detector diverted 39 of the 227 messages in the corpus (17%). The founder approved option B of review 94 on
 * 2026-12-20 ("option b"): clock times, dates and an ascending list of 5 or more numbers are not a phone, ID or card. 32 of the 39 pass now;
 * the 7 left are in `KNOWN_DIVERTED` as `todo` (order numbers, 4 numbers in a row, grades: by shape they look like an ID or a phone and stay
 * refused). Every other message is a normal test, so a NEW false positive fails the build, and the controls prove the corpus is not clean.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectPii, detectAcross } from '../../src/domain/assistant/piiDetect.ts';
import { ALL_MARKET, KNOWN_DIVERTED, REAL_NUMBERS } from '../eval/marketCorpus.ts';

const FOUNDER = 'stays refused by shape (review 94 option B, founder 2026-12-20): an order number, 4 numbers in a row, or grades look like an ID or a phone';

describe('market content is not diverted (review 94)', () => {
  for (const { type, text } of ALL_MARKET) {
    const known = KNOWN_DIVERTED.has(text);
    it(`[${type}] ${text.replace(/\n/g, ' / ').slice(0, 60)}`, { todo: known ? FOUNDER : false }, () => {
      assert.deepEqual(detectPii(text), []);
    });
  }
  it('every KNOWN_DIVERTED entry is still diverted (the list is exact and only shrinks)', () => {
    const texts = new Set(ALL_MARKET.map((m) => m.text));
    for (const k of KNOWN_DIVERTED) {
      assert.ok(texts.has(k), `not in the corpus: ${k}`);
      assert.ok(detectPii(k).length > 0, `no longer diverted, delete it from KNOWN_DIVERTED: ${k}`);
    }
  });
  it('controls: real phone, ID and card numbers are diverted', () => {
    for (const t of REAL_NUMBERS) assert.ok(detectPii(t).length > 0, t);
  });
  it('exactly 7 messages stay diverted after option B (the list only shrinks)', () => assert.equal(KNOWN_DIVERTED.size, 7));
  it('227 messages, 220 not diverted, 7 diverted (39 before option B: 32 cleared)', () => {
    assert.equal(ALL_MARKET.length, 227);
    assert.equal(ALL_MARKET.filter((m) => detectPii(m.text).length > 0).length, 7);
  });
  it('the corpus holds at least 200 messages in 14 types', () => {
    assert.ok(ALL_MARKET.length >= 200);
    assert.equal(new Set(ALL_MARKET.map((m) => m.type)).size, 14);
  });
});

/** Regression tests from the measurements of review 94 section 2 (option B). */
describe('option B (founder decision 2026-12-20): what still diverts', () => {
  const NORMAL_FORMATS = [
    'הטלפון 050-1234567', 'הטלפון 0501234567', 'הנייד 050 123 4567', 'הנייד 050.123.4567', 'הנייד 050-123-4567', 'הנייד 05012-34567',
    'טלפון 03-5551234', 'טל 036-123456', '+972 50 123 4567', '+972501234567', '972-50-123-4567', 'ת.ז. 123456782', 'ת"ז 123 456 782',
    'כרטיס 4580 1234 5678 9010', 'כרטיס 4580-1234-5678-9010', 'כרטיס 4580,1234,5678,9010', 'התקשרו ל-1-212-555-1234',
  ];
  it('17 normal formats of a real number are all still diverted (0 leaks)', () => {
    assert.equal(NORMAL_FORMATS.length, 17);
    for (const t of NORMAL_FORMATS) assert.ok(detectPii(t).length > 0, t);
  });
  it('the 9 real-number controls are all still diverted', () => {
    assert.equal(REAL_NUMBERS.length, 9);
    for (const t of REAL_NUMBERS) assert.ok(detectPii(t).length > 0, t);
  });
  it('a US number is not mistaken for an ascending list (the list needs 5 or more groups)', () => {
    assert.ok(detectPii('1-212-555-1234').length > 0);
    assert.ok(detectPii('1 212 555 1234').length > 0);
  });
  it('detectAcross: the cleared messages cut at every space are not refused', () => {
    let splits = 0;
    for (const m of ALL_MARKET) {
      if (KNOWN_DIVERTED.has(m.text)) continue;
      const parts = m.text.split(' ');
      for (let i = 1; i < parts.length; i++) {
        const a = parts.slice(0, i).join(' '), b = parts.slice(i).join(' ');
        if (detectPii(m.text).length === 0) { splits++; assert.deepEqual(detectAcross([a], b), [], `${a} | ${b}`); }
      }
    }
    assert.ok(splits > 1000);
  });
  it('detectAcross: the exemption covers a time list cut with nothing between (13:00 + 16:00)', () => {
    assert.deepEqual(detectAcross(['שעות פתיחה: 9:00-13:00'], '16:00-19:00'), []);
  });
  it('detectAcross: a real number split over two messages is still caught', () => {
    assert.ok(detectAcross(['הטלפון שלי 050-123'], '4567').length > 0);
    assert.ok(detectAcross(['הטלפון שלי 050123'], '4567').length > 0);
    assert.ok(detectAcross(['כרטיס 4580 1234'], '5678 9010').length > 0);
    assert.ok(detectAcross(['ת.ז. 12345'], '6782').length > 0);
  });
  it('ACCEPTED HOLE (founder decision, review 94 option B): one phone number deliberately written as clock times is not diverted', () => {
    // 0501234507 written as 05:01 2:34 5:07. The founder accepted this (about 99% of random numbers can be regrouped like this) because
    // numbers typed as numbers leak 0, and the alternative refuses 32 of 39 normal market messages. Changing this test is a policy change.
    assert.ok(detectPii('הנייד 0501234507').length > 0, 'the same number typed as a number is diverted');
    assert.deepEqual(detectPii('הנייד 05:01 2:34 5:07'), []);
  });
});
