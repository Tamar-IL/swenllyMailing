/**
 * apps/web/test/ft2-resume.dom.test.tsx — FT-2 Phase 3 resume, gates 76/77 (critic P3-S1..S3).
 *
 * Lesson (critic 77): "every in-progress state ships with a test that clicks the row and finds the
 * waiting item actionable on the screen it lands on". Each test below starts on the REAL checklist,
 * clicks the in-progress row's own link, and asserts the waiting thing is on the real screen the
 * click lands on, with its action. Setup answers come through `helpers/contract.ts`, which refuses
 * a key or a value the API does not send.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const { SetupChecklist } = await import('../src/components/setup.tsx');
const { SetupProvider } = await import('../src/lib/setup.tsx');
const { ImportBatchScreen } = await import('../src/pages/ImportBatch.tsx');
const { TestEmailScreen } = await import('../src/pages/TestEmail.tsx');
const { TemplatesScreen } = await import('../src/pages/Templates.tsx');
const { TemplateEditorScreen } = await import('../src/pages/TemplateEditor.tsx');
const { GroupsScreen } = await import('../src/pages/Groups.tsx');
const hs = await import('../src/i18n/heSetup.ts');
const { importButtonLabel } = await import('../src/lib/importFlow.ts');

type Status = 'done' | 'in_progress' | 'skipped' | 'expired' | 'not_started';
type Step = 'recipients' | 'groups' | 'template' | 'test_email';
const ORDER: Step[] = ['recipients', 'groups', 'template', 'test_email'];
type Row = Record<string, unknown> & { status: Status };

function body(rows: Partial<Record<Step, Row>>, extra: Record<string, unknown> = {}) {
  const steps = ORDER.map((step) => {
    const r = rows[step] ?? { status: 'not_started' as Status };
    return {
      step, count: r.status === 'done' ? 1 : 0, readyExpiresAt: null, expiredAt: null, savedCount: null, confirmedCount: null, latestName: null,
      activeSubscribers: null, openBatchId: null, held: null, confirmedTo: null, pendingTest: null, ...r,
    };
  });
  const completedCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
  return { setup: { steps, total: 4, completedCount, complete: completedCount === 4, nextStep: next?.step ?? null, commitAvailable: true, ...extra } };
}

const SignedIn = ({ children }: { children: React.ReactNode }) =>
  hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null;

const mount = () => render(
  <hooks.ToastProvider><hooks.AuthProvider>
    <MemoryRouter initialEntries={['/']}>
      <SetupProvider>
        <SignedIn><Routes>
          <Route path="/" element={<SetupChecklist />} />
          <Route path="subscribers/import/:importId" element={<ImportBatchScreen />} />
          <Route path="subscribers/import" element={<div>fresh upload screen</div>} />
          <Route path="subscribers/groups" element={<GroupsScreen />} />
          <Route path="broadcasts/templates" element={<TemplatesScreen />} />
          <Route path="broadcasts/templates/:id" element={<TemplateEditorScreen />} />
          <Route path="setup/test-email" element={<TestEmailScreen />} />
        </Routes></SignedIn>
      </SetupProvider>
    </MemoryRouter>
    <Toast />
  </hooks.AuthProvider></hooks.ToastProvider>,
);
const row = (ui: ReturnType<typeof mount>, step: Step) => ui.container.querySelector(`[data-step="${step}"]`) as HTMLElement;
const clickRow = async (ui: ReturnType<typeof mount>, step: Step) => {
  await waitFor(() => assert.ok(row(ui, step)));
  fireEvent.click(row(ui, step).querySelector('a.setup-row__link')!);
};

const BATCH = '11111111-1111-4111-8111-111111111111';
const batch = {
  id: BATCH, source: 'file_csv', status: 'mapped', errorCode: null, rowCount: 233, detectedEncoding: 'utf-8', headers: ['אימייל', 'שם'],
  mapping: { email: 0, name: 1, group: null }, counts: { new: 197, invalid_syntax: 5 }, suggestedMapping: null, reviewDigest: 'digest-1',
  consentBasis: null, readyAt: null, readyExpiresAt: null, stagedExpiresAt: '2099-01-01T12:00:00Z', committedAt: null, haltedAt: null, haltReason: null,
  progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null }, commitEnabled: true,
  filename: 'list.csv', sheetCount: null, encodingOverride: null, createdAt: '2026-12-13T12:30:00Z',
};
const config = {
  commitEnabled: true, xlsxEnabled: false, stagedTtlHours: 72, readyTtlDays: 7, maxRows: 10000, maxBytes: 1_000_000,
  consentBasisOptions: ['paper_form', 'existing_customers', 'event_signup', 'other'], attestationVersion: 1, attestationText: 'x',
};

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => cleanup());

describe('resume: every in-progress row lands on the screen where the waiting item can be acted on', () => {
  it('(1) recipients: opens the OPEN batch, not a fresh upload, and its review action is there', async () => {
    installFetch({
      '/api/setup': () => ({ json: body({ recipients: { status: 'in_progress', openBatchId: BATCH } }) }),
      '/api/imports/config': () => ({ json: config }),
      [`/api/imports/${BATCH}`]: () => ({ json: batch }),
      [`/api/imports/${BATCH}/rows`]: () => ({ json: { rows: [], total: 0, page: 1 } }),
    });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'recipients')));
    assert.equal(row(ui, 'recipients').querySelector('a')!.getAttribute('href'), `/subscribers/import/${BATCH}`);
    await clickRow(ui, 'recipients');
    // the waiting item: the staged list, with the declaration and the button that saves it
    await ui.findByLabelText(he.imports.declare);
    assert.ok(ui.getAllByRole('button').some((b) => b.textContent === importButtonLabel(197, false)));
    assert.equal(ui.queryByText('fresh upload screen') === null, true);
  });

  it('(2) groups: an unsaved assistant proposal is on the groups screen, with its link to open and save it', async () => {
    const G = '33333333-3333-4333-8333-333333333331';
    installFetch({
      '/api/setup': () => ({ json: body({ groups: { status: 'in_progress' } }) }),
      '/api/groups': () => ({ json: { groups: [{
        id: G, name: 'הצעה', nameOrigin: 'assistant', createdByAssistant: true, ownerSaved: false,
        createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 3, active: 3, pending: 0,
      }] } }),
    });
    const ui = mount();
    await clickRow(ui, 'groups');
    await ui.findAllByText(he.groups.unsavedChip);
    assert.equal(ui.getAllByRole('link', { name: 'הצעה' })[0]!.getAttribute('href'), `/subscribers/groups/${G}`);
  });

  it('(3) template: an unsaved assistant draft is listed, opens in the editor, and the save button is live', async () => {
    const T = '44444444-4444-4444-8444-444444444441';
    const tpl = {
      id: T, name: 'טיוטה מהעוזר', subject: 'נושא', bodyText: 'גוף', contentVersion: 1, lintStatus: 'pass', lintFindings: [],
      assistantDraft: true, createdByAssistant: true, derivedFromTemplateId: null, createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z', lastUsedAt: null, contentDigest: 'td-1',
    };
    installFetch({
      '/api/setup': () => ({ json: body({ template: { status: 'in_progress' } }) }),
      '/api/templates': () => ({ json: { templates: [tpl], footerPreview: 'F', senderIdentificationConfigured: true } }),
      [`/api/templates/${T}`]: () => ({ json: { template: tpl, footerPreview: 'F' } }),
    });
    const ui = mount();
    await clickRow(ui, 'template');
    fireEvent.click((await ui.findAllByRole('link', { name: 'טיוטה מהעוזר' }))[0]!);
    const save = await ui.findByRole('button', { name: he.tmpl.save });
    assert.equal(save.hasAttribute('disabled'), false);
  });

  it('(4) test email: lists the pending send with the address it really went to, and "הגיע" confirms it', async () => {
    let confirmed = false;
    const log = installFetch({
      '/api/setup': () => ({ json: confirmed
        ? body({ test_email: { status: 'done', confirmedTo: 'verified@example.com' } })
        : body({ test_email: { status: 'in_progress', pendingTest: { id: 'ts1', status: 'sent', sentTo: 'verified@example.com' } } }) }),
      'POST /api/test-sends/ts1/confirm': () => { confirmed = true; return { json: { testSend: { id: 'ts1', status: 'sent', confirmedAt: 'x' } } }; },
    });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'test_email')));
    // the row names the address that was REALLY used, not the owner's login
    assert.match(row(ui, 'test_email').textContent!, /verified@example\.com/);
    assert.equal(row(ui, 'test_email').textContent!.includes('o@example.com'), false);
    await clickRow(ui, 'test_email');
    await ui.findByText(/verified@example\.com/);
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.yesArrived }));
    await ui.findByText(hs.testEmailScreen.confirmedNow);
    assert.equal(calls(log, 'POST', '/api/test-sends/ts1/confirm').length, 1);
    // the checklist read again: nothing is waiting any more
    await waitFor(() => assert.equal(ui.queryByRole('button', { name: he.testSend.yesArrived }) === null, true));
  });

  it('(4b) test email: with nothing waiting, the screen offers a test instead of a dead end', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ test_email: { status: 'not_started' } }) }) });
    const ui = mount();
    await clickRow(ui, 'test_email');
    await ui.findByText(hs.testEmailScreen.empty);
    ui.getByRole('button', { name: he.testSend.button });
  });

  it('(4c) test email: a failed confirm is stated, not swallowed', async () => {
    installFetch({
      '/api/setup': () => ({ json: body({ test_email: { status: 'in_progress', pendingTest: { id: 'ts1', status: 'sent', sentTo: 'a@example.com' } } }) }),
      'POST /api/test-sends/ts1/confirm': () => ({ status: 409, json: { error: 'test_send_not_sent' } }),
    });
    const ui = mount();
    await clickRow(ui, 'test_email');
    fireEvent.click(await ui.findByRole('button', { name: he.testSend.yesArrived }));
    await ui.findByText(he.testSend.notSentYet);
  });
});

describe('expired step: skippable, and neutral while commit is unavailable (critic P3-S1)', () => {
  it('an expired list can be skipped, and the skip posts once', async () => {
    const log = installFetch({
      'GET /api/setup': () => ({ json: body({ recipients: { status: 'expired', expiredAt: '2026-12-01T10:00:00.000Z' } }) }),
      'POST /api/setup/recipients/skip': () => ({ json: body({ recipients: { status: 'skipped' } }) }),
    });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'recipients')));
    fireEvent.click(ui.getByRole('button', { name: 'דילוג על הצעד: נרשמים' }));
    await waitFor(() => assert.equal(row(ui, 'recipients').querySelector('.setup-row__state')!.textContent, 'דולג'));
    assert.equal(calls(log, 'POST', '/api/setup/recipients/skip').length, 1);
  });

  it('while commit is unavailable the copy names the cause and never says the owner was late', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'expired', expiredAt: '2026-12-01T10:00:00.000Z' } }, { commitAvailable: false }) }) });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'recipients')));
    const text = row(ui, 'recipients').textContent!;
    assert.match(text, /ההזמנות עוד לא זמינות/);
    assert.equal(/לא נשלחה בזמן/.test(text), false);
    assert.match(text, /01\/12\/2026/);
  });

  it('with commit available the original wording stays', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'expired', expiredAt: '2026-12-01T10:00:00.000Z' } }, { commitAvailable: true }) }) });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'recipients')));
    assert.match(row(ui, 'recipients').textContent!, /לא נשלחה בזמן/);
  });
});

describe('founder F-H: a list that came only from email sign-ups is a list', () => {
  it('step 1 is done and says how many active subscribers there are', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ recipients: { status: 'done', activeSubscribers: 42 } }) }) });
    const ui = mount();
    await waitFor(() => assert.ok(row(ui, 'recipients')));
    assert.equal(row(ui, 'recipients').querySelector('.setup-row__state')!.textContent, 'הושלם');
    assert.match(row(ui, 'recipients').textContent!, /42 נרשמים פעילים/);
    assert.equal(/שמורה עד|נשמרו/.test(row(ui, 'recipients').textContent!), false);
  });
});

describe('step 4 never names an address it did not use (critic P3-S3)', () => {
  it('not started names none; done names the confirmed address; a done step with no address says only that it was sent', async () => {
    installFetch({ '/api/setup': () => ({ json: body({ test_email: { status: 'not_started' } }) }) });
    const a = mount();
    await waitFor(() => assert.ok(row(a, 'test_email')));
    assert.equal(row(a, 'test_email').textContent!.includes('o@example.com'), false);
    cleanup();
    installFetch({ '/api/setup': () => ({ json: body({ test_email: { status: 'done', confirmedTo: 'x@example.com' } }) }) });
    const b = mount();
    await waitFor(() => assert.ok(row(b, 'test_email')));
    assert.match(row(b, 'test_email').textContent!, /x@example\.com/);
    cleanup();
    installFetch({ '/api/setup': () => ({ json: body({ test_email: { status: 'done' } }) }) });
    const c = mount();
    await waitFor(() => assert.ok(row(c, 'test_email')));
    assert.match(row(c, 'test_email').textContent!, new RegExp(hs.stepSub.testEmail.doneNoAddress));
    void wait;
  });
});
