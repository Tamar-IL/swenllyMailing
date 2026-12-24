import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseFieldValue, shownValue } from '../../src/domain/people/values.ts';
import { dayMonthsFrom } from '../../src/domain/people/days.ts';
import { cleanName, cleanValue, fieldKeysIn, fieldsWithoutFallback, isFieldName, personalise, unknownFields, type Person } from '../../src/domain/design/personalize.ts';
import { lookupFrom } from '../../src/domain/people/fields.ts';
import { lintBroadcast } from '../../src/domain/broadcast/filterLint.ts';
import { readAs } from '../../src/domain/assistant/piiTokens.ts';

const val = (k: 'text' | 'number' | 'date', v: unknown, o = {}) => { const r = parseFieldValue(k, v, o); return r.ok ? r.value : r.problem; };

describe('field values', () => {
  it('dates are read day first, and only real days', () => {
    assert.equal(val('date', '5.3.1990'), '1990-03-05'); assert.equal(val('date', '05/03/90'), '1990-03-05'); assert.equal(val('date', '1-1-15'), '2015-01-01');
    assert.equal(val('date', '1990-03-05'), '1990-03-05'); assert.equal(val('date', '30.2.1990'), 'not_a_date'); assert.equal(val('date', '29221'), 'not_a_date');
    assert.equal(val('date', '29221', { serial: true }), '1980-01-01'); assert.equal(val('date', '  '), null);
  });
  it('numbers and text', () => {
    assert.equal(val('number', '1,234.50'), '1234.5'); assert.equal(val('number', '₪ 90'), '90'); assert.equal(val('number', '100'), '100'); assert.equal(val('number', '1,23'), 'not_a_number');
    assert.equal(val('text', ' בני\u202E  ברק\n'), 'בני ברק'); assert.equal(val('text', 'א'.repeat(201)), 'too_long');
    assert.equal(shownValue('date', '1990-03-05'), '5.3.1990');
  });
  it('a birthday window crosses the year, and keeps 29 February in a year without one', () => {
    assert.deepEqual(dayMonthsFrom(new Date('2026-12-30T12:00:00Z'), 4), [1230, 1231, 101, 102]);
    assert.deepEqual(dayMonthsFrom(new Date('2027-02-28T12:00:00Z'), 1), [228, 229]);
    assert.deepEqual(dayMonthsFrom(new Date('2028-02-28T12:00:00Z'), 1), [228]);
    // 23:30 in Jerusalem is still the evening before in UTC terms; the owner's day decides.
    assert.deepEqual(dayMonthsFrom(new Date('2026-07-01T22:30:00Z'), 1), [702]);
  });
});

describe('fields in a message', () => {
  const defs = [{ id: 'c', name: 'עיר', kind: 'text' as const, aliases: ['יישוב'] }, { id: 'b', name: 'Birth Day', kind: 'date' as const, aliases: [] }];
  const who = (values: Record<string, string>): Person => ({ name: 'שרה כהן', fields: lookupFrom(defs, values) });
  it('value, fallback, empty, the old name of a renamed field, and either language', () => {
    assert.equal(personalise('שלום {שם פרטי} מ{עיר|אצלנו}!', who({ c: 'צפת' })), 'שלום שרה מצפת!');
    assert.equal(personalise('מ{עיר|אצלנו}, גם ב{ יישוב }.', who({})), 'מאצלנו, גם ב.');
    assert.equal(personalise('{יישוב} {birth day}', who({ c: 'צפת', b: '1990-03-05' })), 'צפת 5.3.1990');
  });
  it('a field nobody defined shows its fallback, or stays as typed; file placeholders and CSS are untouched', () => {
    assert.equal(personalise('{מדינה|כאן} {מדינה}', who({})), 'כאן {מדינה}');
    assert.equal(personalise('{{swenlly:file:x}} p{color:red} {a.com|b}', who({})), '{{swenlly:file:x}} p{color:red} {a.com|b}');
  });
  it('an outsider\'s value cannot carry a link, an address, markup, a header break or another field', () => {
    for (const bad of ['http://evil.co', 'evil.co.il', 'a@b.co', 'www.x']) assert.equal(cleanValue(bad), null, bad);
    assert.equal(cleanValue('**צ**{שם}\r\nBcc: x'), 'צשם Bcc: x'); assert.equal(cleanValue('הרצל 12, דירה 1234'), 'הרצל 12, דירה 1234');
    assert.equal(personalise('{עיר|אצלנו}', who({ c: 'evil.co.il' })), 'אצלנו');
  });
  it('field names: letters in any language, never something that reads as a link', () => {
    for (const ok of ['עיר', 'City', 'מס\' ילדים', 'שנה א']) assert.ok(isFieldName(ok), ok);
    for (const no of ['a.com', '123', '{x', 'a|b', 'a/b', '', 'x'.repeat(31)]) assert.ok(!isFieldName(no), no);
    assert.deepEqual(fieldKeysIn('{שם} {עיר|x} { City }'), ['עיר', 'city']);
  });
});

