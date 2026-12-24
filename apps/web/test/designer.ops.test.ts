/** The designer's pure half: block operations, undo, marks, completeness, Jerusalem wall time. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addBlock, blockIssues, duplicateBlock, emptyDesign, fieldsWithoutFallback, hasOwnWords, jerusalemToIso, jerusalemWall,
  isContentBlock, moveBlock, nameToken, newBlock, onlyConditional, punycodeHost, parseDesignPath, pushHistory, redo, removeBlock, reusableDesign, saveable, startHistory, toggleMark, undo,
} from '../src/lib/design.ts';
import { localLint } from '../src/pages/Composer.tsx';
import { parseDesign } from '../../api/src/domain/design/model.ts';
import type { BlockType, DesignBlock, EmailDesign } from '../src/lib/api.ts';

const text = (id: string, t = 'שלום'): DesignBlock => ({ ...newBlock('text'), id, text: t } as DesignBlock);
const design = (...blocks: DesignBlock[]): EmailDesign => ({ ...emptyDesign(), blocks });
const ids = (d: EmailDesign) => d.blocks.map((b) => b.id);

describe('designer: block operations', () => {
  const d = design(text('a'), text('b'), text('c'));
  it('add, move, duplicate and remove leave the original untouched', () => {
    assert.deepEqual(ids(addBlock(d, text('x'), 1)), ['a', 'x', 'b', 'c']);
    assert.deepEqual(ids(moveBlock(d, 'c', 0)), ['c', 'a', 'b']);
    assert.deepEqual(ids(moveBlock(d, 'a', 9)), ['b', 'c', 'a']);
    assert.equal(moveBlock(d, 'a', -1), d, 'a move that changes nothing is the same design, so it is not an undo step');
    assert.deepEqual(ids(duplicateBlock(d, 'b', 'b2')), ['a', 'b', 'b2', 'c']);
    assert.deepEqual(ids(removeBlock(d, 'b')), ['a', 'c']);
    assert.deepEqual(ids(d), ['a', 'b', 'c']);
  });
  it('never passes the 60-block limit', () => {
    const full = design(...Array.from({ length: 60 }, (_, i) => text(`t${i}`)));
    assert.equal(addBlock(full, text('x')), full);
  });
});

describe('designer: undo and redo', () => {
  it('walks back and forward; typing in one field is one step until it pauses', () => {
    const a = design(text('a', 'א')), b = design(text('a', 'אב')), c = design(text('a', 'אבג')), z = design(text('a', 'סוף'));
    let h = startHistory(a);
    h = pushHistory(h, b, 'block:a', 1000);
    h = pushHistory(h, c, 'block:a', 1500);
    assert.equal(h.past.length, 1, 'two quick keystrokes are one step');
    h = pushHistory(h, z, 'block:a', 9000);
    assert.equal(h.past.length, 2);
    h = undo(h); assert.equal(h.present, c);
    h = undo(h); assert.equal(h.present, a);
    h = redo(h); assert.equal(h.present, c);
    h = pushHistory(h, a, null, 9100);
    assert.equal(h.future.length, 0, 'a new change drops the redo branch');
    assert.equal(undo(startHistory(a)).present, a);
  });
});

describe('designer: marks and the name field', () => {
  it('wraps a selection and takes the mark off again, from inside or outside', () => {
    const on = toggleMark('שלום לכולם', 0, 4, 'bold');
    assert.equal(on.value, '**שלום** לכולם');
    assert.equal(on.value.slice(on.start, on.end), 'שלום');
    assert.equal(toggleMark(on.value, on.start, on.end, 'bold').value, 'שלום לכולם', 'selection inside the marks');
    assert.equal(toggleMark(on.value, 0, 8, 'bold').value, 'שלום לכולם', 'selection including the marks');
  });
  it('keeps surrounding spaces outside the mark, and gives an empty selection a word to type over', () => {
    assert.equal(toggleMark('אבג דה', 0, 4, 'accent').value, '==אבג== דה');
    const empty = toggleMark('', 0, 0, 'underline');
    assert.equal(empty.value, '__טקסט__');
    assert.deepEqual([empty.start, empty.end], [2, 6]);
    assert.equal(toggleMark('א', 0, 1, 'italic').value, '^^א^^');
  });
  it('builds merge fields, and knows which ones have no fallback (L-13)', () => {
    assert.equal(nameToken('full', 'לקוחות יקרים'), '{שם|לקוחות יקרים}');
    assert.equal(nameToken('first', ' {a}|b '), '{שם פרטי|ab}');
    assert.equal(nameToken('full', ''), '{שם}');
    assert.deepEqual(fieldsWithoutFallback('{שם} {שם|חברים} {שם פרטי| }'), ['{שם}', '{שם פרטי| }']);
    assert.ok(localLint({ subject: '[פרסומת] {שם}', body: '', commercialLabel: true, senderIdentityLine: 'x' }).some((i) => i.id === 'L-13'));
  });
  it('L-14: all blocks conditional blocks the send; a deleted group does too', () => {
    const base = { subject: '[פרסומת] א', body: '', commercialLabel: true, senderIdentityLine: 'x' };
    for (const conditional of [{ onlyConditional: true, missingGroup: false }, { onlyConditional: false, missingGroup: true }]) {
      assert.equal(localLint({ ...base, conditional }).find((i) => i.id === 'L-14')?.severity, 'block');
    }
    assert.equal(localLint(base).some((i) => i.id === 'L-14'), false);
  });
});

describe('designer: what is sent is what the server accepts', () => {
  const types: BlockType[] = ['hero', 'heading', 'text', 'list', 'button', 'callout', 'product', 'coupon', 'event', 'columns', 'quote', 'divider', 'spacer'];
  it('holds incomplete blocks back, and everything it does send parses on the SERVER model', () => {
    const fresh = types.map((t) => newBlock(t));
    const sent = saveable(design(...fresh, text('ok')))!;
    const parsed = parseDesign(sent);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.deepEqual(sent.blocks.map((b) => b.type).sort(), ['button', 'divider', 'spacer', 'text']);
    assert.equal(saveable(design(newBlock('text'))), null);
  });
  it('a new block is incomplete or already valid, never something the server refuses', () => {
    for (const t of types) {
      const b = newBlock(t);
      if (blockIssues(b).length === 0) assert.equal(parseDesign(design(b)).ok, true, t);
      assert.equal(hasOwnWords(b), false, t);
    }
    assert.equal(hasOwnWords({ ...newBlock('product'), description: 'x' } as DesignBlock), true);
  });
  it('follows the server: no link on a button, invisible characters are not words, punycode hosts', () => {
    const b = { ...newBlock('button'), label: 'ראו https://a.example' } as DesignBlock;
    assert.deepEqual(blockIssues(b), [{ field: 'label', problem: 'invalid' }]);
    assert.equal(parseDesign(design(b)).ok, false);
    const ghost = text('g', '\u200B\u2063');
    assert.deepEqual(blockIssues(ghost), [{ field: 'text', problem: 'required' }]);
    assert.equal(isContentBlock(ghost), false);
    assert.equal(onlyConditional(design(ghost)), true);
    const link = (url: string) => ({ ...newBlock('button'), action: 'link', url }) as DesignBlock;
    assert.equal(punycodeHost('https://раypal.example/x'), 'xn--ypal-43d9g.example');
    assert.equal(punycodeHost('https://חנות.example'), null);
    const stored = parseDesign(design(link('https://раypal.example/x')));
    assert.ok(stored.ok && JSON.stringify(stored.design).includes('xn--ypal-43d9g'));
    assert.deepEqual(blockIssues(link('https://a\u200B.example')), [{ field: 'url', problem: 'invalid' }]);
  });
  it('a link button needs a real address', () => {
    const link = { ...newBlock('button'), action: 'link' as const };
    assert.deepEqual(blockIssues({ ...link, url: '' } as DesignBlock), [{ field: 'url', problem: 'required' }]);
    assert.deepEqual(blockIssues({ ...link, url: 'example.com' } as DesignBlock), [{ field: 'url', problem: 'invalid' }]);
    assert.deepEqual(blockIssues({ ...link, url: 'https://example.co.il/a' } as DesignBlock), []);
  });
  it('drops blank list lines, and a template keeps no file and no condition', () => {
    const list = { ...newBlock('list'), items: ['א', '', 'ב'] } as DesignBlock;
    assert.deepEqual((saveable(design(list))!.blocks[0] as { items: string[] }).items, ['א', 'ב']);
    const conditional = { ...text('a'), showTo: { groupId: '11111111-1111-4111-8111-111111111111', mode: 'in' as const } };
    const file = newBlock('file', { fileId: 'f', name: 'n', sizeText: '1', requestAddress: 'a@b' });
    const out = reusableDesign(design(conditional, file));
    assert.deepEqual([out.files, out.conditions, out.design!.blocks.length, out.design!.blocks[0]!.showTo], [1, 1, 1, null]);
  });
  it('reads the server error path against the ids that were sent', () => {
    assert.deepEqual(parseDesignPath('blocks.1.columns.0.text', ['a', 'b']), { blockId: 'b', field: 'columns.0.text' });
    assert.deepEqual(parseDesignPath('design.preheader', ['a']), { blockId: null, field: 'design.preheader' });
  });
});

describe('designer: Jerusalem wall time, whatever zone the browser is in', () => {
  it('winter is UTC+2, summer UTC+3', () => {
    assert.equal(jerusalemToIso('2026-01-15', '09:00'), '2026-01-15T07:00:00.000Z');
    assert.equal(jerusalemToIso('2026-07-15', '09:00'), '2026-07-15T06:00:00.000Z');
  });
  it('around the clock changes: spring forward 27/03/2026, back 25/10/2026', () => {
    assert.equal(jerusalemToIso('2026-03-27', '01:00'), '2026-03-26T23:00:00.000Z');
    assert.equal(jerusalemToIso('2026-03-27', '03:30'), '2026-03-27T00:30:00.000Z');
    // 02:30 does not exist that night: the same moment one hour later.
    assert.deepEqual(jerusalemWall(Date.parse(jerusalemToIso('2026-03-27', '02:30')!)), { date: '2026-03-27', time: '03:30' });
    // 01:30 happens twice that night: the first one.
    assert.equal(jerusalemToIso('2026-10-25', '01:30'), '2026-10-24T22:30:00.000Z');
    assert.equal(jerusalemToIso('2026-10-25', '03:00'), '2026-10-25T01:00:00.000Z');
  });
  it('round-trips and refuses nonsense', () => {
    assert.deepEqual(jerusalemWall(Date.parse('2026-12-31T22:30:00Z')), { date: '2027-01-01', time: '00:30' });
    assert.equal(jerusalemToIso('', '09:00'), null);
    assert.equal(jerusalemToIso('2026-01-01', '25:00'), null);
  });
});
