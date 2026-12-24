/**
 * apps/web/test/growth.dom.test.tsx — the growth screens in a real DOM with a scripted API: recipes,
 * the turn-on review and its refusals, the rule builder, smart groups, copies, reports, the signup kit,
 * and an axe pass over each screen.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { broadcastSummaryFixture, campaignFixture, campaignPageFixture } from './helpers/contract.ts';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hg = await import('../src/i18n/heGrowth.ts');
const hf = await import('../src/i18n/heFlows.ts');
const hc = await import('../src/i18n/heCampaigns.ts');
const { AutomationsScreen } = await import('../src/pages/Automations.tsx');
const { AutomationDetailScreen } = await import('../src/pages/AutomationDetail.tsx');
const { GroupsScreen } = await import('../src/pages/Groups.tsx');
const { GroupDetailScreen } = await import('../src/pages/GroupDetail.tsx');
const { BroadcastsScreen } = await import('../src/pages/Broadcasts.tsx');
const { BroadcastReportScreen } = await import('../src/pages/BroadcastReport.tsx');
const { ReportsScreen } = await import('../src/pages/Reports.tsx');
const { SignupKitScreen } = await import('../src/pages/SignupKit.tsx');

const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const B1 = 'bbbbbbbb-1111-4111-8111-111111111111';
const B2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const G1 = '11111111-1111-4111-8111-111111111111';

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider><Signed>
    <MemoryRouter initialEntries={[path]}>
      <main>
        <Routes>
          <Route path="automations" element={<AutomationsScreen />} />
          <Route path="automations/:id" element={<AutomationDetailScreen />} />
          <Route path="subscribers/groups" element={<GroupsScreen />} />
          <Route path="subscribers/groups/:id" element={<GroupDetailScreen />} />
          <Route path="broadcasts" element={<BroadcastsScreen />} />
          <Route path="broadcasts/new" element={<p>composer</p>} />
          <Route path="broadcasts/:id" element={<BroadcastReportScreen />} />
          <Route path="reports" element={<ReportsScreen />} />
          <Route path="signup-kit" element={<SignupKitScreen />} />
        </Routes>
      </main>
      <Where />
    </MemoryRouter>
    <Toast />
  </Signed></hooks.AuthProvider></hooks.ToastProvider>,
);
afterEach(() => cleanup());

/** Structure, names and ARIA. Colour contrast needs layout, so it is checked in a real browser. */
const noAxeViolations = async (node: Element) => {
  const out = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};

const step = (over: Record<string, unknown> = {}) => ({
  id: over['broadcastId'] ?? B1, kind: 'message', number: over['position'] ?? 1, parentId: null, path: null, condition: null, groupId: null, groupName: null, note: null,
  broadcastId: B1, position: 1, delayMinutes: 0, subject: 'ברוכים הבאים', designed: false, lintStatus: 'pass', sent: 0, waiting: 0, heldUntil: null,
  upcoming: 0, skipped: 0, left: {}, answers: null, ...over,
});
const automation = (over: Record<string, unknown> = {}) => ({
  id: A1, name: 'קבלת פנים', status: 'draft', trigger: { kind: 'subscribed', groupId: null, groupName: null, fileId: null, fileName: null, at: null, fieldId: null, fieldName: null, people: null, byDate: false, maxRepeatMonths: 24 },
  exits: [], people: { active: 0, finished: 0, left: 0 }, planLimitedAt: null, repeatMonths: null,
  activatedAt: null, createdAt: '2026-12-01T10:00:00Z', reviewDigest: 'a'.repeat(64),
  steps: [step(), step({ broadcastId: B2, position: 2, delayMinutes: 4320, subject: 'מה תמצאו אצלנו' })], ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  ...broadcastSummaryFixture({ id: B1, status: 'sent' }), bodyText: 'שלום', bodyHtml: null, hasAdvertisingLabel: true,
  hasSenderIdentification: true, hasOptoutInstructions: true, lintFindings: [], failures: [], unsubscribes: [], ...over,
});

