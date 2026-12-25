/**
 * apps/web/test/flows.dom.test.tsx — automation flows in a real DOM with a scripted API: the path as a readable list, adding
 * and changing steps from the keyboard, the reasons to stop, the trial, the refusals of turning on, and axe over all of it.
 */
import { rtl, React, router, hooks, installFetch, calls } from './helpers/dom.tsx';
import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import axe from 'axe-core';
import { broadcastSummaryFixture } from './helpers/contract.ts';
import type { AutomationStep, AutomationView } from '../src/lib/api.ts';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hg = await import('../src/i18n/heGrowth.ts');
const hw = (await import('../src/i18n/heWriting.ts'));
const hf = await import('../src/i18n/heFlows.ts');
const { AutomationsScreen } = await import('../src/pages/Automations.tsx');
const { AutomationDetailScreen } = await import('../src/pages/AutomationDetail.tsx');

const A = 'aaaaaaaa-1111-4111-8111-111111111111', [M1, C1, Y1, N1, G2] = ['1', '2', '3', '4', '5'].map((n) => `bbbbbbbb-${n.repeat(4)}-4111-8111-111111111111`) as [string, string, string, string, string];
const F = 'ffffffff-1111-4111-8111-111111111111', G = '99999999-1111-4111-8111-111111111111', P = '77777777-1111-4111-8111-111111111111';

