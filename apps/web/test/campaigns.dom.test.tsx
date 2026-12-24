/**
 * apps/web/test/campaigns.dom.test.tsx — the campaigns screen and the composer's guide in a real DOM with a scripted API:
 * tabs, the address, search, pages, ticks, delete / archive / cancel, folders, the steps, and a draft deleted under the
 * composer. An axe pass over each state.
 */
import { rtl, router, hooks, he, me, installFetch, calls, wait, type Handler } from './helpers/dom.tsx';
import { campaignFixture, campaignPageFixture } from './helpers/contract.ts';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';
import { Profiler, type ReactNode } from 'react';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hg = await import('../src/i18n/heGrowth.ts');
const hc = await import('../src/i18n/heCampaigns.ts');
const { BroadcastsScreen } = await import('../src/pages/Broadcasts.tsx');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const lib = await import('../src/lib/campaigns.ts');

const id = (n: number): string => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const F1 = 'ffffffff-1111-4111-8111-111111111111';
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Signed = ({ children }: { children: ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path: string, onCommit: () => void = () => undefined) => render(
  <Profiler id="screen" onRender={onCommit}><hooks.ToastProvider><hooks.AuthProvider><Signed>
    <MemoryRouter initialEntries={[path]}>
      <main><Routes>
        <Route path="broadcasts" element={<BroadcastsScreen />} />
        <Route path="broadcasts/new" element={<ComposerScreen />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes></main>
      <Where />
    </MemoryRouter>
    <Toast />
  </Signed></hooks.AuthProvider></hooks.ToastProvider></Profiler>,
);
type Ui = ReturnType<typeof mount>;
afterEach(() => cleanup());
const noAxe = async (node: Element) => {
  const out = await axe.run(node, { iframes: false, rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const serve = (rows: Record<string, unknown>[], over: Record<string, unknown> = {}): Handler => ({ path }) => ({ json: campaignPageFixture(rows, path, over) });
const where = (ui: Ui) => ui.getByTestId('where').textContent!;
const params = (ui: Ui) => new URLSearchParams(where(ui).split('?')[1] ?? '');
const tab = (ui: Ui, name: string) => ui.getByRole('tab', { name: new RegExp(name) });
const choose = (ui: Ui, name: string, item: string) => {
  fireEvent.click(ui.getByRole('button', { name: hc.menu.open(name) }));
  fireEvent.click(ui.getByRole('menuitem', { name: item }));
};
const card = (ui: Ui, name: string): HTMLElement => ui.getByRole('link', { name }).closest('li')!;

describe('the campaigns list', () => {
  it('shows honest numbers and no "opened"; the tabs carry counts; a paused mailing is said from another tab', async () => {
    installFetch({ '/api/campaigns': serve([
      campaignFixture({ id: id(1), subject: '[פרסומת] מבצע', internalName: 'עלון ניסן', status: 'sent', startedAt: '2026-12-01T10:00:00Z', designed: true,
        results: { sent: 1200, bounced: 3, complained: 1, unsubscribed: 2, fileRequests: 0 }, audience: { kind: 'group', groupId: F1, groupName: 'חברים', groupGone: false } }),
      campaignFixture({ id: id(2), subject: 'נעצר', status: 'paused', pausedReason: 'plan_limit', resumable: true, remaining: 3 }),
    ]) });
    const ui = mount('/broadcasts');
    await ui.findByText('עלון ניסן');
    const c = card(ui, 'עלון ניסן');
    assert.match(c.textContent!, /1,200/); assert.match(c.textContent!, /אל: חברים/); assert.match(c.textContent!, /נושא: מבצע/);
    assert.ok(!c.textContent!.includes(hc.numbers.fileRequests), 'no file number when there is none');
    assert.match(tab(ui, hc.tabs.outbox).textContent!, /1/);
    await waitFor(() => assert.ok(c.querySelector('iframe')));
    const frame = c.querySelector('iframe')!;
    assert.equal(frame.getAttribute('sandbox'), ''); assert.equal(frame.getAttribute('src'), `/api/broadcasts/${id(1)}/preview?v=1`);
    ui.getByText(hc.paused.elsewhere(1));
    ui.getByText(new RegExp(he.broadcasts.noOpens.slice(0, 20)));
    await noAxe(ui.container);
    fireEvent.click(ui.getByRole('link', { name: hc.paused.show }));
    await ui.findByText(he.pausedBroadcast.reasons['plan_limit']!);
    assert.equal(params(ui).get('tab'), 'outbox');
    assert.equal(ui.queryByText(hc.paused.elsewhere(1)) === null, true, 'its own tab does not say it twice');
    assert.equal(ui.getByRole('link', { name: he.pausedBroadcast.reviewAgain }).getAttribute('href'), `/broadcasts/new?draft=${id(2)}`);
    await noAxe(ui.container);
  });

  it('opens where there is something to go on with, and Back is not trapped', async () => {
    installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'טיוטה א' })]) });
    const ui = mount('/broadcasts');
    await ui.findByText('טיוטה א');
    assert.equal(params(ui).get('tab'), 'drafts');
    fireEvent.click(tab(ui, hc.tabs.sent));
    await ui.findByText(hc.empty.sent.title);
    assert.equal(params(ui).get('tab'), 'sent', 'a tab the owner chose is kept, even empty');
  });

  it('a draft shows its steps, each a link to its place; the picture of a plain one is its words', async () => {
    installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: '', snippet: 'שלום לכולם',
      steps: { content: { done: false, missing: 'no_subject' }, audience: { done: true, missing: null }, send: { ready: false, warnings: 0 } } })]) });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText(hc.list.noSubject);
    const c = card(ui, hc.list.noSubject);
    const content = within(c).getByRole('link', { name: hc.steps.aria(hc.steps.content, hc.steps.missing['no_subject']!) });
    assert.equal(content.getAttribute('href'), `/broadcasts/new?draft=${id(1)}&step=content`);
    assert.equal(content.getAttribute('aria-current'), 'step');
    assert.equal(within(c).getByText('שלום לכולם').tagName, 'SPAN'); assert.equal(c.querySelector('iframe') === null, true);
    await noAxe(ui.container);
  });

  it('the address holds the view: search waits for a pause, filters and order are written, and a reload reads them back', async () => {
    const log = installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'א', status: 'sent' })]), '/api/groups': () => ({ json: { groups: [] } }) });
    const ui = mount('/broadcasts?tab=sent');
    await ui.findByText('א');
    const before = calls(log, 'GET', '/api/campaigns').length;
    const box = ui.getByRole('searchbox', { name: hc.toolbar.search });
    for (const v of ['נ', 'ני', 'ניס']) fireEvent.change(box, { target: { value: v } });
    await waitFor(() => assert.equal(params(ui).get('q'), 'ניס'));
    await waitFor(() => assert.equal(calls(log, 'GET', '/api/campaigns').length, before + 1, 'three letters are one request'));
    fireEvent.change(ui.getByLabelText(hc.toolbar.sort), { target: { value: 'name' } });
    fireEvent.click(ui.getByRole('button', { name: hc.toolbar.filters(0) }));
    fireEvent.change(ui.getByLabelText(hc.toolbar.audience), { target: { value: 'all' } });
    await waitFor(() => assert.equal(where(ui), `/broadcasts?tab=sent&q=${encodeURIComponent('ניס')}&sort=name&audience=all`));
    await noAxe(ui.container);
    const url = where(ui); cleanup();
    const again = mount(url);
    await again.findByText('א');
    assert.equal((again.getByRole('searchbox') as HTMLInputElement).value, 'ניס');
    const asked = new URLSearchParams(calls(log, 'GET', '/api/campaigns').at(-1)!.path.split('?')[1]);
    assert.deepEqual([asked.get('q'), asked.get('sort'), asked.get('audience')], ['ניס', 'name', 'all']);
  });

  it('a search with no hit here says where it does have some', async () => {
    installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'א' })], { matching: { sent: 0, drafts: 2, outbox: 0, archive: 0 }, counts: { sent: 5, drafts: 2, outbox: 0, archive: 0 } }) });
    const ui = mount('/broadcasts?tab=sent&q=x');
    await ui.findByText(hc.empty.filtered);
    fireEvent.click(ui.getByRole('button', { name: hc.empty.jump(hc.tabs.drafts, 2) }));
    await ui.findByText('א');
    assert.equal(params(ui).get('q'), 'x', 'the search comes along');
  });

  it('says how many there are, loads more without repeating a row, and a tick covers only what is shown', async () => {
    const row = (n: number) => campaignFixture({ id: id(n), subject: `ט${n}` });
    const log = installFetch({ '/api/campaigns': ({ path }) => {
      const more = path.includes('cursor=');
      return { json: campaignPageFixture([], path, { rows: more ? [row(2), row(3)] : [row(1), row(2)], nextCursor: more ? null : 'c1',
        counts: { sent: 0, drafts: 3, outbox: 0, archive: 0 }, matching: { sent: 0, drafts: 3, outbox: 0, archive: 0 } }) };
    } });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText('ט1');
    ui.getByText(hc.list.shown(2, 3));
    fireEvent.click(ui.getByRole('checkbox', { name: hc.list.selectAll(2) }));
    ui.getByText(hc.list.notShown(1));
    fireEvent.click(ui.getByRole('button', { name: hc.list.more }));
    await ui.findByText('ט3');
    assert.equal(ui.getAllByText('ט2').length, 1); ui.getByText(hc.list.shown(3, 3));
    assert.equal(ui.queryByRole('button', { name: hc.list.more }) === null, true);
    assert.equal((ui.getByRole('checkbox', { name: hc.list.select('ט3') }) as HTMLInputElement).checked, false, 'a row that came later is not ticked by itself');
    assert.ok(calls(log, 'GET', '/api/campaigns').some((c) => c.path.includes('cursor=c1')));
  });
});

