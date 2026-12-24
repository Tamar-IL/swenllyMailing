/** apps/web/test/handover.dom.test.tsx — a draft between an editor and an owner, in the composer. */
import { rtl, router, hooks, he, me, calls, wait } from './helpers/dom.tsx';
import { draftServer, type Row } from './helpers/draftServer.ts';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const { cardText, cardTarget } = await import('../src/components/status.tsx');
const { handover: t } = await import('../src/i18n/heFirstHour.ts');

const Signed = () => (hooks.useAuth().state.status === 'signedIn' ? <main><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /><Route path="*" element={<p>elsewhere</p>} /></Routes></main> : null);
const editor = { ...me, user: { ...me.user, id: 'u2', email: 'miri@example.com', role: 'member' } } as typeof me;
const AT = '2026-12-24T08:00:00Z';
const READY = { at: AT, by: 'מירי' };
/** Once it can be pressed: a button that waits for the save is there, disabled. */
const press = async (ui: Pick<ReturnType<typeof rtl.within>, 'getByRole'>, name: string) => {
  await waitFor(() => assert.equal((ui.getByRole('button', { name }) as HTMLButtonElement).disabled, false));
  fireEvent.click(ui.getByRole('button', { name }));
};
async function open(who: typeof me, first: Partial<Row> = {}, query = '') {
  const s = draftServer(first); s.signIn(who);
  const id = s.row.id;
  const both = (r: Row) => ({ ready: r.ready ?? null, returned: r.returned ?? null });
  s.routes[`POST /api/broadcasts/${id}/ready`] = ({ body }) => (body!['contentVersion'] === s.row.contentVersion ? (Object.assign(s.row, { ready: READY, returned: null }), { json: both(s.row) }) : { status: 409, json: { error: 'content_changed' } });
  s.routes[`POST /api/broadcasts/${id}/return`] = ({ body }) => { Object.assign(s.row, { ready: null, returned: { at: AT, by: 'דוד', note: String(body!['note']) } }); return { json: both(s.row) }; };
  s.routes[`POST /api/broadcasts/${id}/test-to-me`] = () => ({ json: { testSend: { id: 't1', sourceKind: 'draft', status: 'sent', requestedAt: AT, sentAt: AT, failedAt: null, failureCode: null, confirmedAt: null, sentTo: editor.user.email } } });
  const ui = render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter initialEntries={[`/broadcasts/new?draft=${id}${query}`]}><Signed /></MemoryRouter><Toast /></hooks.AuthProvider></hooks.ToastProvider>);
  await waitFor(() => assert.equal((ui.getByLabelText(he.composer.body) as HTMLTextAreaElement).value, 'ראשון'));
  return { ui, s, id };
}
afterEach(() => { cleanup(); window.localStorage.clear(); });
const noAxe = async (node: Element) => {
  const out = await axe.run(node, { iframes: false, rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

describe('the editor', () => {
  it('hands it over, is told it waits, and a change takes that back', async () => {
    const { ui, s } = await open(editor);
    assert.equal(ui.queryAllByRole('button', { name: he.composer.send }).length, 0, 'there is no send button to be refused by');
    const steps = ui.getByRole('list', { name: /שלבי/ });
    assert.ok(steps.textContent!.includes(t.stepName)); assert.doesNotMatch(steps.textContent!, /ולשלוח/);
    await wait(1000);   // opening a draft counts as a save for a moment
    await press(ui, t.ready);
    await ui.findByText(/מחכה לאישור הבעלים/);
    assert.equal(ui.queryAllByRole('button', { name: t.ready }).length, 0);
    await noAxe(ui.container);
    fireEvent.change(ui.getByLabelText(he.composer.body), { target: { value: 'תיקון' } });
    await waitFor(() => assert.equal(ui.queryAllByText(/מחכה לאישור הבעלים/).length, 0));
    await waitFor(() => assert.equal(s.row.bodyText, 'תיקון'));
    await ui.findByRole('button', { name: t.ready });
  });
  it('sends a test to the address they sign in with; nothing to choose, and nothing about somebody else\'s mail', async () => {
    const { ui, s, id } = await open(editor);
    await waitFor(() => assert.equal((ui.getByRole('button', { name: t.ready }) as HTMLButtonElement).disabled, false));
    await press(ui, he.testSend.button);
    const dialog = await ui.findByRole('dialog');
    assert.match(dialog.textContent!, /miri@example\.com/);
    await press(within(dialog), he.testSend.send);
    await within(dialog).findByText(/miri@example\.com/);
    await waitFor(() => assert.equal(calls(s.log, 'POST', `/api/broadcasts/${id}/test-to-me`).length, 1));
    assert.equal(calls(s.log, 'GET', '/api/test-sends/addresses').length, 0);
    assert.equal(within(dialog).queryAllByRole('button', { name: he.testSend.yesArrived }).length, 0, 'the setup step is the owner\'s');
  });
  it('sees the note it came back with', async () => {
    const { ui } = await open(editor, { returned: { at: AT, by: 'דוד', note: 'חסרה השעה' } });
    await ui.findByText('חסרה השעה'); ui.getByText(t.returned('דוד'));
    await ui.findByRole('button', { name: t.ready });
  });
});

describe('the owner', () => {
  it('from the bell lands in the review; from the list has both ways on the screen', async () => {
    const card = { kind: 'drafts_ready' as const, severity: 'warn' as const, count: 1, broadcastId: 'x', subject: 'שלום', latestAt: AT };
    assert.equal(cardTarget(card), '/broadcasts/new?draft=x&review=1'); assert.match(cardText(card), /"שלום" מוכן/);
    const { ui } = await open(me, { ready: READY }, '&review=1');
    await ui.findByRole('dialog');
    cleanup(); window.localStorage.clear();
    const again = await open(me, { ready: READY });
    await again.ui.findByRole('button', { name: t.review });
    assert.equal(again.ui.queryAllByRole('dialog').length, 0);
  });
  it('gives it back with a note', async () => {
    const { ui, s } = await open(me, { ready: READY });
    await press(ui, t.giveBack);
    const dialog = await ui.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'חסרה השעה' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t.confirm }));
    await ui.findByText('חסרה השעה');
    assert.equal(s.row.returned!.note, 'חסרה השעה'); assert.equal(ui.queryAllByRole('button', { name: t.review }).length, 0);
  });
});

describe('sender details that are missing', () => {
  const missing = { rule: 'L-10', severity: 'block', message: 'חסרים פרטי השולח בתחתית ההודעה. · החוק. · השלימו.', detail: { missing: ['sender_identification'] } };
  for (const [who, name, links] of [[me, 'the owner is taken to the field itself', ['/settings/business']], [editor, 'an editor, who cannot open the settings, only reads it', []]] as const) {
    it(name, async () => {
      const s = draftServer(); s.signIn(who);
      s.routes[`POST /api/broadcasts/${s.row.id}/lint`] = () => ({ json: { status: 'fail', sendable: false, findings: [missing], blocking: [missing], warnings: [] } });
      const ui = render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter initialEntries={[`/broadcasts/new?draft=${s.row.id}`]}><Signed /></MemoryRouter></hooks.AuthProvider></hooks.ToastProvider>);
      fireEvent.click(await ui.findByRole('button', { name: he.composer.lintShow }));
      assert.deepEqual([...ui.container.querySelectorAll('.lint-item__fix a')].map((x) => x.getAttribute('href')), links);
    });
  }
});
