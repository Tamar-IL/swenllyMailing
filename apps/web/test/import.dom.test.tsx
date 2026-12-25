/**
 * apps/web/test/import.dom.test.tsx — the stateful import screen driven through a real DOM.
 *
 * `import.test.tsx` renders presentational pieces to static markup. The behaviour that broke in
 * review lives in the stateful screen (attestation reset, stale polls, stale sample), so this
 * file mounts the real `ImportBatchScreen` and the real `useQuery` in happy-dom, with a scripted
 * `fetch`. Globals are installed before the component modules are imported.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

const win = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'AbortController', 'KeyboardEvent', 'FocusEvent', 'InputEvent'] as const) {
  Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'requestAnimationFrame', { value: (f: () => void) => setTimeout(f, 0), configurable: true });
(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const { render, cleanup, fireEvent, waitFor, act } = await import('@testing-library/react');
const React = await import('react');
const { MemoryRouter, Route, Routes } = await import('react-router-dom');
const { ImportBatchScreen } = await import('../src/pages/ImportBatch.tsx');
const { useQuery, AuthProvider } = await import('../src/lib/hooks.tsx');
const he = await import('../src/i18n/he.ts');
const { approval, pace } = await import('../src/i18n/heFirstHour.ts');
const { ManualAddDialog } = await import('../src/components/manualAdd.tsx');
const { importButtonLabel } = await import('../src/lib/importFlow.ts');
import type { ImportBatch } from '../src/lib/api.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const batch = (over: Partial<ImportBatch> = {}): ImportBatch => ({
  id: ID, source: 'file_csv', status: 'mapped', errorCode: null,
  rowCount: 233, detectedEncoding: 'utf-8', headers: ['אימייל', 'שם'],
  mapping: { email: 0, name: 1, group: null }, counts: { new: 197, invalid_syntax: 5 },
  suggestedMapping: null, reviewDigest: 'digest-1', consentBasis: null, readyAt: null, readyExpiresAt: null,
  stagedExpiresAt: '2026-12-16T12:00:00Z', committedAt: null, haltedAt: null, haltReason: null,
  progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null }, commitEnabled: true,
  filename: 'list.csv', sheetCount: null, encodingOverride: null,
  createdAt: '2026-12-13T12:30:00Z', ...over,
});
const config = {
  commitEnabled: true, xlsxEnabled: false, stagedTtlHours: 72, readyTtlDays: 7, maxRows: 10000, maxBytes: 1_000_000,
  consentBasisOptions: ['paper_form', 'existing_customers', 'event_signup', 'other'], attestationVersion: 1, attestationText: 'x',
};

const me = {
  user: { id: 'u1', email: 'o@example.com', displayName: 'בעלים', role: 'owner' },
  tenant: { id: 't1', slug: 'shop', displayName: 'חנות', ownerEmail: 'o@example.com', consentMode: 'double_opt_in' },
  addresses: { subscribe: 's@x', bare: 'b@x' }, csrfToken: 'csrf',
};

type Handler = (req: { method: string; body: unknown }) => { status?: number; json: unknown } | Promise<{ status?: number; json: unknown }>;
function installFetch(routes: Record<string, Handler>): Array<{ path: string; method: string; body: unknown }> {
  const log: Array<{ path: string; method: string; body: unknown }> = [];
  routes = { '/api/auth/me': () => ({ json: me }), ...routes };
  (globalThis as Record<string, unknown>)['fetch'] = async (input: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const path = String(input);
    log.push({ path, method, body });
    const key = Object.keys(routes).find((k) => path.split('?')[0] === k.split('?')[0] && (k.includes(' ') ? k.startsWith(method) : true))
      ?? Object.keys(routes).find((k) => k === `${method} ${path.split('?')[0]}`);
    if (!key) return new Response('{}', { status: 404 });
    const out = await routes[key]!({ method, body });
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return log;
}

const mountScreen = () => render(
  <AuthProvider>
    <MemoryRouter initialEntries={[`/subscribers/import/${ID}`]}>
      <Routes><Route path="subscribers/import/:importId" element={<ImportBatchScreen />} /></Routes>
    </MemoryRouter>
  </AuthProvider>,
);

afterEach(() => cleanup());

describe('ImportBatchScreen (real DOM)', () => {
  it('CR-2: a review_changed answer empties the attestation, and the owner has to tick again', async () => {
    const fresh = batch({ reviewDigest: 'digest-2' });
    installFetch({
      '/api/imports/config': () => ({ json: config }),
      [`/api/imports/${ID}`]: () => ({ json: batch() }),
      [`/api/imports/${ID}/rows`]: () => ({ json: { rows: [], total: 0, page: 1 } }),
      [`POST /api/imports/${ID}/ready`]: () => ({ status: 409, json: { error: 'review_changed', message: 'changed', batch: fresh } }),
    });
    const ui = mountScreen();
    const tick = await ui.findByLabelText(he.imports.declare) as HTMLInputElement;
    fireEvent.click(tick);
    const how = ui.getByLabelText(new RegExp(he.imports.howLabel)) as HTMLSelectElement;
    fireEvent.change(how, { target: { value: 'paper_form' } });
    assert.equal(tick.checked, true);
    assert.equal(how.value, 'paper_form');
    const submit = ui.getAllByRole('button').find((b) => b.textContent === importButtonLabel(197, false))!;
    assert.equal(submit.hasAttribute('disabled'), false);
    fireEvent.click(submit);
    await waitFor(() => ui.getByText(he.imports.reviewChanged, { exact: false }));
    assert.equal((ui.getByLabelText(he.imports.declare) as HTMLInputElement).checked, false);
    assert.equal((ui.getByLabelText(new RegExp(he.imports.howLabel)) as HTMLSelectElement).value, '');
  });

  it('QA F-1: after an encoding override the sample columns come from the new answer', async () => {
    const staged = batch({ status: 'staged', mapping: null, suggestedMapping: { email: 0, name: 1, group: null }, sample: [['old@example.com', 'ישן']] });
    const after = batch({ status: 'staged', mapping: null, suggestedMapping: { email: 0, name: 1, group: null }, encodingOverride: 'windows-1255', sample: [['new@example.com', 'חדש']] });
    installFetch({
      '/api/imports/config': () => ({ json: config }),
      [`/api/imports/${ID}`]: () => ({ json: staged }),
      [`POST /api/imports/${ID}/encoding`]: () => ({ json: after }),
    });
    const ui = mountScreen();
    await ui.findByText('old@example.com');
    fireEvent.change(ui.getByLabelText(new RegExp(he.imports.encodingLabel)), { target: { value: 'windows-1255' } });
    await ui.findByText('new@example.com');
    assert.equal(ui.queryByText('old@example.com'), null);
  });
});

describe('useQuery ordering (real hook)', () => {
  it('CR-3: a slow poll that answers after a newer one is dropped, and an action supersedes polls in flight', async () => {
    const gates: Array<(v: unknown) => void> = [];
    (globalThis as Record<string, unknown>)['fetch'] = () => new Promise((resolve) => {
      gates.push((v) => resolve(new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })));
    });
    let supersede: () => void = () => undefined;
    function Probe() {
      const q = useQuery<{ n: number }>('/api/x', { pollMs: 10 });
      supersede = q.supersede;
      return <p data-testid="v">{q.data ? `n=${q.data.n}` : 'none'}</p>;
    }
    const ui = render(<Probe />);
    await waitFor(() => assert.ok(gates.length >= 3));
    // Request 1 (slow, oldest), request 2 and 3 are in flight. 3 answers first, then 1 and 2 late.
    await act(async () => { gates[2]!({ n: 3 }); });
    await waitFor(() => ui.getByText('n=3'));
    await act(async () => { gates[0]!({ n: 1 }); gates[1]!({ n: 2 }); });
    assert.ok(ui.queryByText('n=3'), 'older answers must not roll the value back');
    // An action lands now: polls started before it must be ignored.
    const before = gates.length;
    await waitFor(() => assert.ok(gates.length > before + 1));
    act(() => supersede());
    await act(async () => { for (let i = before; i < gates.length; i += 1) gates[i]!({ n: 99 }); });
    assert.ok(ui.queryByText('n=3'), 'a poll in flight when an action answered must be dropped');
  });

  it('Critic 71 m-4: two row toggles answer in the order they were sent, even when the first is slower', async () => {
    const rowsOf = (excluded: number[]) => [2, 3].map((n) => ({ rowNo: n, email: `p${n}@example.com`, name: null, group: null, class: 'new', excluded: excluded.includes(n), duplicateOfRow: null }));
    let inFlight = 0; let maxInFlight = 0;
    const order: number[] = [];
    const log = installFetch({
      '/api/imports/config': () => ({ json: config }),
      [`/api/imports/${ID}`]: () => ({ json: batch() }),
      [`/api/imports/${ID}/rows`]: () => ({ json: { rows: rowsOf([]), total: 2, page: 1 } }),
      [`POST /api/imports/${ID}/exclude`]: async ({ body }) => {
        const n = (body as { rowNo: number }).rowNo;
        inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, n === 2 ? 60 : 5));      // the first request is the slow one
        inFlight -= 1; order.push(n);
        return { json: batch({ reviewDigest: `after-${n}` }) };
      },
    });
    const ui = mountScreen();
    await ui.findAllByLabelText(he.imports.excludeRowAria.replace('{n}', '2'));
    const a = ui.getAllByLabelText(he.imports.excludeRowAria.replace('{n}', '2'))[0]!;
    const b = ui.getAllByLabelText(he.imports.excludeRowAria.replace('{n}', '3'))[0]!;
    fireEvent.click(a); fireEvent.click(b);
    await waitFor(() => assert.equal(log.filter((l) => l.path.endsWith('/exclude')).length, 2));
    await waitFor(() => assert.deepEqual(order, [2, 3]));
    assert.equal(maxInFlight, 1, 'never two exclude requests at once');
  });
});

describe('paste batch (real DOM)', () => {
  it('the review screen of a pasted list never says "file"', async () => {
    const pasted = batch({ source: 'paste_card', filename: null, detectedEncoding: null, counts: { new: 3, duplicate_in_file: 1 }, rowCount: 4 });
    installFetch({
      '/api/imports/config': () => ({ json: config }),
      [`/api/imports/${ID}`]: () => ({ json: pasted }),
      [`/api/imports/${ID}/rows`]: () => ({ json: { rows: [{ rowNo: 3, email: 'a@example.com', name: null, group: null, class: 'duplicate_in_file', excluded: false, duplicateOfRow: 1 }], total: 1, page: 1 } }),
    });
    const ui = mountScreen();
    await ui.findByLabelText(he.importsPaste.declare);
    fireEvent.click(ui.getAllByRole('tab').find((b) => (b.textContent ?? '').includes(he.imports.notImportedTab))!);
    await ui.findAllByText(/שורה 1 של מה שהדבקתם/);
    fireEvent.click(ui.getByRole('button', { name: he.importsPaste.deleteFile }));
    const text = document.body.textContent ?? '';
    assert.ok(!/קובץ|קבצים|בקובץ|הקובץ/.test(text), text.match(/.{0,25}(קובץ|בקובץ|הקובץ).{0,25}/)?.[0]);
  });
});

describe('a trial account that waits for our approval', () => {
  const ready = batch({ status: 'ready', readyAt: '2026-12-13T12:40:00Z', readyExpiresAt: '2027-01-12T12:40:00Z' });
  const words = [approval.title, approval.who, approval.then];

  it('the click is kept: the screen says who approves, by when and why, and offers no second click; a reload says the same', async () => {
    const log = installFetch({
      '/api/imports/config': () => ({ json: config }), [`/api/imports/${ID}`]: () => ({ json: ready }),
      [`/api/imports/${ID}/commit`]: () => ({ status: 409, json: { error: 'trial_review_pending' } }),
    });
    const ui = mountScreen();
    fireEvent.click(await ui.findByRole('button', { name: 'ייבוא 197 נרשמים' }));
    for (const w of words) await ui.findByText(w);
    await waitFor(() => assert.ok(ui.queryByRole('button', { name: /ייבוא 197/ }) === null));
    assert.equal(log.filter((l) => l.path.endsWith('/commit')).length, 1);
    cleanup();
    installFetch({ '/api/imports/config': () => ({ json: config }), [`/api/imports/${ID}`]: () => ({ json: { ...ready, waitingForApprovalSince: '2026-12-13T12:41:00Z' } }) });
    const again = mountScreen();
    for (const w of words) await again.findByText(w);
  });

  it('after the import, the ones not invited yet are counted apart, with the time the next one leaves', async () => {
    const sent = batch({ status: 'committed', committedAt: '2026-12-13T12:41:00Z', counts: { new: 3 }, rowCount: 3,
      progress: { invitesScheduled: 3, invitesSent: 1, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null },
      invites: { plan: null, notInvited: 2, nextInviteAt: '2026-12-14T12:46:00Z' } });
    installFetch({ '/api/imports/config': () => ({ json: config }), [`/api/imports/${ID}`]: () => ({ json: sent }) });
    const ui = mountScreen();
    await ui.findByText(/2 הזמנות עוד לא יצאו. הבאה תצא ב־14\/12\/2026/);
    assert.match(document.body.textContent ?? '', /עוד לא הוזמנו2/);
    assert.ok(!/עד 100/.test(document.body.textContent ?? ''));
  });

  it('before the click it says how many leave now and how many later', async () => {
    installFetch({ '/api/imports/config': () => ({ json: config }), [`/api/imports/${ID}/rows`]: () => ({ json: { rows: [], total: 0, page: 1 } }),
      [`/api/imports/${ID}`]: () => ({ json: batch({ counts: { new: 3 }, rowCount: 3, invites: { plan: { first: 1, later: 2, laterAfterHours: 24 }, notInvited: 0, nextInviteAt: null } }) }) });
    await mountScreen().findByText(pace.before(1, 2, 24));
  });
});

describe('ManualAddDialog (real DOM)', () => {
  const open = (commitEnabled: boolean) => render(<ManualAddDialog open onClose={() => {}} config={{ ...config, commitEnabled } as never} />);

  it('commit off: the dialog opens on the refusal, with no address field, no attestation and no save button, and spends no preview call', async () => {
    const log = installFetch({});
    const ui = open(false);
    await ui.findByText(he.imports.manualNotAdded, { exact: false });
    const text = document.body.textContent ?? '';
    assert.ok(text.includes(he.imports.manualUnavailable['flag_off']!));
    assert.ok(!/שמירת|נשמר|תישמר|יישלחו/.test(text));
    assert.equal(ui.queryByLabelText(he.imports.manualEmail), null);
    assert.equal(document.body.querySelector('input[type="checkbox"]'), null);
    assert.equal(log.filter((l) => l.path.includes('/manual')).length, 0);
  });

  it('commit on but the preview says unavailable: the refusal replaces the form and the attestation never shows', async () => {
    installFetch({
      '/api/subscribers/manual/preview': () => ({ json: { commitAvailable: false, unavailable: { reason: 'trial_review_pending' } } }),
    });
    const ui = open(true);
    fireEvent.change(await ui.findByLabelText(he.imports.manualEmail), { target: { value: 'a@example.com' } });
    fireEvent.click(ui.getByRole('button', { name: he.imports.manualCheck }));
    await ui.findByText(he.imports.manualUnavailable['trial']!, { exact: false });
    assert.equal(document.body.querySelector('input[type="checkbox"]'), null);
    assert.equal(ui.queryByText(he.imports.manualAdd), null);
  });
});
