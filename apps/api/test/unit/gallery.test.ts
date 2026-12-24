/**
 * The ready designs as a collection. That each one renders and passes the filter check is in `design.test.ts`; here: that they
 * are different from each other in build and look, state no fact, and read well as plain text. The blocks and looks that
 * were added for them are covered at the end.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { designBodyText } from '../../src/domain/design/content.ts';
import { GALLERY, GALLERY_CATEGORIES, gallerySummary, sampleWordsIn } from '../../src/domain/design/gallery.ts';
import { markedSamples } from '../../src/domain/design/gallery/build.ts';
import { parseDesign, type Block, type EmailDesign } from '../../src/domain/design/model.ts';
import { NOBODY } from '../../src/domain/design/personalize.ts';
import { renderDesignHtml, renderDesignText, type RenderContext } from '../../src/domain/design/render.ts';

const AROUND = { brandName: 'חנות', replyAddress: 'o@shop.example' };
const ctx: RenderContext = { ...AROUND, person: NOBODY, groupIds: null };
/** What a block looks like, words aside: its kind, its look, how many parts it has, and the ground it stands on. */
const shape = (b: Block): string => {
  const o = b as unknown as Record<string, unknown>;
  return [b.type, b.type === 'list' ? o['style'] : '', b.type === 'callout' ? o['tone'] : '', o['look'] ?? '', o['shape'] ?? '', b.band ?? ''].join(':');
};
const kinds = (d: EmailDesign): string[] => d.blocks.map((b) => b.type);
/** Edit distance over the length of the longer: 0 = the same sequence, 1 = nothing in common. */
function distance(a: readonly string[], b: readonly string[]): number {
  let row = b.map((_x, i) => i + 1);
  a.forEach((x, i) => { let left = i + 1; row = b.map((y, j) => (left = Math.min(left + 1, row[j]! + 1, (j === 0 ? i : row[j - 1]!) + (x === y ? 0 : 1)))); });
  return (row.at(-1) ?? a.length) / Math.max(a.length, b.length);
}
type Kin = { a: string; b: string; built: number };
function tooAlike(items: readonly { key: string; design: EmailDesign }[]): string[] {
  const out: Kin[] = [];
  items.forEach((x, i) => items.slice(i + 1).forEach((y) => {
    const built = distance(x.design.blocks.map(shape), y.design.blocks.map(shape));
    const sameColours = x.design.palette === y.design.palette;
    // One and the same order of parts is a copy in any colour; nearly the same is one when the colours are the same too.
    if (kinds(x.design).join() === kinds(y.design).join() || built < 0.34 || (sameColours && built < 0.5)) out.push({ a: x.key, b: y.key, built });
  }));
  return out.map((k) => `${k.a} ~ ${k.b} (${k.built.toFixed(2)})`);
}

