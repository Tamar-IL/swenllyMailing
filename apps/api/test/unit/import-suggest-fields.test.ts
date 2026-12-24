import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { suggestFields, suggestMapping } from '../../src/domain/import/service.ts';

const f = (id: string, name: string, ...aliases: string[]) => ({ id, name, kind: 'text' as const, aliases });
const at = (headers: string[], ...defs: ReturnType<typeof f>[]) => suggestFields(headers, defs).map((x) => `${x.fieldId}@${x.column}`);

describe('which column is the name', () => {
  it('a full name first, else a first name; a last name alone is not guessed', () => {
    const name = (...h: string[]) => suggestMapping(['email', ...h])?.name ?? null;
    assert.deepEqual([name('Name'), name('First name'), name('first_name'), name('שם פרטי'), name('שם')], [1, 1, 1, 1, 1]);
    assert.deepEqual([name('First name', 'Full name'), name('שם משפחה', 'שם פרטי'), name('שם פרטי', 'שם מלא')], [2, 2, 2]);
    assert.deepEqual([name('Last name'), name('שם משפחה')], [null, null]);
  });
});

describe('a heading that is the name of an own field', () => {
  it('is matched by name and by an earlier name, whatever the spaces, quotes and marks', () => {
    const city = f('city', 'עיר מגורים', 'יישוב'), born = f('born', 'תאריך לידה');
    for (const h of ['עיר מגורים', ' עיר  מגורים ', '"עיר מגורים"', 'עיר-מגורים:', 'עִיר מגורים', '״עיר מגורים״ *', '\u200Fעיר מגורים', 'יישוב', "'יישוב'"]) assert.deepEqual(at(['email', h], city, born), ['city@1'], h);
    assert.deepEqual(at(['Customer ID'], f('c', 'customer id')), ['c@0']);
    assert.deepEqual(at(['עיר', '', '***'], city), [], 'part of a name is not the name, and an empty heading is nothing');
  });
  it('the exact name wins, two that only look alike choose nothing, and a field takes one column', () => {
    const a = f('a', "מס' בית"), b = f('b', 'מס בית');
    assert.deepEqual(at(["מס' בית", 'מס בית'], a, b), ['a@0', 'b@1']);
    assert.deepEqual(at(['מס״ בית'], a, b), []);
    assert.deepEqual(at(['מס. בית', 'מס בית', 'מס בית'], b), ['b@1']);
  });
  it('what a field is called today wins over what another was called before, even when only the earlier name is letter for letter', () => {
    const now = f('now', 'עיר'), before = f('before', 'יישוב', 'עיר'), loose = f('loose', "מס' בית"), old = f('old', 'דירה', 'מס בית');
    assert.deepEqual(at(['עיר'], before, now), ['now@0']);
    assert.deepEqual(at(['מס בית'], old, loose), ['loose@0']);
    assert.deepEqual(at(['עיר', 'יישוב', 'מס בית', 'דירה'], before, now, old, loose), ['now@0', 'before@1', 'loose@2', 'old@3']);
  });
  it('an own field called like a built-in column is that field, and the address is looked for elsewhere', () => {
    const headers = ['כתובת', 'שם העסק', 'שם', 'אימייל'];
    const own = suggestFields(headers, [f('street', 'כתובת'), f('biz', 'שם העסק')]);
    assert.deepEqual(own.map((x) => x.column), [0, 1]);
    assert.deepEqual(suggestMapping(headers, own), { email: 3, name: 2, group: null });
  });
});