describe('automations list', () => {
  it('empty: the recipes, and using one creates the automation and then its messages', async () => {
    const log = installFetch({
      '/api/automations': () => ({ json: { automations: [] } }),
      'POST /api/automations': ({ body }) => (body!['name'] === 'ברוכים הבאים'
        ? { status: 409, json: { error: 'automation_name_taken' } }
        : { json: { automation: automation({ name: body!['name'], steps: [] }) } }),
      [`POST /api/automations/${A1}/steps`]: () => ({ json: { automation: automation() } }),
      [`/api/automations/${A1}`]: () => ({ json: { automation: automation() } }),
    });
    const ui = mount('/automations');
    await ui.findByText(hg.auto.emptyTitle);
    assert.equal(ui.getAllByRole('button', { name: new RegExp(`^${hg.auto.useRecipe}`) }).length, hf.RECIPES.length - 1, 'all but the yearly one, which needs a date field');
    await noAxeViolations(ui.container);
    fireEvent.click(ui.getByRole('button', { name: `${hg.auto.useRecipe}: ${hf.RECIPES.find((r) => r.key === 'welcome')!.title}` }));
    const dialog = ui.getByRole('dialog');
    within(dialog).getByText('אחרי 3 ימים');
    fireEvent.click(within(dialog).getByRole('button', { name: hg.auto.create }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/automations/${A1}`));
    assert.deepEqual(calls(log, 'POST', '/api/automations').map((c) => c.body!['name']), ['ברוכים הבאים', 'ברוכים הבאים (2)']);
    assert.deepEqual(calls(log, 'POST', `/api/automations/${A1}/steps`).map((c) => c.body!['delayMinutes']), [4320, 10080]);
  });

  it('a file recipe asks which file before creating anything', async () => {
    const log = installFetch({ '/api/automations': () => ({ json: { automations: [] } }), '/api/files': () => ({ json: { files: [], usage: {}, driveEverConnected: false } }) });
    const ui = mount('/automations');
    await ui.findByText(hg.auto.emptyTitle);
    fireEvent.click(ui.getByRole('button', { name: `${hg.auto.useRecipe}: ${hf.RECIPES.find((r) => r.key === 'file')!.title}` }));
    await ui.findByText(hg.auto.noFiles, { exact: false });
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.create }));
    await ui.findByText(hg.auto.errors['automation_trigger_invalid']!);
    assert.equal(calls(log, 'POST', '/api/automations').length, 0);
  });
});

describe('automation detail: turning on', () => {
  it('shows who and what; warnings must be ticked before the second request; the digest is echoed', async () => {
    let tries = 0;
    const log = installFetch({
      [`/api/automations/${A1}`]: () => ({ json: { automation: automation() } }),
      [`POST /api/automations/${A1}/activate`]: ({ body }) => {
        tries += 1;
        return body!['acknowledgeWarnings'] === true
          ? { json: { ok: true, automation: automation({ status: 'active', activatedAt: '2026-12-24T10:00:00Z' }) } }
          : { json: { ok: false, reason: 'steps_refused', problems: [{ broadcastId: B2, position: 2, reason: 'warnings_not_acknowledged', findings: [{ rule: 'L-05', severity: 'warn', message: 'יותר מדי · למה · תקנו' }] }] } };
      },
    });
    const ui = mount(`/automations/${A1}`);
    fireEvent.click(await ui.findByRole('button', { name: hg.auto.turnOn }));
    const dialog = ui.getByRole('dialog');
    assert.ok(within(dialog).getAllByText(hg.auto.onlyNew, { exact: false }).length > 0);
    within(dialog).getByText('ברוכים הבאים');
    within(dialog).getByText('אחרי 3 ימים');
    fireEvent.click(within(dialog).getByRole('button', { name: hg.auto.activateConfirm }));
    await within(dialog).findByText('יותר מדי. למה. תקנו');
    const confirm = () => within(dialog).getByRole('button', { name: hg.auto.activateConfirm }) as HTMLButtonElement;
    assert.ok(confirm().disabled);
    fireEvent.click(within(dialog).getByLabelText(hg.auto.ack));
    fireEvent.click(confirm());
    await ui.findByText(hg.auto.status['active']!);
    assert.equal(tries, 2);
    assert.equal(calls(log, 'POST', `/api/automations/${A1}/activate`)[1]!.body!['reviewDigest'], 'a'.repeat(64));
    // Active: nothing can be edited, and pause is offered.
    assert.equal(ui.queryByRole('button', { name: hf.step.add }), null);
    assert.equal(ui.queryByRole('link', { name: new RegExp(hg.auto.edit) }), null);
    ui.getByRole('button', { name: hg.auto.pause });
  });

  it('a blocking problem names the message and links to it in the composer', async () => {
    installFetch({
      [`/api/automations/${A1}`]: () => ({ json: { automation: automation() } }),
      [`POST /api/automations/${A1}/activate`]: () => ({ json: { ok: false, reason: 'steps_refused', problems: [{ broadcastId: B2, position: 2, reason: 'lint_blocking', findings: [] }] } }),
    });
    const ui = mount(`/automations/${A1}`);
    fireEvent.click(await ui.findByRole('button', { name: hg.auto.turnOn }));
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.activateConfirm }));
    const link = await ui.findByRole('link', { name: 'לתיקון ההודעה 2' });
    assert.equal(link.getAttribute('href'), `/broadcasts/new?draft=${B2}&automation=${A1}`);
  });

  it('review_changed: nothing is on, the owner is told and the automation is read again', async () => {
    const log = installFetch({
      [`/api/automations/${A1}`]: () => ({ json: { automation: automation() } }),
      [`POST /api/automations/${A1}/activate`]: () => ({ status: 409, json: { error: 'review_changed' } }),
    });
    const ui = mount(`/automations/${A1}`);
    fireEvent.click(await ui.findByRole('button', { name: hg.auto.turnOn }));
    const before = calls(log, 'GET', `/api/automations/${A1}`).length;
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.auto.activateConfirm }));
    await ui.findByText(hg.auto.changed);
    await waitFor(() => assert.ok(calls(log, 'GET', `/api/automations/${A1}`).length > before));
  });

  it('adding a message needs a subject and a text, sends minutes, and axe is clean', async () => {
    const log = installFetch({
      [`/api/automations/${A1}`]: () => ({ json: { automation: automation() } }),
      [`POST /api/automations/${A1}/steps`]: () => ({ status: 409, json: { error: 'automation_steps_limit' } }),
    });
    const ui = mount(`/automations/${A1}`);
    await ui.findByText('ברוכים הבאים');
    await noAxeViolations(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hf.step.add }));
    const dialog = ui.getByRole('dialog');
    const add = () => fireEvent.click(within(dialog).getByRole('button', { name: hg.auto.add }));
    add();
    await within(dialog).findByText(hg.auto.needSubject);
    fireEvent.change(within(dialog).getByLabelText(hg.auto.stepSubject), { target: { value: 'עוד' } });
    add();
    await within(dialog).findByText(hg.auto.needBody);
    fireEvent.change(within(dialog).getByLabelText(hg.auto.stepBody), { target: { value: 'תוכן' } });
    await noAxeViolations(dialog);
    add();
    await within(dialog).findByText(hg.auto.errors['automation_steps_limit']!);
    assert.equal(calls(log, 'POST', `/api/automations/${A1}/steps`)[0]!.body!['delayMinutes'], 3 * 1440 + 4320);
  });
});

const group = (over: Record<string, unknown> = {}) => ({
  id: G1, name: 'חדשים', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true,
  createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 0, active: 0, pending: 0, sendable: 0, rule: null, ruleSyncedAt: null, ...over,
});
const lists = { '/api/broadcasts': () => ({ json: { rows: [], nextCursor: null } }), '/api/files': () => ({ json: { files: [] } }) };

describe('smart groups', () => {
  it('counts while the rule is built (debounced, announced politely) and creates group then rule', async () => {
    const log = installFetch({
      ...lists,
      '/api/groups': () => ({ json: { groups: [] } }),
      'POST /api/group-rules/preview': ({ body }) => ({ json: { matching: (body!['rule'] as { conditions: { days: number }[] }).conditions[0]!.days } }),
      'POST /api/groups': () => ({ json: { group: group() } }),
      [`POST /api/groups/${G1}/rule`]: () => ({ json: { group: group() } }),
    });
    const ui = mount('/subscribers/groups');
    fireEvent.click((await ui.findAllByRole('button', { name: he.groups.newGroup }))[0]!);
    const dialog = ui.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(he.groups.nameLabel), { target: { value: 'חדשים' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(hg.rules.smart) }));
    const days = within(dialog).getByLabelText(new RegExp(`^${hg.rules.days}`)) as HTMLInputElement;
    for (const v of ['4', '45']) fireEvent.change(days, { target: { value: v } });
    const count = await within(dialog).findByText('מתאימים כרגע: 45 נרשמים פעילים');
    assert.equal(count.getAttribute('aria-live'), 'polite');
    assert.equal(calls(log, 'POST', '/api/group-rules/preview').length, 1, 'keystrokes inside the debounce are one request');
    await noAxeViolations(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: he.groups.create }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/subscribers/groups/${G1}`));
    assert.deepEqual(calls(log, 'POST', `/api/groups/${G1}/rule`)[0]!.body, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 45 }] } });
  });

  it('a refused rule is said in words, and the empty group it left is removed', async () => {
    const log = installFetch({
      ...lists,
      '/api/groups': () => ({ json: { groups: [] } }),
      'POST /api/group-rules/preview': () => ({ json: { matching: 0 } }),
      'POST /api/groups': () => ({ json: { group: group() } }),
      [`POST /api/groups/${G1}/rule`]: () => ({ status: 400, json: { error: 'rule_group_is_smart' } }),
      [`DELETE /api/groups/${G1}`]: () => ({ json: { deleted: true } }),
    });
    const ui = mount('/subscribers/groups');
    fireEvent.click((await ui.findAllByRole('button', { name: he.groups.newGroup }))[0]!);
    const dialog = ui.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(he.groups.nameLabel), { target: { value: 'חדשים' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(hg.rules.smart) }));
    fireEvent.click(within(dialog).getByRole('button', { name: he.groups.create }));
    await within(dialog).findByText(hg.rules.errors['rule_group_is_smart']!);
    assert.equal(calls(log, 'DELETE', `/api/groups/${G1}`).length, 1);
    assert.equal(ui.getByTestId('where').textContent, '/subscribers/groups');
  });

  it('a smart group page: rule in words, members read-only, convert back only after confirming', async () => {
    const smart = group({ members: 1, rule: { match: 'any', conditions: [{ kind: 'joined', op: 'within', days: 30 }] }, ruleSyncedAt: '2026-12-20T10:00:00Z' });
    const log = installFetch({
      ...lists,
      '/api/groups': () => ({ json: { groups: [smart] } }),
      [`/api/groups/${G1}`]: () => ({ json: { group: smart } }),
      [`/api/groups/${G1}/members`]: () => ({ json: { rows: [{ subscriberId: 's1', email: 'a@x.example', status: 'ACTIVE', addedAt: '2026-12-02T10:00:00Z', source: 'rule' }], total: 1, page: 1 } }),
      [`POST /api/groups/${G1}/refresh`]: () => ({ json: { group: smart } }),
      [`POST /api/groups/${G1}/rule`]: () => ({ json: { group: group() } }),
    });
    const ui = mount(`/subscribers/groups/${G1}`);
    await ui.findByText('הצטרפו ב־30 ימים האחרונים');
    await ui.findAllByText('a@x.example');
    assert.equal(ui.queryByRole('button', { name: he.groups.addMembers }), null);
    assert.equal(ui.queryByRole('button', { name: he.groups.removeFromGroup }), null);
    await noAxeViolations(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hg.rules.refresh }));
    await ui.findByText(hg.rules.notRefreshed);
    fireEvent.click(ui.getByRole('button', { name: hg.rules.toPlain }));
    assert.equal(calls(log, 'POST', `/api/groups/${G1}/rule`).length, 0);
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.rules.toPlain }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', `/api/groups/${G1}/rule`)[0]!.body, { rule: null }));
  });

  it('delete refused because an automation starts on the group says so', async () => {
    installFetch({
      [`/api/groups/${G1}`]: () => ({ json: { group: group() } }),
      [`/api/groups/${G1}/members`]: () => ({ json: { rows: [], total: 0, page: 1 } }),
      [`DELETE /api/groups/${G1}`]: () => ({ status: 409, json: { error: 'group_in_use', by: 'automation' } }),
    });
    const ui = mount(`/subscribers/groups/${G1}`);
    fireEvent.click(await ui.findByRole('button', { name: he.groups.delete }));
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: he.groups.deleteAction }));
    await ui.findByText(hg.rules.inUse['automation']!);
  });
});

