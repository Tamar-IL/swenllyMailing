/**
 * apps/web/test/ft2-setup.dom.test.tsx — FT-2 Phase 3: the setup checklist, the progress strip and
 * the manual-setup button, in a real DOM against a scripted API. Fixtures are shaped exactly like
 * `GET /api/setup` (apps/api/src/domain/setup/state.ts `SetupState`, wrapped in `{setup}`), and
 * their derived fields (`completedCount`, `complete`, `nextStep`) follow the server's own rule.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const { SetupChecklist, SetupStrip } = await import('../src/components/setup.tsx');
const { SetupProvider, stepsForPath, isFinished } = await import('../src/lib/setup.tsx');
const { Shell } = await import('../src/app/Shell.tsx');
const hs = await import('../src/i18n/heSetup.ts');

type Status = 'done' | 'in_progress' | 'skipped' | 'expired' | 'not_started';
type Step = 'recipients' | 'groups' | 'template' | 'test_email';
const ORDER: Step[] = ['recipients', 'groups', 'template', 'test_email'];

/** The server's derivation of the summary fields from the four rows (state.ts `deriveSetupState`). */
type Row = { status: Status; count?: number; readyExpiresAt?: string | null; expiredAt?: string | null;
  savedCount?: number | null; confirmedCount?: number | null; latestName?: string | null;
  activeSubscribers?: number | null; openBatchId?: string | null; held?: { batchId: string | null; waitingForApproval: boolean } | null; confirmedTo?: string | null;
  pendingTest?: { id: string; status: 'queued' | 'sent'; sentTo: string | null } | null };
/** Complete, in the API's own key set: `helpers/contract.ts` refuses a key or value the server does not send. */
function body(rows: Partial<Record<Step, Row>>, extra: { commitAvailable?: boolean } = {}) {
  const steps = ORDER.map((step) => {
    const r = rows[step] ?? { status: 'not_started' as Status };
    return { step, status: r.status, count: r.count ?? (r.status === 'done' ? 1 : 0), readyExpiresAt: r.readyExpiresAt ?? null,
      expiredAt: r.expiredAt ?? null, savedCount: r.savedCount ?? null, confirmedCount: r.confirmedCount ?? null, latestName: r.latestName ?? null,
      activeSubscribers: r.activeSubscribers ?? null, openBatchId: r.openBatchId ?? null, held: r.held ?? null, confirmedTo: r.confirmedTo ?? null,
      pendingTest: r.pendingTest ?? null };
  });
  const completedCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  return { setup: { steps, total: 4, completedCount, complete: completedCount === 4, nextStep: next?.step ?? null, commitAvailable: true, ...extra } };
}

/** `useMe` throws until `/api/auth/me` has answered; render nothing until then (the real app does the same). */
const SignedIn = ({ children }: { children: React.ReactNode }) =>
  hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null;

const mount = (path: string, children: React.ReactNode) => render(
  <hooks.ToastProvider><hooks.AuthProvider>
    <MemoryRouter initialEntries={[path]}>
      <SetupProvider>
        <SignedIn><Routes><Route path="*" element={<>{children}</>} /></Routes></SignedIn>
      </SetupProvider>
    </MemoryRouter>
    <Toast />
  </hooks.AuthProvider></hooks.ToastProvider>,
);

const row = (ui: ReturnType<typeof mount>, step: Step) => {
  const el = ui.container.querySelector(`[data-step="${step}"]`);
  assert.ok(el, `row ${step}`);
  return el as HTMLElement;
};

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => cleanup());

