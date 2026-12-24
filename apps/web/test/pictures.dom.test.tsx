/** Pictures, the brand and the file list in a real DOM: words before saving, true consequences before removing, nothing silent. */
import { rtl, React, router, hooks, installFetch, calls, type Call, type Handler } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as heD from '../src/i18n/heDesigner.ts';
import * as hp from '../src/i18n/hePictures.ts';
import type { Brand, DesignBlock, EmailDesign, PictureView } from '../src/lib/api.ts';
import { attempts, designPictures, fit, MAX_HEIGHT, MAX_WIDTH, toFacts } from '../src/lib/pictures.ts';
import { blockIssues, blockSummary, designText, emptyDesign, hasOwnWords, newBlock, wearsBrand, withBrand } from '../src/lib/design.ts';

(window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter } = router;
const { PicturesScreen } = await import('../src/pages/Pictures.tsx');
const { FilesScreen } = await import('../src/pages/Files.tsx');
const { BrandSection } = await import('../src/components/pictures/BrandSection.tsx');
const { PictureField } = await import('../src/components/pictures/PictureField.tsx');
const { PreviewPane } = await import('../src/components/designer/PreviewPane.tsx');
const { GalleryDialog } = await import('../src/components/designer/GalleryDialog.tsx');
const { ThemePanel } = await import('../src/components/designer/ThemePanel.tsx');
const { Toast } = await import('../src/components/primitives.tsx');
const axeCore = (await import('axe-core')).default;
afterEach(() => cleanup());

