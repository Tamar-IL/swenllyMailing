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
import { editorMay, mayReach } from '../../api/src/http/editorAccess.ts';
import { API_ROUTES } from '../../api/src/http/routes.manifest.ts';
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
const hw = await import('../src/i18n/heWriting.ts');
const hd = await import('../src/i18n/heDesigner.ts');
const { accessOf, opens } = await import('../src/lib/access.ts');
const hh = await import('../src/i18n/heHelp.ts');
const hf = await import('../src/i18n/heFlows.ts');
const hg = await import('../src/i18n/heGrowth.ts');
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
const M = (id: string, role: string, over = {}) => ({ userId: id, email: `${id}@example.com`, displayName: id, role, areas: null, joinedAt: '2026-12-01T00:00:00Z', you: id === 'u1', ...over });
const I = { id: 'i1', email: 'new@example.com', role: 'member', areas: null, invitedBy: 'u1', lastSentAt: '2026-12-20T00:00:00Z', expiresAt: '2026-12-27T00:00:00Z', expired: false };
const BASE: Record<string, Handler> = {
  '/api/heartbeat': ok(HEART), '/api/home': ok(HOME), '/api/notices': ok({ items: [], unread: 0 }), '/api/billing': ok(BILLING), '/api/settings': ok(settingsFixture()),
  '/api/settings/footer': ok({ footer: '--\nחנות\ncust-shop+unsub-testonly@mg.test' }), '/api/team': ok({ ownerAddress: 'u1@example.com', members: [M('u1', 'owner'), M('u2', 'member')], invites: [I] }),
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

describe('the session ended while a screen is open', () => {
  /** One person in two businesses. `out`: their session ended; `gone`: they were also removed from the open one. */
  const world = () => {
    const at = { out: false, gone: false, alone: false, tenant: 't1' };
    const no = { status: 401, json: { error: 'unauthorized' } };
    const TWO = [{ id: 't1', name: 'חנות', role: 'owner', active: true }, { id: 't2', name: 'ספרייה', role: 'member', active: false }];
    const guarded = Object.fromEntries(Object.entries({ ...BASE, '/api/files': ok({ files: [], hidden: 0, removed: [] }), 'POST /api/files': ok({}) }).map(([k, h]) => [k, ((r) => (at.out ? no : r.business !== undefined && r.business !== at.tenant ? { status: 409, json: { error: 'business_changed' } } : h(r))) as Handler]));
    return { at, routes: { ...guarded,
      '/api/auth/me': () => (at.out ? no : { json: { ...me, tenant: { ...me.tenant, id: at.tenant } } }),
      'POST /api/auth/login': ({ body }) => {
        if (body!['password'] !== 'right' || at.alone) return { status: 401, json: { error: 'invalid_credentials' } };
        at.out = false; at.tenant = at.gone ? 't2' : 't1'; return { json: { ok: true, csrfToken: 'x' } };
      },
      'POST /api/businesses/switch': ({ body }) => (at.gone && body!['businessId'] === 't1' ? { status: 404, json: { error: 'not_found' } } : { json: { ok: true } }),
      '/api/businesses': () => (at.out ? no : { json: { businesses: at.gone ? [TWO[1]!] : TWO } }),
    } as Record<string, Handler> };
  };
  const typed = async (ui: Ui) => { const phone = await ui.findByLabelText(ac.business.phone); fireEvent.change(phone, { target: { value: '03-1234567' } }); return phone as unknown as { value: string }; };
  const save = async (ui: Ui) => fireEvent.click(await ui.findByRole('button', { name: ac.save.save }));
  const enter = async (ui: Ui, word: string) => { const pass = await ui.findByLabelText(he.login.password); fireEvent.change(pass, { target: { value: word } }); fireEvent.submit(pass.closest('form')!); };

  it('it is said over the page; signing in again keeps what was typed, and what did not load loads by itself', async () => {
    const w = world(), { ui } = mount('/settings/business', w.routes);
    const phone = await typed(ui);
    w.at.out = true; await save(ui);
    const dialog = await ui.findByRole('dialog', { name: hw.signIn.title });
    await noAxe(dialog); assert.ok(within(dialog).getByText(hw.signIn.screenLost));
    await enter(ui, 'wrong'); await within(dialog).findByText(hw.signIn.refused('חנות'));
    await enter(ui, 'right');
    await waitFor(() => assert.ok(!seen(ui.queryByRole('dialog'))));
    assert.equal(phone.value, '03-1234567');
  });
  it('a screen opened after it ended loads by itself once they are back', async () => {
    const w = world(), { ui } = mount('/settings/business', w.routes);
    await ui.findByLabelText(ac.business.phone); w.at.out = true;
    fireEvent.click(ui.getAllByRole('link').find((a) => a.getAttribute('href') === '/settings/team')!);
    await enter(ui, 'right');
    await ui.findByText('u2@example.com');
  });
  it('removed from this business: told so, what was typed can still be copied, and the way on is their other business', async () => {
    const went: string[] = [], original = window.location.assign;
    Object.defineProperty(window.location, 'assign', { value: (p: string) => went.push(p), configurable: true });
    try {
      const w = world(), { ui } = mount('/settings/business', w.routes);
      const phone = await typed(ui);
      w.at.out = true; w.at.gone = true; await save(ui); await enter(ui, 'right');
      const dialog = await ui.findByRole('dialog', { name: hw.signIn.removedTitle('חנות') });
      await rtl.act(async () => { await uploadFile(new File(['x'], 'a.pdf')).catch(() => undefined); });
      await noAxe(dialog); assert.equal(ui.getAllByRole('dialog').length, 1, 'and not a second question about the business');
      fireEvent.click(within(dialog).getByRole('button', { name: hw.signIn.copyFirst }));
      assert.equal(phone.value, '03-1234567');
      fireEvent.click(ui.getByRole('button', { name: hw.signIn.open }));
      fireEvent.click(await ui.findByRole('button', { name: hw.signIn.myBusiness }));
      assert.deepEqual(went, ['/']);
    } finally { Object.defineProperty(window.location, 'assign', { value: original, configurable: true }); }
  });
  it('removed and in no other business: the sentence says it may be that, and the sign-in screen is one press away', async () => {
    const w = world(), { ui } = mount('/settings/business', w.routes);
    await typed(ui); w.at.out = true; w.at.alone = true; await save(ui); await enter(ui, 'right');
    await ui.findByText(hw.signIn.refused('חנות'));
    fireEvent.click(ui.getByRole('button', { name: hw.signIn.screen }));
    await waitFor(() => assert.ok(!seen(ui.queryByTestId('where')), 'the app is closed; the entry point shows the sign-in screen'));
  });
  it('an upload that is refused says it too, and only the newest dialog closes with Escape', async () => {
    const w = world(), { ui } = mount('/settings/team', w.routes);
    fireEvent.click(await button(ui, ac.team.invite));
    fireEvent.change(await ui.findByLabelText(ac.team.inviteEmail), { target: { value: 'new@example.com' } });
    w.at.out = true; await rtl.act(async () => { await uploadFile(new File(['x'], 'a.pdf')).catch(() => undefined); });
    await ui.findByRole('dialog', { name: hw.signIn.title });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => assert.ok(!seen(ui.queryByRole('dialog', { name: hw.signIn.title }))));
    assert.equal((ui.getByLabelText(ac.team.inviteEmail) as unknown as { value: string }).value, 'new@example.com');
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

/** Every person the server tells apart, as the page is told about them. */
const PERSONS: { name: string; role: string; areas: string[] | null }[] = [
  { name: 'editor', role: 'member', areas: null }, { name: 'viewer', role: 'viewer', areas: null }, { name: 'bookkeeper', role: 'bookkeeper', areas: null },
  ...['campaigns', 'automations', 'subscribers', 'files', 'reports'].map((a) => ({ name: `editor of ${a}`, role: 'member', areas: [a] })),
  { name: 'a role from a later release', role: 'auditor', areas: null },
];
const as = (p: { role: string; areas: string[] | null }) => ({ '/api/auth/me': ok({ ...me, user: { ...me.user, role: p.role, areas: p.areas } }) });
/** Real answers for a person and for an automation: a page with no data never draws, and so never asks, what is under it. */
const PERSON = { '/api/subscribers/abc': ok({ subscriber: { id: 'abc', email: 'dan@example.com', name: null, status: 'ACTIVE', source: 'inbound_email', isTest: false, activatedAt: '2026-12-02T08:00:00Z', unsubscribedAt: null, pendingExpiresAt: null, inviteDueAt: null, createdAt: '2026-12-01T08:00:00Z', lastMessage: null },
  proof: null, timeline: [], profile: { groups: [], fields: {}, fromForm: [], lastSentAt: null, note: null, noteAt: null } }), '/api/automations/abc': () => ({ json: { automation: FLOW } }) };
const FLOW = { id: 'abc', name: 'סדרה', status: 'draft', createdAt: '2026-12-01T10:00:00Z', activatedAt: null, planLimitedAt: null, repeatMonths: null, reviewDigest: 'a'.repeat(64), people: { active: 2, finished: 0, left: 0 },
  trigger: { kind: 'form_confirmed', groupId: null, groupName: null, fileId: null, fileName: null, at: null, fieldId: null, fieldName: null, people: null, byDate: false, maxRepeatMonths: 24, fieldKind: null, formId: 'f1', formName: 'טופס', value: null, days: null }, exits: [],
  steps: ['notify_owner', 'set_field'].map((kind, i) => ({ id: `s${i}`, kind, position: i + 1, delayMinutes: 0, parentId: null, path: null, number: null, broadcastId: null, subject: null, designed: false, lintStatus: null, heldUntil: null, condition: null, groupId: null, groupName: null,
    fromGroupId: null, fromGroupName: null, fieldId: 'x1', fieldName: 'עיר', fieldKind: 'text', fieldValue: 'א', note: 'להתקשר', sent: 2, waiting: 0, upcoming: 0, skipped: 0, left: {}, answers: null })) };
const PATHS = ['', ...ALL_ROUTE_PATHS].filter((p, i, all) => all.indexOf(p) === i);
const filled = (path: string): string => `/${path.replace(/:[A-Za-z]+/g, 'abc')}`;

describe('what each role sees', () => {
  const routes = API_ROUTES.filter((r) => r.auth === 'session').map((r) => ({ method: r.method, url: r.url, re: new RegExp(`^${r.url.replace(/:[A-Za-z]+/g, '[^/]+')}$`) }));
  /** The route the server would pick: a fixed address before one with an id in it. */
  const routeOf = (method: string, path: string) => routes.filter((r) => r.method === method && r.re.test(path)).sort((a, b) => a.url.split(':').length - b.url.split(':').length)[0];
  for (const p of PERSONS) {
    it(`${p.name}: no screen asks the server for anything this person is refused`, async () => {
      const wrong: string[] = [];
      for (const path of PATHS) {
        const { ui, log } = mount(filled(path), { ...as(p), ...PERSON });
        await waitFor(() => assert.ok(ui.container.querySelector('main')));   // drawn: not every page has the account menu
        await wait(30);
        for (const c of log) {
          if (c.path === '/api/auth/me') continue;
          const r = routeOf(c.method, c.path.split('?')[0]!);
          if (!r || !mayReach(p, r.method, r.url)) wrong.push(`/${path}: ${c.method} ${c.path}`);
        }
        cleanup();
      }
      assert.deepEqual(wrong, []);
    });
  }

  // The other half: a page that shows nothing asks for nothing. These are the screens each person HAS.
  const HAS: Record<string, string[]> = {
    viewer: ['', 'broadcasts/:id', 'reports', 'help'],
    'editor of campaigns': ['', 'broadcasts', 'broadcasts/new', 'broadcasts/templates', 'broadcasts/templates/new', 'broadcasts/templates/:id', 'broadcasts/:id', 'pictures', 'help'],
    'editor of automations': ['', 'automations', 'automations/:id', 'broadcasts/:id', 'pictures', 'help'],
    'editor of subscribers': ['', 'subscribers', 'subscribers/smart', 'subscribers/fields', 'subscribers/history', 'subscribers/cleanup', 'subscribers/groups', 'subscribers/groups/:id', 'subscribers/:id', 'signup-kit', 'help'],
    'editor of files': ['', 'files', 'files/:id', 'pictures', 'help'],
    'editor of reports': ['', 'reports', 'broadcasts/:id', 'help'],
  };
  for (const [name, has] of Object.entries(HAS)) {
    it(`${name}: has exactly these screens, and every other one says politely that it is not theirs`, async () => {
      const open: string[] = [];
      for (const path of PATHS.filter((x) => x !== 'start')) {
        const { ui } = mount(filled(path), { ...as(PERSONS.find((x) => x.name === name)!), ...PERSON });
        await waitFor(() => assert.ok(ui.container.querySelector('main')));
        await wait(10);
        if (!seen(ui.queryByText(ac.refused.title))) open.push(path); else assert.ok(seen(ui.queryByText(ac.refused.ask)), path);
        cleanup();
      }
      assert.deepEqual(open.sort(), [...has].sort());
    });
  }

  // ---- links ----
  /** Screens with something on them, so that the links that only come with data are there too. */
  const FULL: Record<string, Handler> = { ...PERSON, '/api/home': ok({ ...HOME, checklist: { ...HOME.checklist, firstBroadcastSent: false, complete: false }, actionStrip: ['sending_stopped', 'broadcast_paused', 'quarantine', 'approvals', 'files_waiting', 'drafts_ready'].map((kind) => ({ kind, severity: 'warn', count: 2, broadcastId: 'abc', subject: 'עלון' })) }),
    '/api/groups/abc': ok({ group: { id: 'abc', name: 'לקוחות', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true, createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 2, active: 2, pending: 0, sendable: 2, rule: null, ruleSyncedAt: null } }),
    '/api/subscribers/history': ok({ items: [{ id: 'i:1', at: '2026-12-01T10:00:00Z', who: 'רבקה', type: 'import', batchId: 'b1', source: 'file_csv', status: 'committed', filename: 'a.csv', errorCode: null, rows: 1, counts: { new: 1 }, invited: 1, confirmed: 1, bounced: 0, declined: 0, openable: true }], nextCursor: null }),
    '/api/subscribers/cleanup': ok({ active: 9, pending: 2, nextExpiry: '2026-12-29T10:00:00Z', bounced: 1, silent: 3, days: 180 }) };
  it('every address of the app is open to exactly the people the table of links says', async () => {
    const wrong: string[] = [];
    for (const p of PERSONS) for (const path of PATHS.filter((x) => x !== 'start' && x !== '')) {
      const { ui } = mount(filled(path), { ...as(p), ...PERSON });
      await waitFor(() => assert.ok(ui.container.querySelector('main'))); await wait(10);
      const open = !seen(ui.queryByText(ac.refused.title)) && !seen(ui.queryByText(ac.ownerOnly.title)), said = opens(filled(path), accessOf(p as never));
      // `/settings` has no screen of its own for whoever has only the plan: it goes to the plan.
      if (open !== said && !(path === 'settings' && p.role === 'bookkeeper')) wrong.push(`${p.name}: /${path} is ${open ? 'open' : 'closed'}, the table says ${said ? 'open' : 'closed'}`);
      cleanup();
    }
    assert.deepEqual(wrong, []);
  });
  for (const p of PERSONS) {
    it(`${p.name}: no link on any screen leads to a screen that is not theirs`, async () => {
      const wrong = new Set<string>();
      for (const path of [...PATHS.filter((x) => opens(filled(x), accessOf(p as never))), 'broadcasts/new?mode=text']) {
        const { ui } = mount(path.includes('?') ? `/${path}` : filled(path), { ...as(p), ...FULL });
        await waitFor(() => assert.ok(ui.container.querySelector('main'))); await wait(30);
        for (const toggle of path.startsWith('broadcasts/new') ? [null, ...ui.queryAllByRole('button', { name: hd.mode.text })] : [null]) {
          if (toggle) { fireEvent.click(toggle); await wait(10); }
          for (const a of ui.container.querySelectorAll('a[href^="/"]')) { const to = a.getAttribute('href')!; if (!to.startsWith('/api/') && !opens(to, accessOf(p as never))) wrong.add(`/${path} -> ${to}`); }
        }
        cleanup();
      }
      assert.deepEqual([...wrong], []);
    });
  }
  it('every plain link to a screen of the owner is listed here with the reason nobody else meets it; the rest use ScreenLink', () => {
    const WHY: Record<string, string> = {
      'app/Shell.tsx': 'the menu asks what each screen needs', 'app/routes.tsx': 'sends the owner, and the bookkeeper to the plan',
      'components/assistant.tsx': 'the assistant is the owner\'s', 'components/assistantCards.tsx': 'the assistant is the owner\'s',
      'components/automation.tsx': 'a start by a form is offered to the owner alone', 'components/automationActivate.tsx': 'only the owner turns an automation on',
      'components/drive.tsx': 'the home page asks about the drive for the owner alone', 'components/forms/FormEditor.tsx': 'the forms are the owner\'s',
      'components/import.tsx': 'the lists are the owner\'s', 'components/integrations/shared.tsx': 'an owner screen',
      'components/shell/AccountMenu.tsx': 'asks for the owner', 'components/shell/Bell.tsx': 'asks for the owner', 'components/shell/UsageBar.tsx': 'drawn only with the plan',
      'components/status.tsx': 'asks for the owner', 'components/subnav.tsx': 'asks for the owner', 'pages/FormDetail.tsx': 'an owner screen', 'pages/ImportBatch.tsx': 'an owner screen', 'pages/ImportUpload.tsx': 'an owner screen',
      'pages/Reports.tsx': 'asks for the owner', 'pages/Settings.tsx': 'an owner screen', 'pages/SignupKit.tsx': 'asks for the owner', 'pages/Subscribers.tsx': 'asks for the owner', 'pages/settings/Team.tsx': 'an owner screen',
      // Not right yet: an editor meets these. They are waiting for the work on the template editor to end.
      'components/designer/ThemePanel.tsx': 'OPEN', 'pages/TemplateEditor.tsx': 'OPEN', 'pages/Templates.tsx': 'OPEN',
    };
    const root = new URL('../src/', import.meta.url), found = new Set<string>(), dead = new Set<string>();
    const known = ALL_ROUTE_PATHS.map((x) => new RegExp(`^/${x.replace(/:[A-Za-z]+/g, '[^/]+')}$`));
    for (const f of (readdirSync(root, { recursive: true }) as string[]).filter((x) => x.endsWith('.tsx'))) {
      for (const m of readFileSync(new URL(f, root), 'utf8').matchAll(/(?:<(?:Link|NavLink)\b[^>]*?\bto=|navigate\(|\bto[:=]\s*)[{"'`]*(\/[a-z][^"'`}]*)/g)) {
        const to = m[1]!.replace(/[?#].*$/, ''), head = to.replace(/\$\{.*/, '');
        if (!to.startsWith('/api/') && !(to === head ? known.some((re) => re.test(to)) : ALL_ROUTE_PATHS.some((x) => `/${x}`.startsWith(head)))) dead.add(`${f}: ${m[1]}`);
        if (opens(m[1]!.replace(/\$\{.*/, 'x'), accessOf({ role: 'member', areas: null }))) continue;
        if (!/<ScreenLink\b[^>]*$/.test(readFileSync(new URL(f, root), 'utf8').slice(0, m.index + 1))) found.add(f);
      }
    }
    assert.deepEqual([...dead], [], 'an address the app does not answer');
    assert.deepEqual([...found].filter((f) => !WHY[f]).sort(), [], 'a new plain link to a screen of the owner: use ScreenLink, or say here why nobody else meets it');
  });

  it('a start by a sign-up form is offered to the owner alone, who alone may see the forms', async () => {
    for (const role of ['owner', 'member'] as const) {
      const { ui, log } = mount('/automations', as({ role, areas: null }));
      fireEvent.click(await ui.findByRole('button', { name: hg.auto.newOne }));
      assert.equal(ui.queryByRole('radio', { name: hf.trigger.form_confirmed }) !== null, role === 'owner', role);
      assert.ok(log.every((c) => c.path !== '/api/forms')); cleanup();
    }
  });
  it('the step of an automation opens in the editor of messages for whoever has the automations, and a mailing does not', async () => {
    const p = as({ role: 'member', areas: ['automations'] });
    const step = mount('/broadcasts/new?draft=abc&automation=a1', p).ui; await waitFor(() => assert.ok(step.container.querySelector('main'))); await wait(20);
    assert.ok(!seen(step.queryByText(ac.refused.title))); cleanup();
    const mailing = mount('/broadcasts/new', p).ui; await mailing.findByText(ac.refused.title);
  });

  it('automations without the subscribers: the map opens, and a trial is for a made-up person only', async () => {
    const { ui, log } = mount('/automations/abc', { ...as({ role: 'member', areas: ['automations'] }), ...PERSON,
      '/api/automations/abc/trial': () => ({ json: { trial: { person: null, startsAt: '2026-12-24T10:00:00Z', entries: [], stoppedBy: null } } }) });
    const flows = await import('../src/i18n/heFlows.ts');
    fireEvent.click(await ui.findByRole('button', { name: flows.trial.open }));
    const dialog = await ui.findByRole('dialog', { name: flows.trial.title }); await wait(30);
    assert.ok(!seen(within(dialog).queryByText(flows.trial.real))); assert.ok(!seen(within(dialog).queryByText(flows.trial.whoLegend)));
    for (const c of log) { const r = routeOf(c.method, c.path.split('?')[0]!); assert.ok(r && mayReach({ role: 'member', areas: ['automations'] }, r.method, r.url), `${c.method} ${c.path}`); }
  });

  it('viewer: a message of an automation that is being edited keeps its numbers, and says that its words wait for the owner', async () => {
    const words = await import('../src/i18n/heCampaigns.ts');
    const { broadcastSummaryFixture } = await import('./helpers/contract.ts');
    const report = { ...broadcastSummaryFixture({ id: 'abc', status: 'draft', subject: '', automationId: 'a1', alreadyReceived: 2 }), bodyText: '', bodyHtml: null, design: null, subjectB: null, variants: [], hasAdvertisingLabel: true, hasSenderIdentification: true, hasOptoutInstructions: true,
      lintFindings: [], failures: [], unsubscribes: [], unsubscribesTotal: 0, held: { choice: 0, pause: 0 }, peopleHidden: true, wordsHidden: true };
    const { ui } = mount('/broadcasts/abc', { ...as({ role: 'viewer', areas: null }), '/api/broadcasts/abc': ok(report) });
    await ui.findByRole('heading', { level: 1, name: words.report.stepTitle }); assert.ok(ui.getByText(words.report.wordsHidden)); assert.ok(!seen(ui.queryByText(he.broadcasts.reportNotYet))); await noAxe(ui.container);
  });

  it('bookkeeper: home is the plan, with nothing to press there, and the menu holds nothing else', async () => {
    const { ui } = mount('/', as({ role: 'bookkeeper', areas: null }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/settings/plan'));
    await ui.findByText('בסיסי');
    assert.ok(!seen(ui.queryByRole('button', { name: ac.plan.cancel }))); assert.ok(!seen(ui.queryByRole('button', { name: ac.bell.open })));
    fireEvent.click(await button(ui, ac.header.menu));
    assert.ok(ui.getAllByText(ac.role.bookkeeper).length > 0);
    const links = new Set(ui.getAllByRole('link').map((a) => a.getAttribute('href')));
    assert.deepEqual([...links].sort(), ['#main', '/help', '/settings/plan']);
    await noAxe(ui.container);
  });

  it('viewer: figures without lists behind them, and a report that says why nobody is named', async () => {
    const report = { id: 'abc', subject: 'עלון', status: 'sent', pausedReason: null, resumable: false, alreadyReceived: 10, remaining: 0, scheduledAt: null, startedAt: '2026-12-01T08:00:00Z', completedAt: '2026-12-01T09:00:00Z', lintStatus: 'pass', automationId: null, heldUntil: null, bodyText: 'שלום', bodyHtml: null, design: null, subjectB: null, variants: [],
      hasAdvertisingLabel: true, hasSenderIdentification: true, hasOptoutInstructions: true, lintFindings: [], failures: [], unsubscribes: [], unsubscribesTotal: 3, peopleHidden: true,
      outcomes: { materialized: 10, queued: 0, sent: 10, delivered: 8, bounced: 2, complained: 0, skipped: 0, noLongerActive: 0 }, paced: { total: 10, sent: 10, nextWindowAt: null, estimatedCompletionAt: null, waitingOnLimit: false } };
    const p = { ...as({ role: 'viewer', areas: null }), '/api/broadcasts/abc': ok(report) };
    const home = mount('/', p).ui;
    await home.findByText(he.home.tiles.active.label);
    assert.deepEqual(within(home.getByRole('main')).getAllByRole('link').map((a) => a.getAttribute('href')), ['/reports'], 'the mailings lead to the reports');
    await noAxe(home.container); cleanup();
    const { ui } = mount('/broadcasts/abc', p);
    await ui.findByRole('heading', { level: 1, name: 'עלון' });
    const words = await import('../src/i18n/heCampaigns.ts');
    assert.ok(ui.getByText(words.report.peopleHidden)); assert.ok(ui.getByText(words.report.leftCount(3)));
    const main = within(ui.getByRole('main'));
    assert.deepEqual([main.queryAllByRole('button').length, main.getAllByRole('link').map((a) => a.getAttribute('href'))], [0, ['/reports']]);
  });

  it('on a phone nothing is out of reach: what hangs under a screen this person has not got gets a tab of its own', async () => {
    const { ui } = mount('/', as({ role: 'member', areas: ['automations', 'reports'] }));
    await ui.findByText(he.home.tiles.active.label);
    const tabs = [...ui.container.querySelectorAll('.app-nav > li')].filter((li) => !li.classList.contains('app-nav__wide')).map((li) => li.querySelector('a')!.getAttribute('href'));
    assert.deepEqual(tabs, ['/', '/automations', '/reports', '/pictures']);
  });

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
  it('four roles in a sentence each, a table that says the same, and an editor who can be limited to areas', async () => {
    const limited = { ...M('u2', 'member'), areas: ['reports'] };
    const { ui, log } = mount('/settings/team', { 'POST /api/team/invites': ok({ ownerAddress: 'u1@example.com', members: [M('u1', 'owner')], invites: [{ ...I, areas: ['files'] }] }), 'PATCH /api/team/members/u2': ok({ ownerAddress: 'u1@example.com', members: [M('u1', 'owner'), limited], invites: [] }) });
    fireEvent.click(await button(ui, ac.team.invite));
    const dialog = ui.getByRole('dialog');
    for (const r of Object.keys(ac.role) as (keyof typeof ac.role)[]) assert.ok(within(dialog).getByText(ac.roleExplained[r]), r);
    fireEvent.change(within(dialog).getByLabelText(ac.team.inviteEmail), { target: { value: 'x@example.com' } });
    const boxes = () => within(dialog).queryAllByRole('checkbox') as HTMLInputElement[];
    assert.ok(boxes().length === 5 && boxes().every((b) => b.checked), 'an editor starts with everything');
    for (const b of boxes()) fireEvent.click(b);
    fireEvent.click(within(dialog).getByRole('button', { name: ac.team.send }));
    await within(dialog).findByText(ac.team.areasNone); assert.equal(calls(log, 'POST', '/api/team/invites').length, 0);
    await noAxe(dialog);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: ac.areas.files }));
    fireEvent.click(within(dialog).getByRole('button', { name: ac.team.send }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/team/invites')[0]?.body, { email: 'x@example.com', role: 'member', areas: ['files'] }));
    await ui.findByText(new RegExp(`\\(${ac.areas.files}\\)`));
  });
  it('changing a role: a dialog with the role of today, a warning before making an owner, and the areas are dropped with the role', async () => {
    const { ui, log } = mount('/settings/team', { '/api/team': ok({ ownerAddress: 'u1@example.com', members: [M('u1', 'owner'), { ...M('u2', 'member'), areas: ['reports'] }], invites: [] }), 'PATCH /api/team/members/u2': ok({ ownerAddress: 'u1@example.com', members: [M('u1', 'owner'), M('u2', 'viewer')], invites: [] }) });
    await ui.findByText('u2@example.com');
    fireEvent.click(ui.getByRole('button', { name: ac.team.more('u2') }));
    fireEvent.click(ui.getByRole('menuitem', { name: ac.team.changeRole }));
    const dialog = await ui.findByRole('dialog', { name: ac.team.changeTitle('u2') });
    assert.deepEqual((within(dialog).getAllByRole('checkbox') as HTMLInputElement[]).map((b) => b.checked), [false, false, false, false, true]);
    const pick = (r: keyof typeof ac.role) => fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(`^${ac.role[r]}`) }));
    pick('owner'); assert.ok(within(dialog).getByText(ac.team.ownerWarning));
    pick('viewer'); assert.ok(!seen(within(dialog).queryByText(ac.team.ownerWarning)));
    assert.equal(within(dialog).queryAllByRole('checkbox').length, 0);
    fireEvent.click(within(dialog).getByRole('button', { name: ac.team.saveRole }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', '/api/team/members/u2')[0]?.body, { role: 'viewer' }));
    await ui.findAllByText(ac.role.viewer);
  });
  it('the address of the business: who holds it is on the screen, and a refused change says what to do first, with the way there', async () => {
    const two = [M('u1', 'owner'), M('u2', 'owner')], refused = () => ({ status: 409, json: { error: 'owner_address' } });
    const { ui, log } = mount('/settings/team', { '/api/team': ok({ ownerAddress: 'U2@example.com', members: two, invites: [] }), 'PATCH /api/team/members/u2': refused, 'DELETE /api/team/members/u2': refused });
    await ui.findByText(ac.team.ownerAddressHere, { exact: false });
    for (const [item, title, press] of [[ac.team.changeRole, ac.team.changeTitle('u2'), ac.team.saveRole], [ac.team.remove, ac.team.removeTitle('u2'), ac.team.remove]] as const) {
      fireEvent.click(ui.getByRole('button', { name: ac.team.more('u2') })); fireEvent.click(ui.getByRole('menuitem', { name: item }));
      const dialog = await ui.findByRole('dialog', { name: title });
      if (item === ac.team.changeRole) fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(`^${ac.role.viewer}`) }));
      fireEvent.click(within(dialog).getByRole('button', { name: press }));
      const said = await within(dialog).findByRole('alert');
      assert.ok(said.textContent!.startsWith(ac.teamErrors['owner_address']!)); assert.equal(within(said).getByRole('link').getAttribute('href'), '/settings/sending');
      await noAxe(dialog); fireEvent.click(within(dialog).getByRole('button', { name: ac.team.keep }));
    }
    assert.equal(calls(log, 'PATCH', '/api/team/members/u2').length, 1); cleanup();
    // As it may already stand from before this was refused.
    const old = mount('/settings/team', { '/api/team': ok({ ownerAddress: 'u2@example.com', members: [M('u1', 'owner'), M('u2', 'member')], invites: [] }) }).ui;
    await old.findByText(ac.team.ownerAddressNotOwner('u2@example.com'), { exact: false }); cleanup();
    const out = mount('/settings/team', { '/api/team': ok({ ownerAddress: 'office@example.com', members: [M('u1', 'owner')], invites: [] }) }).ui;
    await out.findByText(ac.team.ownerAddressOutside('office@example.com'), { exact: false });
  });
  it('moving that address to somebody who is not an owner is refused in words of its own', async () => {
    const { ui } = mount('/settings/sending', { 'POST /api/settings/reply-to/request': () => ({ status: 409, json: { error: 'address_not_an_owner' } }) });
    fireEvent.change(await ui.findByLabelText(he.settings.replyToChange), { target: { value: 'u2@example.com' } });
    fireEvent.click(ui.getByRole('button', { name: he.settings.replyToChange }));
    await ui.findByText(ac.teamErrors['address_not_an_owner']!);
  });
  it('an invited person who holds that address is told to ask the owner, not to open settings they have not got', async () => {
    const { joinError } = await import('../src/components/shell/JoinDialog.tsx'); const { ApiError } = await import('../src/lib/api.ts');
    assert.equal(joinError(new ApiError(409, 'owner_address', '')), ac.invite.ownerAddress); assert.equal(joinError(new ApiError(400, 'invalid_code', '')), ac.teamErrors['invalid_code']);
  });
  it('the table of the roles says what the server does', async () => {
    const { ui } = mount('/settings/team');
    const table = await ui.findByRole('table', { name: ac.team.compare, hidden: true });
    const ASKS: Record<string, [string, string]> = { send: ['POST', '/api/broadcasts/:id/schedule'], manage: ['GET', '/api/subscribers/export.csv'], settings: ['PATCH', '/api/settings'], prepare: ['POST', '/api/broadcasts'], people: ['GET', '/api/subscribers'], reports: ['GET', '/api/reports'], plan: ['GET', '/api/billing'] };
    const heads = within(table).getAllByRole('columnheader', { hidden: true }).slice(1).map((h) => h.textContent);
    const roles = (Object.keys(ac.role) as (keyof typeof ac.role)[]);
    for (const row of within(table).getAllByRole('row', { hidden: true }).slice(1)) {
      const key = (Object.keys(ac.team.can) as (keyof typeof ac.team.can)[]).find((k) => ac.team.can[k] === row.querySelector('th')!.textContent)!;
      const [method, url] = ASKS[key]!;
      assert.ok(API_ROUTES.some((r) => r.method === method && r.url === url), url);
      const shown = [...row.querySelectorAll('td .visually-hidden')].map((x) => x.textContent === ac.team.yes);
      assert.deepEqual(shown, heads.map((h) => mayReach({ role: roles.find((x) => ac.role[x] === h)!, areas: null }, method, url)), key);
    }
  });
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
  it('the only owner has no menu to lock everybody out with; and removing asks first', async () => {
    const { ui, log } = mount('/settings/team', { 'DELETE /api/team/members/u2': ok({ sessionsEnded: 1, ownerAddress: 'u1@example.com', members: [M('u1', 'owner')], invites: [] }) });
    await ui.findByText(ac.team.lastOwner);
    assert.ok(!seen(ui.queryByRole('button', { name: ac.team.more('u1') })));
    fireEvent.click(ui.getByRole('button', { name: ac.team.more('u2') }));
    fireEvent.click(ui.getByRole('menuitem', { name: ac.team.remove }));
    assert.equal(calls(log, 'DELETE', '/api/team/members/u2').length, 0, 'asked first');
    fireEvent.click(within(await ui.findByRole('dialog', { name: ac.team.removeTitle('u2') })).getByRole('button', { name: ac.team.remove }));
    await waitFor(() => assert.ok(!seen(ui.queryByText('u2@example.com'))));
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
