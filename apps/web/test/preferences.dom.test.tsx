/** The settings section for what readers may choose: scripted API, keyboard names, and axe. */
import { rtl, React, router, hooks, installFetch, calls } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter } = router;
const t = await import('../src/i18n/hePreferences.ts');
const { Toast } = await import('../src/components/primitives.tsx');
const { PreferencesSection } = await import('../src/components/preferences/PreferencesSection.tsx');

const G1 = '11111111-1111-4111-8111-111111111111', G2 = '22222222-1111-4111-8111-111111111111';
const screen = (over: Record<string, unknown> = {}) => ({
  config: { enabled: false, pause: false, topicsOnly: false, topics: [] },
  groups: [{ id: G1, name: 'תורה', members: 3 }, { id: G2, name: 'מבצעים', members: 1 }],
  stats: { topics: { [G1]: 2 }, answered: 2, noGeneral: 1, paused: 0 }, address: 'cust-shop+prefs@mail.example', limits: { topics: 8, pauseDays: 30 }, ...over,
});
const mount = () => render(<hooks.ToastProvider><MemoryRouter><main><PreferencesSection /></main></MemoryRouter><Toast /></hooks.ToastProvider>);
afterEach(() => cleanup());
const axeOk = async (node: Element) => {
  const out = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

describe('what readers may choose', () => {
  it('is off to begin with; topics are added, named, ordered, previewed and saved as shown', async () => {
    const log = installFetch({
      'GET /api/preferences': () => ({ json: screen() }),
      'POST /api/preferences/preview': () => ({ json: { mail: { subject: 'חנות: בחרו מה לקבל', textBody: '1. תורה' } } }),
      'POST /api/preferences': () => ({ json: screen() }),
    });
    const ui = mount();
    assert.equal((await ui.findByRole('checkbox', { name: t.section.enabled }) as HTMLInputElement).checked, false);
    await axeOk(ui.container);
    for (const id of [G1, G2]) {
      fireEvent.change(ui.getByLabelText(t.section.addFrom), { target: { value: id } });
      fireEvent.click(ui.getByRole('button', { name: t.section.add }));
    }
    fireEvent.click(ui.getByRole('button', { name: t.section.up('מבצעים') }));
    fireEvent.change(ui.getAllByLabelText(t.section.publicName)[0]!, { target: { value: 'הנחות' } });
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('button', { name: t.section.preview }));
    await ui.findByText('1. תורה');
    fireEvent.click(ui.getByRole('button', { name: t.section.save }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/preferences').length, 1));
    assert.deepEqual(calls(log, 'POST', '/api/preferences')[0]!.body, { enabled: false, pause: false, topicsOnly: false, topics: [{ groupId: G2, name: 'הנחות', about: '' }, { groupId: G1, name: 'תורה', about: '' }] });
  });

  it('"only topics" asks first; a refusal is said in words', async () => {
    installFetch({
      'GET /api/preferences': () => ({ json: screen({ config: { enabled: true, pause: true, topicsOnly: false, topics: [{ groupId: G1, name: 'תורה', about: '' }] } }) }),
      'POST /api/preferences': () => ({ status: 400, json: { error: 'topic_name' } }),
    });
    const ui = mount();
    const only = await ui.findByRole('checkbox', { name: t.section.topicsOnly }) as HTMLInputElement;
    fireEvent.click(only);
    const dialog = await ui.findByRole('dialog');
    assert.equal(only.checked, false, 'nothing until confirmed');
    await axeOk(dialog);
    fireEvent.click(rtl.within(dialog).getByRole('button', { name: t.section.cancel }));
    assert.equal(only.checked, false);
    fireEvent.click(ui.getByRole('button', { name: t.section.save }));
    await ui.findByText(t.errors['topic_name']!);
  });

  it('says so when there is no group to make a topic of', async () => {
    installFetch({ 'GET /api/preferences': () => ({ json: screen({ groups: [], stats: { topics: {}, answered: 0, noGeneral: 0, paused: 0 } }) }) });
    const ui = mount();
    await ui.findByText(t.section.noGroups, { exact: false });
    assert.ok(ui.getByText(t.section.stats(0), { exact: false }));
  });
});