describe('a settled screen is quiet', () => {
  // An unstable effect dependency or a "load more" that feeds itself would freeze the owner's browser. Commits and requests
  // are counted after the first answer: with nobody touching the screen there are none.
  for (const [name, path] of [['list with more to load', '/broadcasts?tab=drafts'], ['first tab picked by the screen', '/broadcasts'],
    ['search and filters', `/broadcasts?tab=drafts&q=x&folder=${F1}`], ['outbox (polls every 15 s, not sooner)', '/broadcasts?tab=outbox']] as const) {
    it(name, async () => {
      let commits = 0;
      const log = installFetch({ '/api/groups': () => ({ json: { groups: [] } }), '/api/campaigns': ({ path: p }) => ({ json: campaignPageFixture([
        campaignFixture({ id: id(1), subject: 'א', designed: true }), campaignFixture({ id: id(2), subject: 'ב', status: 'scheduled', scheduledAt: '2026-12-30T10:00:00Z' })], p, { nextCursor: 'more' }) }) });
      const ui = mount(path, () => { commits += 1; });
      await waitFor(() => assert.ok(ui.container.querySelectorAll('.campaign').length > 0));
      // Settled: nothing for 400 ms. One that feeds itself never gets here, and says so by the limit of the runs.
      let before = [-1, -1];
      for (let i = 0; i < 30 && (before[0] !== commits || before[1] !== log.length); i++) { before = [commits, log.length]; await wait(400); }
      await wait(800);
      assert.deepEqual([commits, log.length], before);
      assert.ok(commits < 25, `${commits} commits to settle`);
      assert.ok(calls(log, 'GET', '/api/campaigns').length <= 2);
    });
  }
});