const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path = `/automations/${A}`) => render(
  <hooks.ToastProvider><hooks.AuthProvider><Signed>
    <MemoryRouter initialEntries={[path]}><main><Routes>
      <Route path="automations" element={<AutomationsScreen />} /><Route path="automations/:id" element={<AutomationDetailScreen />} />
    </Routes></main></MemoryRouter><Toast />
  </Signed></hooks.AuthProvider></hooks.ToastProvider>,
);
afterEach(() => cleanup());
// Most of what follows reads the list; `the map` asks for the map.
beforeEach(() => window.localStorage.setItem('swenlly.flow.view', 'list'));
const clean = async (node: Element) => {
  const out = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

const step = (o: Partial<AutomationStep> & { id: string }): AutomationStep => ({
  kind: 'message', position: 1, delayMinutes: 0, parentId: null, path: null, number: null, broadcastId: null, subject: null, designed: false, lintStatus: null, heldUntil: null,
  condition: null, groupId: null, groupName: null, fromGroupId: null, fromGroupName: null, fieldId: null, fieldName: null, fieldKind: null, fieldValue: null, note: null, sent: 0, waiting: 0, upcoming: 0, skipped: 0, left: {}, answers: null, broken: null, ...o });
const mail = (id: string, number: number, subject: string, o: Partial<AutomationStep> = {}) => step({ id, broadcastId: id, number, subject, lintStatus: 'pass', position: number, ...o });
const flow = (o: Partial<AutomationView> = {}): AutomationView => ({
  id: A, name: 'סדרה', status: 'draft', createdAt: '2026-12-01T10:00:00Z', activatedAt: null, planLimitedAt: null, repeatMonths: null, reviewDigest: 'a'.repeat(64), people: { active: 0, finished: 0, left: 0 },
  trigger: { kind: 'subscribed', groupId: null, groupName: null, fileId: null, fileName: null, at: null, fieldId: null, fieldName: null, people: null, byDate: false, maxRepeatMonths: 24, movesByItself: false, broken: false, fieldKind: null, formId: null, formName: null, value: null, days: null },
  exits: [{ kind: 'file', fileId: F, fileName: 'מחירון', groupId: null, groupName: null, broken: false }],
  steps: [
    mail(M1, 1, 'פתיחה'),
    step({ id: C1, kind: 'check', position: 2, delayMinutes: 1440, condition: { kind: 'file', fileId: null, fileName: null, groupId: null, groupName: null, messageId: null, messageSubject: null } }),
    mail(Y1, 2, 'תודה שביקשתם', { delayMinutes: 1440, parentId: C1, path: 'yes', position: 3 }),
    step({ id: N1, kind: 'notify_owner', position: 4, delayMinutes: 2880, note: 'להתקשר' }),
    step({ id: G2, kind: 'add_to_group', position: 5, delayMinutes: 4320, groupId: G, groupName: 'לקוחות' }),
  ], ...o });
const base = (a: AutomationView) => ({
  [`/api/automations/${A}`]: () => ({ json: { automation: a } }), '/api/automations': () => ({ json: { automations: [a], dateFields: [] } }),
  '/api/groups': () => ({ json: { groups: [{ id: G, name: 'לקוחות', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true, createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 0, active: 0, pending: 0, sendable: 0, rule: null, ruleSyncedAt: null }] } }),
  '/api/files': () => ({ json: { files: [] } }), '/api/broadcasts': () => ({ json: { rows: [], nextCursor: null } }),
});

describe('the path on the screen', () => {
  it('is a list in the order things happen, with the two ways named, and axe is clean', async () => {
    installFetch(base(flow()));
    const ui = mount(); await ui.findByText('פתיחה');
    assert.deepEqual(ui.getAllByRole('heading', { level: 3 }).map((h) => h.textContent), ['פתיחה', 'ביקש קובץ כלשהו?', 'תודה שביקשתם', hf.step.notify, 'הוספה לקבוצה "לקוחות"']);
    within(ui.getByRole('group', { name: hf.check.pathYes })).getByText('תודה שביקשתם');
    within(ui.getByRole('group', { name: hf.check.pathNo })).getByText(hf.check.emptyPath);
    ui.getByText('מי שביקש את הקובץ "מחירון".');
    // Not run yet: no numbers that would read as failure.
    assert.ok(ui.queryByText(hf.flow.sent(0)) === null);
    assert.equal(ui.getByRole('button', { name: hf.map.asList }).getAttribute('aria-pressed'), 'true');
    await clean(ui.container);
  });

  it('once it ran: how many passed, wait and stopped, and why; nothing to edit while it is on; the plan limit is said', async () => {
    const a = flow({ status: 'active', activatedAt: '2026-12-02T10:00:00Z', planLimitedAt: '2026-12-20T10:00:00Z', people: { active: 4, finished: 7, left: 3 } });
    a.steps[0] = { ...a.steps[0]!, sent: 14, waiting: 2 }; a.steps[1] = { ...a.steps[1]!, answers: { yes: 5, no: 6 }, upcoming: 4, left: { file: 2, removed: 1 } };
    installFetch(base(a));
    const ui = mount(); await ui.findByText('נשלחו 14');
    for (const t of ['בדרך לצאת: 2', 'כן: 5 · לא: 6', 'ממתינים למועד: 4', 'עצרו לפני השלב הזה: שניים ביקשו קובץ, אחד הוסר מהרשימה', 'באמצע הדרך: 4', 'הגיעו לסוף: 7', 'עצרו באמצע: 3', `${hf.flow.halted["quota"]} ${hf.flow.meanwhile}`]) ui.getByText(t);
    assert.ok(ui.queryByRole('button', { name: new RegExp(`^${hf.step.add}`) }) === null); assert.ok(ui.queryByRole('button', { name: new RegExp(`^${hf.step.edit}`) }) === null);
    await clean(ui.container);
  });
});

describe('editing', () => {
  it('adds a condition, an action inside a path, and changes one; each refusal is said in the dialog', async () => {
    const a = flow();
    const log = installFetch({ ...base(a), [`POST /api/automations/${A}/steps`]: () => ({ json: { automation: a } }),
      [`PATCH /api/automations/${A}/steps/${N1}`]: () => ({ status: 400, json: { error: 'automation_delay_order' } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    const dialog = () => within(ui.getByRole('dialog'));
    fireEvent.click(ui.getByRole('button', { name: hf.step.add }));
    fireEvent.click(dialog().getByRole('radio', { name: new RegExp(`^${hf.step.kinds['check']}`) }));
    fireEvent.change(dialog().getByLabelText(hf.check.legend), { target: { value: 'group' } });
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.add }));
    await dialog().findByText(hf.errors['automation_condition_invalid']!);
    await dialog().findByRole('option', { name: 'לקוחות' }); await clean(ui.getByRole('dialog'));
    fireEvent.change(dialog().getByLabelText(hf.step.groupLabel), { target: { value: G } });
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.add }));
    await waitFor(() => assert.ok(ui.queryByRole('dialog') === null));
    const sent = () => calls(log, 'POST', `/api/automations/${A}/steps`).map((c) => c.body);
    assert.deepEqual(sent()[0], { kind: 'check', delayMinutes: 4320 + 3 * 1440, parentId: null, condition: { kind: 'group', groupId: G } });

    fireEvent.click(ui.getByRole('button', { name: hf.step.addInPath(hf.check.no, 'ביקש קובץ כלשהו?') }));
    dialog().getByRole('radio', { name: new RegExp(`^${hf.step.kinds['check']}`) });   // one more condition may stand inside this one
    fireEvent.click(dialog().getByRole('radio', { name: new RegExp(`^${hf.step.kinds['add_to_group']}`) }));
    await dialog().findByRole('option', { name: 'לקוחות' });
    fireEvent.change(dialog().getByLabelText(hf.step.groupLabel), { target: { value: G } });
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.add }));
    await waitFor(() => assert.equal(sent().length, 2));
    assert.deepEqual(sent()[1], { kind: 'add_to_group', delayMinutes: 1440, parentId: C1, path: 'no', groupId: G });

    await waitFor(() => assert.ok(ui.queryByRole('dialog') === null));
    fireEvent.click(ui.getByRole('button', { name: `${hf.step.edit}: ${hf.step.notify}` }));
    fireEvent.change(dialog().getByLabelText(hf.step.placeLabel), { target: { value: `${C1}:yes` } });
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.save }));
    await dialog().findByText(hf.errors['automation_delay_order']!);
    assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}/steps/${N1}`)[0]!.body, { delayMinutes: 2880, parentId: C1, path: 'yes', note: 'להתקשר' });
  });

  it('the reasons to stop: what is there is shown, one is added and one taken away', async () => {
    const a = flow(); const log = installFetch({ ...base(a), [`PATCH /api/automations/${A}`]: () => ({ json: { automation: a } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    fireEvent.click(ui.getByRole('button', { name: `${hf.exits.change}: ${hf.exits.title}` }));
    const d = within(ui.getByRole('dialog'));
    d.getByRole('option', { name: 'מחירון' });
    fireEvent.click(d.getByRole('button', { name: hf.exits.add }));
    fireEvent.change(d.getAllByLabelText(hf.exits.kindLabel)[1]!, { target: { value: 'group' } });
    fireEvent.click(d.getByRole('button', { name: hg.auto.save })); await d.findByText(hf.exits.incomplete);
    await d.findByRole('option', { name: 'לקוחות' });
    fireEvent.change(d.getByLabelText(hf.step.groupLabel), { target: { value: G } }); await clean(ui.getByRole('dialog'));
    fireEvent.click(d.getByRole('button', { name: hf.exits.removeRow(1) }));
    fireEvent.click(d.getByRole('button', { name: hg.auto.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}`)[0]?.body, { exits: [{ kind: 'group', groupId: G }] }));
  });

  it('coming back: once is the default and said; a birthday group warns, and "again" saves the months', async () => {
    const a = flow({ trigger: { ...flow().trigger, kind: 'joined_group', groupId: G, groupName: 'יום הולדת השבוע', byDate: true, maxRepeatMonths: 11 } });
    const log = installFetch({ ...base(a), [`PATCH /api/automations/${A}`]: () => ({ json: { automation: { ...a, repeatMonths: 6 } } }) });
    const ui = mount(); await ui.findByText('כל אדם עובר את הסדרה פעם אחת בלבד.'); ui.getByText(hf.repeat.dateOnce);
    fireEvent.click(ui.getByRole('button', { name: `${hf.exits.change}: ${hf.repeat.title}` })); const d = within(ui.getByRole('dialog'));
    fireEvent.click(d.getByRole('radio', { name: new RegExp(`^${hf.repeat.again}`) }));
    assert.ok(d.queryByRole('option', { name: 'שנה' }) === null, 'a whole year would miss a week that opens a day earlier'); await clean(ui.getByRole('dialog'));
    fireEvent.click(d.getByRole('button', { name: hg.auto.save }));
    await ui.findByText('מי שיצא מהקבוצה ונכנס אליה שוב עובר את הסדרה שוב, לכל היותר פעם בחצי שנה.');
    assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}`)[0]?.body, { repeatMonths: 6 }); assert.ok(ui.queryByText(hf.repeat.dateOnce) === null);
  });

  it('a group by date offers only what the server takes, also when a longer choice was stored, and the review says what to change', async () => {
    const a = flow({ repeatMonths: 12, trigger: { ...flow().trigger, kind: 'joined_group', groupId: G, groupName: 'יום הולדת השבוע', byDate: true, maxRepeatMonths: 8 } });
    installFetch({ ...base(a), [`POST /api/automations/${A}/activate`]: () => ({ json: { ok: false, reason: 'flow_refused', problems: [{ stepId: null, code: 'repeat_too_long', max: 8 }] } }) });
    const ui = mount(); await ui.findByText(hf.repeat.is(12, 'joined_group'));
    fireEvent.click(ui.getByRole('button', { name: `${hf.exits.change}: ${hf.repeat.title}` }));
    const select = within(ui.getByRole('dialog')).getByLabelText(hf.repeat.monthsLabel) as HTMLSelectElement;
    assert.deepEqual([...select.options].map((o) => o.value), ['1', '2', '3', '6', '8']); assert.equal(select.value, '8');
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.cancel }));
    fireEvent.click(ui.getByRole('button', { name: hg.auto.turnOn })); const d = within(ui.getByRole('dialog'));
    fireEvent.click(await d.findByRole('button', { name: hg.auto.activateConfirm }));
    await d.findByText(hf.repeat.dateMax(8), { exact: false });
  });

  it('a fixed date needs a date ahead; the yearly trigger appears only with a date field', async () => {
    const log = installFetch({ ...base(flow()), 'POST /api/automations': () => ({ json: { automation: flow() } }) });
    const ui = mount('/automations'); await ui.findByText('סדרה');
    fireEvent.click(ui.getByRole('button', { name: hg.auto.newOne }));
    const d = within(ui.getByRole('dialog'));
    assert.ok(d.queryByLabelText(hf.trigger.yearly_date) === null);
    fireEvent.change(d.getByLabelText(hg.auto.nameLabel), { target: { value: 'חג' } });
    fireEvent.click(d.getByLabelText(hf.trigger.fixed_date));
    fireEvent.change(d.getByLabelText(hf.trigger.dateLabel), { target: { value: '2020-01-01' } });
    fireEvent.click(d.getByRole('button', { name: hg.auto.create })); await d.findByText(hf.trigger.dateNeeded);
    fireEvent.change(d.getByLabelText(hf.trigger.dateLabel), { target: { value: '2099-06-01' } });
    fireEvent.click(d.getByRole('button', { name: hg.auto.create }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/automations')[0]?.body, { name: 'חג', trigger: { kind: 'fixed_date', groupId: null, fileId: null, at: '2099-06-01T06:00:00.000Z' } }));
    cleanup();
    installFetch({ ...base(flow()), '/api/automations': () => ({ json: { automations: [], dateFields: [{ id: 'b', name: 'יום הולדת' }] } }) });
    const again = mount('/automations'); await again.findByRole('button', { name: `${hg.auto.useRecipe}: ${hf.RECIPES.find((r) => r.trigger === 'yearly_date')!.title}` });
    fireEvent.click(again.getByRole('button', { name: hg.auto.newOne })); again.getByLabelText(hf.trigger.yearly_date);
  });

  it('a recipe with a condition puts its messages in the right path, and one that stops on a file says and sets it', async () => {
    let n = 0; const made: { id: string; position: number }[] = [];
    const log = installFetch({ ...base(flow()), 'POST /api/automations': () => { made.length = 0; return { json: { automation: flow({ steps: [] }) } }; },
      [`POST /api/automations/${A}/steps`]: () => { n += 1; made.push({ id: `s${n}`, position: made.length + 1 }); return { json: { automation: flow({ steps: [...made].reverse().map((m) => mail(m.id, m.position, 'x')) }) } }; },
      [`PATCH /api/automations/${A}`]: () => ({ json: { automation: flow() } }) });
    const use = async (key: string) => {
      const ui = mount('/automations'); const r = hf.RECIPES.find((x) => x.key === key)!;
      fireEvent.click(await ui.findByRole('button', { name: `${hg.auto.useRecipe}: ${r.title}` })); const d = within(ui.getByRole('dialog'));
      if (r.trigger === 'joined_group') { await d.findByRole('option', { name: 'לקוחות' }); fireEvent.change(d.getByLabelText(hg.auto.groupLabel), { target: { value: G } }); }
      fireEvent.click(d.getByRole('button', { name: hg.auto.create })); await ui.findByText('סדרה'); cleanup();
    };
    await use('acquaint');
    assert.deepEqual(calls(log, 'POST', `/api/automations/${A}/steps`).map((c) => [c.body!['kind'], c.body!['parentId'], c.body!['path']]), [['message', undefined, undefined], ['check', undefined, undefined], ['message', 's2', 'yes'], ['message', 's2', 'no']]);
    await use('reminders');
    assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}`).map((c) => c.body), [{ exits: [{ kind: 'file', fileId: null }] }]);
  });
});

