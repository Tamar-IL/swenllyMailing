/**
 * The template editor draws a design before it is saved, and the words left over from a ready design lead to their place.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as heD from '../src/i18n/heDesigner.ts';
import { lintWords as enWords } from '../src/i18n/en.ts';

(window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { TemplateEditorScreen } = await import('../src/pages/TemplateEditor.tsx');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
import type { EmailDesign, LintFinding } from '../src/lib/api.ts';

const T = '11111111-1111-4111-8111-111111111111', B = '33333333-3333-4333-8333-333333333333';
const design: EmailDesign = {
  version: 1, palette: 'navy', accent: null, font: 'modern', masthead: true, preheader: '',
  blocks: [
    { id: 'p', type: 'prices', showTo: null, title: 'מחירון', rows: [{ name: 'שם הפריט', note: '', price: '00 ₪' }, { name: 'חלה', note: '', price: '00 ₪' }] },
    { id: 't', type: 'text', showTo: null, text: 'שלום לכולם', align: 'start', size: 'normal' },
    { id: 'q', type: 'text', showTo: null, text: 'לשאלות: **מספר הטלפון שלכם**', align: 'start', size: 'normal' },
  ] as unknown as EmailDesign['blocks'],
};
const samples = ['שם הפריט', '00 ₪', 'מספר הטלפון שלכם'];
const l15 = (certain: boolean): LintFinding => ({ rule: 'L-15', severity: certain ? 'block' : 'warn', message: 'נשארו · הנמענים · החליפו', detail: { samples, places: 4, certain } }) as LintFinding;
const template = { id: T, name: 'מחירון', subject: 'מחירון', bodyText: 'טקסט', design, contentVersion: 3, lintStatus: 'warn', lintFindings: [l15(false)], assistantDraft: false, createdByAssistant: false, derivedFromTemplateId: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', lastUsedAt: null, contentDigest: 'd' };
let n = 0, down = false;
const server = () => { n = 0; down = false; return installFetch({
  '/api/home': () => ({ json: { counters: { active: 5, pending: 0 } } }),
  '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
  '/api/files': () => ({ json: { files: [] } }), '/api/groups': () => ({ json: { groups: [] } }),
  '/api/templates': () => ({ json: { templates: [], footerPreview: 'FOOTER', senderIdentificationConfigured: true } }),
  [`/api/templates/${T}`]: () => ({ json: { template, footerPreview: 'FOOTER' } }),
  'POST /api/design/preview': () => (down ? { status: 500, json: { error: 'internal_error' } } : { json: { id: `u${++n}`, bodyText: `text ${n}` } }),
  [`/api/broadcasts/${B}/review`]: () => ({ json: { id: B, status: 'draft', pausedReason: null, resumable: false, alreadyReceived: 0, remaining: 0, contentVersion: 1, contentDigest: 'd1', subject: '[פרסומת] מחירון', bodyText: 'טקסט', bodyHtml: null, design, sendLockedAt: null, fromTemplateId: null,
    audience: { kind: null, groupId: null, groupName: null, groupArchived: false, choiceRequired: false, sendable: 5, excluded: { pending: 0, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 } } } }),
  [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, subject: '[פרסומת] מחירון', bodyText: 'טקסט', status: 'draft' } }),
  [`POST /api/broadcasts/${B}/lint`]: () => ({ json: { findings: [l15(true)], blocking: [l15(true)], warnings: [], status: 'pass', sendable: false, labelling: {} } }),
} as never); };
function SignedIn({ children }: { children: React.ReactNode }) { return hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null; }
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider><SignedIn><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="broadcasts/templates/new" element={<TemplateEditorScreen />} /><Route path="broadcasts/templates/:id" element={<TemplateEditorScreen />} />
    <Route path="broadcasts/new" element={<ComposerScreen />} />
  </Routes></MemoryRouter></SignedIn></hooks.AuthProvider></hooks.ToastProvider>,
);
const src = (ui: ReturnType<typeof render>) => [...ui.container.querySelectorAll('iframe')].at(-1)?.getAttribute('src') ?? null;
const at = () => { const f = document.activeElement as HTMLInputElement; return [f.closest('[data-block]')?.getAttribute('data-block'), f.value?.slice(f.selectionStart ?? 0, f.selectionEnd ?? 0)]; };
afterEach(() => cleanup());

describe('a template on screen is drawn before it is saved', () => {
  it('a first block shows at once, a change shows without a save, and the text part follows', async () => {
    const log = server(), ui = mount('/broadcasts/templates/new');
    await ui.findByText('FOOTER'); assert.equal(src(ui), null); ui.getByText(heD.preview.emptyTitle);
    fireEvent.click(ui.getByRole('button', { name: heD.editor.blank }));
    fireEvent.click(ui.getByRole('dialog').querySelector('[data-type="text"]')!);
    await waitFor(() => assert.equal(document.activeElement?.tagName, 'TEXTAREA'));
    fireEvent.change(document.activeElement!, { target: { value: 'שלום' } });
    await waitFor(() => assert.match(src(ui) ?? '', /^\/api\/design\/preview\?id=u1&/));
    assert.ok(ui.queryByText('FOOTER') === null, 'the preview carries the footer now');
    fireEvent.change(document.activeElement!, { target: { value: 'שלום לכם' } }); fireEvent.change(document.activeElement!, { target: { value: 'שלום לכולם' } });
    await waitFor(() => assert.match(src(ui)!, /id=u2&/), { timeout: 2000 });
    const sent = calls(log, 'POST', '/api/design/preview').map((c) => (c.body as { design: EmailDesign }).design.blocks[0] as unknown as { text: string }).map((b) => b.text);
    assert.deepEqual(sent, ['שלום', 'שלום לכולם'], 'typing is not sent letter by letter');
    assert.equal(calls(log, 'POST', '/api/templates').length, 0, 'nothing was saved');
    fireEvent.click(ui.getByRole('button', { name: heD.preview.text })); ui.getByText('text 2');
  });
  it('a saved one is drawn from what is saved until it is edited; another reader asks again; a failure is said and keeps the last one', async () => {
    const log = server(), ui = mount(`/broadcasts/templates/${T}`);
    await waitFor(() => assert.match(src(ui) ?? '', new RegExp(`^/api/templates/${T}/preview\\?v=3`)));
    assert.equal(calls(log, 'POST', '/api/design/preview').length, 0);
    fireEvent.click(ui.container.querySelector('[data-block="t"] [data-down]')!);
    await waitFor(() => assert.match(src(ui)!, /id=u1&/), { timeout: 2000 });
    fireEvent.change(ui.getByLabelText(heD.preview.reader), { target: { value: 'nameless' } });
    await waitFor(() => assert.match(src(ui)!, /id=u2&v=0&name=$/), { timeout: 2000 });
    down = true; fireEvent.click(ui.container.querySelector('[data-block="q"] [data-up]')!);
    await ui.findByText(heD.preview.liveFailed, {}, { timeout: 2000 }); assert.match(src(ui)!, /id=u2&/);
  });
});

describe('words left over from a ready design', () => {
  it('composer: all of them are listed, each opens its block with the words chosen, and again goes to the next place', async () => {
    server(); const ui = mount(`/broadcasts/new?draft=${B}`);
    await waitFor(() => assert.equal(ui.container.querySelectorAll('li.dblock').length, 3));
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'מחירון חדש' } });
    fireEvent.click(await ui.findByRole('button', { name: he.composer.lintShow }, { timeout: 4000 }));
    const list = await ui.findByRole('group', { name: he.composer.samplesGo }, { timeout: 4000 });
    assert.deepEqual(within(list).getAllByRole('button').map((b) => b.textContent), samples);
    const go = (w: string) => fireEvent.click(within(list).getByRole('button', { name: w }));
    go('מספר הטלפון שלכם'); await waitFor(() => assert.deepEqual(at(), ['q', 'מספר הטלפון שלכם']));
    go('00 ₪'); await waitFor(() => assert.deepEqual(at(), ['p', '00 ₪'])); const first = document.activeElement;
    go('00 ₪'); await waitFor(() => assert.notEqual(document.activeElement, first)); assert.deepEqual(at(), ['p', '00 ₪']);
    go('00 ₪'); await waitFor(() => assert.equal(document.activeElement, first));
    await wait(0);
  });
  it('template: the same list', async () => {
    server(); const ui = mount(`/broadcasts/templates/${T}`);
    const list = await ui.findByRole('group', { name: he.composer.samplesGo });
    fireEvent.click(within(list).getByRole('button', { name: 'שם הפריט' })); await waitFor(() => assert.deepEqual(at(), ['p', 'שם הפריט']));
  });
  it('English: how many, which, and that it cannot be sent', () => {
    const w = enWords(l15(true) as never)!;
    assert.match(w.what, /^4 places still have/); for (const s of samples) assert.ok(w.what.includes(s)); assert.match(w.why, /can’t be sent/);
    assert.doesNotMatch(enWords(l15(false) as never)!.why, /can’t be sent/);
  });
});
