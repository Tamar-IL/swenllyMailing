/**
 * apps/web/test/account.dom.test.tsx — the header and its menus, the settings sections, team, plan, invitations, help, and what an
 * editor sees, in a real DOM with a scripted API. The editor walk checks every request of every screen against the server's own
 * list of what an editor may reach (`apps/api/src/http/editorAccess.ts`).
 */
import { rtl, React, router, hooks, he, me, installFetch, calls, wait, type Handler } from './helpers/dom.tsx';
import { settingsFixture } from './helpers/contract.ts';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import axe from 'axe-core';
import { editorMay, EDITOR_READS, EDITOR_WRITES } from '../../api/src/http/editorAccess.ts';
import { readReply } from '../../api/src/lib/hebrew.ts';
import { renderTemplate } from '../../api/src/domain/mail/templates.ts';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, useLocation } = router;
const { AppRoutes, ALL_ROUTE_PATHS } = await import('../src/app/routes.tsx');
const { SETTINGS_SECTIONS } = await import('../src/pages/Settings.tsx');
const { LoginScreen } = await import('../src/pages/Login.tsx');
const { findHelp } = await import('../src/pages/Help.tsx');
const { Reasons } = await import('../src/pages/Reports.tsx');
const { openBusiness } = await import('../src/lib/business.ts');
const { uploadFile, uploadImportFile } = await import('../src/lib/api.ts');
const { downloadSelection } = await import('../src/lib/people.ts');
const ac = await import('../src/i18n/heAccount.ts');
const hh = await import('../src/i18n/heHelp.ts');
const hs = await import('../src/i18n/heSetup.ts');

const ok = (json: unknown): Handler => () => ({ json });
const HEART = { lastInboundAt: null, checkedAt: new Date().toISOString(), state: 'listening' };
const HOME = { counters: { active: 0, pending: 0, unsubscribed: 0, bounced: 0, total: 0, broadcastsSent30d: 0, filesSent30d: 0 }, heartbeat: HEART, actionStrip: [],
  checklist: { addressReady: true, selfTestPassed: true, selfTestAt: null, firstBroadcastSent: true, complete: true }, lastActivityAt: null, consentMode: 'double_opt_in' };