describe('checklist: every status', () => {
  it('renders each of the five states with its word and the doc 21 subtext', async () => {
    installFetch({
      '/api/setup': () => ({ json: body({
        recipients: { status: 'expired' }, groups: { status: 'done', count: 3 },
        template: { status: 'in_progress' }, test_email: { status: 'skipped' },
      }) }),
    });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'recipients'));
    const words = (s: Step) => row(ui, s).querySelector('.setup-row__state')!.textContent;
    assert.equal(words('recipients'), 'פג תוקף');
    assert.equal(words('groups'), 'הושלם');
    assert.equal(words('template'), 'בתהליך');
    assert.equal(words('test_email'), 'דולג');
    assert.match(row(ui, 'recipients').textContent!, /הרשימה נמחקה כי לא נשלחה בזמן\. אפשר להעלות אותה שוב\./);
    assert.match(row(ui, 'groups').textContent!, /3 קבוצות/);
    assert.match(row(ui, 'template').textContent!, /טיוטה שעוד לא נשמרה/);
    // an expired step can be skipped too (P3-S1), or re-opened by going to the screen
    assert.equal(row(ui, 'recipients').querySelector('.setup-row__skip') !== null, true);
    // a done step has no skip either
    assert.equal(row(ui, 'groups').querySelector('.setup-row__skip') === null, true);
  });

  it('not_started shows the word עוד לא and the optional line; the header counts honestly', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'skipped' } }) }) });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'template'));
    assert.equal(row(ui, 'template').querySelector('.setup-row__state')!.textContent, 'עוד לא');
    assert.match(row(ui, 'template').textContent!, /אפשר לדלג/);
    ui.getByText(hs.setupList.title);
    ui.getByText('2 מתוך 4 הושלמו');
    assert.match(row(ui, 'groups').textContent!, /דולג — כולם ברשימה אחת/);
  });

  it('every row links to its manual screen: import, groups, templates, test send', async () => {
    installFetch({ '/api/setup': () => ({ json: body({}) }) });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'recipients'));
    const href = (s: Step) => row(ui, s).querySelector('a')!.getAttribute('href');
    assert.equal(href('recipients'), '/subscribers/import');
    assert.equal(href('groups'), '/subscribers/groups');
    assert.equal(href('template'), '/broadcasts/templates');
    // step 4 opens the screen that lists the waiting test send with its "הגיע" button
    assert.equal(href('test_email'), '/setup/test-email');
  });

  it('nextStep is the current row, and only that one', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'skipped' } }) }) });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'template'));
    const current = ORDER.filter((s) => row(ui, s).querySelector('a')!.getAttribute('aria-current') === 'step');
    assert.deepEqual(current, ['template']);
  });

  it('step 1 subtext comes from /api/setup alone: held list, sent list, expired with its date', async () => {
    const log = installFetch({
      '/api/setup': () => ({ json: body({ recipients: { status: 'in_progress', savedCount: 197, confirmedCount: 0, readyExpiresAt: '2027-01-09T10:00:00.000Z', held: { batchId: 'b7', waitingForApproval: false } } }) }),
    });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => assert.match(row(ui, 'recipients').textContent!, /197 שמורים עד 09\/01\/2027 · עוד לא נשלחו הזמנות/));
    assert.equal(row(ui, 'recipients').querySelector('a')!.getAttribute('href'), '/subscribers/import/b7', 'the row opens the saved list, not a new upload');
    assert.equal(log.filter((c) => c.path.startsWith('/api/imports')).length, 0, 'no imports call');
    cleanup();
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done', savedCount: 197, confirmedCount: 31 } }) }) });
    const ui2 = mount('/', <SetupChecklist />);
    await waitFor(() => assert.match(row(ui2, 'recipients').textContent!, /197 נוספו · 31 כבר אישרו/));
    cleanup();
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'expired', expiredAt: '2026-12-01T10:00:00.000Z' } }) }) });
    const ui3 = mount('/', <SetupChecklist />);
    await waitFor(() => assert.match(row(ui3, 'recipients').textContent!, /הרשימה נמחקה ב-01\/12\/2026 כי לא נשלחה בזמן/));
    assert.equal(row(ui3, 'recipients').querySelector('.setup-row__state')!.textContent, 'פג תוקף');
  });

  it('a list that waits for our approval says so with the time, and the step is not marked done', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'in_progress', savedCount: 197, held: { batchId: 'b7', waitingForApproval: true } } }) }) });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => assert.match(row(ui, 'recipients').textContent!, /197 שמורים · מחכים לאישור החשבון, עד סוף יום העבודה הבא/));
    assert.equal(row(ui, 'recipients').querySelector('.setup-row__state')!.textContent, 'בתהליך');
  });

  it('step 3 shows the latest saved template name, isolated for bidi', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ template: { status: 'done', count: 2, latestName: 'A/B 2026 ניוזלטר' } }) }) });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => assert.match(row(ui, 'template').textContent!, /A\/B 2026 ניוזלטר/));
    assert.equal(row(ui, 'template').querySelector('.setup-row__sub bdi')!.getAttribute('dir'), 'auto');
  });

  it('a failed load is an error with a retry, never a blank screen', async () => {
    let n = 0;
    installFetch({ '/api/setup': () => (++n === 1 ? { status: 500, json: { error: 'x' } } : { json: body({}) }) });
    const ui = mount('/', <SetupChecklist />);
    await ui.findByText(hs.setupList.loadFailed);
    fireEvent.click(ui.getByRole('button', { name: he.errors.retry }));
    await waitFor(() => row(ui, 'recipients'));
  });
});

