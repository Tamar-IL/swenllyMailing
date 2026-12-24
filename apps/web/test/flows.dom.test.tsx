/**
 * apps/web/test/flows.dom.test.tsx — automation flows in a real DOM with a scripted API: the path as a readable list, adding
 * and changing steps from the keyboard, the reasons to stop, the trial, the refusals of turning on, and axe over all of it.
 */
import { rtl, React, router, hooks, installFetch, calls } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import axe from 'axe-core';
import type { AutomationStep, AutomationView } from '../src/lib/api.ts';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hg = await import('../src/i18n/heGrowth.ts');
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
const clean = async (node: Element) => {
  const out = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

const step = (o: Partial<AutomationStep> & { id: string }): AutomationStep => ({
  kind: 'message', position: 1, delayMinutes: 0, parentId: null, path: null, number: null, broadcastId: null, subject: null, designed: false, lintStatus: null, heldUntil: null,
  condition: null, groupId: null, groupName: null, note: null, sent: 0, waiting: 0, upcoming: 0, skipped: 0, left: {}, answers: null, ...o });
const mail = (id: string, number: number, subject: string, o: Partial<AutomationStep> = {}) => step({ id, broadcastId: id, number, subject, lintStatus: 'pass', position: number, ...o });
const flow = (o: Partial<AutomationView> = {}): AutomationView => ({
  id: A, name: 'סדרה', status: 'draft', createdAt: '2026-12-01T10:00:00Z', activatedAt: null, planLimitedAt: null, repeatMonths: null, reviewDigest: 'a'.repeat(64), people: { active: 0, finished: 0, left: 0 },
  trigger: { kind: 'subscribed', groupId: null, groupName: null, fileId: null, fileName: null, at: null, fieldId: null, fieldName: null, people: null, byDate: false, maxRepeatMonths: 24 },
  exits: [{ kind: 'file', fileId: F, fileName: 'מחירון', groupId: null, groupName: null }],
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
    // A condition that has steps inside cannot be removed, so it is not offered.
    assert.ok(ui.queryByRole('button', { name: `${hf.step.remove}: ביקש קובץ כלשהו?` }) === null);
    await clean(ui.container);
  });

  it('once it ran: how many passed, wait and stopped, and why; nothing to edit while it is on; the plan limit is said', async () => {
    const a = flow({ status: 'active', activatedAt: '2026-12-02T10:00:00Z', planLimitedAt: '2026-12-20T10:00:00Z', people: { active: 4, finished: 7, left: 3 } });
    a.steps[0] = { ...a.steps[0]!, sent: 14, waiting: 2 }; a.steps[1] = { ...a.steps[1]!, answers: { yes: 5, no: 6 }, upcoming: 4, left: { file: 2, removed: 1 } };
    installFetch(base(a));
    const ui = mount(); await ui.findByText('נשלחו 14');
    for (const t of ['בדרך לצאת: 2', 'כן: 5 · לא: 6', 'ממתינים למועד: 4', 'עצרו לפני השלב הזה: שניים ביקשו קובץ, אחד הוסר מהרשימה', 'באמצע הדרך: 4', 'הגיעו לסוף: 7', 'עצרו באמצע: 3', hf.flow.planLimited]) ui.getByText(t);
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
    assert.ok(dialog().queryByRole('radio', { name: new RegExp(`^${hf.step.kinds['check']}`) }) === null, 'no condition inside a condition');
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
