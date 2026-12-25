/** apps/web/test/rules.dom.test.tsx — the smart-group builder in a real DOM: sets, moving and copying, where a refusal lands, the people shown, and ready examples. */
import { rtl, React, router, hooks, he, installFetch, calls } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const hg = await import('../src/i18n/heGrowth.ts');
const t = await import('../src/i18n/heRules.ts');
const hp = await import('../src/i18n/hePeople.ts');
const ac = await import('../src/i18n/heAccount.ts');
const { SmartGroupsScreen } = await import('../src/pages/SmartGroups.tsx');
const { SmartGroupPanel } = await import('../src/components/smartGroup.tsx');
type Group = Parameters<typeof SmartGroupPanel>[0]['group'];

const [G1, G2, G3] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const options = {
  groups: [{ id: G1, name: 'צפון', gone: false, smart: false }, { id: G2, name: 'דרום', gone: false, smart: false }, { id: G3, name: 'חכמה', gone: false, smart: true }],
  broadcasts: [], files: [], forms: [], automations: [], imports: [], topics: [], pause: false,
};
const suggestion = { key: 'active_quarter', matching: 5, field: null, group: null, rule: { match: 'any', conditions: [{ kind: 'file', op: 'requested', fileId: null, days: 90 }, { kind: 'wrote', op: 'within', days: 90 }] } };
const base = {
  '/api/groups': () => ({ json: { groups: [] } }), '/api/group-rules/options': () => ({ json: options }), '/api/subscriber-fields': () => ({ json: { fields: [], max: 20 } }), '/api/group-suggestions': () => ({ json: { suggestions: [suggestion] } }),
  'POST /api/group-rules/preview': () => ({ json: { matching: 9, sample: [{ id: 's1', email: 'dvora@reader.example', name: 'דבורה' }] } }),
  'POST /api/groups': () => ({ json: { group: { id: G1, name: 'x' } } }), [`POST /api/groups/${G1}/rule`]: () => ({ json: { group: {} } }),
};
const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (screen: React.ReactNode) => render(
  <hooks.ToastProvider><hooks.AuthProvider><Signed><MemoryRouter initialEntries={['/x']}><main><Routes><Route path="x" element={screen} /><Route path="*" element={<p>elsewhere</p>} /></Routes></main></MemoryRouter></Signed></hooks.AuthProvider></hooks.ToastProvider>);
