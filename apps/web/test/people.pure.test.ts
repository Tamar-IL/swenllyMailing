/** The subscribers area without a DOM: the URL as the state, the filter it sends, import roles, merge fields, words for refusals. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/lib/api.ts';
import { conditionsOf, listPath, peopleError, readColumns, readState, writeState } from '../src/lib/people.ts';
import { mappingFromRoles, rolesFromMapping, type Role } from '../src/lib/importFlow.ts';
import { fieldKey, fieldToken, fieldsWithoutFallback, isNameToken } from '../src/lib/design.ts';
import { formatIsoDay } from '../src/lib/peopleValues.ts';
import * as t from '../src/i18n/hePeople.ts';

const F = '11111111-1111-4111-8111-111111111111', G = '22222222-2222-4222-8222-222222222222';

describe('the list as a URL', () => {
  it('round-trips everything the owner chose, and keeps the columns', () => {
    const url = `status=ACTIVE&q=${encodeURIComponent('משה')}&sort=name&group=${G}&field=${F}&op=day_within&value=7&silent=180&cols=name`;
    const p = new URLSearchParams(url);
    assert.equal(writeState(readState(p), p).toString(), p.toString());
  });
  it('a value nobody offers is ignored rather than sent', () => {
    const s = readState(new URLSearchParams('status=EVERYONE&sort=random&silent=-4&op=is'));
    assert.deepEqual(s, { status: null, q: '', sort: 'newest', group: '', field: null, silent: 0 });
    assert.equal(listPath(s), '/api/subscribers');
  });
  it('the conditions are a rule\'s conditions: counts as numbers, "empty" without a value', () => {
    const at = (op: string, value: string) => conditionsOf(readState(new URLSearchParams({ field: F, op, value })))[0];
    assert.deepEqual(at('day_within', '7'), { kind: 'field', op: 'day_within', fieldId: F, value: 7 });
    assert.deepEqual(at('is', ' צפת '), { kind: 'field', op: 'is', fieldId: F, value: 'צפת' });
    assert.deepEqual(at('empty', 'x'), { kind: 'field', op: 'empty', fieldId: F });
  });
  it('unknown columns are dropped', () => assert.deepEqual(readColumns(new URLSearchParams(`cols=name,evil,f:${F},name`)), ['name', `f:${F}`]));
});

describe('import columns', () => {
  it('a column can go into a field; two into one field is refused; the choice survives a return to the screen', () => {
    const roles: Role[] = ['email', `field:${F}`, 'skip'];
    const r = mappingFromRoles(roles, '');
    assert.ok(r.ok); assert.deepEqual(r.mapping.fields, [{ fieldId: F, column: 1 }]);
    assert.deepEqual(rolesFromMapping(3, r.mapping), roles);
    assert.deepEqual(mappingFromRoles(['email', `field:${F}`, `field:${F}`], ''), { ok: false, error: 'two_field' });
    const plain = mappingFromRoles(['email', 'name'], ''); assert.ok(plain.ok); assert.equal('fields' in plain.mapping, false);
  });
});

describe('merge fields in the composer', () => {
  it('points at a field with no fallback only when it is one of the owner\'s', () => {
    const known = new Set([fieldKey('עיר'), fieldKey('First City')]);
    assert.deepEqual(fieldsWithoutFallback('{עיר} {עיר|אצלכם} {ארץ} {שם} { first  city }', known), ['{עיר}', '{שם}', '{ first  city }']);
    assert.deepEqual(fieldsWithoutFallback('{עיר}'), []);
    assert.equal(isNameToken('{שם פרטי}'), true); assert.equal(isNameToken('{עיר}'), false);
    assert.equal(fieldToken('עיר', 'a|b}'), '{עיר|ab}');
  });
});

describe('words', () => {
  it('one, two and many are whole sentences', () => {
    assert.equal(t.bulk.confirm('unsubscribe', 1), 'הסרת נרשם אחד');
    assert.equal(t.bulk.confirm('unsubscribe', 2), 'הסרת שני נרשמים');
    assert.match(t.bulk.summary('add_to_group', { selected: 1240, changed: 1200, active: 1200 }, 'א'), /^1,200 נרשמים ייכנסו לקבוצה "א"\. 40 כבר בה\.$/);
    assert.match(t.bulk.summary('unsubscribe', { selected: 3, changed: 2, active: 2 }, ''), /אחד כבר לא פעיל, ואצלו שום דבר לא ישתנה\.$/);
    assert.equal(t.describeField('יום הולדת', 'month', '12'), 'יום הולדת חל בדצמבר');
  });
  it('every refusal the server can give has its own words, and an unknown one a safe sentence', () => {
    const say = (code: string, detail = {}) => peopleError(new ApiError(409, code, '', { error: code, ...detail }));
    assert.match(say('field_name_was', { field: 'עיר' }), /"עיר"/);
    assert.equal(say('field_value_invalid', { fieldId: F, problem: 'not_a_date' }), t.valueProblem['not_a_date']);
    assert.match(say('too_many_exceptions', { max: 1000 }), /1,000/);
    assert.match(t.history.bulk('unsubscribe', 2000, null, 3000), /2,000.*3,000/);
    assert.match(say('too_many_ids', { max: 1000 }), /1,000/);
    assert.equal(say('never_heard_of'), t.saveFailed);
  });
  it('dates are shown day first', () => { assert.equal(formatIsoDay('1985-12-03'), '3.12.1985'); assert.equal(formatIsoDay('abc'), 'abc'); });
});
