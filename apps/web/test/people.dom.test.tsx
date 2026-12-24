/** The subscribers screens in a real DOM with a scripted API: list, bulk, fields, profile, history, clean-up, smart groups, and axe on each. */
import { rtl, React, router, hooks, me, installFetch, calls, type Handler } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const t = await import('../src/i18n/hePeople.ts');
const { SubscribersScreen } = await import('../src/pages/Subscribers.tsx');
const { SubscriberDetailScreen } = await import('../src/pages/SubscriberDetail.tsx');
const { PeopleFieldsScreen } = await import('../src/pages/PeopleFields.tsx');
const { PeopleHistoryScreen } = await import('../src/pages/PeopleHistory.tsx');
const { PeopleCleanupScreen } = await import('../src/pages/PeopleCleanup.tsx');
const { SmartGroupsScreen } = await import('../src/pages/SmartGroups.tsx');
const { RichTextField } = await import('../src/components/designer/RichTextField.tsx');

const G1 = '11111111-1111-4111-8111-111111111111', CITY = 'cccccccc-1111-4111-8111-111111111111', BDAY = 'cccccccc-2222-4222-8222-222222222222';
const pid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n: number, over: Record<string, unknown> = {}) => ({
  id: pid(n), email: `p${n}@x.example`, name: `נרשם ${n}`, status: 'ACTIVE', source: 'import', isTest: false, activatedAt: '2026-12-01T10:00:00Z', unsubscribedAt: null, pendingExpiresAt: null,
  createdAt: '2026-12-01T09:00:00Z', lastMessage: null, groups: [], fields: { [CITY]: 'צפת' }, lastSentAt: null, ...over,
});
const field = (id: string, name: string, kind: string) => ({ id, name, kind, values: 3, createdAt: '2026-12-01T09:00:00Z' });
const FIELDS = { fields: [field(CITY, 'עיר', 'text'), field(BDAY, 'יום הולדת', 'date')], max: 30 };
const group = { id: G1, name: 'לקוחות', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true, createdAt: '2026-12-01T09:00:00Z', archivedAt: null, members: 2, active: 2, pending: 0 };
const page = (rows: unknown[], over: Record<string, unknown> = {}) => ({ rows, nextCursor: null, total: rows.length, counts: { ACTIVE: 900, PENDING: 40, UNSUBSCRIBED: 7, BOUNCED: 3 }, ...over });
const base: Record<string, Handler> = {
  '/api/imports/config': () => ({ status: 500, json: { error: 'x' } }), '/api/imports': () => ({ json: { imports: [] } }),
  'GET /api/groups': () => ({ json: { groups: [group] } }), 'GET /api/subscriber-fields': () => ({ json: FIELDS }),
};
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider><Signed>
    <MemoryRouter initialEntries={[path]}>
      <main><Routes>
        <Route path="subscribers" element={<SubscribersScreen />} /><Route path="subscribers/smart" element={<SmartGroupsScreen />} />
        <Route path="subscribers/fields" element={<PeopleFieldsScreen />} /><Route path="subscribers/history" element={<PeopleHistoryScreen />} />
        <Route path="subscribers/cleanup" element={<PeopleCleanupScreen />} /><Route path="subscribers/:id" element={<SubscriberDetailScreen />} />
      </Routes></main>
      <Where />
    </MemoryRouter><Toast />
  </Signed></hooks.AuthProvider></hooks.ToastProvider>);
