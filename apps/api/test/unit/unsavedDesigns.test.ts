/** The short memory of designs on screen (`domain/design/unsaved.ts`): whose they are, how many, and for how long. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unsavedDesigns } from '../../src/domain/design/unsaved.ts';
import type { EmailDesign } from '../../src/domain/design/model.ts';

const D = { version: 1, blocks: [] } as unknown as EmailDesign;
const at = (ms: number) => new Date(1_800_000_000_000 + ms);
const me = { tenantId: 't1', userId: 'u1' };

describe('designs on screen, not saved', () => {
  it('only the same person in the same business gets one back, and only for a while', () => {
    const m = unsavedDesigns({ perPerson: 3, bytes: 10_000, ms: 1_000 }), id = m.keep(me, D, 'א', at(0));
    assert.equal(m.find(me, id, at(1_000))?.subject, 'א');
    for (const who of [{ tenantId: 't2', userId: 'u1' }, { tenantId: 't1', userId: 'u2' }]) assert.equal(m.find(who, id, at(0)), null);
    assert.equal(m.find(me, id, at(1_001)), null); assert.equal(m.find(me, 'x', at(0)), null);
    m.keep({ tenantId: 't9', userId: 'u9' }, D, '', at(5_000)); assert.equal(m.size().count, 1, 'old ones are let go');
  });
  it('keeps the last few of a person and never more than its size, the newest always', () => {
    const m = unsavedDesigns({ perPerson: 3, bytes: 200, ms: 1_000 });
    const ids = [1, 2, 3, 4].map((n) => m.keep(me, D, '', at(n)));
    assert.deepEqual(ids.map((id) => m.find(me, id, at(5)) !== null), [false, true, true, true]);
    const big = m.keep({ tenantId: 't2', userId: 'u2' }, D, 'x'.repeat(500), at(6));
    assert.ok(m.find({ tenantId: 't2', userId: 'u2' }, big, at(6))); assert.equal(m.size().count, 1);
    assert.equal(m.size().bytes, Buffer.byteLength(JSON.stringify(D)) + 500);
  });
});