describe('a value that is really an address is not a value', () => {
  const both = (s: string): [string | null, string | null] => [cleanName(s), cleanValue(s)];
  it('whatever dot, letters or hidden marks it is written with', () => {
    for (const bad of ['דוגמה.ישראל', 'כנסו לדוגמה.ישראל עכשיו', 'דוגמה.ישראל.', 'דוגמה.ישראל/מבצע', 'בנק.קום', 'evil.קום', 'пример.рф', 'мир.рф', 'пример.онлайн', '例え.みんな', '中.中国', 'مثال.مصر', 'उदाहरण.भारत',
      'evil。com', 'evil．com', 'evil｡com', 'evil․com', 'evil‧com', 'evilꓸcom', 'דוגמה。ישראל', 'ｅｖｉｌ．ｃｏｍ', 'ｗｗｗ．x', 'a＠b', 'https：／／x',
      'evil.\u200Bcom', 'evil\u2060.com', 'evil.\u00ADcom', 'ev\u200Dil.\uFE0Fcom', 'evil.\u{E0061}com', 'דוגמה.\u200Fישראל', 'evil.*com', 'xn--4dbrk0ce.xn--4dbrk0ce', 'א.קום']) {
      assert.deepEqual(both(bad), [null, null], JSON.stringify(bad));
    }
  });
  it('and ordinary writing is left alone', () => {
    for (const ok of ['ת.ז.', 'ב.ב.', 'י.כהן', 'י. כהן', 'א.ב. יהושע', 'י.ישראל', 'ח.פ. 5', 'בע.מ', 'עו״ד כהן', 'רח׳ הרב קוק 5', "רח' הרצל 5, חיפה", 'רח.הרצל', 'שד.רוטשילד 3', 'קומה 3.דירה 4', 'רגע...בסדר', 'שלום…ok',
      '10.בינואר', 'ישראל', 'בית ישראל', 'И.И.Иванов', 'ул.Ленина', 'Gal·la', 'O’Brien', 'J. R. Smith', '北京。上海', 'משה\nכהן']) {
      const want = ok.replace('\n', ' ');
      assert.deepEqual(both(ok), [want, want], ok);
    }
    for (const ok of ['3.5', '3.12.1985', '12.30', '1.2', '1985-12-03', '3/12/1985', '5.חיפה']) assert.equal(cleanValue(ok), ok);
  });
});

describe('lint knows the owner\'s fields', () => {
  const base = { bodyText: 'שלום לכם, אנחנו שמחים לספר על שעות הפתיחה', advertisingLabelRequired: false, senderIdentification: 'x', footerText: 'להסרה shop+unsub-aaaaaaaaaaaaaaaaaaaaaaaaaa@mg.x', linkAllowlist: [], attachmentMaxBytes: 1, fieldKeys: new Set(['עיר']) };
  const find = (subject: string, rule: string, over = {}) => lintBroadcast({ ...base, ...over, subject }).findings.find((f) => f.rule === rule);
  it('L-13: a known field with no fallback, in the subject as in the body', () => {
    assert.match(find('למשפחות {עיר}', 'L-13')!.message, /\{עיר\|מילים אחרות\}/);
    assert.ok(!find('למשפחות {עיר|אצלנו}', 'L-13')); assert.match(find('{שם}', 'L-13')!.message, /לקוחות יקרים/);
    assert.deepEqual(fieldsWithoutFallback('{עיר} {רחוב}', new Set(['עיר'])), ['{עיר}']);
  });
  it('L-17: a field that does not exist, and quiet where the fields are not known', () => {
    assert.match(find('{רחוב|x}', 'L-17')!.message, /\{רחוב\}/); assert.ok(!find('{עיר|x}', 'L-17'));
    assert.ok(!find('{רחוב|x}', 'L-17', { fieldKeys: undefined })); assert.deepEqual(unknownFields('{שם} {רחוב}', new Set()), ['{רחוב}']);
  });
  it('a link hidden in a field\'s fallback is linted as the reader without a value sees it', () => {
    assert.ok(lintBroadcast({ ...base, subject: 'x', bodyText: 'קראו כאן https://{עיר|drive.google.com/x} שלום לכולם' }).findings.some((f) => /L-0[2-5]/.test(f.rule) && JSON.stringify(f.detail).includes('drive.google.com')));
  });
  it('the assistant\'s contact scan reads through a field as it does through a name', () => {
    assert.equal(readAs('050{עיר|123}4567').nameless, '0501234567');
  });
});
