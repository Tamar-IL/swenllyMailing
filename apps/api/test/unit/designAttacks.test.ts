/** Review findings on the pure half of the designer: each case here was accepted, or slow, before the fix round. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { restoreFields, tokeniseFields } from '../../src/domain/assistant/piiTokens.ts';
import { lintBroadcast, type LintInput } from '../../src/domain/broadcast/filterLint.ts';
import { inlineHtml } from '../../src/domain/design/markup.ts';
import { isContentBlock, parseDesign, safeUrl } from '../../src/domain/design/model.ts';

const LINT: LintInput = { subject: 'א', bodyText: 'טקסט', bodyHtml: null, attachmentBytes: [], advertisingLabelRequired: false, senderIdentification: 'ש', footerText: '', linkAllowlist: [], attachmentMaxBytes: 1 };
const rules = (o: Partial<LintInput>): string[] => lintBroadcast({ ...LINT, ...o }).findings.map((f) => f.rule);
const code = (block: object): string => { const r = parseDesign({ blocks: [block] }); return r.ok ? 'ok' : r.error.code; };

describe('design input that is slow, or not what it looks like', () => {
  it('a huge run of spaces or full stops costs milliseconds, not minutes', () => {
    const cost = cpuTimer();
    assert.equal(code({ type: 'text', text: `א${' '.repeat(400_000)}א` }), 'too_long');
    assert.equal(code({ type: 'text', text: `א${' '.repeat(4_900)}א` }), 'ok');
    for (let i = 0; i < 20; i++) inlineHtml(`https://a.example/${'.'.repeat(4_900)}א`, { accent: '#000000' });
    const ms = cost(); assert.ok(ms < 1_000, `${ms} ms`);
  });
  it('a lane token is refused however it is spelled', () => {
    for (const t of ['{{swenlly:file:x}}', '{{swen**lly**:file:x}}', '{{swen\u200Blly:x}}', '=={=={swenlly:x}}']) assert.equal(code({ type: 'text', text: t }), 'reserved_token', t);
  });
  it('an address with an invisible character is refused, and look-alike letters are written out as what they are', () => {
    assert.equal(safeUrl('https://shop\u200B.example/a'), null);
    assert.equal(safeUrl('https://shop.example/a\u2060'), null);
    assert.match(safeUrl('https://\u0440\u0430ypal.example/x')!, /^https:\/\/xn--/);
    assert.equal(safeUrl('https://חנות.example/מבצע'), 'https://חנות.example/מבצע');
  });
  it('a button label is not a second link, and invisible text is not content', () => {
    assert.equal(code({ type: 'button', label: 'https://bank.example', action: 'link', url: 'https://x.example/a' }), 'invalid');
    const r = parseDesign({ blocks: [{ type: 'text', text: '\u200B\u2060' }] });
    assert.ok(r.ok && !r.design.blocks.some(isContentBlock));
  });
});

describe('lint: what the reader gets, not what was typed', () => {
  it('a fallback is read as text of the message, so a link cannot hide in it', () => {
    assert.ok(rules({ bodyText: 'קחו https://{שם|drive.google.com/x}' }).includes('L-05'));
    assert.ok(rules({ subject: `שלום {שם|${'א'.repeat(55)}} ${'ב'.repeat(30)}` }).includes('L-08'));
    assert.deepEqual(rules({ bodyText: 'שלום {שם|חברים}' }), rules({}));
  });
  it('L-03 names every site; L-05 wants an address, not the word mailto', () => {
    const f = lintBroadcast({ ...LINT, bodyText: 'https://a.example/1 https://b.example/2' }).findings.find((x) => x.rule === 'L-03')!;
    assert.match(f.message, /a\.example.*b\.example/);
    assert.ok(rules({ bodyText: 'https://drive.google.com/x mailto:' }).includes('L-05'));
    assert.ok(!rules({ bodyText: 'https://drive.google.com/x mailto:a@shop.example' }).includes('L-05'));
  });
  it('L-04: a longer printed address does not excuse a shorter hidden one, nor any address in hand-written HTML', () => {
    const html = (shown: string): string => `<a href="https://a.example/x">לחצו</a><p>${shown}</p>`;
    assert.ok(rules({ designed: true, bodyHtml: html('https://a.example/x-other') }).includes('L-04'));
    assert.ok(!rules({ designed: true, bodyHtml: html('https://a.example/x') }).includes('L-04'));
    assert.ok(rules({ bodyHtml: html('https://a.example/x') }).includes('L-04'));
  });
});

describe('L-16: a message mail apps would cut', () => {
  it('is reported over 90,000 bytes (Hebrew counts double), and not under', () => {
    assert.ok(rules({ designed: true, bodyHtml: 'א'.repeat(45_001) }).includes('L-16'));
    assert.ok(!rules({ designed: true, bodyHtml: 'א'.repeat(44_000) }).includes('L-16'));
  });
  it('is refused past 96,000: the way off the list would be cut away with the end', () => {
    const at = (n: number): string | undefined => lintBroadcast({ ...LINT, designed: true, bodyHtml: 'א'.repeat(n) }).findings.find((f) => f.rule === 'L-16')?.severity;
    assert.deepEqual([at(45_000), at(45_001), at(48_000), at(48_001)], [undefined, 'warn', 'warn', 'block']);
  });
});

describe('placeholders: nothing may be glued to one', () => {
  const t = tokeniseFields({ body: 'כתבו orders@shop.example או חייגו 050-7654321.' });
  const code = (body: string): string => { const r = restoreFields({ body }, t.map); return r.ok ? 'ok' : r.code; };
  it('refuses what would restore to somebody else\'s contact', () => {
    for (const [a, b] of [['⟦כתובת 1⟧.evil.example', '⟦טלפון 1⟧'], ['x-⟦כתובת 1⟧', '⟦טלפון 1⟧'], ['⟦כתובת 1⟧', '9⟦טלפון 1⟧'], ['⟦כתובת 1⟧', '⟦טלפון 1⟧22'], ['⟦כתובת 1⟧', '{שם|⟦טלפון 1⟧}'], ['⟦כתובת 1⟧', '⟦טלפון 1⟧ ⟦טלפון  2⟧']]) {
      assert.equal(code(`${a} או ${b}`), 'placeholder_changed', `${a} ${b}`);
    }
  });
  it('keeps ordinary writing: prefixes, punctuation, wa.me', () => {
    for (const b of ['חייגו ל⟦טלפון 1⟧, או כתבו ל-⟦כתובת 1⟧.', 'https://wa.me/⟦טלפון 1⟧ (⟦כתובת 1⟧)', '⟦כתובת 1⟧\n⟦טלפון 1⟧!']) assert.equal(code(b), 'ok', b);
  });
  it('and an unusual neighbour the owner wrote themselves is not held against them', () => {
    const own = tokeniseFields({ body: 'tel050-7654321x' });
    assert.ok(restoreFields(own.fields, own.map).ok);
  });
});