describe('acting on mailings', () => {
  it('delete asks first; a draft open in the send window needs a second yes; what was refused is said', async () => {
    const rows = [1, 2, 3].map((n) => campaignFixture({ id: id(n), subject: `ט${n}` }));
    const log = installFetch({ '/api/campaigns': serve(rows), 'POST /api/campaigns/bulk': ({ body }) => ({ json: body!['evenUnderReview']
      ? { done: [id(2)], refused: [] } : { done: [id(1)], refused: [{ id: id(2), reason: 'under_review' }, { id: id(3), reason: 'not_a_draft' }] } }) });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText('ט1');
    fireEvent.click(ui.getByRole('checkbox', { name: hc.list.selectAll(3) }));
    fireEvent.click(ui.getByRole('button', { name: hc.menu.delete }));
    const dialog = ui.getByRole('dialog', { name: hc.remove.title(3) });
    assert.equal(calls(log, 'POST', '/api/campaigns/bulk').length, 0);
    await noAxe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: hc.remove.go(3) }));
    await ui.findByText(hc.remove.reviewBody(1));
    fireEvent.click(ui.getByRole('button', { name: hc.remove.reviewGo }));
    await ui.findByText(hc.refusals.lines['not_a_draft']!(1));
    ui.getByText(hc.remove.done(2)); ui.getByText(hc.archive.why);
    assert.deepEqual(calls(log, 'POST', '/api/campaigns/bulk').map((c) => c.body), [
      { action: 'delete', ids: [id(1), id(2), id(3)] }, { action: 'delete', ids: [id(2)], evenUnderReview: true }]);
  });

  it('a sent mailing has no delete anywhere, only archive', async () => {
    const log = installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'יצא', status: 'sent', startedAt: '2026-12-01T10:00:00Z' })]),
      'POST /api/campaigns/bulk': () => ({ json: { done: [id(1)], refused: [] } }) });
    const ui = mount('/broadcasts?tab=sent');
    await ui.findByText('יצא');
    fireEvent.click(ui.getByRole('checkbox', { name: hc.list.select('יצא') }));
    assert.equal(ui.queryByRole('button', { name: hc.menu.delete }) === null, true);
    fireEvent.click(ui.getByRole('button', { name: hc.menu.open('יצא') }));
    assert.equal(ui.queryByRole('menuitem', { name: hc.menu.delete }) === null, true);
    assert.equal(ui.queryByRole('menuitem', { name: hc.menu.test }) === null, true);
    fireEvent.click(ui.getByRole('menuitem', { name: hc.menu.archive }));
    await ui.findByText(hc.archive.done(1));
    assert.deepEqual(calls(log, 'POST', '/api/campaigns/bulk')[0]!.body, { action: 'archive', ids: [id(1)] });
  });

  it('a mailing paused before its first message shows the planned time, never "sent"', async () => {
    installFetch({ '/api/groups': () => ({ json: { groups: [] } }), '/api/campaigns': ({ path }) => ({ json: campaignPageFixture([
      campaignFixture({ id: id(1), subject: 'א', status: 'paused', pausedReason: 'audience_changed', scheduledAt: '2027-01-30T10:00:00Z', startedAt: null })], path) }) });
    const ui = mount('/broadcasts?tab=outbox');
    await waitFor(() => assert.ok(ui.container.querySelector('.campaign__meta time')));
    const text = ui.container.querySelector('.campaign__meta time')!.textContent!;
    assert.ok(text.startsWith(hc.list.plannedFor('').trim()), text);
  });

  it('what was sent now is on its way, not scheduled; what is set for a date is scheduled', async () => {
    installFetch({ '/api/campaigns': serve([
      campaignFixture({ id: id(1), subject: 'עכשיו', status: 'scheduled', scheduledAt: new Date(Date.now() + 50_000).toISOString() }),
      campaignFixture({ id: id(2), subject: 'מחר', status: 'scheduled', scheduledAt: new Date(Date.now() + 86_400_000).toISOString() })]) });
    const ui = mount('/broadcasts?tab=outbox');
    await ui.findByText('עכשיו');
    assert.deepEqual([...ui.container.querySelectorAll('.campaign__status')].map((x) => x.textContent), ['יוצא עכשיו', 'מתוזמן']);
  });

  it('cancel says what already went, and what never left can go on as a new draft', async () => {
    let sent = 0;
    const log = installFetch({
      '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'מחר', status: 'scheduled', scheduledAt: '2026-12-30T10:00:00Z' })]),
      [`POST /api/broadcasts/${id(1)}/cancel`]: () => ({ json: { cancelled: true, alreadySent: sent } }),
      [`POST /api/broadcasts/${id(1)}/duplicate`]: () => ({ json: { broadcast: { id: id(9) }, droppedFiles: 0, droppedConditions: 0 } }),
    });
    const ui = mount('/broadcasts?tab=outbox');
    const stop = async () => { fireEvent.click(await ui.findByRole('button', { name: hc.menu.of(hc.menu.cancel, 'מחר') })); fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: hc.cancelling.go })); };
    sent = 3; await stop();
    await ui.findByText(hc.cancelling.doneBody(3));
    assert.equal(ui.queryByRole('button', { name: hc.cancelling.reopen }) === null, true, 'a copy of something that partly went would mail the same people again');
    fireEvent.click(ui.getByRole('button', { name: hc.common.close }));
    sent = 0; await stop();
    await ui.findByText(hc.cancelling.doneBody(0));
    fireEvent.click(ui.getByRole('button', { name: hc.cancelling.reopen }));
    await waitFor(() => assert.equal(where(ui), `/broadcasts/new?draft=${id(9)}`));
    assert.equal(calls(log, 'POST', `/api/broadcasts/${id(1)}/cancel`).length, 2);
  });

  it('rename and folders: the server\'s refusal is shown in words, and moving can create the folder', async () => {
    const log = installFetch({
      '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'א' })], { folders: [{ id: F1, name: 'שבועי', campaigns: 2 }] }),
      [`PATCH /api/campaigns/${id(1)}`]: () => ({ json: { id: id(1), internalName: 'שם', folderId: null } }),
      'POST /api/campaign-folders': ({ body }) => (body!['name'] === 'שבועי' ? { status: 409, json: { error: 'folder_name_taken' } } : { json: { folder: { id: id(7), name: body!['name'], campaigns: 0 } } }),
      'POST /api/campaigns/bulk': () => ({ json: { done: [id(1)], refused: [] } }),
    });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText('א');
    choose(ui, 'א', hc.menu.rename);
    fireEvent.change(ui.getByLabelText(hc.naming.label), { target: { value: 'שם' } });
    await noAxe(ui.getByRole('dialog'));
    fireEvent.click(ui.getByRole('button', { name: hc.naming.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/campaigns/${id(1)}`)[0]?.body, { name: 'שם' }));
    await waitFor(() => assert.equal(ui.queryByRole('dialog') === null, true));

    choose(ui, 'א', hc.menu.move);
    fireEvent.click(ui.getByRole('radio', { name: hc.folders.create }));
    fireEvent.change(ui.getByLabelText(hc.folders.name), { target: { value: 'שבועי' } });
    fireEvent.click(ui.getByRole('button', { name: hc.folders.move }));
    await ui.findByText(hc.errors.codes['folder_name_taken']!);
    assert.equal(calls(log, 'POST', '/api/campaigns/bulk').length, 0);
    fireEvent.change(ui.getByLabelText(hc.folders.name), { target: { value: 'חגים' } });
    await noAxe(ui.getByRole('dialog'));
    fireEvent.click(ui.getByRole('button', { name: hc.folders.move }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/campaigns/bulk')[0]?.body, { action: 'move', ids: [id(1)], folderId: id(7) }));
  });

  it('the menu works from the keyboard and gives the focus back', async () => {
    installFetch({ '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'א' })]) });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText('א');
    const button = ui.getByRole('button', { name: hc.menu.open('א') });
    button.focus(); fireEvent.keyDown(button, { key: 'ArrowUp' });
    assert.equal(document.activeElement!.textContent, hc.menu.delete, 'up opens at the end');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    assert.equal(document.activeElement!.textContent, hc.menu.edit);
    await noAxe(ui.container);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    assert.equal(ui.queryByRole('menu') === null, true); assert.equal(document.activeElement === button, true);
  });

  it('an editor sees everything and is offered nothing the server would refuse', async () => {
    installFetch({ '/api/auth/me': () => ({ json: { ...me, user: { ...me.user, role: 'member' } } }), '/api/campaigns': serve([campaignFixture({ id: id(1), subject: 'א' })]) });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText('א');
    assert.equal(ui.queryAllByRole('checkbox').length, 0);
    fireEvent.click(ui.getByRole('button', { name: hc.menu.open('א') }));
    assert.deepEqual(ui.getAllByRole('menuitem').map((x) => x.textContent), [hc.menu.edit, hc.menu.preview, hg.copies.duplicate, hc.menu.rename, hc.menu.template], 'an editor prepares; test, move, archive, cancel and delete are the owner\'s');
  });

  it('a list that cannot be read says so and can be tried again', async () => {
    let down = true;
    installFetch({ '/api/campaigns': (r) => (down ? { status: 500, json: { error: 'internal_error' } } : serve([campaignFixture({ id: id(1), subject: 'א' })])(r)) });
    const ui = mount('/broadcasts?tab=drafts');
    await ui.findByText(he.errors.loadFailed);
    down = false; fireEvent.click(ui.getByRole('button', { name: he.errors.retry }));
    await ui.findByText('א');
  });
});

describe('the address reader', () => {
  it('ignores what it cannot read', () => {
    const v = lib.readView(new URLSearchParams('tab=x&sort=y&audience=zz&folder=none&from=tomorrow&q=ab'));
    assert.deepEqual(v, { tab: null, q: 'ab', sort: null, audience: '', folder: 'none', from: '', to: '' });
    assert.equal(lib.viewQuery(v), 'q=ab&folder=none');
  });
});

describe('the composer: steps, name, and a draft deleted under it', () => {
  const D = id(1);
  const review = (over: Record<string, unknown> = {}) => ({
    id: D, status: 'draft', contentVersion: 1, contentDigest: 'd', resumable: false, alreadyReceived: 0, remaining: 0, subject: '[פרסומת] נושא', bodyText: 'גוף', bodyHtml: null,
    design: null, subjectB: null, internalName: 'עלון', sendLockedAt: null, fromTemplateId: null,
    audience: { kind: null, groupId: null, groupName: null, groupArchived: false, choiceRequired: false, sendable: 3, excluded: { pending: 0, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 } }, ...over,
  });
  const base = (): Record<string, Handler> => ({
    '/api/home': () => ({ json: { counters: { active: 3, pending: 0, total: 3 } } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
    '/api/groups': () => ({ json: { groups: [] } }),
    [`/api/broadcasts/${D}/review`]: () => ({ json: review() }),
    [`POST /api/broadcasts/${D}/lint`]: () => ({ json: { status: 'pass', findings: [], blocking: [], warnings: [], sendable: true } }),
    [`PATCH /api/campaigns/${D}`]: ({ body }) => ({ json: { id: D, internalName: body!['name'] || null, folderId: null } }),
  });

  it('shows the three steps and lands on the one that was asked for; the name saves by itself and never through the draft', async () => {
    const log = installFetch(base());
    const ui = mount(`/broadcasts/new?draft=${D}&step=audience`);
    const name = await ui.findByLabelText(hc.naming.label) as HTMLInputElement;
    await waitFor(() => assert.equal(name.value, 'עלון'));
    await waitFor(() => assert.equal(document.activeElement?.id, 'step-audience'));
    ui.getByRole('button', { name: hc.steps.aria(hc.steps.content, hc.steps.done) });
    await noAxe(ui.container);
    fireEvent.change(name, { target: { value: 'עלון ניסן' } });
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/campaigns/${D}`).map((c) => c.body), [{ name: 'עלון ניסן' }]));
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${D}`).length, 0, 'naming is not an edit of the message');
  });

  it('deleted elsewhere: it says so, brings nothing back by itself, and keeps the words only when asked', async () => {
    const log = installFetch({ ...base(), [`PATCH /api/broadcasts/${D}`]: () => ({ status: 404, json: { error: 'not_found' } }),
      'POST /api/broadcasts': () => ({ json: { id: id(5), subject: 'x', bodyText: 'y', status: 'draft' } }),
      [`POST /api/broadcasts/${id(5)}/lint`]: () => ({ json: { status: 'pass', findings: [], blocking: [], warnings: [], sendable: true } }),
      [`PATCH /api/campaigns/${id(5)}`]: ({ body }) => ({ json: { id: id(5), internalName: body!['name'], folderId: null } }) });
    const ui = mount(`/broadcasts/new?draft=${D}`);
    const subject = await ui.findByLabelText(he.composer.subject) as HTMLInputElement;
    await waitFor(() => assert.equal(subject.value, 'נושא'));
    fireEvent.change(subject, { target: { value: 'נושא חדש' } });
    await ui.findByText(hc.composerGone.title);
    fireEvent.change(subject, { target: { value: 'נושא חדש מאוד' } });
    await wait(1100);
    assert.equal(calls(log, 'POST', '/api/broadcasts').length, 0, 'a deleted draft does not come back by typing');
    assert.equal(subject.value, 'נושא חדש מאוד');
    fireEvent.click(ui.getByRole('button', { name: hc.composerGone.keep }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/broadcasts').length, 1));
    assert.equal(calls(log, 'POST', '/api/broadcasts')[0]!.body!['subject'], 'נושא חדש מאוד');
    await waitFor(() => assert.equal(ui.queryByText(hc.composerGone.title) === null, true));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/broadcasts/new?draft=${id(5)}`));   // a reload opens the new draft, not the deleted one
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', `/api/campaigns/${id(5)}`).map((c) => c.body), [{ name: 'עלון' }]));
  });
});