describe('skip and unskip', () => {
  it('skip posts once, and the row shows what the SERVER returned (never a local guess)', async () => {
    // The server's answer is the truth: here it says groups is skipped and ALSO that template is done.
    const after = body({ groups: { status: 'skipped' }, template: { status: 'done', count: 2, latestName: 'חג' } });
    const log = installFetch({
      'GET /api/setup': () => ({ json: body({}) }),
      'POST /api/setup/groups/skip': () => ({ json: after }),
    });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'groups'));
    const btn = ui.getByRole('button', { name: 'דילוג על הצעד: קבוצות' });
    fireEvent.click(btn);
    await waitFor(() => assert.equal(row(ui, 'groups').querySelector('.setup-row__state')!.textContent, 'דולג'));
    assert.equal(calls(log, 'POST', '/api/setup/groups/skip').length, 1);
    assert.equal(row(ui, 'template').querySelector('.setup-row__state')!.textContent, 'הושלם');
    ui.getByText('2 מתוך 4 הושלמו');
    // the button turned into the unskip
    ui.getByRole('button', { name: 'ביטול הדילוג על הצעד: קבוצות' });
  });

  it('unskip posts and returns the row to not_started', async () => {
    let state = body({ groups: { status: 'skipped' } });
    const log = installFetch({
      'GET /api/setup': () => ({ json: state }),
      'POST /api/setup/groups/unskip': () => { state = body({}); return { json: state }; },
    });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'groups'));
    fireEvent.click(ui.getByRole('button', { name: 'ביטול הדילוג על הצעד: קבוצות' }));
    await waitFor(() => assert.equal(row(ui, 'groups').querySelector('.setup-row__state')!.textContent, 'עוד לא'));
    assert.equal(calls(log, 'POST', '/api/setup/groups/unskip').length, 1);
  });

  it('a refused skip says so and leaves the row as the server last said', async () => {
    installFetch({
      'GET /api/setup': () => ({ json: body({}) }),
      'POST /api/setup/groups/skip': () => ({ status: 500, json: { error: 'x' } }),
    });
    const ui = mount('/', <><SetupChecklist /></>);
    await waitFor(() => row(ui, 'groups'));
    fireEvent.click(ui.getByRole('button', { name: 'דילוג על הצעד: קבוצות' }));
    await ui.findByText(hs.setupList.skipFailed);
    assert.equal(row(ui, 'groups').querySelector('.setup-row__state')!.textContent, 'עוד לא');
  });

  it('skipping the last open step completes setup and raises the completion toast once', async () => {
    const log = installFetch({
      'GET /api/setup': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'done' }, template: { status: 'done' } }) }),
      'POST /api/setup/test_email/skip': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'done' }, template: { status: 'done' }, test_email: { status: 'skipped' } }) }),
    });
    const ui = mount('/', <SetupChecklist />);
    await waitFor(() => row(ui, 'test_email'));
    fireEvent.click(ui.getByRole('button', { name: 'דילוג על הצעד: מייל בדיקה' }));
    await ui.findByText(hs.setupList.completeToast);
    assert.equal(calls(log, 'POST', '/api/setup/test_email/skip').length, 1);
  });

  it('opening the app with setup already complete shows no completion toast', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'done' }, template: { status: 'done' }, test_email: { status: 'done' } }) }) });
    const ui = mount('/', <SetupStrip />);
    await wait(60);
    assert.equal(ui.queryByText(hs.setupList.completeToast), null);
  });
});