describe('copies of a broadcast', () => {
  const sent = ({ path }: { path: string }) => ({ json: campaignPageFixture([campaignFixture({ id: B1, subject: 'מבצע', status: 'sent', startedAt: '2026-12-01T10:00:00Z' }), campaignFixture({ id: B2, subject: 'טיוטה' })], path) });
  const choose = (ui: ReturnType<typeof mount>, name: string, item: string) => {
    fireEvent.click(ui.getByRole('button', { name: hc.menu.open(name) }));
    fireEvent.click(ui.getByRole('menuitem', { name: item }));
  };

  it('duplicate tells what was left out before opening the draft; resend is offered only once sent', async () => {
    installFetch({
      '/api/campaigns': sent,
      [`POST /api/broadcasts/${B1}/duplicate`]: () => ({ json: { broadcast: { id: 'new1' }, droppedFiles: 1, droppedConditions: 0 } }),
    });
    const ui = mount('/broadcasts');
    await ui.findAllByText('מבצע');
    fireEvent.click(ui.getByRole('tab', { name: new RegExp(hc.tabs.drafts) }));
    await ui.findAllByText('טיוטה');
    fireEvent.click(ui.getByRole('button', { name: hc.menu.open('טיוטה') }));
    assert.equal(ui.queryByRole('menuitem', { name: hg.copies.resend }), null);
    fireEvent.click(ui.getByRole('tab', { name: new RegExp(hc.tabs.sent) }));
    await ui.findAllByText('מבצע');
    choose(ui, 'מבצע', hg.copies.duplicate);
    await ui.findByText(hg.copies.droppedFiles.one);
    fireEvent.click(ui.getByRole('button', { name: hg.copies.openDraft }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/broadcasts/new?draft=new1'));
  });

  it('send to those who missed it: asks first, then shows a refusal in words', async () => {
    const log = installFetch({
      '/api/campaigns': sent,
      [`POST /api/broadcasts/${B1}/resend-missed`]: () => ({ status: 409, json: { error: 'broadcast_not_sent' } }),
    });
    const ui = mount('/broadcasts');
    await ui.findAllByText('מבצע');
    choose(ui, 'מבצע', hg.copies.resend);
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B1}/resend-missed`).length, 0);
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hg.copies.resendGo }));
    await ui.findByText(hg.copies.errors['broadcast_not_sent']!);
  });

  it('report: designed preview is sandboxed, two subjects are facts with no winner, a step links to its automation', async () => {
    const v = (variant: 'a' | 'b', n: number) => ({ variant, subject: `נושא ${variant}`, sent: n, bounced: 0, complained: 0, unsubscribed: 0, fileRequests: n });
    installFetch({
      [`/api/broadcasts/${B1}`]: () => ({ json: report({ design: { version: 1 }, subjectB: 'נושא b', variants: [v('a', 9), v('b', 3)], automationId: A1, heldUntil: '2026-12-26T18:00:00Z' }) }),
    });
    const ui = mount(`/broadcasts/${B1}`);
    await ui.findByText(hg.copies.variantsNote);
    const frame = ui.getByTitle(hg.copies.designedFrame);
    assert.equal(frame.getAttribute('sandbox'), '');
    assert.equal(frame.getAttribute('src'), `/api/broadcasts/${B1}/preview`);
    assert.equal(ui.getByRole('link', { name: hg.copies.stepLink }).getAttribute('href'), `/automations/${A1}`);
    ui.getByText(/השליחה ממתינה/);
    assert.equal(ui.queryByRole('button', { name: hg.copies.resend }), null);
  });

  it('a send set for later shows its date with a cancel, not a countdown of seconds', async () => {
    installFetch({ [`/api/broadcasts/${B1}`]: () => ({ json: report({ status: 'scheduled', scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }) }) });
    const ui = mount(`/broadcasts/${B1}`);
    await ui.findByText(/הדיוור מתוזמן ל־/);
    ui.getByRole('button', { name: he.broadcasts.cancelSend });
    assert.equal(ui.queryByText(/בעוד \d+ שניות/), null);
  });
});

describe('reports', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, joined: i, left: 1, bounced: 0 }));
  const data = { active: 66, months, broadcasts: [{ id: B1, subject: 'מבצע', at: '2026-12-01T10:00:00Z', sent: 60, bounced: 1, complained: 0, unsubscribed: 2, fileRequests: 7 }], automations: [] };

  it('says why there are no open rates; the chart is one tab stop walked right-to-left; the table has every month', async () => {
    installFetch({ '/api/reports': () => ({ json: data }) });
    const ui = mount('/reports');
    await ui.findByText(hg.reports.why);
    const chart = await ui.findByRole('group', { name: hg.reports.chartLabel });
    const cols = within(chart).getAllByRole('button');
    assert.equal(cols.filter((c) => c.getAttribute('tabindex') === '0').length, 1);
    assert.equal(cols[11]!.getAttribute('aria-label'), 'דצמ׳ 2026: הצטרפו 11 · הוסרו 1');
    fireEvent.keyDown(cols[11]!, { key: 'ArrowRight' });
    await waitFor(() => assert.equal(cols[10]!.getAttribute('tabindex'), '0'));
    assert.equal(within(ui.getByRole('table', { name: hg.reports.tableTitle })).getAllByRole('row').length, 13);
    await noAxeViolations(ui.container);
  });

  it('a failed load is an error with a retry', async () => {
    installFetch({ '/api/reports': () => ({ status: 500, json: { error: 'x' } }) });
    const ui = mount('/reports');
    await ui.findByText(he.errors.loadFailed);
    ui.getByRole('button', { name: he.errors.retry });
  });
});

describe('signup kit', () => {
  it('shows the address, a labelled code, ready texts and the website button; axe is clean', async () => {
    installFetch({});
    const ui = mount('/signup-kit');
    await ui.findByRole('img', { name: /קוד QR/ });
    assert.ok((ui.getByLabelText(hg.kit.codeLabel) as HTMLTextAreaElement).value.includes('mailto:s@x'));
    assert.equal(ui.getAllByRole('button', { name: new RegExp(`^${hg.kit.copyText}:`) }).length, 3);
    await noAxeViolations(ui.container);
    await wait(0);
  });
});
