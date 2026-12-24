import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { suggestFields, suggestMapping } from '../../src/domain/import/service.ts';

const f = (id: string, name: string, ...aliases: string[]) => ({ id, name, kind: 'text' as const, aliases });
const at = (headers: string[], ...defs: ReturnType<typeof f>[]) => suggestFields(headers, defs).map((x) => `${x.fieldId}@${x.column}`);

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
  it('an own field called like a built-in column is that field, and the address is looked for elsewhere', () => {
    const headers = ['כתובת', 'שם העסק', 'שם', 'אימייל'];
    const own = suggestFields(headers, [f('street', 'כתובת'), f('biz', 'שם העסק')]);
    assert.deepEqual(own.map((x) => x.column), [0, 1]);
    assert.deepEqual(suggestMapping(headers, own), { email: 3, name: 2, group: null });
  });
});