describe('owner_only', () => {
  it('a non-owner (403 owner_only) gets no checklist and no strip, and no error', async () => {
    installFetch({ '/api/setup': () => ({ status: 403, json: { error: 'owner_only', message: 'only the account owner can do this' } }) });
    const ui = mount('/subscribers/groups', <><SetupStrip /><SetupChecklist /></>);
    await wait(80);
    assert.equal(ui.container.querySelector('.setup-list'), null);
    assert.equal(ui.container.querySelector('.setup-strip'), null);
    assert.equal(ui.queryByText(hs.setupList.loadFailed), null);
  });
});

describe('progress strip', () => {
  const rows = body({ recipients: { status: 'done' } });

  it('names the NEXT step with its position, links to it, and offers הסתרה', async () => {
    installFetch({ '/api/setup': () => ({ json: rows }) });
    const ui = mount('/subscribers/groups', <SetupStrip />);
    await ui.findByText('הגדרה · צעד 2 מתוך 4: קבוצות');
    assert.equal(ui.getByRole('link', { name: hs.setupStrip.next }).getAttribute('href'), '/subscribers/groups');
    ui.getByRole('button', { name: hs.setupStrip.dismiss });
  });

  it('appears on the four screens of an unfinished step and nowhere else', async () => {
    for (const [path, shown] of [['/subscribers', false], ['/broadcasts/templates', true], ['/broadcasts/new', true], ['/settings', false], ['/files', false]] as const) {
      cleanup();
      // recipients done, so /subscribers belongs to a finished step and shows nothing
      installFetch({ '/api/setup': () => ({ json: rows }) });
      const ui = mount(path, <SetupStrip />);
      if (shown) await waitFor(() => assert.ok(ui.container.querySelector('.setup-strip'), path)); else await wait(60);
      assert.equal(ui.container.querySelector('.setup-strip') !== null, shown, path);
    }
    cleanup();
    installFetch({ '/api/setup': () => ({ json: body({}) }) });
    const ui = mount('/subscribers', <SetupStrip />);
    await ui.findByText('הגדרה · צעד 1 מתוך 4: נרשמים');
  });

  it('is gone once setup is complete', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'skipped' }, template: { status: 'skipped' }, test_email: { status: 'skipped' } }) }) });
    const ui = mount('/subscribers/groups', <SetupStrip />);
    await wait(60);
    assert.equal(ui.container.querySelector('.setup-strip'), null);
  });

  it('הסתרה hides it for the browser session, and it stays hidden after a remount', async () => {
    installFetch({ '/api/setup': () => ({ json: rows }) });
    const ui = mount('/subscribers/groups', <SetupStrip />);
    fireEvent.click(await ui.findByRole('button', { name: hs.setupStrip.dismiss }));
    assert.equal(ui.container.querySelector('.setup-strip'), null);
    cleanup();
    installFetch({ '/api/setup': () => ({ json: rows }) });
    const again = mount('/subscribers/groups', <SetupStrip />);
    await wait(60);
    assert.equal(again.container.querySelector('.setup-strip'), null);
    // dismissing never touched progress: the checklist still shows the row
    cleanup();
    installFetch({ '/api/setup': () => ({ json: rows }) });
    const list = mount('/', <SetupChecklist />);
    await waitFor(() => row(list, 'groups'));
  });

  it('refetches on navigation, so a step finished elsewhere shows up', async () => {
    let state = body({});
    installFetch({ '/api/setup': () => ({ json: state }) });
    const Nav = () => { const nav = router.useNavigate(); return <button onClick={() => nav('/subscribers/groups')}>go</button>; };
    const ui = mount('/subscribers', <><SetupStrip /><Nav /></>);
    await ui.findByText('הגדרה · צעד 1 מתוך 4: נרשמים');
    state = body({ recipients: { status: 'done' } });
    fireEvent.click(ui.getByText('go'));
    await ui.findByText('הגדרה · צעד 2 מתוך 4: קבוצות');
  });
});