const C2 = 'cccccccc-1111-4111-8111-111111111111', D1 = 'dddddddd-1111-4111-8111-111111111111';
/** The same flow with a second condition inside the first one's "no". */
const nested = (o: Partial<AutomationView> = {}) => { const a = flow(o);
  return { ...a, steps: [...a.steps.slice(0, 3), step({ id: C2, kind: 'check', position: 6, delayMinutes: 2880, parentId: C1, path: 'no', condition: { kind: 'group', groupId: G, groupName: 'לקוחות', fileId: null, fileName: null, messageId: null, messageSubject: null } }),
    ...a.steps.slice(3), step({ id: D1, kind: 'notify_owner', position: 7, delayMinutes: 10 * 1440, parentId: C2, path: 'yes', note: 'רחוק' })] }; };

describe('the map', () => {
  const open = async (a: AutomationView, more: Parameters<typeof installFetch>[0] = {}) => {
    window.localStorage.setItem('swenlly.flow.view', 'map'); const log = installFetch({ ...base(a), ...more });
    const ui = mount(); await ui.findByRole('region', { name: hf.map.label }); return { ui, log, dialog: () => within(ui.getByRole('dialog')) };
  };
  const btn = (ui: ReturnType<typeof mount>, name: string) => ui.getByRole('button', { name });

  it('comes first on a wide window, the list on a phone, and either is one press away', async () => {
    window.localStorage.clear(); const wide = window.matchMedia; installFetch(base(flow()));
    try {
      const pressed = async () => { const ui = mount(); await ui.findByText('פתיחה'); const out = [hf.map.asMap, hf.map.asList].map((n) => btn(ui, n).getAttribute('aria-pressed')); cleanup(); return out; };
      window.matchMedia = ((q: string) => ({ matches: q === '(min-width:761px)' })) as typeof window.matchMedia; assert.deepEqual(await pressed(), ['true', 'false']);
      window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia; assert.deepEqual(await pressed(), ['false', 'true']);
    } finally { window.matchMedia = wide; }
  });

  it('draws the start, every step in its way, the waits, the ways out and the end; the choice of view is kept; axe is clean', async () => {
    const { ui } = await open(nested());
    const map = within(ui.getByRole('region', { name: hf.map.label }));
    assert.deepEqual(map.getAllByRole('heading', { level: 3 }).map((h) => h.textContent), [hg.auto.triggerTitle, 'פתיחה', 'ביקש קובץ כלשהו?', 'תודה שביקשתם', 'נמצא בקבוצה "לקוחות"?', hf.step.notify, hf.step.notify, 'הוספה לקבוצה "לקוחות"', hf.exits.title, hf.repeat.title]);
    const no = within(map.getByRole('group', { name: hf.step.placeIn(hf.check.no, 'ביקש קובץ כלשהו?') }));
    within(no.getByRole('group', { name: hf.step.placeIn(hf.check.yes, 'נמצא בקבוצה "לקוחות"?') })).getByText(hf.step.noteIs('רחוק'));
    map.getAllByText('מחכים יום'); map.getByText('יום מאז התנאי');
    // The main line goes on at its own time, while one way still has ten days to go: that is said, not hidden.
    map.getByText(hf.map.meanwhile('יומיים'));
    map.getByText('מי שביקש את הקובץ "מחירון".'); map.getByText(hf.flow.end); ui.getByText(hg.auto.onlyNew);
    await clean(ui.container);
    fireEvent.click(btn(ui, hf.map.asList)); assert.ok(ui.queryByRole('region', { name: hf.map.label }) === null); assert.equal(window.localStorage.getItem('swenlly.flow.view'), 'list');
  });

  it('a plus adds in that very place, with the wait asked there; a third condition is not offered', async () => {
    const a = nested(); const { ui, log, dialog } = await open(a, { [`POST /api/automations/${A}/steps`]: () => ({ json: { automation: a } }) });
    fireEvent.click(btn(ui, hf.map.addAfter('פתיחה')));
    fireEvent.click(dialog().getByRole('radio', { name: new RegExp(`^${hf.step.kinds['notify_owner']}`) }));
    fireEvent.change(dialog().getByLabelText(hg.auto.delayAmount), { target: { value: '3' } }); dialog().getByText(hf.map.total('3 ימים')); await clean(ui.getByRole('dialog'));
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.add }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', `/api/automations/${A}/steps`)[0]?.body, { kind: 'notify_owner', delayMinutes: 3 * 1440, parentId: null, beforeId: C1, note: '' }));
    await waitFor(() => assert.ok(ui.queryByRole('dialog') === null));
    fireEvent.click(btn(ui, hf.map.addInWay(hf.check.no, 'נמצא בקבוצה "לקוחות"?')));
    assert.ok(dialog().queryByRole('radio', { name: new RegExp(`^${hf.step.kinds['check']}`) }) === null);
  });

  it('a card opens its step at the side, with its own wait; what comes after moves along; a wait is changed where it is drawn', async () => {
    const a = flow(); const { ui, log, dialog } = await open(a, { [`PATCH /api/automations/${A}/steps/${N1}`]: () => ({ json: { automation: a } }) });
    fireEvent.click(btn(ui, hf.step.notify)); assert.ok(ui.getByRole('dialog').classList.contains('modal--side'));
    assert.equal((dialog().getByLabelText(hg.auto.delayAmount) as HTMLInputElement).value, '1'); await clean(ui.getByRole('dialog'));
    fireEvent.click(dialog().getByRole('button', { name: hg.auto.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}/steps/${N1}`)[0]?.body, { delayMinutes: 2880, shift: 'following', note: 'להתקשר' }));
    await waitFor(() => assert.ok(ui.queryByRole('dialog') === null));
    fireEvent.click(btn(ui, hf.map.waitEdit(hf.map.sinceCheck('יום'), hf.step.notify)));
    fireEvent.change(dialog().getByLabelText(hg.auto.delayAmount), { target: { value: '5' } }); fireEvent.click(dialog().getByRole('button', { name: hg.auto.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}/steps/${N1}`)[1]?.body, { delayMinutes: 6 * 1440, shift: 'following' }));
  });

  it('moving: only the places that can hold it, the keyboard lands on the card, and undo puts it back exactly', async () => {
    const a = nested(); const moved = { ...a, steps: a.steps.map((s) => (s.id === N1 ? { ...s, parentId: C1, path: 'yes' as const, delayMinutes: 2880 } : s)) };
    let n = 0; const { ui, log, dialog } = await open(a, { [`PATCH /api/automations/${A}/steps/${N1}`]: () => ({ json: { automation: (n += 1) === 1 ? moved : a } }), [`PATCH /api/automations/${A}/steps/${C1}`]: () => ({ json: { automation: a } }) });
    const targets = () => ui.queryAllByRole('button').filter((b) => b.className === 'map-here').map((b) => b.getAttribute('aria-label'));
    fireEvent.click(btn(ui, 'ביקש קובץ כלשהו?')); fireEvent.click(dialog().getByRole('button', { name: hf.map.move }));
    assert.deepEqual(targets(), [hf.map.hereFirst, hf.map.hereAfter(hf.step.notify), hf.map.hereAfter('הוספה לקבוצה "לקוחות"')], 'a condition never goes inside itself, nor where it already is'); await clean(ui.container);
    fireEvent.keyDown(document, { key: 'Escape' }); assert.deepEqual(targets(), []); assert.equal(document.activeElement?.textContent, 'ביקש קובץ כלשהו?');
    fireEvent.click(ui.getAllByRole('button', { name: hf.step.notify })[1]!); fireEvent.click(dialog().getByRole('button', { name: hf.map.move }));
    fireEvent.click(btn(ui, hf.map.hereAfter('תודה שביקשתם')));
    await ui.findByText(hf.map.moved('יומיים')); assert.equal(document.activeElement?.closest('[data-step]')?.getAttribute('data-step'), N1);
    fireEvent.click(btn(ui, hf.map.undo));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/automations/${A}/steps/${N1}`).map((c) => c.body), [{ parentId: C1, path: 'yes', delayMinutes: 2880 }, { parentId: null, delayMinutes: 2880, afterId: Y1 }]));
    await waitFor(() => assert.ok(ui.queryByText(hf.map.moved('יומיים')) === null));
  });

  it('deleting a condition says how much goes with it; what was sent stays', async () => {
    const a = nested(); const { ui, log, dialog } = await open(a, { [`DELETE /api/automations/${A}/steps/${C1}`]: () => ({ json: { automation: flow() } }) });
    fireEvent.click(btn(ui, 'ביקש קובץ כלשהו?')); fireEvent.click(dialog().getByRole('button', { name: hf.step.remove }));
    dialog().getByText(hf.map.removeWay(3)); await clean(ui.getByRole('dialog')); fireEvent.click(dialog().getByRole('button', { name: hf.step.remove }));
    await waitFor(() => assert.ok(log.some((c) => c.method === 'DELETE' && c.path.endsWith(`${C1}?inside=1`)))); cleanup();
    const sent = nested({ status: 'paused', activatedAt: '2026-12-02T10:00:00Z' }); sent.steps[2] = { ...sent.steps[2]!, sent: 4 };
    const again = await open(sent); fireEvent.click(btn(again.ui, 'ביקש קובץ כלשהו?'));
    again.dialog().getByText(hf.map.keptSent); assert.ok(again.dialog().queryByRole('button', { name: hf.step.remove }) === null);
  });

  it('while it runs: numbers on every card, a card opens to be read, and nothing can be added or changed', async () => {
    const a = nested({ status: 'active', activatedAt: '2026-12-02T10:00:00Z', people: { active: 4, finished: 7, left: 3 } }); a.steps[0] = { ...a.steps[0]!, sent: 14, waiting: 2 };
    const { ui, dialog } = await open(a); ui.getByText('נשלחו 14'); ui.getByText('בדרך לצאת: 2');
    assert.equal(ui.container.querySelectorAll('.map-plus, button.map-wait').length, 0); assert.ok(ui.queryByRole('button', { name: new RegExp(`^${hf.exits.change}:`) }) === null);
    fireEvent.click(btn(ui, 'פתיחה')); dialog().getByText('נשלחו 14'); dialog().getByRole('link', { name: hg.auto.report }); assert.equal(dialog().queryAllByRole('textbox').length, 0); await clean(ui.getByRole('dialog'));
  });

  it('zoom goes up and down by steps and says where it is', async () => {
    const { ui } = await open(flow()); const now = () => ui.container.querySelector('.flow-map__zoom')!.textContent;
    assert.equal(now(), '100%'); fireEvent.click(btn(ui, hf.map.zoomOut)); assert.equal(now(), '90%');
    for (let i = 0; i < 12; i++) fireEvent.click(btn(ui, hf.map.zoomOut)); assert.equal(now(), '40%'); fireEvent.click(btn(ui, hf.map.zoomIn)); assert.equal(now(), '50%');
  });
});

describe('more starts and steps', () => {
  const FID = '88888888-1111-4111-8111-111111111111', FORM = '66666666-1111-4111-8111-111111111111';
  const more = { '/api/subscriber-fields': () => ({ json: { fields: [{ id: FID, name: 'מצב', kind: 'text', values: 0, createdAt: '2026-12-01T10:00:00Z' }], max: 30 } }),
    '/api/forms': () => ({ json: { forms: [{ id: FORM, name: 'כנס', status: 'active' }], max: 20, mailAddress: 'a@b.example' } }),
    '/api/automations': () => ({ json: { automations: [], dateFields: [{ id: FID, name: 'סוף מנוי' }] } }) };

  it('each start asks for what it needs, says who it reaches, and sends exactly that', async () => {
    const log = installFetch({ ...base(flow()), ...more, 'POST /api/automations': () => ({ json: { automation: flow() } }) });
    const send = async (kind: string, fill: (d: ReturnType<typeof within>) => Promise<void> | void, wrong?: string) => {
      const ui = mount('/automations'); await ui.findByText(hg.auto.emptyTitle); fireEvent.click(ui.getByRole('button', { name: hg.auto.newOne })); const d = within(ui.getByRole('dialog'));
      fireEvent.change(d.getByLabelText(hg.auto.nameLabel), { target: { value: 'א' } }); fireEvent.click(d.getByLabelText(kind));
      if (wrong) { fireEvent.click(d.getByRole('button', { name: hg.auto.create })); await d.findByText(wrong); }
      await fill(d); await clean(ui.getByRole('dialog')); fireEvent.click(d.getByRole('button', { name: hg.auto.create })); await ui.findByText('סדרה'); cleanup();
      return (calls(log, 'POST', '/api/automations').at(-1)!.body as { trigger: unknown }).trigger;
    };
    const none = { groupId: null, fileId: null }, pick = (d: ReturnType<typeof within>, label: string, value: string) => { fireEvent.change(d.getByLabelText(label), { target: { value } }); };
    assert.deepEqual(await send(hf.trigger.left_group, async (d) => { await d.findByRole('option', { name: 'לקוחות' }); pick(d, hg.auto.groupLabel, G); d.getByText(hf.trigger.leftWho); }, hg.auto.errors['automation_trigger_invalid']), { kind: 'left_group', groupId: G, fileId: null });
    assert.deepEqual(await send(hf.trigger.field_set, async (d) => { await d.findByRole('option', { name: 'מצב' }); pick(d, hf.trigger.anyFieldLabel, FID); pick(d, hf.trigger.valueLabel, ' פעיל '); }), { kind: 'field_set', ...none, fieldId: FID, value: 'פעיל' });
    assert.deepEqual(await send(hf.trigger.form_confirmed, async (d) => { await d.findByRole('option', { name: 'כנס' }); pick(d, hf.trigger.formLabel, FORM); }, hf.errors['automation_form_not_found']), { kind: 'form_confirmed', ...none, formId: FORM });
    assert.deepEqual(await send(hf.trigger.date_offset, (d) => { pick(d, hf.trigger.fieldLabel, FID); pick(d, hf.trigger.daysLabel, '3'); d.getByText(new RegExp(hf.trigger.offsetWho.slice(0, 30))); }), { kind: 'date_offset', ...none, fieldId: FID, days: -3 });
    assert.deepEqual(await send(hf.trigger.quiet, (d) => { pick(d, hf.trigger.quietLabel, '90'); d.getByText(new RegExp(hf.trigger.quietNew.slice(0, 30))); }), { kind: 'quiet', ...none, days: 90 });
  });

  it('a start is read back as a sentence, with what ends it and who it reaches', async () => {
    const say = async (trigger: Partial<AutomationView['trigger']>, texts: string[]) => { installFetch(base(flow({ trigger: { ...flow().trigger, ...trigger } }))); const ui = mount(); await ui.findAllByText(texts[0]!); for (const t of texts) assert.ok(ui.getAllByText(t).length > 0, t); cleanup(); };
    await say({ kind: 'left_group', groupId: G, groupName: 'לקוחות' }, ['כשמישהו יוצא מהקבוצה "לקוחות"', hf.exits.cameBack, hg.auto.onlyNew]);
    await say({ kind: 'field_set', fieldId: FID, fieldName: 'תאריך', fieldKind: 'date', value: '2027-01-05' }, ['כשהפרט "תאריך" נקבע ל־"5.1.2027"', hf.exits.fieldChanged]);
    await say({ kind: 'date_offset', fieldId: FID, fieldName: 'סוף מנוי', fieldKind: 'date', days: -7 }, ['7 ימים לפני "סוף מנוי"', hf.trigger.offsetWho, hf.trigger.offsetRest, hf.exits.dateChanged]);
    await say({ kind: 'quiet', days: 180 }, ['כשעברו 180 ימים בלי סימן חיים', hf.trigger.quietNew, hf.trigger.quietWho, hf.exits.activeAgain]);
  });

  it('moving between groups and writing a detail: checked here, and sent whole', async () => {
    const H = '55555555-1111-4111-8111-111111111111', b = base(flow()), one = (b['/api/groups']().json as { groups: object[] }).groups[0]!;
    const log = installFetch({ ...b, ...more, [`/api/automations/${A}`]: b[`/api/automations/${A}`]!, '/api/groups': () => ({ json: { groups: [one, { ...one, id: H, name: 'ותיקים' }] } }), [`POST /api/automations/${A}/steps`]: () => ({ json: { automation: flow() } }) });
    const ui = mount(); await ui.findByText('פתיחה'); const d = () => within(ui.getByRole('dialog'));
    const start = (kind: string) => { fireEvent.click(ui.getByRole('button', { name: hf.step.add })); fireEvent.click(d().getByRole('radio', { name: new RegExp(`^${hf.step.kinds[kind]}`) })); };
    const go = () => fireEvent.click(d().getByRole('button', { name: hg.auto.add })), sent = () => calls(log, 'POST', `/api/automations/${A}/steps`).map((c) => c.body);
    start('move_to_group'); await d().findAllByRole('option', { name: 'ותיקים' });
    fireEvent.change(d().getByLabelText(hf.step.fromLabel), { target: { value: G } }); fireEvent.change(d().getByLabelText(hf.step.toLabel), { target: { value: G } }); go(); await d().findByText(hf.step.sameGroup);
    fireEvent.change(d().getByLabelText(hf.step.toLabel), { target: { value: H } }); go(); await waitFor(() => assert.deepEqual(sent()[0], { kind: 'move_to_group', delayMinutes: 7 * 1440 - 1440, parentId: null, groupId: H, fromGroupId: G }));
    await waitFor(() => assert.ok(ui.queryByRole('dialog') === null)); start('set_field'); await d().findByRole('option', { name: 'מצב' });
    fireEvent.change(d().getByLabelText(hf.step.fieldLabel), { target: { value: FID } }); go(); await d().findByText(hf.step.needValue);
    fireEvent.change(d().getByLabelText(hf.step.valueLabel), { target: { value: 'לקוח' } }); go(); await waitFor(() => assert.deepEqual(sent()[1], { kind: 'set_field', delayMinutes: 6 * 1440, parentId: null, fieldId: FID, value: 'לקוח' }));
  });
});

describe('the trial and turning on', () => {
  it('runs for nobody in particular, for a person found by address, and with an answer set by hand', async () => {
    const person = { id: P, email: 'dina@reader.example', name: null, status: 'ACTIVE', source: 'inbound_email', isTest: false, activatedAt: null, unsubscribedAt: null, pendingExpiresAt: null, createdAt: '2026-12-01T10:00:00Z', lastMessage: null };
    const log = installFetch({ ...base(flow()), '/api/subscribers': () => ({ json: { rows: [person], nextCursor: null, total: 40 } }),
      [`/api/automations/${A}/trial`]: ({ path }) => ({ json: { trial: { person: path.includes(P) ? { subscriberId: P, email: person.email, name: null } : null, startsAt: '2026-12-25T10:00:00Z', stoppedBy: null, entries: [
        { stepId: M1, kind: 'message', at: '2026-12-25T15:00:00Z', goesAt: '2026-12-26T16:00:00Z', result: 'happens', chosen: false },
        { stepId: C1, kind: 'check', at: '2026-12-26T10:00:00Z', goesAt: '2026-12-26T10:00:00Z', result: path.includes('yes=') ? 'yes' : 'no', chosen: path.includes('yes=') }] } } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    fireEvent.click(ui.getByRole('button', { name: hf.trial.open })); const d = within(ui.getByRole('dialog'));
    await d.findByText(hf.trial.result.no); d.getByText(/השליחה תחכה לצאת שבת או חג/); await clean(ui.getByRole('dialog'));
    fireEvent.change(d.getByLabelText('ביקש קובץ כלשהו?'), { target: { value: 'yes' } });
    await d.findByText(`${hf.trial.result.yes} ${hf.trial.assumed}`);
    fireEvent.click(d.getByLabelText(hf.trial.real));
    fireEvent.change(d.getByLabelText(hf.trial.find), { target: { value: 'dina' } });
    fireEvent.click(await d.findByRole('button', { name: person.email })); await d.findByText(hf.trial.chosen(person.email));
    await waitFor(() => assert.ok(log.some((c) => c.path.includes(`subscriberId=${P}`) && c.path.includes(`yes=${C1}`))));
    assert.equal(log.filter((c) => c.method !== 'GET').length, 0, 'the trial writes nothing');
  });

  it('the review shows the whole flow and the reasons to stop; a circle and a missing group are said in words', async () => {
    const at = '2099-06-01T06:00:00.000Z';
    const a = flow({ trigger: { ...flow().trigger, kind: 'fixed_date', at, people: 312 } });
    installFetch({ ...base(a), [`POST /api/automations/${A}/activate`]: () => ({ json: { ok: false, reason: 'flow_refused', problems: [{ stepId: G2, code: 'loop', through: ['חזור'] }, { stepId: null, code: 'file_unusable' }] } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    fireEvent.click(ui.getByRole('button', { name: hg.auto.turnOn })); const d = within(ui.getByRole('dialog'));
    for (const t of [/312 אנשים/, 'רק אם כן: ביקש קובץ כלשהו?', hf.step.noteIs('להתקשר'), 'מי שביקש את הקובץ "מחירון".']) d.getByText(t);
    fireEvent.click(d.getByRole('button', { name: hg.auto.activateConfirm }));
    const alert = await d.findByRole('alert');
    assert.match(alert.textContent!, /חזור/); assert.match(alert.textContent!, new RegExp(hf.activate.problem['file_unusable']!.slice(0, 10))); await clean(ui.getByRole('dialog'));
  });
});

it('every refusal the server can give about an automation has words', () => {
  const server = readFileSync(new URL('../../api/src/domain/automations/service.ts', import.meta.url), 'utf8') + readFileSync(new URL('../../api/src/domain/automations/trial.ts', import.meta.url), 'utf8');
  const codes = [...new Set([...server.matchAll(/AutomationError\(\d+, '([a-z_]+)'/g)].map((m) => m[1]!))];
  assert.ok(codes.length > 25); assert.deepEqual(codes.filter((c) => !hg.auto.errors[c] && !hf.errors[c]), []);
});

describe('typed words are not lost', () => {
  const typing = async () => {
    const a = flow(); installFetch({ ...base(a), [`PATCH /api/automations/${A}/steps/${N1}`]: () => ({ json: { automation: a } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    fireEvent.click(ui.getByRole('button', { name: `${hf.step.edit}: ${hf.step.notify}` }));
    const note = () => within(ui.getByRole('dialog')).getByLabelText(hf.step.noteLabel) as HTMLInputElement;
    return { ui, note, dialog: () => ui.queryByRole('dialog'), ask: () => ui.queryByRole('alertdialog', { name: hw.leave.title }) };
  };
  const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
  it('nothing typed: Escape closes at once', async () => {
    const { dialog } = await typing(); escape(); await waitFor(() => assert.ok(dialog() === null));
  });
  it('typed: Escape, the backdrop and Cancel ask; staying keeps the words, leaving is a choice', async () => {
    const { ui, note, dialog, ask } = await typing(); fireEvent.change(note(), { target: { value: 'מילים חדשות' } });
    const ways = [escape, () => fireEvent.mouseDown(document.querySelector('.modal-backdrop')!), () => fireEvent.click(within(dialog()!).getByRole('button', { name: hg.auto.cancel }))];
    for (const way of ways) {
      way(); assert.ok(ask() !== null); await clean(ui.getByRole('dialog'));
      await waitFor(() => assert.equal(document.activeElement?.textContent, hw.leave.stay));
      fireEvent.click(within(ask()!).getByRole('button', { name: hw.leave.stay })); assert.ok(ask() === null); assert.equal(note().value, 'מילים חדשות');
    }
    escape(); escape(); assert.ok(ask() === null && dialog() !== null, 'a second Escape goes back to the words');
    escape(); fireEvent.click(within(ask()!).getByRole('button', { name: hw.leave.go })); await waitFor(() => assert.ok(dialog() === null));
  });
  it('closing the page asks too, and not once the words are saved', async () => {
    const { ui, note, dialog } = await typing();
    const closing = () => { const e = new window.Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    assert.equal(closing(), false); fireEvent.change(note(), { target: { value: 'מילים' } }); assert.equal(closing(), true);
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.save })); await waitFor(() => assert.ok(dialog() === null)); assert.equal(closing(), false);
  });
  it('moving from the panel does not throw them away either', async () => {
    window.localStorage.setItem('swenlly.flow.view', 'map'); installFetch(base(flow())); const ui = mount(); await ui.findByRole('region', { name: hf.map.label });
    fireEvent.click(ui.getByRole('button', { name: hf.step.notify })); const d = within(ui.getByRole('dialog'));
    fireEvent.change(d.getByLabelText(hf.step.noteLabel), { target: { value: 'מילים' } }); fireEvent.click(d.getByRole('button', { name: hf.map.move }));
    ui.getByRole('alertdialog', { name: hw.leave.title }); assert.equal((d.getByLabelText(hf.step.noteLabel) as HTMLInputElement).value, 'מילים');
  });
});

describe('what the owner is told', () => {
  const waiting = (a: AutomationView, sendingStopped: string | null) => ({ ...base(a), [`/api/automations/${A}`]: () => ({ json: { automation: a, sendingStopped } }) });
  it('waiting for approval is said before turning on and while on, and never as a used-up quota', async () => {
    const says = `${hf.flow.halted['approval']} ${hf.flow.meanwhile}`;
    installFetch(waiting(flow(), 'approval')); const ui = mount(); await ui.findByText('פתיחה'); assert.ok(ui.queryByText(says) === null);
    fireEvent.click(ui.getByRole('button', { name: hg.auto.turnOn })); await within(ui.getByRole('dialog')).findByText(says); await clean(ui.getByRole('dialog')); cleanup();
    installFetch(waiting(flow({ status: 'active', activatedAt: '2026-12-02T10:00:00Z', planLimitedAt: '2026-12-20T10:00:00Z' }), 'approval'));
    const on = mount(); await on.findByText(says); assert.ok(on.queryByText(new RegExp(hf.flow.halted['quota']!)) === null);
  });
  it('a group our own mail moves does not promise to stop at leaving it; a mailing that holds the group, and another with the same start, are named', async () => {
    const start = { ...flow().trigger, kind: 'joined_group' as const, groupId: G, groupName: 'לא קיבלו', movesByItself: true };
    for (const [kind, says, not] of [['joined_group', hf.exits.leftByItself, hf.exits.leftGroup], ['left_group', hf.exits.backByItself, hf.exits.cameBack]] as const) {
      installFetch(base(flow({ trigger: { ...start, kind } }))); const ui = mount(); await ui.findAllByText(says); assert.ok(ui.queryByText(not) === null); cleanup();
    }
    const beside = (a: AutomationView) => ({ ...base(a), [`/api/automations/${A}`]: () => ({ json: { automation: a, sendingStopped: null, heldBy: { id: P, subject: '[פרסומת] מבצע' }, alsoOn: ['ראשונה'] } }) });
    installFetch(beside(flow({ trigger: start, status: 'active', activatedAt: '2026-12-02T10:00:00Z' }))); const on = mount(); await on.findByText(hf.flow.waitsFor('מבצע')); await clean(on.container); cleanup();
    installFetch(beside(flow({ trigger: start }))); const off = mount(); await off.findByText('פתיחה'); assert.ok(off.queryByText(hf.flow.waitsFor('מבצע')) === null);
    fireEvent.click(off.getByRole('button', { name: hg.auto.turnOn })); await within(off.getByRole('dialog')).findByText(hf.activate.alsoOn(['ראשונה'])); await clean(off.getByRole('dialog'));
  });
  it('an archived group is marked on the step, in the list and on the map, at the start and in the ways out', async () => {
    const a = flow({ trigger: { ...flow().trigger, kind: 'joined_group', groupId: G, groupName: 'לקוחות', broken: true }, exits: [{ kind: 'group', groupId: G, groupName: 'לקוחות', fileId: null, fileName: null, broken: true }] });
    a.steps[4] = { ...a.steps[4]!, broken: 'group' };
    for (const view of ['list', 'map']) {
      window.localStorage.setItem('swenlly.flow.view', view); installFetch(base(a)); const ui = mount();
      await ui.findByText(hf.step.broken['group']!); ui.getByText(hf.copy.startGone); assert.ok(ui.getAllByText(hf.exits.gone).length > 0); await clean(ui.container); cleanup();
    }
  });
  it('a message is named without the advertising label, in a condition and in the list to choose from', async () => {
    const a = flow(); a.steps[0] = { ...a.steps[0]!, subject: '[פרסומת] פתיחה' };
    a.steps[1] = { ...a.steps[1]!, condition: { kind: 'message', messageId: M1, messageSubject: '[פרסומת] פתיחה', fileId: null, fileName: null, groupId: null, groupName: null } };
    installFetch({ ...base(a), '/api/broadcasts': () => ({ json: { rows: [broadcastSummaryFixture({ id: P, subject: '[פרסומת] מבצע', status: 'sent' })], nextCursor: null } }) });
    const ui = mount(); await ui.findByRole('heading', { level: 3, name: hf.check.message('פתיחה') });
    fireEvent.click(ui.getByRole('button', { name: `${hf.step.edit}: ${hf.check.message('פתיחה')}` }));
    await within(ui.getByRole('dialog')).findByRole('option', { name: /מבצע/ }); assert.ok(!within(ui.getByRole('dialog')).getAllByRole('option').some((o) => /\[/.test(o.textContent ?? '')));
  });
});

describe('copies', () => {
  it('a step is copied and its wait is asked at once; the whole automation opens as its copy, and what was left out is said', async () => {
    const a = flow(), dup = { ...a, steps: [a.steps[0]!, mail(P, 2, 'פתיחה'), ...a.steps.slice(1)] }, B = 'aaaaaaaa-2222-4111-8111-111111111111';
    const log = installFetch({ ...base(a), [`POST /api/automations/${A}/steps/${M1}/duplicate`]: () => ({ json: { automation: dup, stepId: P, droppedFiles: 1, droppedConditions: 0 } }),
      [`POST /api/automations/${A}/duplicate`]: () => ({ json: { automation: { ...a, id: B, name: 'סדרה (2)' }, droppedFiles: 0, droppedConditions: 0 } }), [`/api/automations/${B}`]: () => ({ json: { automation: { ...a, id: B, name: 'סדרה (2)' } } }) });
    const ui = mount(); await ui.findByText('פתיחה');
    fireEvent.click(ui.getByRole('button', { name: `${hf.step.duplicate}: פתיחה` })); await ui.findByRole('dialog');
    ui.getByText(new RegExp(hf.step.duplicated)); assert.equal(calls(log, 'POST', `/api/automations/${A}/steps/${M1}/duplicate`).length, 1);
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.cancel }));
    fireEvent.click(ui.getByRole('button', { name: hf.copy.open })); await ui.findByText('סדרה (2)'); ui.getByText(hf.copy.done);
  });
  it('while it is on a step is not copied, and the whole automation is', async () => {
    installFetch(base(flow({ status: 'active', activatedAt: '2026-12-02T10:00:00Z' }))); const ui = mount(); await ui.findByText('פתיחה');
    ui.getByRole('button', { name: hf.copy.open }); assert.ok(ui.queryByRole('button', { name: new RegExp(`^${hf.step.duplicate}:`) }) === null);
  });
});