const pic = (n: number, over: Partial<PictureView> = {}): PictureView => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, name: `תמונה ${n}`, altText: `תיאור ${n}`, contentType: 'image/jpeg', width: 1200, height: 675, sizeBytes: 30_000 * n,
  sha256: String(n).repeat(64), createdAt: '2026-12-01T10:00:00Z', usedIn: 0, ...over,
});
const limits = { pictureBytes: 250_000, messageBytes: 600_000, perTenant: 500, sendable: true };
const library = (pictures: PictureView[], over = {}) => ({ json: { pictures, total: pictures.length, hasMore: false, limits, ...over } });
const inApp = (node: React.ReactNode) => render(<hooks.ToastProvider><MemoryRouter>{node}</MemoryRouter><Toast /></hooks.ToastProvider>);
const routes = (r: Record<string, Handler>): Call[] => installFetch(r);
const clean = async (root: Element) => {
  const result = await axeCore.run(root as never, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

describe('pictures: pure rules', () => {
  it('fits a picture without ever making it larger', () => {
    assert.deepEqual(fit(300, 200), { width: 300, height: 200 });
    const wide = fit(4000, 3000), tall = fit(1000, 9000);
    assert.equal(wide.width, MAX_WIDTH); assert.equal(tall.height, MAX_HEIGHT);
    assert.ok(Math.abs(wide.width / wide.height - 4 / 3) < 0.01);
  });
  it('keeps a see-through picture see-through first, and always ends with something small', () => {
    assert.equal(attempts(true)[0]!.type, 'image/png'); assert.ok(attempts(false).every((a) => a.type === 'image/jpeg'));
    assert.ok(attempts(true).at(-1)!.scale < 0.5);
  });
  it('counts each picture once, and the logo only while the top line shows', () => {
    const p = { ...toFacts(pic(1)), alt: 'x' };
    const b = { ...newBlock('picture'), picture: p } as DesignBlock;
    const d: EmailDesign = { ...emptyDesign(), logo: toFacts(pic(2)), blocks: [b, { ...b, id: 'again' }] };
    assert.deepEqual(designPictures(d).map((x) => x.bytes), [60_000, 30_000]);
    assert.equal(designPictures({ ...d, masthead: false }).length, 1);
  });
  it('a picture block needs a picture, and a picture needs words', () => {
    const empty = newBlock('picture');
    assert.deepEqual(blockIssues(empty), [{ field: 'picture', problem: 'required' }]);
    const wordless = { ...empty, picture: { ...toFacts(pic(1)), alt: ' ' } } as DesignBlock;
    assert.deepEqual(blockIssues(wordless), [{ field: 'picture.alt', problem: 'required' }]);
    const hero = { ...newBlock('hero'), title: 'כותרת', picture: { ...toFacts(pic(1)), alt: '' } } as DesignBlock;
    assert.deepEqual(blockIssues(hero).map((i) => i.field), ['picture.alt']);
    assert.deepEqual(blockIssues({ ...wordless, picture: { ...toFacts(pic(1)), alt: 'במה' }, url: 'javascript:1' } as DesignBlock).map((i) => i.field), ['url']);
    assert.equal(blockSummary({ ...wordless, picture: { ...toFacts(pic(1)), alt: 'במה' } } as DesignBlock), 'במה');
    assert.equal(hasOwnWords(newBlock('pictureText')), false);
    assert.match(designText({ ...emptyDesign(), blocks: [{ ...newBlock('pictureText'), text: 'מילים' } as DesignBlock] }), /מילים/);
  });
  it('the brand starts a new message, and replacing it takes the old logo out', () => {
    const brand: Brand = { palette: 'gold', accent: null, font: 'classic', masthead: true, logo: toFacts(pic(1)) };
    const d = emptyDesign(brand);
    assert.equal(d.logo?.pictureId, pic(1).id); assert.ok(wearsBrand(d, brand));
    assert.equal('logo' in withBrand(d, { ...brand, logo: null }), false);
    assert.equal(wearsBrand(emptyDesign(), brand), false);
  });
});

describe('pictures: the library', () => {
  it('shows the pictures, says which has no words, searches, and loads the rest', async () => {
    const log = routes({
      '/api/pictures': ({ path }) => (path.includes('offset=') ? library([pic(3)], { total: 3 }) : library([pic(1), pic(2, { altText: '', usedIn: 2 })], { total: 3, hasMore: true })),
    });
    const ui = inApp(<PicturesScreen />);
    await ui.findByRole('button', { name: hp.library.open('תמונה 1') });
    ui.getByText(hp.library.missingAlt); ui.getByText(hp.library.used.two); ui.getByText(hp.library.shown(2, 3));
    await clean(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hp.library.more }));
    await ui.findByRole('button', { name: hp.library.open('תמונה 3') });
    assert.equal(ui.queryByRole('button', { name: hp.library.more }), null);
    fireEvent.change(ui.getByLabelText(hp.library.search), { target: { value: 'במה' } });
    await waitFor(() => assert.ok(log.some((c) => decodeURIComponent(c.path).includes('q=במה'))));
  });
  it('an empty library invites, and a provider that cannot carry pictures is said at once', async () => {
    routes({ '/api/pictures': () => library([], { limits: { ...limits, sendable: false } }) });
    const ui = inApp(<PicturesScreen />);
    await ui.findByText(hp.library.empty); ui.getByText(hp.library.notSendable);
  });
  it('a file that is not a picture is refused in plain words, and nothing is sent', async () => {
    const log = routes({ '/api/pictures': () => library([]) });
    const ui = inApp(<PicturesScreen />);
    await ui.findByText(hp.library.empty);
    fireEvent.change(ui.container.querySelector('[data-picture-input]')!, { target: { files: [new File(['no'], 'a.png', { type: 'image/png' })] } });
    await ui.findByText(hp.problems['unreadable']!);
    assert.equal(calls(log, 'POST', '/api/pictures').length, 0);
  });
  it('deleting says what happens to messages that have the picture, and asks first', async () => {
    const id = pic(1).id;
    const log = routes({
      '/api/pictures': () => library([pic(1, { usedIn: 2 })]),
      [`/api/pictures/${id}`]: () => ({ json: { picture: pic(1), uses: [{ kind: 'broadcast', id: 'b', title: 'ערב מיוחד', status: 'draft' }, { kind: 'brand', id: 'brand', title: '', status: null }], usesTotal: 2 } }),
      [`DELETE /api/pictures/${id}`]: () => ({ json: { removed: true, kept: true } }),
    });
    const ui = inApp(<PicturesScreen />);
    fireEvent.click(await ui.findByRole('button', { name: hp.library.open('תמונה 1') }));
    assert.equal((await ui.findByRole('link', { name: 'ערב מיוחד' })).getAttribute('href'), '/broadcasts/new?draft=b');
    await clean(ui.getByRole('dialog'));
    fireEvent.click(ui.getByRole('button', { name: hp.detail.remove }));
    await ui.findByText(hp.detail.removeUsed); ui.getByText(hp.detail.removeLogo);
    assert.equal(calls(log, 'DELETE', `/api/pictures/${id}`).length, 0);
    fireEvent.click(ui.getByRole('button', { name: hp.detail.removeConfirm }));
    await ui.findByText(hp.detail.removedKept);
  });
});

