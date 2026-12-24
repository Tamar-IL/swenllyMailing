/** Integrations (keys, webhooks, the guide) and the reports screen: what the owner sees, what is sent, and that it is usable without a mouse. */
import { rtl, React, router, hooks, installFetch, calls, me } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';

const { render, cleanup, waitFor, fireEvent, within } = rtl;
const { MemoryRouter, Routes, Route } = router;
const { IntegrationsScreen } = await import('../src/pages/Integrations.tsx');
const { WebhooksScreen } = await import('../src/pages/Webhooks.tsx');
const { ApiDocsScreen, CODES, ROUTES } = await import('../src/pages/ApiDocs.tsx');
const { ReportsScreen } = await import('../src/pages/Reports.tsx');
const { compare, readRange, share, bucketLabel, tickLabel } = await import('../src/lib/reports.ts');
const t = await import('../src/i18n/heIntegrations.ts');
const d = await import('../src/i18n/heApiDocs.ts');
const r = await import('../src/i18n/heReports.ts');
// React reads the pressed button of a form through FormData, which has to be the DOM's own here.
Object.defineProperty(globalThis, 'FormData', { value: (globalThis.window as unknown as { FormData: unknown }).FormData, configurable: true });
type Report = import('../src/lib/reports.ts').Report;

const SignedIn = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider><MemoryRouter initialEntries={[path]}><SignedIn><Routes>
    <Route path="integrations" element={<IntegrationsScreen />} /><Route path="integrations/webhooks" element={<WebhooksScreen />} />
    <Route path="integrations/api-docs" element={<ApiDocsScreen />} /><Route path="reports" element={<ReportsScreen />} />
  </Routes></SignedIn></MemoryRouter></hooks.AuthProvider></hooks.ToastProvider>);