describe('the manual setup button (founder requirement)', () => {
  const shellAt = (path: string) => render(
    <hooks.ToastProvider><hooks.AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <SignedIn><Routes><Route element={<Shell />}><Route path="*" element={<div>screen</div>} /></Route></Routes></SignedIn>
      </MemoryRouter>
    </hooks.AuthProvider></hooks.ToastProvider>,
  );

  for (const [name, route] of [
    ['setup incomplete', () => ({ json: body({}) })],
    ['setup complete', () => ({ json: body({ recipients: { status: 'done' }, groups: { status: 'done' }, template: { status: 'done' }, test_email: { status: 'done' } }) })],
    ['non-owner (403)', () => ({ status: 403, json: { error: 'owner_only' } })],
    ['setup read failing (500)', () => ({ status: 500, json: { error: 'x' } })],
  ] as const) {
    it(`is a visible text-labelled button-link on every screen: ${name}`, async () => {
      installFetch({ '/api/setup': route });
      const ui = shellAt('/settings');
      const btn = await ui.findByRole('link', { name: hs.setupNav.manualButton });
      assert.equal(btn.getAttribute('href'), '/#setup');
      assert.ok(btn.className.includes('btn--secondary'), 'secondary button, not a text link');
      assert.equal(btn.textContent, 'הגדרה ידנית');
      assert.equal(btn.closest('[role="menu"]'), null, 'never in a menu');
    });
  }

  it('leads to the checklist on Home and focuses it', async () => {
    installFetch({ '/api/setup': () => ({ json: body({}) }) });
    const ui = render(
      <hooks.ToastProvider><hooks.AuthProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SignedIn><Routes><Route element={<Shell />}>
            <Route index element={<SetupChecklist />} />
            <Route path="settings" element={<div>settings</div>} />
          </Route></Routes></SignedIn>
        </MemoryRouter>
      </hooks.AuthProvider></hooks.ToastProvider>,
    );
    fireEvent.click(await ui.findByRole('link', { name: hs.setupNav.manualButton }));
    await waitFor(() => assert.equal(document.activeElement?.id, 'setup-title'));
  });

  it('the assistant slot renders nothing in Phase 3 (no dead bubble)', async () => {
    installFetch({ '/api/setup': () => ({ json: body({}) }) });
    const ui = shellAt('/settings');
    await ui.findByRole('link', { name: hs.setupNav.manualButton });
    assert.equal(ui.queryByText('שאלו את העוזר'), null);
  });
});

describe('pure rules', () => {
  it('stepsForPath maps the four screens of the doc 21 strip', () => {
    assert.deepEqual(stepsForPath('/subscribers'), ['recipients']);
    assert.deepEqual(stepsForPath('/subscribers/groups/abc'), ['groups']);
    assert.deepEqual(stepsForPath('/broadcasts/templates'), ['template', 'test_email']);
    assert.deepEqual(stepsForPath('/broadcasts/new'), ['template', 'test_email']);
    assert.deepEqual(stepsForPath('/setup/test-email'), ['test_email']);
    assert.deepEqual(stepsForPath('/subscribers/9f1'), []);
    assert.deepEqual(stepsForPath('/'), []);
  });
  it('done and skipped count as finished; expired does not', () => {
    assert.equal(isFinished('done'), true);
    assert.equal(isFinished('skipped'), true);
    for (const s of ['expired', 'in_progress', 'not_started'] as const) assert.equal(isFinished(s), false);
  });
});