describe('pictures: in a block', () => {
  it('choosing from the library brings its words; a picture without words teaches the library the first ones written', async () => {
    const id = pic(2).id;
    const log = routes({ '/api/pictures': () => library([pic(1), pic(2, { altText: '' })]), [`PATCH /api/pictures/${id}`]: () => ({ json: { picture: pic(2) } }) });
    const Host = () => {
      const [p, setP] = React.useState<import('../src/lib/api.ts').PictureRef | null>(null);
      return <PictureField picture={p} onChange={setP} error={null} altError={null} onAltBlur={() => {}} />;
    };
    const ui = inApp(<Host />);
    fireEvent.click(ui.getByRole('button', { name: new RegExp(hp.field.add) }));
    fireEvent.click(await ui.findByRole('button', { name: hp.picker.choose('תמונה 1') }));
    assert.equal((ui.getByLabelText(hp.field.alt) as HTMLTextAreaElement).value, 'תיאור 1');
    fireEvent.click(ui.getByRole('button', { name: hp.field.change }));
    fireEvent.click(await ui.findByRole('button', { name: hp.picker.choose('תמונה 2') }));
    const alt = ui.getByLabelText(hp.field.alt);
    fireEvent.change(alt, { target: { value: 'במה ריקה' } }); fireEvent.blur(alt);
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/pictures/${id}`)[0]?.body, { altText: 'במה ריקה' }));
    await clean(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hp.field.remove }));
    assert.equal(ui.queryByLabelText(hp.field.alt), null);
  });
});

describe('pictures: the message without its pictures', () => {
  const p = { ...toFacts(pic(1)), alt: 'במה' };
  const withPicture: EmailDesign = { ...emptyDesign(), blocks: [{ ...newBlock('picture'), picture: p } as DesignBlock] };
  const Host = ({ design }: { design: EmailDesign }) => {
    return <PreviewPane base="/api/broadcasts/b/preview" design={design} bodyText="טקסט" version={1} groups={[]} />;
  };
  it('one press shows what a blocked reader gets, and the words say so', () => {
    const ui = inApp(<Host design={withPicture} />);
    const src = () => [...ui.container.querySelectorAll('iframe')].map((f) => f.getAttribute('src')).join(' ');
    assert.doesNotMatch(src(), /pictures=off/);
    fireEvent.click(ui.getByRole('button', { name: hp.preview.blocked }));
    assert.match(src(), /pictures=off/); ui.getByText(hp.preview.blockedNote);
  });
  it('is not offered when there is no picture', () => {
    const ui = inApp(<Host design={{ ...emptyDesign(), blocks: [newBlock('text')] }} />);
    assert.equal(ui.queryByRole('button', { name: hp.preview.blocked }), null);
  });
});

describe('brand', () => {
  const brand: Brand = { palette: 'navy', accent: null, font: 'modern', masthead: true, logo: null };
  it('saves the chosen look and logo by id, and the form is clean for a screen reader', async () => {
    const log = routes({
      '/api/brand': () => ({ json: { brand, saved: false } }), '/api/pictures': () => library([pic(1)]),
      'PATCH /api/brand': () => ({ json: { brand: { ...brand, font: 'classic', logo: toFacts(pic(1)) }, saved: true } }),
    });
    const ui = inApp(<BrandSection businessName="החנות" />);
    fireEvent.click(await ui.findByRole('radio', { name: 'קלאסי' }));
    ui.getByText(hp.brand.unsaved);
    fireEvent.click(ui.getByRole('button', { name: new RegExp(hp.brand.addLogo) }));
    fireEvent.click(await ui.findByRole('button', { name: hp.picker.choose('תמונה 1') }));
    await clean(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hp.brand.save }));
    await ui.findByText(hp.brand.saved);
    assert.deepEqual(calls(log, 'PATCH', '/api/brand')[0]!.body, { palette: 'navy', accent: null, font: 'classic', masthead: true, logoPictureId: pic(1).id });
    assert.equal(ui.queryByText(hp.brand.unsaved), null);
  });
  it('is offered for a message that looks different, and only then', () => {
    let got: EmailDesign | null = null;
    const saved = { brand: { ...brand, palette: 'gold' as const }, saved: true };
    const ui = inApp(<ThemePanel design={emptyDesign()} onChange={(d) => { got = d; }} brand={saved} />);
    fireEvent.click(ui.getByRole('button', { name: hp.brand.apply }));
    assert.equal(got!.palette, 'gold');
    ui.rerender(<hooks.ToastProvider><MemoryRouter><ThemePanel design={got!} onChange={() => {}} brand={saved} /></MemoryRouter></hooks.ToastProvider>);
    assert.equal(ui.queryByRole('button', { name: hp.brand.apply }), null);
  });
  it('ready designs come in the brand unless the owner prefers the original colours', async () => {
    const item = { key: 'show', category: 'event', name: 'ערב', find: '', blocks: 0, subject: 'נושא' };
    routes({ '/api/design-gallery': () => ({ json: { items: [item], branded: true } }), '/api/design-gallery/item': () => ({ json: { item: { ...item, spots: [], design: emptyDesign(), branded: { ...emptyDesign(), palette: 'gold' } } } }), '/api/templates': () => ({ json: { templates: [] } }) });
    const picked: string[] = [];
    const ui = inApp(<GalleryDialog open onClose={() => {}} onBlank={() => {}} onPick={(c) => picked.push(c.design!.palette)} />);
    const choose = heD.gallery.useNamed('ערב');
    fireEvent.click(await ui.findByRole('button', { name: choose }));
    await waitFor(() => assert.deepEqual(picked, ['gold']));
    fireEvent.click(ui.getByRole('button', { name: hp.brand.galleryOriginal })); fireEvent.click(await ui.findByRole('button', { name: choose }));
    await waitFor(() => assert.deepEqual(picked, ['gold', 'navy']));
  });
});

describe('files: search, rename, off the list', () => {
  const file = { id: 'f1', name: 'מחירון.pdf', sizeBytes: 1000, contentType: 'application/pdf', createdAt: '2026-12-01T10:00:00Z', recipientCount: 3, hasPublicLink: true, hidden: false };
  const list = (files: unknown[], total = files.length) => ({ json: { files, total, usage: { usedBytes: 0, quotaBytes: 1, driveBytes: 0 }, driveEverConnected: false } });
  it('removing asks first and promises that sent links go on working', async () => {
    const log = routes({ '/api/files': () => list([file]), 'PATCH /api/files/f1': () => ({ json: { file: { id: 'f1', name: file.name, hidden: true } } }) });
    const ui = inApp(<FilesScreen />);
    fireEvent.click((await ui.findAllByRole('button', { name: `${hp.files.remove}: ${file.name}` }))[0]!);
    ui.getByText(hp.files.removeLinks); ui.getByText(hp.files.removeSpace);
    assert.equal(calls(log, 'PATCH', '/api/files/f1').length, 0);
    fireEvent.click(ui.getAllByRole('button', { name: hp.files.removeConfirm }).at(-1)!);
    await ui.findByText(hp.files.removed);
    assert.deepEqual(calls(log, 'PATCH', '/api/files/f1')[0]!.body, { hidden: true });
  });
  it('renames without asking the owner about the ending, refuses an empty name, and finds the removed ones', async () => {
    const log = routes({ '/api/files': ({ path }) => (path.includes('hidden=1') ? list([{ ...file, hidden: true }]) : list([file], 2)), 'PATCH /api/files/f1': () => ({ json: { file: { id: 'f1', name: 'חדש.pdf', hidden: false } } }) });
    const ui = inApp(<FilesScreen />);
    fireEvent.click((await ui.findAllByRole('button', { name: `${hp.files.rename}: ${file.name}` }))[0]!);
    const name = ui.getByLabelText(hp.files.renameLabel) as HTMLInputElement;
    assert.equal(name.value, 'מחירון');
    fireEvent.change(name, { target: { value: ' ' } }); fireEvent.click(ui.getByRole('button', { name: hp.files.save })); ui.getByText(hp.files.renameRequired);
    fireEvent.change(name, { target: { value: 'חדש' } }); fireEvent.click(ui.getByRole('button', { name: hp.files.save }));
    await ui.findByText(hp.files.renamed);
    assert.deepEqual(calls(log, 'PATCH', '/api/files/f1').map((c) => c.body), [{ name: 'חדש' }]);
    ui.getByRole('button', { name: hp.files.more });
    fireEvent.click(ui.getByRole('button', { name: hp.files.hidden }));
    assert.ok((await ui.findAllByRole('button', { name: `${hp.files.restore}: ${file.name}` })).length > 0); ui.getByText(hp.files.hiddenNote);
  });
  it('says why a name is held: a message on its way carries it', async () => {
    routes({ '/api/files': () => list([file]), 'PATCH /api/files/f1': () => ({ status: 409, json: { error: 'file_name_in_use' } }) });
    const ui = inApp(<FilesScreen />);
    fireEvent.click((await ui.findAllByRole('button', { name: `${hp.files.rename}: ${file.name}` }))[0]!);
    fireEvent.change(ui.getByLabelText(hp.files.renameLabel), { target: { value: 'חדש' } }); fireEvent.click(ui.getByRole('button', { name: hp.files.save }));
    await ui.findByText(hp.files.renameInUse);
  });
});