async function noAxeViolations(node: Element) {
  const res = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).slice(0, 2).join(' | ')}`), []);
}
afterEach(() => cleanup());
const none = (x: Element | null, why: string) => assert.equal(x === null, true, why);

const KEY = { id: 'k1', name: 'החנות', hint: 'swk_abcd…', scopes: ['read', 'subscribers'], state: 'active', createdAt: '2026-06-01T08:00:00Z', createdBy: 'רבקה', expiresAt: null, lastUsedAt: null, revokedAt: null };
const OPEN = { pausedAt: null, pausedReason: null, usedToday: 12, roomToday: 140 };
const keyList = (keys: unknown[], invites: unknown = OPEN) => ({ keys, max: 10, expiryDays: [30, 90, 365], baseUrl: 'https://app.example/api/v1', invites });
const SECRET = 'swk_abcdefghijklmnop_SECRETSECRETSECRET';

describe('API keys', () => {
  it('creates a key, shows it once, and does not let it be closed by accident', async () => {
    let made = false;
    const log = installFetch({ 'GET /api/api-keys': () => ({ json: keyList(made ? [KEY] : []) }), 'POST /api/api-keys': () => { made = true; return { json: { key: KEY, secret: SECRET } }; } });
    const ui = mount('/integrations');
    fireEvent.click(await ui.findByRole('button', { name: t.keys.create }));
    const form = ui.getByRole('dialog', { name: t.keys.createTitle });
    fireEvent.click(within(form).getByRole('button', { name: t.keys.createGo }));
    within(form).getByText(t.errors['name_required']!);
    fireEvent.change(within(form).getByLabelText(t.keys.nameLabel), { target: { value: 'החנות' } });
    const read = within(form).getByRole('checkbox', { name: new RegExp(`^${t.keys.scope.read}`) }) as HTMLInputElement;
    assert.deepEqual([read.checked, read.disabled], [true, true]);
    fireEvent.click(within(form).getByRole('checkbox', { name: new RegExp(`^${t.keys.scope.subscribers}`) }));
    await noAxeViolations(ui.container);
    fireEvent.click(within(form).getByRole('button', { name: t.keys.createGo }));
    const once = await ui.findByRole('dialog', { name: t.keys.secretTitle });
    assert.deepEqual(calls(log, 'POST', '/api/api-keys')[0]!.body, { name: 'החנות', scopes: ['read', 'subscribers'], expiresInDays: 365 });
    within(once).getByText(SECRET);
    await noAxeViolations(ui.container);
    fireEvent.click(within(once).getByRole('button', { name: t.keys.secretDone }));
    within(once).getByText(t.keys.secretSure);
    fireEvent.click(within(once).getByRole('button', { name: t.keys.secretDone }));
    await waitFor(() => none(ui.queryByRole('dialog'), 'the dialog is still open'));
    assert.ok(!ui.container.textContent!.includes(SECRET));
  });

  it('says why invitations were stopped, and lets the owner start them again', async () => {
    let paused = true;
    const log = installFetch({ 'GET /api/api-keys': () => ({ json: keyList([KEY], paused ? { ...OPEN, pausedAt: '2026-06-02T09:00:00Z', pausedReason: 'complaints' } : OPEN) }), 'POST /api/api-keys/invites/resume': () => { paused = false; return { json: { ok: true } }; } });
    const ui = mount('/integrations');
    const go = await ui.findByRole('button', { name: t.keys.invitesResume });
    assert.ok(ui.container.textContent!.includes(t.keys.invitesWhy['complaints']!) && ui.container.textContent!.includes(t.keys.invitesToday(12, 140)));
    await noAxeViolations(ui.container);
    fireEvent.click(go);
    await waitFor(() => none(ui.queryByRole('button', { name: t.keys.invitesResume }), 'the notice is gone'));
    assert.equal(calls(log, 'POST', '/api/api-keys/invites/resume').length, 1);
  });

  it('revokes only after a question that names the key, and lists ended keys apart', async () => {
    const log = installFetch({ 'GET /api/api-keys': () => ({ json: keyList([KEY, { ...KEY, id: 'k2', name: 'ישן', state: 'expired' }]) }), 'POST /api/api-keys/k1/revoke': () => ({ json: { ok: true } }) });
    const ui = mount('/integrations');
    // Once in the table, once in the phone's stacked rows.
    fireEvent.click((await ui.findAllByRole('button', { name: t.keys.revokeOf('החנות') }))[0]!);
    const ask = ui.getByRole('dialog', { name: t.keys.revokeTitle('החנות') });
    assert.equal(calls(log, 'POST', '/api/api-keys/k1/revoke').length, 0);
    assert.equal(document.activeElement?.textContent, t.keys.revokeCancel, 'the safe answer has the focus');
    fireEvent.click(within(ask).getByRole('button', { name: t.keys.revokeGo }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/api-keys/k1/revoke').length, 1));
    none(ui.queryByText('ישן'), 'an ended key is listed among the live ones');
    fireEvent.click(ui.getByRole('button', { name: t.keys.endedShow(1) }));
    assert.ok(ui.getAllByText('ישן').length > 0);
    await noAxeViolations(ui.container);
  });

  it('a member sees why there is nothing here, and nothing is asked of the server', async () => {
    const log = installFetch({ '/api/auth/me': () => ({ json: { ...me, user: { ...me.user, role: 'member' } } }) });
    for (const p of ['/integrations', '/integrations/webhooks', '/integrations/api-docs']) { const ui = mount(p); await ui.findByText(t.common.ownerOnly); cleanup(); }
    assert.equal(log.some((c) => c.path.includes('api-keys') || c.path.includes('webhooks')), false);
  });

  it('a failed load can be tried again', async () => {
    installFetch({ 'GET /api/api-keys': () => ({ status: 500, json: { error: 'x' } }) });
    const ui = mount('/integrations');
    await ui.findByRole('button', { name: t.common.retry });
  });
});

const HOOK = { id: 'w1', url: 'https://crm.example.co.il/in', events: ['subscriber.joined'], status: 'active', pausedReason: null, pausedAt: null, failing: false, lastSuccessAt: '2026-06-01T08:00:00Z', lastFailureAt: null, lastError: null, createdAt: '2026-06-01T08:00:00Z', previousSecretUntil: null };
const EVENTS = Object.keys(t.hooks.event);
const hookList = (endpoints: unknown[]) => ({ endpoints, max: 5, events: EVENTS });

describe('webhooks', () => {
  it('adds an address, puts the server\'s refusal beside the field, then shows the secret once', async () => {
    let tries = 0;
    const log = installFetch({
      'GET /api/webhooks': () => ({ json: hookList([]) }),
      'POST /api/webhooks': () => (++tries === 1 ? { status: 400, json: { error: 'url_private' } } : { json: { endpoint: HOOK, secret: 'whsec_once' } }),
    });
    const ui = mount('/integrations/webhooks');
    fireEvent.click(await ui.findByRole('button', { name: t.hooks.create }));
    const field = ui.getByLabelText(t.hooks.urlLabel);
    fireEvent.change(field, { target: { value: 'https://10.0.0.1/' } });
    fireEvent.click(ui.getByRole('button', { name: t.hooks.createGo }));
    await ui.findByText(t.errors['url_private']!);
    assert.equal(ui.getByLabelText(t.hooks.urlLabel).getAttribute('aria-invalid'), 'true');
    await noAxeViolations(ui.container);
    fireEvent.change(field, { target: { value: HOOK.url } });
    fireEvent.click(ui.getByRole('button', { name: t.hooks.createGo }));
    await ui.findByText('whsec_once');
    assert.deepEqual(calls(log, 'POST', '/api/webhooks')[1]!.body, { url: HOOK.url, events: ['subscriber.joined', 'subscriber.unsubscribed'] });
  });

  it('a stopped address says why and offers to start again; the log has words for every result', async () => {
    const row = { event: 'subscriber.joined', at: '2026-06-01T08:00:00Z', test: false, lastAttemptAt: null, nextAttemptAt: null, durationMs: 3 };
    const log = installFetch({
      'GET /api/webhooks': () => ({ json: hookList([{ ...HOOK, status: 'paused', pausedReason: 'failures', lastFailureAt: '2026-06-02T08:00:00Z', lastError: 'timeout' }]) }),
      'POST /api/webhooks/w1/resume': () => ({ json: { endpoint: HOOK } }),
      'GET /api/webhooks/w1/deliveries': ({ path }) => ({ json: path.includes('cursor') ? { rows: [{ ...row, id: 'd3', status: 'skipped', attempts: 0, httpStatus: null, error: 'endpoint_paused' }], nextCursor: null }
        : { rows: [{ ...row, id: 'd1', status: 'failed', attempts: 8, httpStatus: 503, error: 'http_error' }, { ...row, id: 'd2', status: 'delivered', attempts: 1, httpStatus: 200, error: null }], nextCursor: 'c' } }),
    });
    const ui = mount('/integrations/webhooks');
    await ui.findByText(t.hooks.pausedByFailures);
    fireEvent.click(ui.getByRole('button', { name: t.hooks.of(t.hooks.log, 'crm.example.co.il') }));
    assert.ok((await ui.findAllByText(t.hooks.httpStatus(503))).length > 0);
    fireEvent.click(ui.getByRole('button', { name: t.common.more }));
    assert.ok((await ui.findAllByText(t.hooks.reason['endpoint_paused']!)).length > 0);
    await noAxeViolations(ui.container);
    fireEvent.click(ui.getByRole('button', { name: t.hooks.of(t.hooks.resume, 'crm.example.co.il') }));
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/webhooks/w1/resume').length, 1));
  });

  it('deleting asks first', async () => {
    const log = installFetch({ 'GET /api/webhooks': () => ({ json: hookList([HOOK]) }), 'DELETE /api/webhooks/w1': () => ({ json: { ok: true } }) });
    const ui = mount('/integrations/webhooks');
    fireEvent.click(await ui.findByRole('button', { name: t.hooks.of(t.hooks.remove, 'crm.example.co.il') }));
    assert.equal(calls(log, 'DELETE', '/api/webhooks/w1').length, 0);
    fireEvent.click(within(ui.getByRole('dialog', { name: t.hooks.removeTitle })).getByRole('button', { name: t.hooks.removeGo }));
    await waitFor(() => assert.equal(calls(log, 'DELETE', '/api/webhooks/w1').length, 1));
  });
});

describe('the guide for developers', () => {
  it('explains every route, code and event there is, and none that is not', () => {
    assert.deepEqual(Object.keys(d.routes).sort(), ROUTES.map((x) => x.key).sort());
    assert.deepEqual(Object.keys(d.errors).sort(), [...CODES].sort());
    assert.deepEqual(Object.keys(d.webhooks.events), EVENTS);
  });
  it('shows the account\'s own address in examples that can be copied, code from left to right', async () => {
    installFetch({ 'GET /api/api-keys': () => ({ json: keyList([]) }) });
    const ui = mount('/integrations/api-docs');
    await waitFor(() => assert.ok(ui.container.textContent!.includes('curl "https://app.example/api/v1/account"')));
    for (const pre of ui.container.querySelectorAll('pre')) assert.equal(pre.getAttribute('dir'), 'ltr');
    await noAxeViolations(ui.container);
  });
});

const Z = { sent: 0, delivered: 0, bounced: 0, complained: 0, unsubscribed: 0, fileRequests: 0 };
const mail = (i: number, over = {}) => ({ ...Z, id: `b${i}`, subject: `דיוור ${i}`, at: '2026-06-15T08:00:00Z', groupId: null, sent: 100, delivered: 98, ...over });
const report = (over: Partial<Report> = {}): Report => ({
  period: { kind: '7', from: '2026-06-11', to: '2026-06-17', days: 7, grain: 'day', previous: { from: '2026-06-04', to: '2026-06-10' } }, active: 1200,
  mailings: { rows: [mail(1, { unsubscribed: 3, bounced: 2 }), mail(2, { fileRequests: 12 })], total: 2, capped: false, totals: { ...Z, mailings: 2, sent: 200, delivered: 196, bounced: 2, unsubscribed: 3, fileRequests: 12 }, previous: { ...Z, mailings: 1, sent: 100, delivered: 98, bounced: 1 } },
  highlights: { mostRequested: 'b2', mostLeft: 'b1', mostBounced: null, ranked: 2, nobodyLeft: 1 },
  growth: { buckets: Array.from({ length: 7 }, (_, i) => ({ from: `2026-06-${11 + i}`, to: `2026-06-${11 + i}`, joined: i, left: 1, bounced: 0 })), totals: { joined: 21, left: 7, bounced: 0 }, previous: { joined: 10, left: 12, bounced: 0 } },
  groups: { rows: [{ id: 'g1', name: 'צפת', active: 40, joined: 3, left: 1, bounced: 0, mailings: 1, archived: false }], total: 1 }, automations: [], ...over,
});

describe('reports', () => {
  it('says what is not measured, and gives each number with the period before', async () => {
    installFetch({ '/api/reports': () => ({ json: report() }) });
    const ui = mount('/reports?range=7');
    await ui.findByText(new RegExp(r.measured.body.slice(0, 40)));
    const table = ui.getByRole('table', { name: r.sent.title });
    const row = within(table).getByRole('row', { name: new RegExp(`^${r.sent.delivered}`) });
    assert.ok(row.textContent!.includes('98%') && row.textContent!.includes(r.sent.same('98%')), row.textContent!);
    ui.getByText(r.best.leftOf('3%')); ui.getByText(r.best.requestedOf('12%'));
    assert.equal(ui.container.textContent!.includes('אחוז פתיחה'), false);
    await noAxeViolations(ui.container);
  });

  it('the chart is one tab stop walked right to left, and its table has every stretch', async () => {
    installFetch({ '/api/reports': () => ({ json: report() }) });
    const ui = mount('/reports?range=7');
    const cols = within(await ui.findByRole('group', { name: r.growth.chart })).getAllByRole('button');
    assert.equal(cols.filter((c) => c.getAttribute('tabindex') === '0').length, 1);
    assert.equal(cols[6]!.getAttribute('aria-label'), r.growth.readout(bucketLabel({ from: '2026-06-17', to: '2026-06-17' }, 'day'), '6', '1'));
    fireEvent.keyDown(cols[6]!, { key: 'ArrowRight' });
    await waitFor(() => assert.equal(cols[5]!.getAttribute('tabindex'), '0'));
    assert.equal(within(ui.getByRole('table', { name: r.growth.table })).getAllByRole('row').length, 8);
  });

  it('chooses a period; dates of the owner\'s own are sent only when both are there, and a refusal is worded', async () => {
    const log = installFetch({ '/api/reports': ({ path }) => (path.includes('from=2026-06-09') ? { status: 400, json: { error: 'range_order' } } : { json: report() }) });
    const ui = mount('/reports');
    await ui.findByRole('table', { name: r.sent.title });
    fireEvent.click(ui.getByRole('button', { name: r.page.ranges['90']! }));
    await waitFor(() => assert.ok(log.some((c) => c.path === '/api/reports?range=90')));
    const n = log.length;
    fireEvent.click(ui.getByRole('button', { name: r.page.ranges['custom']! }));
    fireEvent.click(ui.getByRole('button', { name: r.page.show }));
    ui.getByText(r.errors['range_invalid']!);
    assert.equal(log.length, n);
    fireEvent.change(ui.getByLabelText(r.page.from), { target: { value: '2026-06-09' } });
    fireEvent.change(ui.getByLabelText(r.page.to), { target: { value: '2026-06-01' } });
    fireEvent.click(ui.getByRole('button', { name: r.page.show }));
    await ui.findByText(r.errors['range_order']!);
  });

  it('downloads the period on the screen, shows ten and offers the rest, and says when groups are cut', async () => {
    installFetch({ '/api/reports': () => ({ json: report({ mailings: { ...report().mailings, rows: Array.from({ length: 14 }, (_, i) => mail(i)), previous: null, capped: true, total: 300 }, groups: { rows: report().groups.rows, total: 60 } }) }) });
    const ui = mount('/reports?range=year');
    const link = await ui.findByRole('link', { name: r.page.downloadOf(r.list.title) });
    assert.equal(link.getAttribute('href'), '/api/reports/export.csv?part=mailings&range=year');
    const rows = () => within(ui.getByRole('table', { name: r.list.title })).getAllByRole('row').length - 1;
    assert.equal(rows(), 10);
    fireEvent.click(ui.getByRole('button', { name: r.list.more(4) }));
    assert.equal(rows(), 14);
    ui.getByText(r.sent.capped(14, 300)); ui.getByText(r.sent.notCompared); ui.getByText(r.groups.capped(1, 60));
  });

  it('a quiet period, and a failed load', async () => {
    const quiet = report({ mailings: { rows: [], total: 0, capped: false, totals: { ...Z, mailings: 0 }, previous: { ...Z, mailings: 0 } }, growth: { buckets: [{ from: '2026-06-17', to: '2026-06-17', joined: 0, left: 0, bounced: 0 }], totals: { joined: 0, left: 0, bounced: 0 }, previous: { joined: 0, left: 0, bounced: 0 } }, groups: { rows: [], total: 0 } });
    installFetch({ '/api/reports': () => ({ json: quiet }) });
    const ui = mount('/reports');
    await ui.findByText(r.sent.none); ui.getByText(r.growth.none); ui.getByText(r.groups.none);
    cleanup();
    installFetch({ '/api/reports': () => ({ status: 500, json: { error: 'x' } }) });
    await mount('/reports').findByRole('button', { name: r.page.retry });
  });

  it('shares and comparisons in words', () => {
    assert.deepEqual([share(0, 0), share(0, 10), share(1, 3), share(1, 100_000)], [null, '0%', '33.3%', r.sent.tiny]);
    assert.equal(compare({ n: 5, of: 100 }, { n: 2, of: 100 }), r.sent.up('2%'));
    assert.equal(compare({ n: 1000, of: 30_000 }, { n: 1001, of: 30_030 }), r.sent.same('3.3%'));
    assert.equal(compare({ n: 1, of: 10 }, { n: 0, of: 0 }), null);
    assert.deepEqual(readRange(new URLSearchParams('range=custom&from=2026-01-01')), { range: '30', from: '', to: '' });
    assert.equal(tickLabel({ from: '2026-06-01' }, 'day'), '1.6');
  });
});
