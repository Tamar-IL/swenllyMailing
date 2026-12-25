/** Choosing among many ready designs, and the blocks made of rows. The list is the server's own, so its keys and names are checked too. */
import { rtl, React, router, hooks, installFetch, calls, type Call } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GALLERY, GALLERY_CATEGORIES, gallerySummary } from '../../api/src/domain/design/gallery.ts';
import { DESIGN_LIMITS, parseDesign } from '../../api/src/domain/design/model.ts';
import { PALETTES } from '../../api/src/domain/design/theme.ts';
import * as he from '../src/i18n/heDesigner.ts';
import * as en from '../src/i18n/enDesigner.ts';
import * as hp from '../src/i18n/hePictures.ts';
import type { BlockType, DesignBlock, GalleryItem } from '../src/lib/api.ts';
import { blockIssues, blockSummary, designText, hasOwnWords, LIMITS, newBlock, saveable, emptyDesign, ROWS } from '../src/lib/design.ts';

(window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter } = router;
const { GalleryDialog } = await import('../src/components/designer/GalleryDialog.tsx');
const { BlockFields } = await import('../src/components/designer/BlockFields.tsx');
const axeCore = (await import('axe-core')).default;
afterEach(() => cleanup());

const items = GALLERY.map(gallerySummary);
const inApp = (node: React.ReactNode) => render(<hooks.ToastProvider><MemoryRouter>{node}</MemoryRouter></hooks.ToastProvider>);
const clean = async (root: Element) => {
  const result = await axeCore.run(root as never, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const template = (n: number) => ({ id: `t${n}`, name: `תבנית ${n}`, subject: 's', bodyText: 'גוף', design: null, contentVersion: 1, assistantDraft: false });
function show(over: { templates?: unknown[]; fail?: () => boolean } = {}) {
  const log: Call[] = installFetch({
    '/api/design-gallery': () => ({ json: { items, branded: false } }),
    '/api/design-gallery/item': ({ path }) => {
      if (over.fail?.()) return { status: 500, json: { error: 'internal_error' } };
      const g = GALLERY.find((x) => x.key === new URL(path, 'http://x').searchParams.get('key'))!;
      return { json: { item: { ...gallerySummary(g), design: g.design, spots: g.spots, branded: null } } };
    },
    '/api/templates': () => ({ json: { templates: over.templates ?? [] } }),
  });
  const picked: GalleryItem[] = []; const closed: number[] = [];
  const ui = inApp(<GalleryDialog open onClose={() => closed.push(1)} onBlank={() => {}} onPick={(i) => picked.push(i)} onTemplate={() => {}} />);
  return { ui, log, picked, closed };
}
const names = (ui: ReturnType<typeof render>): string[] => [...ui.baseElement.querySelectorAll('[data-open]')].map((b) => b.textContent!);

describe('gallery: finding one design among many', () => {
  it('every design and topic of the server has its words in both languages', () => {
    const english = items.map((i) => en.gallery.itemName(i.key, ''));
    assert.deepEqual(items.filter((i) => !/^[A-Z]/.test(en.gallery.itemName(i.key, '')) || en.gallery.itemWords(i.key) === '').map((i) => i.key), []);
    assert.equal(new Set(english).size, items.length);
    for (const w of [he, en]) assert.deepEqual(Object.keys(w.gallery.categories).sort(), [...GALLERY_CATEGORIES].sort());
  });
  it('a topic, a search with any quote mark, and an order; the count is said', async () => {
    const { ui } = show();
    await ui.findByText(he.gallery.count.many(items.length));
    assert.deepEqual(names(ui), items.map((i) => i.name));
    fireEvent.click(ui.getByRole('button', { name: he.gallery.categories.food }));
    assert.deepEqual(names(ui), items.filter((i) => i.category === 'food').map((i) => i.name));
    fireEvent.click(ui.getByRole('button', { name: he.gallery.all }));
    const search = ui.getByLabelText(he.gallery.search);
    fireEvent.change(search, { target: { value: 'נדל"ן רשימה' } }); assert.equal(names(ui)[0], 'הדירות של השבוע', 'the best first'); assert.ok(names(ui).length < 6);
    fireEvent.change(search, { target: { value: 'קיטרינג' } }); assert.equal(names(ui).length, 1); ui.getByText(he.gallery.count.one);
    fireEvent.change(search, { target: { value: 'בלבלבל' } }); ui.getByText(he.gallery.nothing('בלבלבל')); assert.equal(names(ui).length, items.length, 'never an empty page');
    fireEvent.change(search, { target: { value: 'מחירון לקסדות' } }); ui.getByText(he.gallery.near('מחירון לקסדות')); assert.equal(names(ui)[0], 'מחירון');
    fireEvent.click(ui.getByRole('button', { name: he.gallery.clear })); assert.equal(names(ui).length, items.length);
    fireEvent.change(ui.getByLabelText(he.gallery.sort), { target: { value: 'name' } });
    assert.deepEqual(names(ui), items.map((i) => i.name).sort((a, b) => a.localeCompare(b, 'he')));
    await clean(ui.baseElement);
  });
  it('an English word finds the same design in the Hebrew screens', async () => {
    const { ui } = show(); await ui.findByText(he.gallery.count.many(items.length));
    for (const [word, key] of [['catering', 'catering'], ['Bakery', 'bakery-orders'], ['newsletter', 'newsletter']] as const) {
      fireEvent.change(ui.getByLabelText(he.gallery.search), { target: { value: word } });
      await waitFor(() => assert.equal(names(ui)[0], items.find((i) => i.key === key)!.name, word)); assert.ok(names(ui).length < 12, word);
    }
  });
  it('is seen at both widths before it is chosen; Escape goes back to the same place, and once more closes', async () => {
    const { ui, picked, closed, log } = show();
    const open = await ui.findByRole('button', { name: he.gallery.view('מחירון') });
    fireEvent.click(open);
    const frame = () => ui.getAllByTitle(he.preview.frame).find((x) => x.tagName === 'IFRAME')!;
    assert.match(frame().getAttribute('src')!, /key=price-list$/); assert.equal(frame().style.inlineSize, '640px');
    fireEvent.click(ui.getByRole('button', { name: he.preview.phone })); assert.equal(frame().style.inlineSize, '390px');
    await clean(ui.baseElement);
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.ok(ui.queryByRole('button', { name: he.gallery.useThis }) === null); assert.equal(closed.length, 0);
    assert.equal(document.activeElement?.getAttribute('data-open'), 'price-list');
    fireEvent.keyDown(document, { key: 'Escape' }); assert.equal(closed.length, 1);
    assert.equal(calls(log, 'GET', '/api/design-gallery/item').length, 0, 'a design is asked for only when it is chosen');
    fireEvent.click(ui.getByRole('button', { name: he.gallery.view('מחירון') })); fireEvent.click(ui.getByRole('button', { name: he.gallery.useThis }));
    await waitFor(() => assert.equal(picked[0]?.key, 'price-list')); assert.ok(picked[0]!.design.blocks.length > 0);
  });
  it('a design that does not open is said, and may be tried again', async () => {
    let down = true;
    const { ui, picked } = show({ fail: () => down });
    const use = await ui.findByRole('button', { name: he.gallery.useNamed('מחירון') });
    fireEvent.click(use); await ui.findByText(he.gallery.pickFailed); assert.equal(picked.length, 0);
    down = false; fireEvent.click(use); await waitFor(() => assert.equal(picked.length, 1)); assert.ok(ui.queryByText(he.gallery.pickFailed) === null);
  });
  it('own templates come first, a few of them, and all of them under their own topic', async () => {
    const { ui } = show({ templates: [1, 2, 3, 4, 5, 6].map(template) });
    await ui.findByRole('button', { name: he.gallery.useNamed('תבנית 4') });
    assert.ok(ui.queryByRole('button', { name: he.gallery.useNamed('תבנית 5') }) === null);
    fireEvent.click(ui.getByRole('button', { name: he.gallery.mine }));
    ui.getByRole('button', { name: he.gallery.useNamed('תבנית 6') }); assert.equal(names(ui).length, 0);
  });
});

describe('blocks made of rows', () => {
  const types = Object.keys(ROWS) as (keyof typeof ROWS)[];
  it('the editor and the server agree: palettes, limits, and what is missing', () => {
    for (const w of [he, en]) assert.deepEqual(Object.entries(w.PALETTE).map(([k, p]) => [k, p.color]), Object.entries(PALETTES).map(([k, p]) => [k, p.accent]));
    for (const k of ['steps', 'stats', 'items', 'short'] as const) assert.equal(LIMITS[k], DESIGN_LIMITS[k]);
    for (const type of types) {
      const fresh = newBlock(type); assert.ok(blockIssues(fresh).length > 0, type); assert.equal(hasOwnWords(fresh), false); assert.equal(hasOwnWords({ ...fresh, band: 'tint' }), false);
      const { fields, max } = ROWS[type];
      for (const [key, limit, required] of fields) {
        const row = (over: Record<string, string>) => [{ ...Object.fromEntries(fields.map(([k]) => [k, 'מילה'])), ...over }];
        const b = (over: Record<string, string>) => ({ ...fresh, rows: row(over) }) as DesignBlock;
        const server = (x: DesignBlock) => parseDesign({ blocks: [x] }).ok;
        assert.equal(blockIssues(b({ [key]: '' })).length > 0, required, `${type}.${key}`); assert.equal(server(b({ [key]: '' })), !required, `${type}.${key}`);
        assert.equal(server(b({ [key]: 'א'.repeat(limit) })), true); assert.equal(server(b({ [key]: 'א'.repeat(limit + 1) })), false, `${type}.${key} ${limit}`);
      }
      const many = (n: number) => parseDesign({ blocks: [{ ...fresh, rows: Array.from({ length: n }, () => Object.fromEntries(fields.map(([k]) => [k, 'מילה']))) }] }).ok;
      assert.deepEqual([many(max), many(max + 1)], [true, false], type);
    }
  });
  it('empty rows are not sent, and the row in one line names what is in it', () => {
    const b = { ...newBlock('prices'), title: '', rows: [{ name: '', note: '', price: '' }, { name: 'לחם', note: '', price: '9 ₪' }] } as DesignBlock;
    assert.deepEqual((saveable({ ...emptyDesign(), blocks: [b] })!.blocks[0] as { rows: unknown[] }).rows, [{ name: 'לחם', note: '', price: '9 ₪' }]);
    assert.equal(blockSummary(b), 'לחם'); assert.equal(designText({ ...emptyDesign(), blocks: [b] }), 'לחם\n9 ₪');
  });
  function Editor({ start, error }: { start: DesignBlock; error?: { field: string; message: string } }) {
    const [b, set] = React.useState(start);
    return <><BlockFields block={b} onChange={set} error={error ?? null} /><output data-testid="b">{JSON.stringify(b)}</output></>;
  }
  const value = (ui: ReturnType<typeof render>) => JSON.parse(ui.getByTestId('b').textContent!) as { rows: { name: string }[]; look?: string; band?: string; shape?: string };
  it('rows are added, moved and removed, and the keyboard stays with them', async () => {
    const ui = inApp(<Editor start={{ ...newBlock('prices'), rows: [{ name: 'א', note: '', price: '' }, { name: 'ב', note: '', price: '' }] } as DesignBlock} />);
    const w = he.ROW_WORDS.prices;
    fireEvent.click(ui.getByRole('button', { name: `${he.editor.down}: ${w.row(1)}` }));
    assert.deepEqual(value(ui).rows.map((r) => r.name), ['ב', 'א']);
    assert.equal(document.activeElement?.getAttribute('aria-label'), `${he.editor.up}: ${w.row(2)}`);
    fireEvent.click(ui.getByRole('button', { name: w.add })); assert.equal(value(ui).rows.length, 3);
    assert.equal((document.activeElement as HTMLInputElement).tagName, 'INPUT'); assert.equal(document.activeElement?.closest('fieldset')?.getAttribute('data-row'), '2');
    fireEvent.click(ui.getByRole('button', { name: `${he.editor.remove}: ${w.row(3)}` })); assert.equal(value(ui).rows.length, 2);
    await clean(ui.container);
  });
  it('a refusal of the server lands on its row, past the empty ones it was not sent', () => {
    const rows = [{ name: '', note: '', price: '' }, { name: 'א', note: '', price: '' }, { name: 'ב', note: '', price: '' }];
    const ui = inApp(<Editor start={{ ...newBlock('prices'), rows } as DesignBlock} error={{ field: 'rows.1.name', message: 'סירוב' }} />);
    assert.equal(ui.getByText('סירוב').closest('fieldset')?.getAttribute('data-row'), '2');
  });
  it('a background is offered only for the banner that shows it, and goes when another look is chosen', () => {
    const ui = inApp(<Editor start={newBlock('hero')} />);
    assert.ok(ui.queryByLabelText(he.fields.band) === null);
    fireEvent.click(ui.getByLabelText(hp.field.lookSide)); fireEvent.click(ui.getByLabelText(he.fields.band)); assert.equal(value(ui).band, 'tint');
    fireEvent.click(ui.getByLabelText(hp.field.lookDark)); assert.ok(ui.queryByLabelText(he.fields.band) === null);
    assert.deepEqual([value(ui).look, 'band' in value(ui)], ['dark', false]);
  });
  it('an ordinary look is left out of the block, as the server stores it', () => {
    const looks: [BlockType, string, string, 'look' | 'shape' | 'band', string][] = [['button', he.fields.shapePill, he.fields.shapeRounded, 'shape', 'pill'], ['divider', he.fields.dividerDots, he.fields.dividerPlain, 'look', 'dots'], ['text', he.fields.band, he.fields.band, 'band', 'tint'], ['heading', he.fields.rule, he.fields.rule, 'look', 'rule']];
    for (const [type, on, off, key, want] of looks) {
      const ui = inApp(<Editor start={newBlock(type)} />);
      fireEvent.click(ui.getByLabelText(on)); assert.equal(value(ui)[key], want, type);
      fireEvent.click(ui.getByLabelText(off)); assert.equal(key in value(ui), false, type);
      cleanup();
    }
  });
});
