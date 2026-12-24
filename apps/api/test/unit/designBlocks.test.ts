/** The assistant's view of a design: one table, so the schema, the control and the contact walk cannot drift. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCKS_JSON_SCHEMA, isPlainDesign, modelDesignSchema, stringsOf, toDesignInput, toModelDesign, withStrings, type ModelDesign,
} from '../../src/domain/assistant/tools/designBlocks.ts';
import { restoreFields, tokeniseFields } from '../../src/domain/assistant/piiTokens.ts';
import { GALLERY } from '../../src/domain/design/gallery.ts';
import { BLOCK_TYPES, parseDesign } from '../../src/domain/design/model.ts';

const F1 = '22222222-2222-4222-8222-222222222222';
describe('assistant design blocks', () => {
  it('offers every block type there is, and only strict objects', () => {
    const anyOf = (BLOCKS_JSON_SCHEMA['items'] as { anyOf: { properties: { type: { enum: string[] } }; required: string[]; additionalProperties: boolean }[] }).anyOf;
    assert.deepEqual(anyOf.map((o) => o.properties.type.enum[0]!).sort(), [...BLOCK_TYPES].sort());
    for (const o of anyOf) { assert.equal(o.additionalProperties, false); assert.deepEqual(o.required, Object.keys(o.properties)); }
  });
  it('every starter survives the round trip owner → model → owner', () => {
    for (const g of GALLERY) {
      const m = toModelDesign(g.design);
      assert.equal(modelDesignSchema.safeParse(m).success, true, g.key);
      const back = parseDesign(toDesignInput(m, g.design)); assert.ok(back.ok);
      const bare = (d: { blocks: object[] }) => ({ ...d, blocks: d.blocks.map((b) => ({ ...b, id: '' })) });
      assert.deepEqual(bare(back.design), bare({ ...g.design, blocks: g.design.blocks.map((b) => (b.type === 'heading' ? { ...b, level: 2 } : b)) }), g.key);
    }
  });
  it('contacts in any field are tokenised and come back exactly', () => {
    const r = parseDesign({ blocks: [{ type: 'columns', columns: [{ title: 'א', text: '050-1234567' }, { title: 'ב', text: 'x' }] }, { type: 'list', items: ['כתבו a@b.example'] }, { type: 'event', title: 't', date: 'd', place: '02-5551234' }] });
    assert.ok(r.ok);
    const m = toModelDesign(r.design); const tk = tokeniseFields(stringsOf(m)); const shown = withStrings(m, tk.fields);
    assert.doesNotMatch(JSON.stringify(shown), /1234567|b\.example|5551234/);
    const back = restoreFields(stringsOf(shown), tk.map); assert.ok(back.ok);
    assert.deepEqual(withStrings(shown, back.fields), m);
  });
  it('a file block can be moved, never added, dropped or doubled', () => {
    const r = parseDesign({ blocks: [{ type: 'text', text: 'a' }, { type: 'file', fileId: F1, name: 'n', requestAddress: 'r@x.example' }] }); assert.ok(r.ok);
    const m = toModelDesign(r.design);
    assert.doesNotMatch(JSON.stringify(m), /r@x/, 'nothing about the file but its id');
    const moved: ModelDesign = { ...m, blocks: [...m.blocks].reverse() };
    assert.equal((toDesignInput(moved, r.design) as { blocks: { name: string }[] }).blocks[0]!.name, 'n');
    assert.equal(toDesignInput({ ...m, blocks: m.blocks.slice(0, 1) }, r.design), null);
    assert.equal(toDesignInput({ ...m, blocks: [...m.blocks, m.blocks[1]!] }, r.design), null);
    assert.equal(toDesignInput(m, null), null);
  });
  it('a design with a block for some people only is not the assistant\'s to rewrite', () => {
    const r = parseDesign({ blocks: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b', showTo: { groupId: F1, mode: 'in' } }] }); assert.ok(r.ok);
    assert.equal(isPlainDesign(r.design), false);
  });
});