afterEach(() => { cleanup(); globalThis.localStorage?.clear?.(); });
/** `headings: false`: the shared `<Section>` and `<Modal>` use h3 on every screen, so a page without an h2 skips a level. */
const axeOk = async (node: Element, headings = true) => {
  const out = await axe.run(node, { rules: { 'heading-order': { enabled: headings }, 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const rowBox = (ui: ReturnType<typeof render>, n: number) => ui.findAllByRole('checkbox', { name: t.select.one(`נרשם ${n}`) }).then((x) => x[0]!);

describe('the list', () => {
  it('shows names and a count on every tab, asks the server for the chosen tab, and loads more once', async () => {
    const log = installFetch({ ...base, 'GET /api/subscribers': ({ path }) => ({ json: path.includes('cursor=') ? page([person(3)], { total: 3, counts: null }) : page([person(1), person(2)], { total: 3, nextCursor: 'NEXT' }) }) });
    const ui = mount('/subscribers?q=x');
    await ui.findAllByText('נרשם 1');
    assert.deepEqual(ui.getAllByRole('tab').map((x) => x.textContent), ['פעילים900', 'עוד לא אישרו40', 'הוסרו7', 'לא ניתן להשיג3', 'הכול950']);
    fireEvent.click(ui.getByRole('button', { name: t.list.loadMore }));
    await ui.findAllByText('נרשם 3');
    assert.ok(ui.getByText(t.list.showing(3, 3)));
    assert.ok(ui.queryByRole('button', { name: t.list.loadMore }) === null);
    assert.deepEqual(calls(log, 'GET', '/api/subscribers').map((c) => c.path), ['/api/subscribers?q=x', '/api/subscribers?q=x&cursor=NEXT']);
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('tab', { name: /הוסרו/ }));
    await waitFor(() => assert.match(ui.getByTestId('where').textContent!, /status=UNSUBSCRIBED/));
  });
  it('a person an import added and nobody asked yet is not "waiting for confirmation, deleted in N days"', async () => {
    const soon = new Date(Date.now() + 20 * 3_600_000).toISOString(); const later = new Date(Date.now() + 9 * 86_400_000).toISOString();
    installFetch({ ...base, 'GET /api/subscribers': () => ({ json: page([{ ...person(1), status: 'PENDING', pendingExpiresAt: later, inviteDueAt: soon }, { ...person(2), status: 'PENDING', pendingExpiresAt: later, inviteDueAt: null }]) }) });
    const ui = mount('/subscribers?status=PENDING');
    await ui.findAllByText('נרשם 1');
    const line = (n: number) => ui.getAllByText(`נרשם ${n}`)[0]!.closest('tr')!.textContent!;
    assert.match(line(1), /עוד לא הוזמן/); assert.match(line(1), /ההזמנה תצא ב־/); assert.ok(!/יימחק|ממתין לאישור/.test(line(1)));
    assert.match(line(2), /ממתין לאישור/); assert.match(line(2), /יימחק בעוד/);
  });
  it('filters by a field through the URL, says so in a chip, and shows a chosen field as a column', async () => {
    const log = installFetch({ ...base, 'GET /api/subscribers': () => ({ json: page([person(1)]) }) });
    const ui = mount(`/subscribers?cols=name,f:${CITY}`);
    await ui.findAllByText('נרשם 1');
    assert.ok(ui.getByRole('columnheader', { name: 'עיר' })); assert.ok(ui.getAllByText('צפת').length > 0);
    fireEvent.click(ui.getByRole('button', { name: t.list.filtersOpen }));
    fireEvent.change(ui.getByLabelText(t.list.fieldFilter), { target: { value: CITY } });
    fireEvent.change(ui.getByLabelText(t.ops.label), { target: { value: 'contains' } });
    fireEvent.change(ui.getByLabelText(t.ops.value), { target: { value: 'צ' } });
    fireEvent.click(ui.getByRole('button', { name: t.ops.apply }));
    await ui.findByText('עיר מכיל "צ"');
    const last = new URLSearchParams(calls(log, 'GET', '/api/subscribers').at(-1)!.path.split('?')[1]);
    assert.deepEqual(JSON.parse(last.get('conditions')!), [{ kind: 'field', op: 'contains', fieldId: CITY, value: 'צ' }]);
    await axeOk(ui.container);
  });
  it('a filter on something deleted says so and offers a way out', async () => {
    installFetch({ ...base, 'GET /api/subscribers': ({ path }) => (path.includes('conditions') ? { status: 400, json: { error: 'rule_field_not_found' } } : { json: page([person(1)]) }) });
    const ui = mount(`/subscribers?field=${CITY}&op=not_empty`);
    await ui.findByText(t.list.filterBroken);
    fireEvent.click(ui.getAllByRole('button', { name: t.list.clearAll }).at(-1)!);
    await ui.findAllByText('נרשם 1');
  });
  it('a member sees the list and no way to select', async () => {
    installFetch({ ...base, '/api/auth/me': () => ({ json: { ...me, user: { ...me.user, role: 'member' } } }), 'GET /api/subscribers': () => ({ json: page([person(1)]) }) });
    const ui = mount('/subscribers'); await ui.findAllByText('נרשם 1');
    assert.equal(ui.queryAllByRole('checkbox').length, 0);
  });
});

describe('bulk actions', () => {
  it('"all that match" sends the filter, never a list of ids; the count comes first; a moved list is shown again before it runs', async () => {
    let digest = 0;
    const log = installFetch({
      ...base, 'GET /api/subscribers': () => ({ json: page([person(1), person(2)], { total: 900, nextCursor: 'N' }) }),
      'POST /api/subscribers/bulk/preview': () => { digest++; return { json: { effect: { selected: 900, changed: 890 + digest, active: 880 }, reviewDigest: `d${digest}` } }; },
      'POST /api/subscribers/bulk': ({ body }) => (body!['reviewDigest'] === 'd1' ? { status: 409, json: { error: 'review_changed' } } : { json: { effect: { selected: 900, changed: 892, active: 880 }, remaining: 0 } }),
    });
    const ui = mount('/subscribers?status=ACTIVE');
    await rowBox(ui, 1);
    fireEvent.click(ui.getAllByRole('checkbox', { name: t.select.page })[0]!);
    fireEvent.click(await ui.findByRole('button', { name: t.select.chooseAll(900) }));
    assert.ok(ui.getByText(t.select.allChosen(900)));
    fireEvent.click(ui.getByRole('button', { name: t.select.unsubscribe }));
    fireEvent.click(await ui.findByRole('button', { name: t.bulk.confirm('unsubscribe', 891) }));
    await ui.findByText(t.bulk.changed);
    const dialog = ui.getByRole('dialog'); assert.ok(within(dialog).getByText(t.bulk.unsubscribeNote)); await axeOk(dialog, false);
    fireEvent.click(ui.getByRole('button', { name: t.bulk.confirm('unsubscribe', 892) }));
    await ui.findByText(t.bulk.done('unsubscribe', 892, ''));
    for (const c of [...calls(log, 'POST', '/api/subscribers/bulk/preview'), ...calls(log, 'POST', '/api/subscribers/bulk')]) assert.deepEqual(c.body!['selection'], { filter: { status: 'ACTIVE', q: '', conditions: [] }, except: [] });
    assert.ok(ui.queryByRole('region', { name: t.select.bar }) === null, 'the selection is gone after the action');
  });
  it('unticking one of "everyone who matches" takes out that one only: the count, the preview, the action and the file say so', async () => {
    const log = installFetch({
      ...base, 'GET /api/subscribers': () => ({ json: page([person(1), person(2)], { total: 50_000, nextCursor: 'N' }) }),
      'POST /api/subscribers/bulk/preview': () => ({ json: { effect: { selected: 49_999, changed: 49_999, active: 49_999 }, reviewDigest: 'd' } }),
      'POST /api/subscribers/bulk': () => ({ json: { effect: { selected: 49_999, changed: 49_999, active: 49_999 }, remaining: 0 } }),
    });
    const ui = mount('/subscribers'); await rowBox(ui, 1);
    fireEvent.click(ui.getAllByRole('checkbox', { name: t.select.page })[0]!);
    fireEvent.click(await ui.findByRole('button', { name: t.select.chooseAll(50_000) }));
    fireEvent.click(await rowBox(ui, 2));
    assert.ok(ui.getByText(t.select.allBut(49_999, 1)));
    fireEvent.click(await rowBox(ui, 2)); assert.ok(ui.getByText(t.select.allChosen(50_000)), 'ticking again brings them back');
    fireEvent.click(await rowBox(ui, 2));
    fireEvent.click(ui.getByRole('button', { name: t.select.unsubscribe }));
    fireEvent.click(await ui.findByRole('button', { name: t.bulk.confirm('unsubscribe', 49_999) }));
    await ui.findByText(t.bulk.done('unsubscribe', 49_999, ''));
    for (const c of [...calls(log, 'POST', '/api/subscribers/bulk/preview'), ...calls(log, 'POST', '/api/subscribers/bulk')]) {
      assert.deepEqual(c.body!['selection'], { filter: { status: null, q: '', conditions: [] }, except: [pid(2)] });
    }
  });
  it('stopped half way: says how many left and how many did not, offers the rest, and the list is read again', async () => {
    let round = 0;
    const log = installFetch({
      ...base, 'GET /api/subscribers': () => ({ json: page([person(1), person(2)]) }),
      'POST /api/subscribers/bulk/preview': () => ({ json: { effect: { selected: 2, changed: round === 0 ? 5000 : 3000, active: 1 }, reviewDigest: 'd' } }),
      'POST /api/subscribers/bulk': () => { round++; return { json: { effect: { selected: 5000, changed: 2000, active: 1 }, remaining: 3000 } }; },
    });
    const ui = mount('/subscribers'); fireEvent.click(await rowBox(ui, 1));
    fireEvent.click(ui.getByRole('button', { name: t.select.unsubscribe }));
    assert.ok(await ui.findByText(t.bulk.takesTime));
    fireEvent.click(ui.getByRole('button', { name: t.bulk.confirm('unsubscribe', 5000) }));
    await ui.findByText(t.bulk.partial(2000, 3000));
    assert.ok(await ui.findByRole('button', { name: t.bulk.confirm('unsubscribe', 3000) }));
    const reads = calls(log, 'GET', '/api/subscribers').length;
    fireEvent.click(ui.getByRole('button', { name: t.bulk.close }));
    await ui.findByText(t.bulk.partial(2000, 3000));
    await waitFor(() => assert.ok(calls(log, 'GET', '/api/subscribers').length > reads));
  });
  it('hand-picked people go by id into a group; a new filter drops the selection', async () => {
    const log = installFetch({
      ...base, 'GET /api/subscribers': () => ({ json: page([person(1), person(2)]) }),
      'POST /api/subscribers/bulk/preview': () => ({ json: { effect: { selected: 1, changed: 1, active: 1 }, reviewDigest: 'd' } }),
      'POST /api/subscribers/bulk': () => ({ json: { effect: { selected: 1, changed: 1, active: 1 }, remaining: 0 } }),
    });
    const ui = mount('/subscribers');
    fireEvent.click(await rowBox(ui, 2));
    fireEvent.click(ui.getByRole('button', { name: t.select.addToGroup }));
    fireEvent.change(ui.getByLabelText(t.bulk.whichGroup), { target: { value: G1 } });
    fireEvent.click(ui.getByRole('button', { name: t.bulk.next }));
    fireEvent.click(await ui.findByRole('button', { name: t.bulk.confirm('add_to_group', 1) }));
    await ui.findByText(t.bulk.done('add_to_group', 1, 'לקוחות'));
    assert.deepEqual(calls(log, 'POST', '/api/subscribers/bulk')[0]!.body, { action: 'add_to_group', groupId: G1, selection: { ids: [pid(2)] }, reviewDigest: 'd' });
    fireEvent.click(await rowBox(ui, 1));
    assert.ok(ui.getByText(t.select.chosen(1)));
    fireEvent.click(ui.getByRole('tab', { name: /פעילים/ }));
    await waitFor(() => assert.ok(ui.queryByText(t.select.chosen(1)) === null));
  });
});

describe('fields', () => {
  it('says who uses a field and does not offer to delete one a smart group needs', async () => {
    installFetch({ ...base, [`GET /api/subscriber-fields/${BDAY}/use`]: () => ({ json: { name: 'יום הולדת', people: 3, blocking: [{ kind: 'group', id: G1, label: 'חוגגים' }], affected: [] } }) });
    const ui = mount('/subscribers/fields');
    fireEvent.click(await ui.findAllByRole('button', { name: t.fields.deleteOf('יום הולדת') }).then((x) => x[0]!));
    await ui.findByText(t.fields.deleteBlocked);
    assert.ok(ui.queryByRole('button', { name: t.fields.deleteAnyway }) === null);
    await axeOk(ui.container);
  });
  it('deletes with the count that was shown', async () => {
    const log = installFetch({ ...base, [`GET /api/subscriber-fields/${CITY}/use`]: () => ({ json: { name: 'עיר', people: 3, blocking: [], affected: [{ kind: 'template', id: G1, label: 'חודשי' }] } }), [`DELETE /api/subscriber-fields/${CITY}`]: () => ({ json: { fields: [], max: 30 } }) });
    const ui = mount('/subscribers/fields');
    fireEvent.click(await ui.findAllByRole('button', { name: t.fields.deleteOf('עיר') }).then((x) => x[0]!));
    await ui.findByText(t.fields.deletePeople(3)); assert.ok(ui.getByText('חודשי'));
    fireEvent.click(ui.getByRole('button', { name: t.fields.deleteAnyway }));
    await ui.findByText(t.fields.deleted('עיר'));
    assert.deepEqual(calls(log, 'DELETE', `/api/subscriber-fields/${CITY}`)[0]!.body, { people: 3 });
  });
  it('a name that is taken is said beside the box', async () => {
    installFetch({ ...base, 'POST /api/subscriber-fields': () => ({ status: 409, json: { error: 'field_name_taken' } }) });
    const ui = mount('/subscribers/fields');
    fireEvent.click(await ui.findByRole('button', { name: t.fields.create }));
    fireEvent.change(ui.getByLabelText(t.fields.nameLabel), { target: { value: 'עיר' } });
    fireEvent.click(ui.getByRole('button', { name: t.fields.save }));
    assert.equal((await ui.findByRole('alert')).textContent, t.errors['field_name_taken']);
  });
  it('the editor inserts a field with the owner\'s own fallback', async () => {
    installFetch(base);
    let value = 'שלום ';
    const Box = () => { const [v, setV] = React.useState(value); value = v; return <RichTextField label="טקסט" value={v} onChange={setV} />; };
    const ui = render(<Box />);
    fireEvent.click(ui.getByRole('button', { name: 'הוספת שם או פרט' }));
    fireEvent.change(await ui.findByLabelText(t.insert.orField), { target: { value: 'עיר' } });
    fireEvent.change(ui.getByLabelText(t.insert.fallbackField), { target: { value: 'אצלכם' } });
    fireEvent.click(ui.getByRole('button', { name: 'הוספה' }));
    await waitFor(() => assert.equal(value, 'שלום {עיר|אצלכם}'));
  });
});

describe('the profile', () => {
  const detail = { subscriber: person(1), proof: null, timeline: [], profile: { groups: [{ id: G1, name: 'לקוחות', smart: false }], fields: { [CITY]: 'צפת', [BDAY]: '1985-12-03' }, lastSentAt: null, note: 'להתקשר בערב', noteAt: '2026-12-01T10:00:00Z' } };
  const routes = { ...base, [`GET /api/subscribers/${pid(1)}`]: () => ({ json: detail }), [`/api/subscribers/${pid(1)}/consent-proof`]: () => ({ status: 404, json: { error: 'not_found' } }) };
  it('shows what we keep, sends only what changed, and puts a refused value beside its own box', async () => {
    const log = installFetch({ ...routes, [`PATCH /api/subscribers/${pid(1)}`]: ({ body }) => ((body!['fields'] as Record<string, unknown>)?.[CITY] === 'x' ? { status: 400, json: { error: 'field_value_invalid', fieldId: CITY, problem: 'too_long' } } : { json: { profile: detail.profile } }) });
    const ui = mount(`/subscribers/${pid(1)}`);
    await ui.findByText('3.12.1985'); await axeOk(ui.container, false);
    fireEvent.click(ui.getByRole('button', { name: t.profile.edit }));
    fireEvent.change(ui.getByLabelText('עיר'), { target: { value: 'x' } });
    fireEvent.click(ui.getByRole('button', { name: t.profile.save }));
    assert.equal((await ui.findByRole('alert')).textContent, t.valueProblem['too_long']);
    fireEvent.change(ui.getByLabelText('עיר'), { target: { value: '' } });
    fireEvent.click(ui.getByRole('button', { name: t.profile.save }));
    await ui.findByText(t.profile.saved);
    assert.deepEqual(calls(log, 'PATCH', `/api/subscribers/${pid(1)}`).at(-1)!.body, { fields: { [CITY]: null } });
  });
  it('says which detail came from a public form, beside that detail and no other', async () => {
    installFetch({ ...routes, [`GET /api/subscribers/${pid(1)}`]: () => ({ json: { ...detail, profile: { ...detail.profile, fromForm: [CITY] } } }) });
    const ui = mount(`/subscribers/${pid(1)}`);
    const marks = await ui.findAllByText('נכתב בטופס');
    assert.equal(marks.length, 1);
    assert.ok(marks[0]!.closest('dd,div')!.textContent!.includes('צפת'));
  });
  it('a member is told the note is not shown, and gets no edit', async () => {
    installFetch({ ...routes, '/api/auth/me': () => ({ json: { ...me, user: { ...me.user, role: 'member' } } }), [`GET /api/subscribers/${pid(1)}`]: () => ({ json: { ...detail, profile: { ...detail.profile, note: null, noteAt: null } } }) });
    const ui = mount(`/subscribers/${pid(1)}`);
    await ui.findByText(t.profile.noteHidden);
    assert.ok(ui.queryByRole('button', { name: t.profile.edit }) === null);
  });
});

describe('history, clean-up, smart groups', () => {
  it('history: every kind in words, why rows were left out, and more', async () => {
    const at = '2026-12-01T10:00:00Z', who = 'רבקה';
    const items = [
      { id: 'i:1', at, who, type: 'import', batchId: G1, source: 'file_csv', status: 'committed', filename: 'a.csv', errorCode: null, rows: 12, counts: { new: 9, already_on_list: 2, not_invitable: 1 }, invited: 9, confirmed: 4, bounced: 1, declined: 0, openable: true },
      { id: 'a:1', at, who, type: 'subscribers.exported', detail: { rows: 5, all: false }, groupId: null, groupName: null },
      { id: 'a:2', at, who, type: 'subscribers.bulk_action', detail: { kind: 'add_to_group', changed: 7 }, groupId: G1, groupName: 'לקוחות' },
      { id: 'a:3', at, who: null, type: 'subscriber_field.renamed', detail: { name: 'עיר', was: 'ישוב' }, groupId: null, groupName: null },
    ];
    const log = installFetch({ '/api/subscribers/history': ({ path }) => ({ json: path.includes('cursor') ? { items: [{ ...items[1], id: 'a:9', detail: { rows: 1, all: false } }], nextCursor: null } : { items, nextCursor: '2026 +x' } }) });
    const ui = mount('/subscribers/history');
    await ui.findByText(t.history.bulk('add_to_group', 7, 'לקוחות'));
    for (const s of ['9 הזמנות', '4 אישרו', '4 עוד לא אישרו', t.history.skippedTitle(3), t.history.exported(5, false), t.history.fieldRenamed('ישוב', 'עיר')]) assert.ok(ui.getByText(s), s);
    assert.match(ui.getByText(/כבר ברשימה/).textContent!, /2/);
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('button', { name: t.history.loadMore }));
    await ui.findByText(t.history.exported(1, false));
    assert.equal(calls(log, 'GET', '/api/subscribers/history').at(-1)!.path, '/api/subscribers/history?cursor=2026%20%2Bx');
  });
  it('clean-up: says that silence is not proof, makes a group first, and has no button that removes anyone', async () => {
    const log = installFetch({ ...base, '/api/subscribers/cleanup': () => ({ json: { active: 900, pending: 2, nextExpiry: '2026-12-29T10:00:00Z', bounced: 1, silent: 30, days: 180 } }),
      'POST /api/groups': () => ({ json: { group } }), [`POST /api/groups/${G1}/rule`]: () => ({ json: { group } }) });
    const ui = mount('/subscribers/cleanup');
    await ui.findByText(t.cleanup.silentHonest); await axeOk(ui.container);
    assert.ok(ui.queryByRole('button', { name: /הסר|מחיק/ }) === null);
    fireEvent.click(ui.getByRole('button', { name: t.cleanup.makeGroup }));
    await ui.findByRole('link', { name: t.cleanup.write });
    assert.deepEqual(calls(log, 'POST', `/api/groups/${G1}/rule`)[0]!.body, { rule: { match: 'all', conditions: [{ kind: 'activity', op: 'silent', days: 180 }] } });
  });
  it('smart groups: one click sends the key and the name, and the offer turns into a link', async () => {
    let made = false;
    const log = installFetch({ ...base, 'GET /api/group-suggestions': () => ({ json: { suggestions: [{ key: `day_week:${BDAY}`, matching: 4, field: { name: 'יום הולדת', birthday: true }, group: made ? { id: G1, name: 'יום הולדת השבוע' } : null }, { key: 'from_the_future', matching: 1, field: null, group: null }] } }),
      'POST /api/group-suggestions': () => { made = true; return { json: { group, created: true } }; } });
    const ui = mount('/subscribers/smart');
    fireEvent.click(await ui.findByRole('button', { name: t.smart.createOf('יום הולדת השבוע') }));
    await ui.findByRole('link', { name: t.smart.existsOf('יום הולדת השבוע') });
    assert.deepEqual(calls(log, 'POST', '/api/group-suggestions')[0]!.body, { key: `day_week:${BDAY}`, name: 'יום הולדת השבוע' });
    assert.ok(ui.queryByText('from_the_future') === null);
    await axeOk(ui.container);
  });
});