const BILLING = {
  enabled: true, state: 'active', plan: { code: 'basic', nameHe: 'בסיסי', priceAgorot: 9900, isTrial: false }, period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  nextCharge: { at: '2027-01-01T00:00:00Z', amountAgorot: 9900, isRetry: false }, cancelAtPeriodEnd: false, paymentMethodLabel: null, hasPaymentMethod: true, trialSendsApproved: null,
  usage: { sends: { used: 900, sent: 700, reserved: 200, limit: 1000 }, activeSubscribers: { count: 10, limit: 500, ceiling: 550 }, storage: { usedBytes: 1000, limitBytes: 1e9 } },
};
const M = (id: string, role: string, over = {}) => ({ userId: id, email: `${id}@example.com`, displayName: id, role, joinedAt: '2026-12-01T00:00:00Z', you: id === 'u1', ...over });
const I = { id: 'i1', email: 'new@example.com', role: 'member', invitedBy: 'u1', lastSentAt: '2026-12-20T00:00:00Z', expiresAt: '2026-12-27T00:00:00Z', expired: false };
const BASE: Record<string, Handler> = {
  '/api/heartbeat': ok(HEART), '/api/home': ok(HOME), '/api/notices': ok({ items: [], unread: 0 }), '/api/billing': ok(BILLING), '/api/settings': ok(settingsFixture()),
  '/api/settings/footer': ok({ footer: '--\nחנות\ncust-shop+unsub-testonly@mg.test' }), '/api/team': ok({ members: [M('u1', 'owner'), M('u2', 'member')], invites: [I] }),
};
const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const mount = (path: string, routes: Record<string, Handler> = {}) => {
  const log = installFetch({ ...BASE, ...routes });
  const ui = render(<hooks.ToastProvider><hooks.AuthProvider><Signed><MemoryRouter initialEntries={[path]}><AppRoutes /><Where /></MemoryRouter></Signed></hooks.AuthProvider></hooks.ToastProvider>);
  return { ui, log };
};
type Ui = ReturnType<typeof mount>['ui'];
const editor = { '/api/auth/me': ok({ ...me, user: { ...me.user, role: 'member' } }) };
const seen = (el: unknown): boolean => el !== null && el !== undefined;
const button = (ui: Ui, name: string | RegExp) => ui.findByRole('button', { name });
const noAxe = async (node: Element, rules: Record<string, { enabled: boolean }> = {}) => {
  const out = await axe.run(node, { iframes: false, rules: { ...rules, 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ').slice(0, 400)}`), []);
};
afterEach(() => { cleanup(); window.sessionStorage.clear(); });

describe('the header', () => {
  it('holds one row: the business, setup, the bell and one menu. Everything else is inside the menu', async () => {
    const { ui } = mount('/files');
    const menu = await button(ui, ac.header.menu);
    const header = ui.getByRole('banner');
    assert.ok(within(header).getByRole('button', { name: ac.header.business('חנות') }));
    assert.ok(within(header).getByRole('link', { name: hs.setupNav.manualButton }));
    assert.equal(within(header).queryAllByRole('button', { name: he.shell.signOut }).length, 0, 'signing out is in the menu');
    fireEvent.click(menu);
    const panel = within(header).getByRole('dialog', { name: ac.header.menu });
    for (const name of [he.shell.signOut, he.shell.copy]) assert.ok(within(panel).getByRole('button', { name }));
    assert.equal(within(panel).getByRole('link', { name: ac.header.settings }).getAttribute('href'), '/settings');
    assert.equal(within(panel).getByRole('link', { name: ac.header.help }).getAttribute('href'), '/help');
    assert.ok(within(panel).getByText('s@x'));
    // Three for the theme, two for the language.
    assert.equal(within(within(panel).getByRole('group', { name: ac.header.theme })).getAllByRole('radio').length, 3);
    assert.equal(within(within(panel).getByRole('group', { name: he.language.legend })).getAllByRole('radio').length, 2);
    await noAxe(header);
  });

  it('the panel takes the focus; Escape closes it and gives the focus back; leaving it or clicking elsewhere closes it', async () => {
    const { ui } = mount('/files');
    const menu = await button(ui, ac.header.menu);
    assert.equal(menu.getAttribute('aria-expanded'), 'false');
    fireEvent.click(menu);
    const panel = () => ui.queryByRole('dialog', { name: ac.header.menu });
    assert.ok(document.activeElement === (panel() as unknown), 'focus moved into the panel');
    fireEvent.keyDown(panel()!, { key: 'Escape' });
    assert.ok(!seen(panel()) && document.activeElement === (menu as unknown));
    fireEvent.click(menu); fireEvent.mouseDown(ui.getByRole('main')); assert.ok(!seen(panel()), 'a click outside');
    fireEvent.click(menu); fireEvent.blur(panel()!, { relatedTarget: ui.getByRole('main') }); assert.ok(!seen(panel()), 'tabbing out');
  });

  it('a problem in the system shows on the closed button, in its name as well as its picture', async () => {
    const { ui } = mount('/files', { '/api/heartbeat': () => ({ status: 500, json: { error: 'x' } }) });
    const closed = await button(ui, ac.header.menuWithProblem(ac.header.cannotCheck));
    assert.ok(seen(closed.querySelector('.account-menu__problem')));
    for (const state of ['listening', 'stale', 'unknown']) {   // a quiet day, or a business that got no mail yet, is not a problem
      cleanup();
      const fine = mount('/files', { '/api/heartbeat': ok({ ...HEART, state }) });
      assert.ok(!seen((await button(fine.ui, ac.header.menu)).querySelector('.account-menu__problem')), state);
    }
  });

  it('phone: one row of 60px, no wrapping, 44px targets (measured in the browser too)', () => {
    const css = readFileSync(new URL('../src/styles/account.css', import.meta.url), 'utf8');
    assert.match(css, /\.app-header\{[^}]*block-size:60px/);
    assert.match(css, /\.popover__button\{[^}]*min-block-size:44px; min-inline-size:44px/);
    for (const c of ['account-menu__out', 'account-menu__theme span', 'business-list__row', 'popover__wide']) assert.match(css, new RegExp(`\\.${c}[^{]*\\{[^}]*min-block-size:4[48]px`), c);
  });
});

describe('the bell', () => {
  const item = (kind: string, latestAt: string, unread: boolean) => ({ kind, severity: 'warn', count: 2, latestAt, unread });
  it('counts what is new, and marks as seen exactly what it showed', async () => {
    const { ui, log } = mount('/files', { '/api/notices': ok({ items: [item('bounces', '2026-12-24T01:00:00Z', true), item('quarantine', '2026-12-23T01:00:00Z', false)], unread: 1 }), 'POST /api/notices/seen': ok({ ok: true }) });
    const bell = await button(ui, ac.bell.openWith(1));
    assert.equal(calls(log, 'POST', '/api/notices/seen').length, 0, 'nothing is seen before it is opened');
    fireEvent.click(bell);
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/notices/seen')[0]?.body, { shown: { bounces: '2026-12-24T01:00:00Z', quarantine: '2026-12-23T01:00:00Z' } }));
    const panel = ui.getByRole('dialog');
    assert.deepEqual(within(panel).getAllByRole('link').map((a) => a.getAttribute('href')), ['/subscribers?status=BOUNCED', '/inbound?tab=quarantine', '/settings/notifications']);
    assert.equal(within(panel).getAllByText(ac.bell.fresh).length, 1);
    await noAxe(panel);
  });
  it('says when nothing waits, and when it could not load', async () => {
    const { ui } = mount('/files');
    fireEvent.click(await button(ui, ac.bell.open));
    await ui.findByText(ac.bell.empty);
    cleanup();
    const down = mount('/files', { '/api/notices': () => ({ status: 500, json: { error: 'x' } }) });
    fireEvent.click(await button(down.ui, ac.bell.open));
    await down.ui.findByText(ac.bell.failed);
  });
});

describe('several businesses', () => {
  const TWO = { '/api/businesses': ok({ businesses: [{ id: 't1', name: 'חנות', role: 'owner', active: true }, { id: 't2', name: 'ספרייה', role: 'member', active: false }] }) };
  it('shows which is open and with which role, and starts the page again after a move', async () => {
    const went: string[] = [];
    const original = window.location.assign;
    Object.defineProperty(window.location, 'assign', { value: (p: string) => went.push(p), configurable: true });
    try {
      window.sessionStorage.setItem('left-over', 'words of the last business');
      const { ui, log } = mount('/files', { ...TWO, 'POST /api/businesses/switch': ok({ ok: true }) });
      fireEvent.click(await button(ui, ac.header.business('חנות')));
      const go = await button(ui, ac.header.openBusiness('ספרייה'));
      await noAxe(ui.getByRole('dialog'));
      fireEvent.click(go);
      await waitFor(() => assert.deepEqual(went, ['/']));
      assert.deepEqual(calls(log, 'POST', '/api/businesses/switch')[0]!.body, { businessId: 't2' });
      assert.equal(window.sessionStorage.length, 0, 'nothing of one business is left for the other');
    } finally { Object.defineProperty(window.location, 'assign', { value: original, configurable: true }); }
  });

  it('the advertising label is shown as fixed, with the reason, and is nothing to switch', async () => {
    const { ui } = mount('/settings/sending');
    await ui.findByText(ac.sending.labelAlways); await ui.findByText(ac.sending.labelWhy);
    assert.equal(ui.queryAllByRole('checkbox').length, 0);
  });

  it('every request says which business the page shows, uploads too', async () => {
    const { ui, log } = mount('/settings/business');
    await ui.findByLabelText(ac.business.phone);
    await uploadFile(new File(['x'], 'a.pdf')).catch(() => undefined);
    // Every request the app writes by hand; a new one is found by the next test.
    await uploadImportFile(new File(['x'], 'a.csv')).catch(() => undefined); await downloadSelection({ filter: {} }).catch(() => undefined);
    for (const p of ['/api/imports?kind=csv', '/api/subscribers/export']) assert.ok(log.some((c) => c.method === 'POST' && c.path === p), p);
    const after = log.filter((c) => c.path !== '/api/auth/me');
    assert.ok(after.length > 5 && after.some((c) => c.path === '/api/files' && c.method === 'POST'));
    assert.deepEqual(after.filter((c) => c.headers['x-swenlly-business'] !== 't1').map((c) => c.path), []);
  });

  it('a file of people is not downloaded from another business: the export says that the business changed', async () => {
    const { ui } = mount('/settings/business', { 'POST /api/subscribers/export': () => ({ status: 409, json: { error: 'business_changed' } }) });
    await ui.findByLabelText(ac.business.phone);
    await assert.rejects(downloadSelection({ filter: {} }));
    assert.ok(seen(await ui.findByRole('dialog', { name: ac.changed.title })));
  });

  it('no request in the app is written by hand without the headers every request needs', () => {
    const root = new URL('../src/', import.meta.url);
    const bare = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => {
      const text = readFileSync(new URL(f, root), 'utf8');
      return [...text.matchAll(/(?<![\w.])fetch\(/g)].filter((m) => !/pageHeaders\(|\bheaders,/.test(text.slice(m.index, m.index + 260))).map(() => f);
    });
    assert.deepEqual(bare, []);
  });

  it('a page whose business changed says so whatever asked, and lets the words be copied first', async () => {
    const { ui } = mount('/files', { '/api/files': () => ({ status: 409, json: { error: 'business_changed' } }) });
    const dialog = await ui.findByRole('dialog', { name: ac.changed.title });
    await noAxe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: ac.changed.stay }));
    assert.ok(!seen(ui.queryByRole('dialog')));
    assert.ok(ui.getByRole('button', { name: ac.changed.go }), 'the way on stays on screen');
  });

  it('openBusiness drops what the browser kept, then goes', () => {
    window.sessionStorage.setItem('x', '1'); const went: string[] = [];
    openBusiness('/', (p) => went.push(p));
    assert.deepEqual([window.sessionStorage.length, went], [0, ['/']]);
  });
});

describe('what an editor sees', () => {
  const patterns = [...EDITOR_READS, ...EDITOR_WRITES].map((r) => ({ method: r.method, re: new RegExp(`^${r.url.replace(/:[A-Za-z]+/g, '[^/]+')}$`) }));
  for (const path of ['', ...ALL_ROUTE_PATHS].filter((p, i, all) => all.indexOf(p) === i)) {
    it(`/${path}: asks the server for nothing an editor is refused`, async () => {
      const { ui, log } = mount(`/${path.replace(/:[A-Za-z]+/g, 'abc')}`, editor);
      await waitFor(() => assert.ok(ui.container.querySelector('main')));   // drawn: not every page has the account menu
      await wait(30);
      const refused = log.filter((c) => c.path !== '/api/auth/me' && !patterns.some((p) => p.method === c.method && p.re.test(c.path.split('?')[0]!)));
      assert.deepEqual(refused.map((c) => `${c.method} ${c.path}`), []);
    });
  }
  it('no settings, inbound log, setup or plan in the shell; settings say whose they are', async () => {
    assert.ok(!editorMay('PATCH', '/api/settings') && !editorMay('GET', '/api/billing'));
    const { ui } = mount('/settings/team', editor);
    await ui.findByText(ac.ownerOnly.title);
    fireEvent.click(await button(ui, ac.header.menu));
    const links = ui.getAllByRole('link').map((a) => a.getAttribute('href'));
    assert.ok(!links.some((h) => h?.startsWith('/settings') || h?.startsWith('/inbound') || h === '/#setup'), links.join(' '));
  });
});

describe('settings', () => {
  for (const s of SETTINGS_SECTIONS) {
    it(`${s}: has its own address, is marked in the side menu, and passes axe`, async () => {
      const { ui } = mount(`/settings/${s}`, { '/api/brand': ok({ brand: null, logo: null, saved: false }) });
      await ui.findByRole('heading', { level: 1, name: ac.nav[s] });
      const nav = ui.getByRole('navigation', { name: ac.nav.label });
      assert.deepEqual(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.getAttribute('href')), [`/settings/${s}`]);
      await wait(40);
      await noAxe(ui.container);
    });
  }

  it('the return from Google and the old address of the brand still arrive', async () => {
    const back = mount('/settings?drive=denied').ui;
    await back.findByRole('heading', { level: 1, name: ac.nav.connections });
    cleanup();
    const brand = mount('/settings#brand').ui;
    await brand.findByRole('heading', { level: 1, name: ac.nav.brand });
  });

  it('saves only what changed; the suggestion for the identity line waits for a click', async () => {
    const { ui, log } = mount('/settings/business', { 'PATCH /api/settings': (r) => ({ json: settingsFixture(r.body!) }) });
    const phone = await ui.findByLabelText(ac.business.phone);
    assert.ok(!seen(ui.queryByRole('button', { name: ac.save.save })), 'nothing to save yet');
    fireEvent.change(phone, { target: { value: '03-1234567' } });
    const line = ui.getByLabelText(he.settings.identityLine) as HTMLInputElement;
    assert.equal(line.value, 'חנות', 'the details do not enter the line by themselves');
    fireEvent.click(ui.getByRole('button', { name: ac.business.suggest }));
    assert.equal(line.value, '03-1234567');
    fireEvent.click(ui.getByRole('button', { name: ac.save.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', '/api/settings')[0]?.body, { phone: '03-1234567', senderIdentityLine: '03-1234567' }));
  });

  it('the preview is the server\'s own footer for the words on screen, without the sample token', async () => {
    const { ui, log } = mount('/settings/business');
    const line = await ui.findByLabelText(he.settings.identityLine);
    fireEvent.change(line, { target: { value: 'רחוב הדקל 5' } });
    await waitFor(() => assert.ok(calls(log, 'GET', '/api/settings/footer').some((c) => new URL(c.path, 'http://x').searchParams.get('senderIdentityLine') === 'רחוב הדקל 5')));
    await ui.findByText(/unsub-…@mg\.test/);
  });

  it('messages that were already approved: nothing is saved until the owner says what to do with them', async () => {
    const affected = { status: 409, json: { error: 'approved_messages_affected', messages: [{ id: 'b1', subject: 'עלון', kind: 'broadcast', scheduledAt: '2026-12-30T08:00:00Z' }] } };
    const { ui, log } = mount('/settings/business', { 'PATCH /api/settings': (r) => (r.body!['approvedMessages'] ? { json: settingsFixture({ senderIdentityLine: 'חדש' }) } : affected) });
    fireEvent.change(await ui.findByLabelText(he.settings.identityLine), { target: { value: 'חדש' } });
    fireEvent.click(ui.getByRole('button', { name: ac.save.save }));
    const dialog = await ui.findByRole('dialog', { name: ac.approved.title });
    assert.ok(within(dialog).getByText('עלון'));
    await noAxe(dialog);
    const [keep, update] = within(dialog).getAllByRole('radio') as HTMLInputElement[];
    assert.ok(keep!.checked && !update!.checked, 'leaving the approved message alone is the default');
    fireEvent.click(within(dialog).getByRole('button', { name: ac.approved.confirm }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', '/api/settings').map((c) => c.body), [{ senderIdentityLine: 'חדש' }, { senderIdentityLine: 'חדש', approvedMessages: 'keep' }]));
  });

  it('a refused field is explained at the field; leaving with unsaved words asks first', async () => {
    const { ui } = mount('/settings/business', { 'PATCH /api/settings': () => ({ status: 400, json: { error: 'bad_request', errors: ['senderIdentityLine: must not contain a link'] } }) });
    const line = await ui.findByLabelText(he.settings.identityLine);
    fireEvent.change(line, { target: { value: 'https://x.co' } });
    fireEvent.click(ui.getByRole('button', { name: ac.save.save }));
    await ui.findByText(ac.save.noLink);
    assert.equal(line.getAttribute('aria-invalid'), 'true');
    const at = () => ui.getByTestId('where').textContent;
    fireEvent.click(within(ui.getByRole('navigation', { name: ac.nav.label })).getByRole('link', { name: new RegExp(ac.nav.team) }));
    const ask = await ui.findByRole('dialog', { name: ac.save.leaveTitle });
    assert.equal(at(), '/settings/business');
    fireEvent.click(within(ask).getByRole('button', { name: ac.save.stay }));
    assert.equal((line as HTMLInputElement).value, 'https://x.co', 'the words are still there');
    fireEvent.click(ui.getByRole('link', { name: new RegExp(ac.nav.team) }));
    fireEvent.click(within(await ui.findByRole('dialog', { name: ac.save.leaveTitle })).getByRole('button', { name: ac.save.leave }));
    await waitFor(() => assert.equal(at(), '/settings/team'));
  });

  it('notifications: what may be turned off is a switch, and what may not is only words', async () => {
    const { ui, log } = mount('/settings/notifications', { 'PATCH /api/settings': (r) => ({ json: settingsFixture(r.body!) }) });
    const switches = await ui.findAllByRole('switch');
    assert.equal(switches.length, 5);
    for (const words of ac.notifications.alwaysList) assert.ok(ui.getByText(words));
    fireEvent.click(ui.getByRole('switch', { name: ac.notifications.newSubscribers }));
    fireEvent.click(ui.getByRole('button', { name: ac.save.save }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', '/api/settings')[0]?.body, { notifyNewSubscribers: true }));
  });

  it('the sample of the question is what the server really writes', () => {
    const mail = renderTemplate('unsubscribe_ack', { ownerName: 'חנות', askReason: true, at: new Date('2026-12-24T10:00:00Z') } as never);
    assert.ok(mail.textBody.includes(ac.removal.sampleText), mail.textBody);
  });
});

describe('the words that remove', () => {
  it('every word the screen promises is one the server acts on', () => {
    assert.deepEqual(ac.removal.words.filter((w) => readReply(w) !== 'unsubscribe'), []);
  });
});

describe('team', () => {
  it('invites with the smaller role unless told otherwise; a refusal is said in words', async () => {
    let first = true;
    const { ui, log } = mount('/settings/team', { 'POST /api/team/invites': () => { if (first) { first = false; return { status: 409, json: { error: 'already_member' } }; } return { json: { members: [M('u1', 'owner')], invites: [I] } }; } });
    fireEvent.click(await button(ui, ac.team.invite));
    const dialog = ui.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(ac.team.inviteEmail), { target: { value: 'x@example.com' } });
    fireEvent.click(within(dialog).getByRole('button', { name: ac.team.send }));
    await within(dialog).findByText(ac.teamErrors['already_member']!);
    await noAxe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: ac.team.send }));
    await waitFor(() => assert.ok(!seen(ui.queryByRole('dialog'))));
    assert.deepEqual(calls(log, 'POST', '/api/team/invites')[1]!.body, { email: 'x@example.com', role: 'member' });
  });
  it('the only owner has no menu to lock everybody out with; removing asks, and warns about the reply address', async () => {
    const { ui, log } = mount('/settings/team', { 'DELETE /api/team/members/u2': ok({ sessionsEnded: 1, stillReplyAddress: true, members: [M('u1', 'owner')], invites: [] }) });
    await ui.findByText(ac.team.lastOwner);
    assert.ok(!seen(ui.queryByRole('button', { name: ac.team.more('u1') })));
    fireEvent.click(ui.getByRole('button', { name: ac.team.more('u2') }));
    fireEvent.click(ui.getByRole('menuitem', { name: ac.team.remove }));
    assert.equal(calls(log, 'DELETE', '/api/team/members/u2').length, 0, 'asked first');
    fireEvent.click(within(await ui.findByRole('dialog', { name: ac.team.removeTitle('u2') })).getByRole('button', { name: ac.team.remove }));
    await ui.findByText(ac.team.stillReply, { exact: false });
    assert.ok(!seen(ui.queryByText('u2@example.com')));
  });
});

describe('plan and usage', () => {
  it('shows what the server counted, and cancels only after asking', async () => {
    const { ui, log } = mount('/settings/plan', { 'POST /api/billing/cancel': ok({ ok: true, effectiveAt: '2027-01-01T00:00:00Z' }) });
    await ui.findByText('בסיסי');
    const part = within(ui.getByRole('main'));
    const meter = part.getByRole('meter', { name: ac.plan.sends });
    assert.equal(meter.getAttribute('aria-valuetext'), ac.plan.of('900', '1,000'));
    assert.ok(part.getByText(ac.plan.near));
    for (const n of ['700', '200', '100']) assert.ok(part.getByText(n), n);
    fireEvent.click(part.getByRole('button', { name: ac.plan.cancel }));
    assert.equal(calls(log, 'POST', '/api/billing/cancel').length, 0);
    fireEvent.click(within(await ui.findByRole('dialog')).getByRole('button', { name: ac.plan.cancelDo }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/billing/cancel')[0]?.body, { confirm: true }));
  });
  it('billing off: says there is no limit, and offers neither a bar nor a cancel', async () => {
    const { ui } = mount('/settings/plan', { '/api/billing': ok({ ...BILLING, enabled: false }) });
    await ui.findByText(ac.plan.off);
    assert.ok(!seen(ui.queryByRole('button', { name: ac.plan.cancel })) && !seen(ui.queryByText(ac.plan.bar)));
  });
  it('every state the server can be in has words', () => {
    const source = readFileSync(new URL('../../api/src/domain/billing/lifecycle.ts', import.meta.url), 'utf8');
    const states = [.../export type BillingState = ([^;]+);/.exec(source)![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    assert.deepEqual(states.filter((s) => !ac.plan.states[s]), []);
  });
});

describe('an invitation, from the login screen', () => {
  const login = (routes: Record<string, Handler>) => {
    const log = installFetch({ '/api/auth/me': () => ({ status: 401, json: { error: 'unauthorized' } }), ...routes });
    return { log, ui: render(<hooks.ToastProvider><hooks.AuthProvider><LoginScreen /></hooks.AuthProvider></hooks.ToastProvider>) };
  };
  const fill = async (ui: ReturnType<typeof login>['ui']) => {
    fireEvent.click(ui.getByRole('button', { name: ac.invite.open }));
    fireEvent.change(ui.getByLabelText(he.login.email), { target: { value: 'new@example.com' } });
    fireEvent.change(ui.getByLabelText(ac.invite.code), { target: { value: 'ABCD-EFGH-JKLM' } });
    fireEvent.click(ui.getByRole('button', { name: ac.invite.next }));
  };
  it('a new person chooses a name and a password; the business is named only after the code', async () => {
    const { ui, log } = login({ 'POST /api/auth/invite/check': ok({ businessName: 'חנות', role: 'member', hasAccount: false }), 'POST /api/auth/invite/accept': ok({ ok: true, csrfToken: 'c' }) });
    await fill(ui);
    await ui.findByText(ac.invite.into('חנות'));
    await noAxe(ui.container);
    fireEvent.change(ui.getByLabelText(ac.invite.name), { target: { value: 'דוד' } });
    fireEvent.change(ui.getByLabelText(ac.invite.newPassword), { target: { value: 'long enough one' } });
    fireEvent.click(ui.getByRole('button', { name: ac.invite.join }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/auth/invite/accept')[0]?.body, { email: 'new@example.com', code: 'ABCD-EFGH-JKLM', password: 'long enough one', displayName: 'דוד' }));
  });
  it('a wrong code gets one sentence, whatever was wrong', async () => {
    const { ui } = login({ 'POST /api/auth/invite/check': () => ({ status: 400, json: { error: 'invalid_code' } }) });
    await fill(ui);
    await ui.findByText(ac.teamErrors['invalid_code']!);
  });
});

describe('help and reasons', () => {
  it('every topic opens a real screen, and a word finds its answers', async () => {
    const paths = ['/', ...ALL_ROUTE_PATHS.map((p) => `/${p}`)];
    assert.deepEqual(hh.topics.filter((t) => !paths.includes(t.to)).map((t) => t.id), []);
    assert.ok(findHelp(hh.topics, 'שבת').length > 0 && findHelp(hh.topics, 'שבת קובץ-שאין').length === 0);
    const { ui } = mount('/help');
    fireEvent.change(await ui.findByLabelText(hh.page.search), { target: { value: 'פתיחה' } });
    assert.ok(ui.getByText('למה אין אחוזי פתיחה?'));
    await noAxe(ui.container);
    fireEvent.change(ui.getByLabelText(hh.page.search), { target: { value: 'qqqq' } });
    assert.ok(ui.getAllByText(hh.page.none).length > 0);
  });
  it('reasons are counts; with none asked the owner is told where to turn it on', () => {
    const show = (data: Parameters<typeof Reasons>[0]['data']) => render(<MemoryRouter><Reasons data={data} /></MemoryRouter>);
    const some = show({ asking: true, counts: [{ reason: 'too_many', count: 3 }, { reason: 'other', count: 1 }] });
    assert.ok(some.getByText(ac.reasons.answered(4)) && some.getByText(ac.reasons.words['too_many']!));
    cleanup();
    assert.equal(show({ asking: false, counts: [] }).getByRole('link', { name: ac.reasons.turnOn }).getAttribute('href'), '/settings/removal');
  });
});

describe('a file an editor added', () => {
  const F = { id: 'f1', name: 'קטלוג.pdf', sizeBytes: 10, contentType: null, createdAt: '2026-12-01T00:00:00Z', status: 'active', recipientCount: 0, hasPublicLink: false, driveSource: null, waiting: { addedBy: 'מרים' } };
  const list = { files: [F], total: 1, usage: { bytesUsed: 0, bytesQuota: 1, fileCount: 1, fileCountLimit: 9 }, driveEverConnected: false };
  const detail = { file: { ...F, paths: { publicLink: null, requestAddress: null }, readiness: 'none' }, summary: { recipients: 0, denied: 0, pending: 0 }, driveEverConnected: false };
  const routes = { '/api/files': ok(list), '/api/files/f1': ok(detail), '/api/files/f1/recipients': ok({ summary: detail.summary, rows: [] }), 'POST /api/files/f1/approve': ok({ file: detail.file }) };

  it('the owner sees that it waits and approves it, after a question', async () => {
    const { ui, log } = mount('/files', routes);
    assert.ok((await ui.findAllByText(ac.fileWaiting.chip)).length > 0);   // the table and the phone list
    fireEvent.click(ui.getAllByRole('button', { name: `${ac.fileWaiting.approve}: ${F.name}` })[0]!);
    const dialog = await ui.findByRole('dialog', { name: ac.fileWaiting.approveTitle });
    await noAxe(dialog, { 'heading-order': { enabled: false } });   // every dialog's title is an h3, and this screen has no h2
    assert.equal(calls(log, 'POST', '/api/files/f1/approve').length, 0, 'nothing before the answer');
    // What they are asked about can be read first: saved, not opened in the site.
    const read = within(dialog).getByRole('link', { name: `${ac.fileWaiting.download}: ${F.name}` });
    assert.deepEqual([read.getAttribute('href'), read.hasAttribute('download')], ['/api/files/f1/download', true]);
    fireEvent.click(within(dialog).getByRole('button', { name: ac.fileWaiting.approve }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/files/f1/approve').length, 1));
  });

  it('the editor sees why it cannot be used yet, with no approval, no address and no way into a message', async () => {
    const { ui } = mount('/files/f1', { ...routes, ...editor });
    assert.ok(seen(await ui.findByText(ac.fileWaiting.editor)));
    assert.ok(!seen(ui.queryByRole('button', { name: new RegExp(ac.fileWaiting.approve) })));
    assert.equal(ui.queryAllByRole('link', { name: new RegExp(ac.fileWaiting.download) }).length, 0);
    assert.ok(!seen(ui.queryByRole('link', { name: he.files.addToBroadcast }))); assert.ok(!seen(ui.queryByText(he.files.blockTitle)));
  });
});