afterEach(() => cleanup());
const noAxeViolations = async (node: Element) => {
  const out = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const openNew = async () => { const ui = mount(<SmartGroupsScreen />); fireEvent.click((await ui.findAllByRole('button', { name: hp.smart.newSmart }))[0]!); return { ui, d: within(ui.getByRole('dialog')) }; };
const pick = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const kinds = (d: ReturnType<typeof within>) => d.getAllByLabelText(hg.rules.kindLabel).map((x: HTMLElement) => (x as HTMLSelectElement).value);
const saved = (log: ReturnType<typeof installFetch>) => calls(log, 'POST', `/api/groups/${G1}/rule`)[0]?.body;

describe('the smart group builder', () => {
  it('a second set is joined by "or", and is saved as sets', async () => {
    const log = installFetch(base); const { ui, d } = await openNew();
    pick(d.getByLabelText(he.groups.nameLabel), 'שילוב');
    fireEvent.click(d.getByRole('button', { name: t.builder.addSet }));
    d.getByText(t.builder.joinSets.any);
    const second = d.getByRole('region', { name: t.builder.set(2) });
    pick(within(second).getByLabelText(hg.rules.kindLabel), 'group');
    await waitFor(() => within(second).getByRole('option', { name: 'צפון' }));
    assert.equal(within(second).queryByRole('option', { name: 'חכמה' }), null, 'a smart group is not offered');
    for (const g of [G1, G2]) pick(within(second).getByLabelText(t.labels.groups), g);
    await d.findByText('מי ייכנס לקבוצה: (הצטרפו ב־30 הימים האחרונים) או (שייכים לאחת הקבוצות "צפון", "דרום").');
    await waitFor(() => assert.match(ui.getByRole('dialog').querySelector('.rule-sample')?.textContent ?? '', /דבורה.*dvora@reader\.example/)); d.getByText('ועוד 8');
    await noAxeViolations(ui.getByRole('dialog'));
    fireEvent.click(d.getByRole('button', { name: he.groups.create }));
    await waitFor(() => assert.deepEqual(saved(log), { rule: { match: 'any', conditions: [
      { kind: 'set', match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 30 }] }, { kind: 'set', match: 'all', conditions: [{ kind: 'groups', op: 'any', groupIds: [G1, G2] }] },
    ] } }));
  });

  it('work is not thrown away without asking: Escape, a click beside it and Cancel ask first, and an untouched one just closes', async () => {
    installFetch(base); const { ui, d } = await openNew();
    fireEvent.click(d.getByRole('button', { name: he.groups.cancel })); assert.ok(ui.queryByRole('dialog') === null, 'nothing was changed');
    fireEvent.click((await ui.findAllByRole('button', { name: hp.smart.newSmart }))[0]!);
    const builder = () => ui.getByRole('dialog', { name: he.groups.createTitle }), question = () => ui.queryByRole('dialog', { name: ac.save.leaveTitle });
    fireEvent.click(within(builder()).getByRole('button', { name: t.builder.addSet }));
    const ways = [() => fireEvent.keyDown(document, { key: 'Escape' }), () => fireEvent.mouseDown(builder().parentElement!), () => fireEvent.click(within(builder()).getByRole('button', { name: he.groups.cancel }))];
    for (const [i, way] of ways.entries()) {
      way(); assert.ok(question(), `way ${i}`); assert.ok(document.activeElement === within(question()!).getByRole('button', { name: ac.save.stay }));
      if (i === 0) fireEvent.keyDown(document, { key: 'Escape' }); else fireEvent.click(within(question()!).getByRole('button', { name: ac.save.stay }));
      assert.ok(question() === null); assert.equal(within(builder()).getAllByRole('region').length, 2, 'as it was');
    }
    ways[2]!(); fireEvent.click(within(question()!).getByRole('button', { name: ac.save.leave })); assert.ok(ui.queryByRole('dialog') === null);
  });

  it('a set of which none may hold is chosen, said and saved', async () => {
    const log = installFetch(base); const { d } = await openNew();
    // The sets themselves are joined by "or" or "and" only.
    fireEvent.click(d.getByRole('button', { name: t.builder.addSet })); assert.equal((d.getByLabelText(t.builder.matchSetsLabel) as HTMLSelectElement).options.length, 2); fireEvent.click(d.getByRole('button', { name: t.builder.removeSetOf(2) }));
    pick(d.getByLabelText(he.groups.nameLabel), 'בלי'); pick(d.getByLabelText(hg.rules.matchLabel), 'none'); d.getByText(t.builder.matchLeadNone); d.getByText(t.builder.noneNote);
    await d.findByText('מי ייכנס לקבוצה: לא נכון לגביהם: הצטרפו ב־30 הימים האחרונים.');
    fireEvent.click(d.getByRole('button', { name: he.groups.create }));
    await waitFor(() => assert.deepEqual(saved(log), { rule: { match: 'none', conditions: [{ kind: 'joined', op: 'within', days: 30 }] } }));
  });

  it('a condition is copied, moved and removed, and the keyboard stays with it', async () => {
    installFetch(base); const { d } = await openNew();
    fireEvent.click(d.getByRole('button', { name: hg.rules.add })); pick(d.getAllByLabelText(hg.rules.kindLabel)[1]!, 'file');
    assert.equal(d.queryByRole('button', { name: t.builder.upOf(1) }), null); assert.equal(d.queryByRole('button', { name: t.builder.downOf(2) }), null);
    fireEvent.click(d.getByRole('button', { name: t.builder.upOf(2) }));
    assert.deepEqual(kinds(d), ['file', 'joined']); d.getByText(t.builder.moved(1));
    assert.ok(document.activeElement === d.getByRole('button', { name: t.builder.downOf(1) }), 'at the top, on the way back down');
    fireEvent.click(d.getByRole('button', { name: t.builder.duplicateOf(1) }));
    assert.deepEqual(kinds(d), ['file', 'file', 'joined']); assert.ok(document.activeElement === d.getAllByLabelText(hg.rules.kindLabel)[1]);
    fireEvent.click(d.getByRole('button', { name: 'הסרה: תנאי 1' })); assert.deepEqual(kinds(d), ['file', 'joined']);
  });

  it('a refusal stands at the condition it is about; an unfinished one is named only after an attempt to save', async () => {
    const log = installFetch({ ...base, 'POST /api/group-rules/preview': () => ({ status: 400, json: { error: 'rule_group_not_found', field: 'conditions.1' } }) }); const { d } = await openNew();
    pick(d.getByLabelText(he.groups.nameLabel), 'א');
    fireEvent.click(d.getByRole('button', { name: hg.rules.add })); pick(d.getAllByLabelText(hg.rules.kindLabel)[1]!, 'group');
    assert.equal(d.queryByText(t.builder.missing), null);
    fireEvent.click(d.getByRole('button', { name: he.groups.create }));
    const row = () => within(d.getAllByRole('group').find((x) => x.querySelector('legend')?.textContent === 'תנאי 2')!);
    row().getByText(t.builder.missing); assert.equal(calls(log, 'POST', '/api/groups').length, 0);
    await waitFor(() => row().getByRole('option', { name: 'צפון' })); pick(row().getByLabelText(t.labels.groups), G1);
    await waitFor(() => row().getByText(hg.rules.errors['rule_group_not_found']!));
  });

  it('starts from an example, in the builder and from the list of ready groups', async () => {
    const log = installFetch(base); const { ui, d } = await openNew();
    pick(await d.findByLabelText(t.builder.start), 'active_quarter');
    assert.deepEqual(kinds(d), ['file', 'wrote']); assert.equal((d.getByLabelText(he.groups.nameLabel) as HTMLInputElement).value, 'פעילים ברבעון האחרון');
    fireEvent.click(d.getByRole('button', { name: he.groups.create })); await waitFor(() => assert.deepEqual(saved(log), { rule: suggestion.rule }));
    ui.unmount();
    const again = mount(<SmartGroupsScreen />); fireEvent.click(await again.findByRole('button', { name: hp.smart.adaptOf('פעילים ברבעון האחרון') }));
    const d2 = within(again.getByRole('dialog')); assert.deepEqual(kinds(d2), ['file', 'wrote']);
  });

  it('a saved rule in sets reads as sets, and a thing that is gone says so', async () => {
    const log = installFetch({ ...base, '/api/group-rules/options': () => ({ json: { ...options, groups: [{ ...options.groups[0], gone: true }] } }) });
    const rule = { match: 'any', conditions: [{ kind: 'set', match: 'all', conditions: [{ kind: 'group', op: 'in', groupId: G1 }] }, { kind: 'set', match: 'any', conditions: [{ kind: 'group', op: 'not_in', groupId: G2 }] }] };
    const ui = mount(<SmartGroupPanel group={{ id: G3, name: 'א', members: 1, rule, ruleSyncedAt: null } as unknown as Group} onChanged={() => undefined} />);
    await ui.findByText('שייכים לקבוצה "צפון" (כבר לא בשימוש)'); ui.getByText('לא שייכים לקבוצה (נמחק)');
    fireEvent.click(ui.getByRole('button', { name: hg.rules.edit }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/group-rules/preview')[0]?.body?.['groupId'], G3));
    assert.deepEqual(calls(log, 'POST', '/api/group-rules/preview')[0]!.body!['rule'], rule);
  });
});
