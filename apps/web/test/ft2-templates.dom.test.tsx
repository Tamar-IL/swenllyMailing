/**
 * apps/web/test/ft2-templates.dom.test.tsx — templates (list, editor, lint refusals, save with a
 * digest, "use"), saving a draft as a template (file blocks removed AND named), and the test send
 * (verified addresses only, the caps, confirm, failed).
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import * as heD from '../src/i18n/heDesigner.ts';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const { TemplatesScreen } = await import('../src/pages/Templates.tsx');
const { TemplateEditorScreen } = await import('../src/pages/TemplateEditor.tsx');
const { SaveAsTemplateDialog } = await import('../src/components/saveAsTemplate.tsx');
const { TestSendDialog } = await import('../src/components/testSend.tsx');
const { buildComposerFileBlock } = await import('../src/pages/Composer.tsx');
import type { TemplateView } from '../src/lib/api.ts';

const T1 = '44444444-4444-4444-8444-444444444441';
const T2 = '44444444-4444-4444-8444-444444444442';
const FOOTER = 'חנות · o@example.com\nלהסרה מהרשימה השיבו "הסר"';

const tpl = (over: Partial<TemplateView> = {}): TemplateView => ({
  id: T1, name: 'מבצע חורף', subject: 'מבצע', bodyText: 'שלום,\nמבצע גדול.', contentVersion: 1, lintStatus: 'pass', lintFindings: [],
  assistantDraft: false, createdByAssistant: false, derivedFromTemplateId: null, createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z', lastUsedAt: null, contentDigest: 'td-1', ...over,
});

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; }
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="broadcasts/templates" element={<TemplatesScreen />} />
        <Route path="broadcasts/templates/new" element={<TemplateEditorScreen />} />
        <Route path="broadcasts/templates/:id" element={<TemplateEditorScreen />} />
        <Route path="broadcasts/new" element={<div>composer</div>} />
      </Routes>
      <Where />
    </MemoryRouter>
    <Toast />
  </hooks.AuthProvider></hooks.ToastProvider>,
);
afterEach(() => cleanup());

describe('templates list', () => {
  it('lists templates with the lint verdict in words, an assistant chip, and no placeholder in the empty state', async () => {
    installFetch({ '/api/templates': () => ({ json: { templates: [tpl(), tpl({ id: T2, name: 'הצעה', lintStatus: 'warn', lintFindings: [{ rule: 'L-03', severity: 'warn', message: 'x' }], assistantDraft: true })] } }) });
    const ui = mount('/broadcasts/templates');
    await ui.findAllByText('מבצע חורף');
    assert.ok(ui.getAllByText(he.tmpl.lintPass).length > 0);
    assert.ok(ui.getAllByText('אזהרה אחת').length > 0);
    assert.ok(ui.getAllByText(he.tmpl.assistantChip).length > 0);
    // An unsaved assistant draft cannot be used, and the button says why.
    assert.ok(ui.getAllByText(he.tmpl.notSaved).length > 0);
    assert.equal(ui.getByRole('link', { name: he.subnav.templates }).getAttribute('aria-current'), 'page');
  });

  it('empty: the sentence and both moves', async () => {
    installFetch({ '/api/templates': () => ({ json: { templates: [] } }) });
    const ui = mount('/broadcasts/templates');
    await ui.findByText(he.tmpl.emptyTitle);
    ui.getByRole('link', { name: he.tmpl.writeBroadcast });
  });

  it('use: creates a draft once (double click safe) and opens it in the composer', async () => {
    const log = installFetch({
      '/api/templates': () => ({ json: { templates: [tpl()] } }),
      [`POST /api/templates/${T1}/use`]: async () => { await wait(30); return { json: { broadcast: { id: 'b1' } } }; },
    });
    const ui = mount('/broadcasts/templates');
    const use = (await ui.findAllByRole('button', { name: he.tmpl.use }))[0]!;
    fireEvent.click(use); fireEvent.click(use);
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/broadcasts/new?draft=b1'));
    assert.equal(calls(log, 'POST', `/api/templates/${T1}/use`).length, 1);
  });

  it('delete: confirm first, says sent mail is unchanged, and removes the row', async () => {
    let gone = false;
    const log = installFetch({
      '/api/templates': () => ({ json: { templates: gone ? [] : [tpl()] } }),
      [`DELETE /api/templates/${T1}`]: () => { gone = true; return { json: { deleted: true } }; },
    });
    const ui = mount('/broadcasts/templates');
    fireEvent.click((await ui.findAllByRole('button', { name: he.tmpl.delete }))[0]!);
    const dialog = ui.getByRole('dialog');
    within(dialog).getByText(he.interpolate(he.tmpl.deleteConfirm, { name: 'מבצע חורף' }).join(''));
    assert.equal(calls(log, 'DELETE', `/api/templates/${T1}`).length, 0, 'nothing before the confirm');
    fireEvent.click(within(dialog).getByRole('button', { name: he.tmpl.delete }));
    await ui.findByText(he.tmpl.emptyTitle);
    assert.equal(calls(log, 'DELETE', `/api/templates/${T1}`).length, 1);
  });
});

describe('template editor', () => {
  const loaded = (t = tpl()) => installFetch({ [`/api/templates/${t.id}`]: () => ({ json: { template: t, footerPreview: FOOTER } }) });

  it('shows the footer as a locked block OUTSIDE the editable body', async () => {
    loaded();
    const ui = mount(`/broadcasts/templates/${T1}`);
    const body = await ui.findByLabelText(he.tmpl.bodyLabel) as HTMLTextAreaElement;
    assert.ok(!body.value.includes('להסרה מהרשימה'));
    const footer = ui.getByRole('group', { name: he.tmpl.footerLabel });
    assert.ok(footer.textContent!.includes('להסרה מהרשימה'));
    assert.equal(footer.querySelector('textarea, input'), null, 'the footer holds no field');
    assert.equal(footer.querySelector('pre')!.getAttribute('aria-readonly'), 'true');
    ui.getByText(he.tmpl.lintFooter);
  });

  it('every field has a real label', async () => {
    loaded();
    const ui = mount(`/broadcasts/templates/${T1}`);
    await ui.findByLabelText(he.tmpl.nameLabel);
    ui.getByLabelText(he.tmpl.subjectLabel);
    ui.getByLabelText(he.tmpl.bodyLabel);
  });

  const refusals: Array<[string, number, Record<string, unknown>]> = [
    ['template_has_file_block', 400, { blocks: 1 }],
    ['template_has_optout', 400, {}],
    ['template_has_label', 400, {}],
    ['template_has_sender_identity', 400, {}],
  ];
  for (const [code, status, extra] of refusals) {
    it(`save refused: ${code} shows its own sentence and saves nothing`, async () => {
      const log = installFetch({
        [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
        [`PATCH /api/templates/${T1}`]: () => ({ status, json: { error: code, ...extra } }),
      });
      const ui = mount(`/broadcasts/templates/${T1}`);
      fireEvent.change(await ui.findByLabelText(he.tmpl.bodyLabel), { target: { value: 'שינוי' } });
      fireEvent.click(ui.getByRole('button', { name: he.tmpl.save }));
      await ui.findByText(he.tmpl.refusal[code]!);
      assert.equal(calls(log, 'PATCH', `/api/templates/${T1}`).length, 1);
      assert.equal(calls(log, 'POST', `/api/templates/${T1}/save`).length, 0);
    });
  }

  it('template_lint_blocked names what blocked it, with the findings', async () => {
    installFetch({
      [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
      [`PATCH /api/templates/${T1}`]: () => ({ status: 400, json: { error: 'template_lint_blocked', blocking: [{ rule: 'L-04', severity: 'block', message: 'הקישור מוסתר מאחורי מילים. · למה · איך' }], warnings: [] } }),
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    fireEvent.change(await ui.findByLabelText(he.tmpl.bodyLabel), { target: { value: 'שינוי' } });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.save }));
    await ui.findByText(he.interpolate(he.tmpl.lintBlocked, { what: 'הקישור מוסתר מאחורי מילים' }).join(''));
    assert.ok(ui.getByRole('alert').closest('.info-strip')!.textContent!.includes('למה'));
  });

  it('a file block the owner typed: refused, then removed by one click with a notice naming it', async () => {
    const block = buildComposerFileBlock({ id: 'b6f1c9a0-1e3e-4a3b-9c2d-8f7a6b5c4d3e', name: 'קטלוג.pdf', sizeBytes: 1000, requestAddress: 'cust-shop+file-x@swenlly.com' });
    installFetch({
      [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
      [`PATCH /api/templates/${T1}`]: () => ({ status: 400, json: { error: 'template_has_file_block', blocks: 1 } }),
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    fireEvent.change(await ui.findByLabelText(he.tmpl.bodyLabel), { target: { value: `שלום\n\n${block}\n\nלהתראות` } });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.save }));
    fireEvent.click(await ui.findByRole('button', { name: he.tmpl.stripFileBlocks }));
    const note = await ui.findByText(/הוסרו מהטקסט/);
    assert.ok(note.textContent!.includes('קטלוג.pdf'));
    assert.ok(!(ui.getByLabelText(he.tmpl.bodyLabel) as HTMLTextAreaElement).value.includes('swenlly:'));
  });

  it('name taken: replace overwrites the existing template, the other button just lets you rename', async () => {
    const log = installFetch({
      [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
      [`PATCH /api/templates/${T1}`]: () => ({ status: 409, json: { error: 'template_name_taken', existingTemplateId: T2 } }),
      [`PATCH /api/templates/${T2}`]: () => ({ json: { template: tpl({ id: T2 }), warnings: [] } }),
      [`/api/templates/${T2}`]: () => ({ json: { template: tpl({ id: T2 }), footerPreview: FOOTER } }),
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    fireEvent.change(await ui.findByLabelText(he.tmpl.nameLabel), { target: { value: 'תבנית אחרת' } });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.save }));
    await ui.findByText(he.tmpl.refusal['template_name_taken']!);
    ui.getByRole('button', { name: he.tmpl.nameTakenOther });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.nameTakenReplace }));
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/templates/${T2}`).length, 1));
    assert.equal(calls(log, 'PATCH', `/api/templates/${T2}`)[0]!.body!['name'], 'תבנית אחרת');
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/broadcasts/templates/${T2}`));
  });

  it('an assistant draft is saved with the digest of what the owner was looking at, once', async () => {
    const draft = tpl({ assistantDraft: true, contentDigest: 'td-assistant' });
    const log = installFetch({
      [`/api/templates/${T1}`]: () => ({ json: { template: draft, footerPreview: FOOTER } }),
      [`POST /api/templates/${T1}/save`]: async () => { await wait(30); return { json: { template: tpl() } }; },
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    await ui.findByLabelText(he.tmpl.bodyLabel);
    const save = ui.getByRole('button', { name: he.tmpl.save });
    fireEvent.click(save); fireEvent.click(save);
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/templates/${T1}/save`).length, 1));
    assert.equal(calls(log, 'POST', `/api/templates/${T1}/save`)[0]!.body!['contentDigest'], 'td-assistant');
    assert.equal(calls(log, 'PATCH', `/api/templates/${T1}`).length, 0, 'unedited: nothing but the save');
  });

  it('409 content_changed on the digest save: nothing saved, the screen reloads with a notice', async () => {
    let reads = 0;
    installFetch({
      [`/api/templates/${T1}`]: () => { reads += 1; return { json: { template: tpl({ assistantDraft: true, subject: reads > 1 ? 'חדש' : 'ישן' }), footerPreview: FOOTER } }; },
      [`POST /api/templates/${T1}/save`]: () => ({ status: 409, json: { error: 'content_changed' } }),
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    await ui.findByLabelText(he.tmpl.bodyLabel);
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.save }));
    await ui.findByText(he.tmpl.contentChanged);
    await waitFor(() => assert.equal((ui.getByLabelText(he.tmpl.subjectLabel) as HTMLInputElement).value, 'חדש'));
  });

  it('new template: POST once with the typed text, then lands on its editor', async () => {
    const log = installFetch({
      'POST /api/templates': () => ({ status: 201, json: { template: tpl(), warnings: [] } }),
      [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
    });
    const ui = mount('/broadcasts/templates/new');
    fireEvent.change(await ui.findByLabelText(he.tmpl.nameLabel), { target: { value: 'מבצע חורף' } });
    fireEvent.change(ui.getByLabelText(he.tmpl.subjectLabel), { target: { value: 'מבצע' } });
    // A new template opens designed (doc 26); this case is the plain-text form.
    fireEvent.click(ui.getByRole('radio', { name: heD.mode.text }));
    fireEvent.change(ui.getByLabelText(he.tmpl.bodyLabel), { target: { value: 'תוכן' } });
    ui.getByText(he.tmpl.footerPending);
    const save = ui.getByRole('button', { name: he.tmpl.save });
    fireEvent.click(save); fireEvent.click(save);
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/broadcasts/templates/${T1}`));
    assert.equal(calls(log, 'POST', '/api/templates').length, 1);
    assert.deepEqual(calls(log, 'POST', '/api/templates')[0]!.body, { name: 'מבצע חורף', subject: 'מבצע', bodyText: 'תוכן' });
  });
});

describe('saving a draft as a template: file blocks are removed, and the owner is told what', () => {
  const block = buildComposerFileBlock({ id: 'b6f1c9a0-1e3e-4a3b-9c2d-8f7a6b5c4d3e', name: 'קטלוג.pdf', sizeBytes: 1000, requestAddress: 'cust-shop+file-x@swenlly.com' });
  const body = `שלום\n\n${block}\n\nלהתראות`;
  const mountDialog = () => render(
    <hooks.ToastProvider><MemoryRouter><SaveAsTemplateDialog open subject="מבצע" body={body} onClose={() => undefined} /></MemoryRouter></hooks.ToastProvider>,
  );

  it('names the removed file BEFORE saving, sends text with no block, and keeps the notice after', async () => {
    const log = installFetch({ 'POST /api/templates': () => ({ status: 201, json: { template: tpl(), warnings: [] } }) });
    const ui = mountDialog();
    const notice = ui.getByText(/הוסרו מהטקסט/);
    assert.ok(notice.textContent!.includes('קטלוג.pdf'));
    fireEvent.change(ui.getByLabelText(he.tmpl.nameLabel), { target: { value: 'מבצע חורף' } });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.saveAsConfirm }));
    await ui.findByText(he.interpolate(he.tmpl.saved, { name: 'מבצע חורף' }).join(''));
    const sent = calls(log, 'POST', '/api/templates')[0]!.body!;
    assert.ok(!String(sent['bodyText']).includes('swenlly:'));
    assert.ok(String(sent['bodyText']).includes('שלום') && String(sent['bodyText']).includes('להתראות'));
    assert.ok(ui.getByText(/הוסרו מהטקסט/).textContent!.includes('קטלוג.pdf'), 'the notice survives the save');
  });

  it('with no file block there is no notice', () => {
    installFetch({});
    const ui = render(<hooks.ToastProvider><MemoryRouter><SaveAsTemplateDialog open subject="מבצע" body="טקסט" onClose={() => undefined} /></MemoryRouter></hooks.ToastProvider>);
    assert.equal(ui.queryByText(/הוסרו מהטקסט/), null);
  });

  it('name taken: replace is offered and overwrites that template', async () => {
    const log = installFetch({
      'POST /api/templates': () => ({ status: 409, json: { error: 'template_name_taken', existingTemplateId: T2 } }),
      [`PATCH /api/templates/${T2}`]: () => ({ json: { template: tpl({ id: T2 }), warnings: [] } }),
    });
    const ui = mountDialog();
    fireEvent.change(ui.getByLabelText(he.tmpl.nameLabel), { target: { value: 'מבצע חורף' } });
    fireEvent.click(ui.getByRole('button', { name: he.tmpl.saveAsConfirm }));
    fireEvent.click(await ui.findByRole('button', { name: he.tmpl.nameTakenReplace }));
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/templates/${T2}`).length, 1));
    assert.ok(!String(calls(log, 'PATCH', `/api/templates/${T2}`)[0]!.body!['bodyText']).includes('swenlly:'));
  });
});

describe('test send', () => {
  const A1 = { id: null, email: 'o@example.com', kind: 'login' };
  const A2 = { id: '55555555-5555-4555-8555-555555555555', email: 'work@example.com', kind: 'verified' };
  const limits = { perHour: 5, perDay: 10, hourRemaining: 5, dayRemaining: 10 };
  const sendView = (status: string, over: Record<string, unknown> = {}) => ({ id: 'ts1', sourceKind: 'draft', status, requestedAt: '2026-12-13T12:00:00Z', sentAt: status === 'sent' ? '2026-12-13T12:00:05Z' : null, failedAt: null, failureCode: null, confirmedAt: null, ...over });
  const mountTest = (props: Record<string, unknown> = {}) => render(
    <MemoryRouter><TestSendDialog open source="draft" sourceId="d1" pollMs={20} onClose={() => undefined} {...props} /></MemoryRouter>,
  );

  it('the owner picks one of their verified addresses; there is no free-text address field, and none is sent', async () => {
    const log = installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1, A2], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('queued') } }),
      '/api/test-sends/ts1': () => ({ json: { testSend: sendView('queued') } }),
    });
    const ui = mountTest();
    await ui.findByText('work@example.com');
    assert.equal(ui.queryAllByRole('textbox').length, 0);
    assert.equal(ui.container.ownerDocument.querySelectorAll('input[type="email"], input[type="text"]').length, 0);
    fireEvent.click(ui.getByLabelText('work@example.com'));
    const send = ui.getByRole('button', { name: he.testSend.send });
    fireEvent.click(send); fireEvent.click(send);
    await ui.findAllByText(/בדרך אל/);
    const posts = calls(log, 'POST', '/api/test-sends');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0]!.body, { source: 'draft', id: 'd1', verifiedAddressId: A2.id });
    assert.ok(!JSON.stringify(posts[0]!.body).includes('@'), 'no address string travels');
  });

  it('the login address is sent as the absence of an id, and the neutral sample carries no source id', async () => {
    const log = installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('sent') } }),
    });
    const ui = mountTest({ source: 'neutral', sourceId: null });
    await ui.findByText(he.testSend.sources['neutral']!);
    fireEvent.click(ui.getByRole('button', { name: he.testSend.send }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/test-sends').length, 1));
    assert.deepEqual(calls(log, 'POST', '/api/test-sends')[0]!.body, { source: 'neutral' });
  });

  it('no verified address: the button is disabled, the reason is shown, and nothing can be sent', async () => {
    const log = installFetch({ '/api/test-sends/addresses': () => ({ json: { addresses: [], limits } }) });
    const ui = mountTest();
    await ui.findAllByText(he.testSend.unverified);
    assert.equal(ui.getByRole('button', { name: he.testSend.send }).hasAttribute('disabled'), true);
    ui.getByRole('link', { name: he.testSend.unverifiedLink });
    assert.equal(calls(log, 'POST', '/api/test-sends').length, 0);
  });

  it('429 hour: says when to try again in minutes, from retryAfterMinutes', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits: { ...limits, hourRemaining: 0 } } }),
      'POST /api/test-sends': () => ({ status: 429, json: { error: 'test_send_rate_limited', scope: 'hour', retryAfterMinutes: 14, retryAt: 'x' } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    await ui.findByText(he.interpolate(he.testSend.rateHour, { when: '14 דקות' }).join(''));
  });

  it('429 day: says tomorrow, with the wait', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 429, json: { error: 'test_send_rate_limited', scope: 'day', retryAfterMinutes: 400, retryAt: 'x' } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    await ui.findByText(he.interpolate(he.testSend.rateDay, { when: '7 שעות' }).join(''));
  });

  it('queued -> sent: the owner confirms with "הגיע", which stores the click once', async () => {
    let polls = 0;
    const log = installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('queued') } }),
      '/api/test-sends/ts1': () => { polls += 1; return { json: { testSend: sendView(polls > 1 ? 'sent' : 'queued') } }; },
      'POST /api/test-sends/ts1/confirm': async () => { await wait(20); return { json: { testSend: sendView('sent', { confirmedAt: '2026-12-13T12:01:00Z' }) } }; },
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    const yes = await ui.findByRole('button', { name: he.testSend.yesArrived });
    fireEvent.click(yes); fireEvent.click(yes);
    await ui.findByText(he.testSend.confirmed);
    assert.equal(calls(log, 'POST', '/api/test-sends/ts1/confirm').length, 1);
    assert.equal(ui.queryByRole('button', { name: he.testSend.yesArrived }), null);
  });

  it('"לא הגיע" gives the spam/address guidance and a way to send again', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('sent') } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.notArrived }));
    await ui.findByText(he.testSend.didNotArrive);
    ui.getByRole('button', { name: he.testSend.sendAgain });
  });

  it('failed: says nothing went out and offers a retry (a failed test is never shown as sent)', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('queued') } }),
      '/api/test-sends/ts1': () => ({ json: { testSend: sendView('failed', { failedAt: '2026-12-13T12:00:09Z', failureCode: 'x' }) } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    await ui.findByText(he.testSend.failed);
    assert.equal(ui.queryByRole('button', { name: he.testSend.yesArrived }), null);
    ui.getByRole('button', { name: he.testSend.retry });
  });

  it('failed with retries_exhausted says so and lets the owner try again', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('failed', { failedAt: 'x', failureCode: 'retries_exhausted' }) } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    await ui.findByText(he.testSend.failedExhausted);
    ui.getByRole('button', { name: he.testSend.retry });
  });

  it('failed with send_unconfirmed says it may have arrived and offers a retry', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('failed', { failedAt: 'x', failureCode: 'send_unconfirmed' }) } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    await ui.findByText(he.testSend.failedUnconfirmed);
    ui.getByRole('button', { name: he.testSend.retry });
  });

  it('confirm refused (409 test_send_not_sent) is stated, not swallowed', async () => {
    installFetch({
      '/api/test-sends/addresses': () => ({ json: { addresses: [A1], limits } }),
      'POST /api/test-sends': () => ({ status: 201, json: { testSend: sendView('sent') } }),
      'POST /api/test-sends/ts1/confirm': () => ({ status: 409, json: { error: 'test_send_not_sent' } }),
    });
    const ui = mountTest();
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.send }));
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.yesArrived }));
    await ui.findByText(he.testSend.notSentYet);
  });
});

describe('new template context from the list endpoint', () => {
  it('shows the real locked footer before the first save, and guides to settings when the sender line is missing', async () => {
    installFetch({ '/api/templates': () => ({ json: { templates: [], footerPreview: 'FOOTER-LINES', senderIdentificationConfigured: false } }) });
    const ui = mount('/broadcasts/templates/new');
    await ui.findByText('FOOTER-LINES');
    ui.getByText(he.tmpl.senderMissingTitle);
    assert.equal(ui.queryByText(he.tmpl.footerPending), null);
    assert.equal(ui.getByRole('link', { name: he.tmpl.senderMissingLink }).getAttribute('href'), '/settings');
  });

  it('no guidance strip when the sender line is configured', async () => {
    installFetch({ '/api/templates': () => ({ json: { templates: [], footerPreview: 'FOOTER-LINES', senderIdentificationConfigured: true } }) });
    const ui = mount('/broadcasts/templates/new');
    await ui.findByText('FOOTER-LINES');
    assert.equal(ui.queryByText(he.tmpl.senderMissingTitle), null);
  });

  it('critic m-4: editing an EXISTING template shows the same sender-line guidance', async () => {
    installFetch({
      [`/api/templates/${T1}`]: () => ({ json: { template: tpl(), footerPreview: FOOTER } }),
      '/api/templates': () => ({ json: { templates: [tpl()], footerPreview: FOOTER, senderIdentificationConfigured: false } }),
    });
    const ui = mount(`/broadcasts/templates/${T1}`);
    await ui.findByText(he.tmpl.senderMissingTitle);
    assert.equal(ui.getByRole('link', { name: he.tmpl.senderMissingLink }).getAttribute('href'), '/settings');
  });

  it('critic m-1: the subject help names the real [פרסומת] label, and only while the label setting is on', async () => {
    const settings = (commercialLabel: boolean) => ({ json: { settings: { commercialLabel, senderIdentityLine: 'x', unsubscribeIntro: '' }, unsubscribeCore: '' } });
    installFetch({
      '/api/templates': () => ({ json: { templates: [], footerPreview: FOOTER, senderIdentificationConfigured: true } }),
      '/api/settings': () => settings(true),
    });
    const on = mount('/broadcasts/templates/new');
    await on.findByText(he.tmpl.subjectHelp);
    assert.match(he.tmpl.subjectHelp, /\[פרסומת\]/);
    cleanup();
    installFetch({
      '/api/templates': () => ({ json: { templates: [], footerPreview: FOOTER, senderIdentificationConfigured: true } }),
      '/api/settings': () => settings(false),
    });
    const off = mount('/broadcasts/templates/new');
    await off.findByLabelText(he.tmpl.subjectLabel);
    await waitFor(() => assert.equal(off.queryByText(he.tmpl.subjectHelp), null));
  });

  it('critic m-2: a group kept for history is described as scheduled or sent, never "scheduled or sent sent"', () => {
    const text = he.interpolate(he.groups.inUseBody, { name: 'ג' }).join('');
    assert.equal(/נשלח נשלח/.test(text), false);
    assert.match(text, /תוזמן או נשלח/);
  });

  it('the list screen shows the same guidance', async () => {
    installFetch({ '/api/templates': () => ({ json: { templates: [], footerPreview: 'F', senderIdentificationConfigured: false } }) });
    const ui = mount('/broadcasts/templates');
    await ui.findByText(he.tmpl.senderMissingTitle);
  });
});

describe('broadcast list: paused reason per row', () => {
  it('names the reason, links to review again, and offers no link for owner_inactive', async () => {
    const { BroadcastsScreen } = await import('../src/pages/Broadcasts.tsx');
    const row = (id: string, subject: string, pausedReason: string | null) => ({
      id, subject, status: 'paused', createdAt: '2026-12-01T10:00:00Z', startedAt: null, completedAt: null, scheduledAt: null,
      recipientCount: 3, pausedReason, resumable: pausedReason === 'audience_changed', alreadyReceived: 0, remaining: 3, lintStatus: 'pass',
      outcomes: { materialized: 0, queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, skipped: 0, noLongerActive: 0 },
      paced: { sent: 0, total: 3, nextWindowAt: null, estimatedCompletionAt: null },
    });
    installFetch({
      '/api/home': () => ({ json: { counters: { active: 3, pending: 0 } } }),
      '/api/broadcasts': () => ({ json: { rows: [row('b1', 'א', 'audience_changed'), row('b2', 'ב', 'owner_inactive')] } }),
    });
    const ui = render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter><BroadcastsScreen /></MemoryRouter></hooks.AuthProvider></hooks.ToastProvider>);
    const has = (t: string) => (_: string, el: Element | null) => el?.tagName === 'LI' && el.textContent!.includes(t);
    await ui.findByText(has(he.pausedBroadcast.reasons['audience_changed']!));
    ui.getByText(has(he.pausedBroadcast.reasons['owner_inactive']!));
    assert.equal(ui.getAllByRole('link', { name: he.pausedBroadcast.reviewAgain }).length, 1);
  });

  it('M-A and the one count: a resumable owner_inactive row continues to the remaining people; counts agree with the pause email', async () => {
    const { BroadcastsScreen } = await import('../src/pages/Broadcasts.tsx');
    const { broadcastSummaryFixture } = await import('./helpers/contract.ts');
    const row = (id: string, over: Record<string, unknown>) => broadcastSummaryFixture({
      id, subject: id, status: 'paused', recipientCount: 5, ...over,
    });
    const outcomes = (sent: number, delivered: number, bounced: number, complained: number) =>
      ({ materialized: 5, queued: 5 - sent - delivered - bounced - complained, sent, delivered, bounced, complained, skipped: 0, noLongerActive: 0 });
    installFetch({
      '/api/home': () => ({ json: { counters: { active: 5, pending: 0 } } }),
      '/api/broadcasts': () => ({ json: { rows: [
        row('ידוע', { pausedReason: 'owner_inactive', resumable: true, alreadyReceived: 2, remaining: 3, outcomes: outcomes(1, 1, 0, 0), paced: { sent: 2, total: 5, nextWindowAt: null, estimatedCompletionAt: null } }),
        row('ממתין', { pausedReason: 'owner_inactive', resumable: false, alreadyReceived: 2, remaining: 3, outcomes: outcomes(0, 0, 1, 1), paced: { sent: 2, total: 5, nextWindowAt: null, estimatedCompletionAt: null } }),
        row('צוות', { pausedReason: 'operator', alreadyReceived: 0, remaining: 5 }),
      ] } }),
    });
    const ui = render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter><BroadcastsScreen /></MemoryRouter></hooks.AuthProvider></hooks.ToastProvider>);
    const li = async (subject: string) => (await ui.findAllByText((_: string, el: Element | null) => el?.tagName === 'LI' && el.textContent!.startsWith(subject)))[0]!;
    const resumable = await li('ידוע');
    assert.match(resumable.textContent!, new RegExp(he.pausedBroadcast.continueRemaining(3)));
    assert.equal(resumable.querySelector('a')!.getAttribute('href'), '/broadcasts/new?draft=ידוע');
    // 2 bounced/complained people DID get the mail: "already received" is 2, never "nothing was sent"
    const waiting = await li('ממתין');
    assert.match(waiting.textContent!, new RegExp(he.pausedBroadcast.sentLine(2)));
    assert.match(waiting.textContent!, new RegExp(he.pausedBroadcast.ownerInactiveWaiting(3)));
    assert.equal(waiting.querySelector('a'), null);
    // only an operator pause names the team
    const team = await li('צוות');
    assert.match(team.textContent!, /צוות Swenlly/);
    assert.equal(resumable.textContent!.includes('צוות Swenlly') || waiting.textContent!.includes('צוות Swenlly'), false);
  });
});