describe('the gallery', () => {
  it('holds at least sixty, in every category, each found by its key', () => {
    assert.ok(GALLERY.length >= 60, String(GALLERY.length));
    assert.equal(new Set(GALLERY.map((g) => g.key)).size, GALLERY.length);
    assert.equal(new Set(GALLERY.map((g) => g.name)).size, GALLERY.length);
    for (const c of GALLERY_CATEGORIES) assert.ok(GALLERY.filter((g) => g.category === c).length >= 4, c);
  });
  it('no two are the same design with other words', () => {
    assert.deepEqual(tooAlike(GALLERY), []);
    // Every palette and every opening is really used, and none carries the collection.
    const count = (of: (d: EmailDesign) => string): number[] => { const m = new Map<string, number>(); for (const g of GALLERY) m.set(of(g.design), (m.get(of(g.design)) ?? 0) + 1); return [...m.values()]; };
    assert.equal(count((d) => d.palette).length, 14); assert.ok(Math.max(...count((d) => d.palette)) <= GALLERY.length / 6);
    const opening = count((d) => shape(d.blocks.find((b) => b.type !== 'spacer')!)); assert.ok(opening.length >= 10); assert.ok(Math.max(...opening) <= GALLERY.length / 4);
  });
  it('made to fail: a copy in other colours, and a copy with one part more', () => {
    const g = GALLERY.find((x) => x.key === 'price-list')!;
    assert.equal(tooAlike([g, { key: 'copy', design: { ...g.design, palette: 'plum' } }]).length, 1);
    assert.equal(tooAlike([g, { key: 'longer', design: { ...g.design, blocks: [...g.design.blocks, { id: 'x', type: 'divider', showTo: null }] } }]).length, 1);
  });
  it('states no fact: every number, price, time and code in one is a sample the check points at', () => {
    const loose: string[] = [];
    for (const g of GALLERY) {
      // The numbers of a list are the renderer's, and an example of an answer is not a fact about the business.
      let t = designBodyText(g.design, AROUND).replace(/^\d+\. /gm, '').replace(/^לדוגמה: .*$/gm, '');
      for (const s of sampleWordsIn(t).sort((a, b) => b.length - a.length)) t = t.replaceAll(s, '');
      if (/\d/.test(t)) loose.push(`${g.key}: ${/.*\d.*/.exec(t)![0]}`);
      assert.doesNotMatch(t, /[‹›]/, g.key);
    }
    assert.deepEqual(loose, []);
  });
  it('a sample is never also a word some design means', () => {
    const { whole, meant } = markedSamples();
    assert.deepEqual([...whole].filter((w) => meant.has(w)), []);
    // Ordinary mail, with prices, times and the same words inside sentences.
    const real = ['המחיר 100 ₪ בלבד, או 1,000 ₪ לסט', 'שעה: 20:00', 'שעה: 10:00-12:00', 'כתבו לנו את שם הספר ונחפש', '▪ מה להביא', '▪ פרטים', 'טלפון: 1-800-200-300', 'הזמינו לפי שם המוצר בקטלוג', '• עגבניות: 5.00 ₪'].join('\n');
    assert.deepEqual(sampleWordsIn(real), []);
    assert.deepEqual(sampleWordsIn('• שם המוצר: 00 ₪ (למי היא מתאימה)\nשעה: 00:00'), ['00 ₪', '00:00', 'שם המוצר', 'למי היא מתאימה']);
  });
  it('reads well as plain text: words before links, no empty part, no doubled blank line, and a greeting without a name', () => {
    for (const g of GALLERY) {
      const t = renderDesignText(g.design, ctx);
      assert.ok(t.replace(/\s/g, '').length > 40, g.key);
      assert.doesNotMatch(t, /\n{3,}|[{}]|(?<!\*)\*\*(?!\*)|undefined/, g.key);
      assert.doesNotMatch(t, /^(?:•|▪|\d+\.|—|:)\s*$/m, g.key);
      assert.doesNotMatch(t, /https?:/, `${g.key}: a starter cannot know an address`);
      assert.doesNotMatch(g.subject, /[!{]|\d/, g.key); assert.ok([...g.subject].length <= 45, g.key);
    }
  });
  it('is light to list', () => {
    const bytes = Buffer.byteLength(JSON.stringify(GALLERY.map(gallerySummary)));
    assert.ok(bytes < 30_000, `${bytes}`);
    for (const g of GALLERY) { const html = renderDesignHtml({ design: g.design, ctx, footerText: 'F' }); assert.ok(html.length < 40_000, `${g.key} ${html.length}`); }
  });
});

describe('the blocks and looks added for it', () => {
  const parse = (blocks: unknown[]) => parseDesign({ blocks });
  const err = (b: unknown): string => { const r = parse([b]); return r.ok ? 'ok' : `${r.error.path}:${r.error.code}`; };
  it('rows: empty ones go, half-filled ones are refused at their place', () => {
    const r = parse([{ type: 'prices', rows: [{ name: '', note: '', price: '' }, { name: 'לחם', price: '9 ₪', evil: 1 }] }]);
    assert.ok(r.ok); assert.deepEqual((r.design.blocks[0] as { rows: unknown }).rows, [{ name: 'לחם', note: '', price: '9 ₪' }]);
    assert.equal(err({ type: 'prices', rows: [{ name: 'a' }, { price: '9' }] }), 'blocks.0.rows.1.name:required');
    assert.equal(err({ type: 'details', rows: [{ label: 'a' }] }), 'blocks.0.rows.0.value:required');
    assert.equal(err({ type: 'steps', rows: [{ text: 'a' }] }), 'blocks.0.rows.0.title:required');
    assert.equal(err({ type: 'stats', rows: Array(5).fill({ value: '1', label: 'a' }) }), 'blocks.0.rows:too_many');
    assert.equal(err({ type: 'stats', rows: [{}] }), 'blocks.0.rows:required'); assert.equal(err({ type: 'steps', rows: 'x' }), 'blocks.0.rows:required');
    assert.equal(err({ type: 'steps', rows: [{ title: '{{swenlly:file:x}}' }] }), 'blocks.0.rows.0.title:reserved_token');
  });
  it('an ordinary look leaves no trace, so a stored design keeps its digest', () => {
    const r = parse([{ type: 'hero', title: 'a', look: 'accent', band: 'none' }, { type: 'button', label: 'a', action: 'reply', shape: 'rounded' }, { type: 'divider', look: 'x' }, { type: 'heading', text: 'a', look: null }]);
    assert.ok(r.ok); for (const b of r.design.blocks) for (const k of ['look', 'band', 'shape']) assert.equal(k in b, false, `${b.type}.${k}`);
  });
  it('a design stored before them is the same mail to the byte: an approval is bound to its digest', () => {
    const picture = { pictureId: '33333333-3333-4333-8333-333333333333', sha256: 'a'.repeat(64), width: 800, height: 400, bytes: 9, kind: 'jpeg', alt: 'A' };
    const r = parseDesign({ palette: 'wine', preheader: 'P', blocks: [
      { id: 'a', type: 'hero', title: 'T', kicker: 'K', subtitle: 'S', picture }, { id: 'b', type: 'hero', title: 'T', look: 'dark' }, { id: 'c', type: 'heading', text: 'H', level: 1, align: 'center' }, { id: 'd', type: 'text', text: '**X**\nY' },
      { id: 'e', type: 'list', style: 'check', items: ['1', '2'] }, { id: 'f', type: 'button', label: 'B', url: 'https://shop.example/a' }, { id: 'g', type: 'button', label: 'R', action: 'reply', style: 'outline' }, { id: 'h', type: 'callout', title: 'C', text: 'D', tone: 'warning' },
      { id: 'i', type: 'product', title: 'P', description: 'E', price: '4', oldPrice: '6', note: 'N', picture }, { id: 'j', type: 'coupon', title: 'O', code: 'Z' }, { id: 'k', type: 'event', title: 'V', date: 'D', time: 'T', place: 'L' },
      { id: 'l', type: 'columns', columns: [{ title: 'A', text: 'B' }, { title: '', text: 'C' }] }, { id: 'm', type: 'quote', text: 'U', author: 'W' }, { id: 'n', type: 'divider' }, { id: 'o', type: 'spacer' }, { id: 'p', type: 'pictureText', picture, side: 'end', title: 'PT', text: 'PX' }] });
    assert.ok(r.ok);
    const digest = createHash('sha256').update(JSON.stringify(r.design)).update(renderDesignHtml({ design: r.design, ctx, footerText: 'F' })).update(renderDesignText(r.design, ctx)).digest('hex');
    // Taken from the renderer as it was before the new blocks. A deliberate change of the old mail changes this line, and unsent approvals with it.
    assert.equal(digest, '2e0d23ca1c6018b462d218d7134b55addce7cc420536d013db298e1a3ba24195');
  });
  it('neighbours in a tinted section share one, and a hidden neighbour does not split it', () => {
    const G = '11111111-1111-4111-8111-111111111111';
    const r = parse([{ type: 'text', text: 'A' }, { type: 'text', text: 'B', band: 'tint' }, { type: 'text', text: 'C', showTo: { groupId: G, mode: 'in' } }, { type: 'text', text: 'D', band: 'tint' }, { type: 'text', text: 'E' }]);
    assert.ok(r.ok);
    const sections = (groupIds: ReadonlySet<string>): number => renderDesignHtml({ design: r.design, ctx: { ...ctx, groupIds }, footerText: 'F' }).match(/padding:24px 28px 24px 28px;background-color:/g)!.length;
    assert.equal(sections(new Set([G])), 2); assert.equal(sections(new Set()), 1);
  });
  it('the reader\'s name and the owner\'s fields work inside rows, in both parts', () => {
    const r = parse([{ type: 'details', rows: [{ label: 'לכבוד', value: '{שם|לקוח יקר}' }] }, { type: 'steps', rows: [{ title: '{שם|לכם}', text: '**ב** <i>' }] }]);
    assert.ok(r.ok); const named = { ...ctx, person: { name: 'משה' } };
    assert.equal(renderDesignText(r.design, named), 'לכבוד: משה\n\n1. משה\nב <i>');
    const html = renderDesignHtml({ design: r.design, ctx: named, footerText: 'F' });
    assert.match(html, /<strong>ב<\/strong> &lt;i&gt;/); assert.equal(html.match(/משה/g)!.length, 2);
  });
});
