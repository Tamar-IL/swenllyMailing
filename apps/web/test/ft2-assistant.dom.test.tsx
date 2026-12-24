/**
 * apps/web/test/ft2-assistant.dom.test.tsx — FT-2 Phase 5: the floating assistant, `/start`, the
 * landing rule, the poll lifecycle, every API state of doc 23 §15 (409 adoption, 400 length, diverted,
 * restart, terminal codes), the cards with the assistant down, the mode switch and the owner off-switch.
 * A real DOM against a scripted API (helpers/assistantApi.ts), checked against the real API's shapes.
 */
import { rtl, React, router, hooks, installFetch, calls, wait } from './helpers/dom.tsx';
import { fakeAssistant, ok, err, turn, setupBody, type Fake } from './helpers/assistantApi.ts';
import { settingsFixture } from './helpers/contract.ts';
import { campaignFixture, campaignPageFixture } from './helpers/contract.ts';
import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, useLocation } = router;
const { AppRoutes, ALL_ROUTE_PATHS } = await import('../src/app/routes.tsx');
const { assistantTiming } = await import('../src/lib/assistant.tsx');
const { a } = await import('../src/i18n/heAssistant.ts');
const hs = await import('../src/i18n/heSetup.ts');
const { firstHour } = await import('../src/i18n/index.ts');
const { CONVERSATION_RESTARTED_REPLY, PASTE_DIVERSION_REPLY } = await import('../../api/src/domain/assistant/prompt/fixedReplies.ts');

const SignedIn = ({ children }: { children: React.ReactNode }) =>
  hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null;
const Where = () => <output data-testid="where">{useLocation().pathname}</output>;

const IMPORT_CONFIG = { commitEnabled: true, xlsxEnabled: false, stagedTtlHours: 72, readyTtlDays: 30, maxRows: 5000, maxBytes: 1000000, consentBasisOptions: [], attestationVersion: 1, attestationText: '' };
type Opts = { fake?: Fake; setup?: Parameters<typeof setupBody>[0]; extra?: Parameters<typeof installFetch>[0]; path?: string };
function mount(o: Opts = {}) {
  const fake = o.fake ?? fakeAssistant();
  const log = installFetch({
    '/api/home': () => ok({ counters: { active: 0, pending: 0, unsubscribed: 0, bounced: 0, total: 0, broadcastsSent30d: 0, filesSent30d: 0 },
      heartbeat: { lastInboundAt: null, checkedAt: new Date().toISOString(), state: 'unknown' }, actionStrip: [],
      checklist: { addressReady: false, selfTestPassed: false, selfTestAt: null, firstBroadcastSent: false, complete: false }, lastActivityAt: null, consentMode: 'double_opt_in' }),
    '/api/settings': () => ok(settingsFixture()),
    '/api/imports/config': () => ok(IMPORT_CONFIG),
    '/api/setup': () => ok(setupBody(o.setup)),
    'PATCH /api/setup/mode': (req) => ok(setupBody({ ...o.setup, lastMode: req.body?.['mode'] as 'assistant' | 'manual', mode: req.body?.['mode'] as 'assistant' | 'manual' })),
    ...fake.routes(), ...o.extra,
  });
  const ui = render(
    <hooks.ToastProvider><hooks.AuthProvider>
      <MemoryRouter initialEntries={[o.path ?? '/files']}><SignedIn><AppRoutes /><Where /></SignedIn></MemoryRouter>
    </hooks.AuthProvider></hooks.ToastProvider>,
  );
  return { ui, fake, log };
}

const pill = (ui: ReturnType<typeof render>) => ui.queryByRole('button', { name: new RegExp(a.pill.label) });
async function openPanel(ui: ReturnType<typeof render>) {
  await waitFor(() => assert.ok(pill(ui)));
  fireEvent.click(pill(ui)!);
  await waitFor(() => assert.ok(ui.getByRole('log')));
}
const inPanel = (ui: ReturnType<typeof render>) => within(ui.getByRole('complementary'));
const box = (ui: ReturnType<typeof render>) => ui.getByRole('textbox', { name: a.input.label }) as HTMLTextAreaElement;
const type = (ui: ReturnType<typeof render>, text: string) => fireEvent.change(box(ui), { target: { value: text } });
const sendBtn = (ui: ReturnType<typeof render>) => ui.getByRole('button', { name: a.input.send }) as HTMLButtonElement;

beforeEach(() => {
  assistantTiming.pollMs = 15; assistantTiming.hiddenPollMs = 15; assistantTiming.slowMs = 80;
  assistantTiming.backoffMs = [10, 10, 10, 10]; assistantTiming.busyDoneMs = 120;
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); window.sessionStorage.clear(); });

describe('the landing rule (doc 21 §2.1)', () => {
  it('first ever login, assistant available: lands on /start, and records the choice so the next login is Home', async () => {
    const { ui, log } = mount({ path: '/', setup: { lastMode: null, mode: 'assistant' } });
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/start'));
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    await waitFor(() => assert.equal(calls(log, 'PATCH', '/api/setup/mode').length, 1));
    assert.deepEqual(calls(log, 'PATCH', '/api/setup/mode')[0]!.body, { mode: 'assistant' });
    assert.equal(pill(ui), null, 'no pill on /start: the conversation is the page');
  });

  it('a returning login (mode already chosen) lands on Home with the bubble present and CLOSED, never auto-open', async () => {
    const { ui } = mount({ path: '/', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(pill(ui)));
    assert.equal(ui.getByTestId('where').textContent, '/');
    assert.ok(ui.queryByRole('log') === null);
    assert.equal(pill(ui)!.getAttribute('aria-expanded'), 'false');
  });

  it('assistant unavailable: Home with the manual checklist, no bubble, no apology', async () => {
    const fake = fakeAssistant(); fake.config.available = false;
    const { ui } = mount({ fake, path: '/', setup: { lastMode: null, mode: 'manual' } });
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/'));
    await wait(60);
    assert.ok(pill(ui) === null);
    assert.ok(ui.queryByText(a.start.cta) === null);
  });

  it('owner switched it off: same as unavailable', async () => {
    const fake = fakeAssistant(); fake.config.ownerEnabled = false;
    const { ui } = mount({ fake, path: '/', setup: { lastMode: null, mode: 'manual' } });
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/'));
    await wait(80);
    assert.ok(pill(ui) === null);
  });

  it('a deep link is never redirected', async () => {
    const { ui } = mount({ path: '/files', setup: { lastMode: null, mode: 'assistant' } });
    await waitFor(() => assert.ok(pill(ui)));
    assert.equal(ui.getByTestId('where').textContent, '/files');
  });

  it('/start with the assistant unavailable goes Home', async () => {
    const fake = fakeAssistant(); fake.config.available = false;
    const { ui } = mount({ fake, path: '/start' });
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/'));
  });
});

describe('the bubble on every screen', () => {
  const walk = ALL_ROUTE_PATHS.filter((p) => p !== 'start').map((p) => `/${p.replace(/:[A-Za-z]+/g, 'abc')}`);
  for (const path of walk) {
    it(`${path}: the pill is there, text-labelled, with aria-expanded and aria-controls`, async () => {
      const { ui } = mount({ path: path === '/' ? '/#setup' : path });
      await waitFor(() => assert.ok(pill(ui)));
      const p = pill(ui)!;
      assert.equal(p.getAttribute('aria-expanded'), 'false');
      assert.equal(p.getAttribute('aria-controls'), 'assistant-panel');
      assert.ok(p.textContent?.includes(a.pill.label), 'never icon-only');
    });
  }
  it('the founder button stays on every screen next to it (P3-M1)', async () => {
    const { ui } = mount({ path: '/files' });
    await waitFor(() => assert.ok(pill(ui)));
    assert.equal(ui.getAllByRole('link', { name: hs.setupNav.manualButton }).length, 1);
  });
});

describe('the panel', () => {
  it('opens on click with the textarea focused, dir rtl, never-used empty state with the three chips', async () => {
    const { ui } = mount();
    await openPanel(ui);
    const panel = ui.getByRole('complementary', { name: a.panel.title });
    assert.equal(panel.getAttribute('dir'), 'rtl');
    await waitFor(() => assert.ok(document.activeElement === box(ui)));
    assert.equal(box(ui).getAttribute('dir'), 'auto');
    await waitFor(() => assert.ok(ui.getByText(a.empty.text)));
    for (const c of a.empty.chips) assert.ok(ui.getByRole('button', { name: c }));
    assert.equal(pill(ui)!.getAttribute('aria-expanded'), 'true');
  });

  it('Esc closes it and focus returns to the pill; the page behind stays usable (non-modal)', async () => {
    const { ui } = mount();
    await openPanel(ui);
    assert.equal(ui.getByRole('complementary').getAttribute('aria-modal'), null);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => assert.ok(ui.queryByRole('log') === null));
    await waitFor(() => assert.ok(document.activeElement === pill(ui)));
  });

  it('the close button closes it and returns focus to the pill', async () => {
    const { ui } = mount();
    await openPanel(ui);
    fireEvent.click(ui.getByRole('button', { name: a.panel.close }));
    await waitFor(() => assert.ok(ui.queryByRole('log') === null));
    await waitFor(() => assert.ok(document.activeElement === pill(ui)));
  });

  it('the privacy note names the provider, 30 days and 90 days; it is a disclosure, not a tooltip', async () => {
    const { ui } = mount();
    await openPanel(ui);
    const t = ui.getByRole('button', { name: a.panel.whatSees });
    assert.equal(t.getAttribute('aria-expanded'), 'false');
    fireEvent.click(t);
    const txt = document.getElementById('assistant-privacy')!.textContent!;
    assert.match(txt, /OpenAI/); assert.match(txt, /30 יום/); assert.match(txt, /90 יום/);
  });

  it('new conversation: confirm, then DELETE; the log empties', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'שלום' }, { seq: 2, role: 'assistant', text: 'תשובה' }] });
    const { ui, log } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('תשובה')));
    fireEvent.click(ui.getByRole('button', { name: a.panel.menu }));
    fireEvent.click(ui.getByRole('menuitem', { name: a.panel.newConversation }));
    fireEvent.click(ui.getByRole('button', { name: a.newConversationConfirm.confirm }));
    await waitFor(() => assert.equal(calls(log, 'DELETE', '/api/assistant/conversation').length, 1));
    await waitFor(() => assert.ok(ui.queryByText('תשובה') === null));
  });

  it('new conversation while a turn runs: 409, nothing deleted, P5-07 in the helper slot', async () => {
    const fake = fakeAssistant();
    const { ui } = mount({ fake, extra: { 'DELETE /api/assistant/conversation': () => err(409, 'turn_in_progress', { turnId: 't1' }) } });
    await openPanel(ui);
    fireEvent.click(ui.getByRole('button', { name: a.panel.menu }));
    fireEvent.click(ui.getByRole('menuitem', { name: a.panel.newConversation }));
    fireEvent.click(ui.getByRole('button', { name: a.newConversationConfirm.confirm }));
    await waitFor(() => assert.ok(ui.getByText(a.busy.noNew)));
  });

  it('the bubble is hidden while a modal is open', async () => {
    const { ui } = mount();
    await openPanel(ui);
    fireEvent.click(ui.getByRole('button', { name: a.panel.menu }));
    fireEvent.click(ui.getByRole('menuitem', { name: a.panel.newConversation }));
    await waitFor(() => assert.ok(pill(ui) === null));
  });
});

describe('sending and the poll lifecycle', () => {
  it('Enter sends (Shift+Enter does not); the reply arrives whole; cards render as they arrive, mid-turn', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn({ events: [{ seq: 1, kind: 'card', effect: null, refId: null, cardKind: 'handoff_settings', code: null }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'שלום');
    fireEvent.keyDown(box(ui), { key: 'Enter', shiftKey: true });
    assert.equal(fake.posted.length, 0);
    fireEvent.keyDown(box(ui), { key: 'Enter' });
    await waitFor(() => assert.deepEqual(fake.posted, ['שלום']));
    assert.equal(box(ui).value, '', 'sent text leaves the box');
    // the owner's message is shown from the local draft (not diverted), and the thinking row is a status
    await waitFor(() => assert.ok(ui.getByText(a.thinking)));
    // a card arrives while the turn is still running
    await waitFor(() => assert.ok(ui.getByText(a.card.handoffSettings.title)));
    assert.ok(ui.getByText(a.thinking), 'still thinking below the new card');
    assert.equal(sendBtn(ui).disabled, true);
    fake.messages = [{ seq: 1, role: 'owner', text: 'שלום' }, { seq: 2, role: 'card', kind: 'handoff_settings', id: null }, { seq: 3, role: 'assistant', text: 'הנה התשובה' }];
    fake.turns['t1'] = turn({ status: 'completed', reply: 'הנה התשובה', events: fake.turns['t1']!.events });
    await waitFor(() => assert.ok(ui.getByText('הנה התשובה')));
    assert.ok(ui.queryByText(a.thinking) === null);
    assert.equal(ui.getAllByText(a.card.handoffSettings.title).length, 1, 'the card is not duplicated by the refetch');
  });

  it('an empty or blank message is never sent (the server answers it with message_too_long)', async () => {
    const { ui, fake } = mount();
    await openPanel(ui);
    assert.equal(sendBtn(ui).disabled, true);
    type(ui, '   \n ');
    assert.equal(sendBtn(ui).disabled, true);
    fireEvent.keyDown(box(ui), { key: 'Enter' });
    await wait(40);
    assert.equal(fake.posted.length, 0);
  });

  it('after 15 s (here 80 ms) the same row says it is slow and offers עצירה; cancel keeps polling and moves focus to the textarea', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn();
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'שאלה'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.slow)));
    fireEvent.click(ui.getByRole('button', { name: a.stop }));
    await waitFor(() => assert.deepEqual(fake.cancelled, ['t1']));
    assert.ok(ui.getByText(a.stopping));
    assert.ok(document.activeElement === box(ui));
    fake.turns['t1'] = turn({ status: 'cancelled', code: 'cancelled' });
    await waitFor(() => assert.ok(ui.getByText(a.stopped.replace('{outcome}', a.outcome.nothing))));
  });

  it('the stopped line names what was prepared, from the turn event log, never a fixed "nothing was done"', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn({ status: 'cancelled', code: 'cancelled', events: [{ seq: 1, kind: 'effect', effect: 'group_created', refId: 'g1', cardKind: null, code: null }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(/הוכנו: קבוצה אחת/)));
  });

  it('an effect event refreshes the setup state (the checklist updates live)', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn({ status: 'completed', events: [{ seq: 1, kind: 'effect', effect: 'group_created', refId: 'g1', cardKind: null, code: null }] });
    const { ui, log } = mount({ fake });
    await openPanel(ui);
    const before = calls(log, 'GET', '/api/setup').length;
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(calls(log, 'GET', '/api/setup').length > before));
  });

  const CODES: [string, RegExp | string][] = [
    ['deadline', a.err.generic.replace('{outcome}', a.outcome.nothing)],
    ['timeout', a.err.generic.replace('{outcome}', a.outcome.nothing)],
    ['internal', a.err.generic.replace('{outcome}', a.outcome.nothing)],
    ['overloaded', a.err.generic.replace('{outcome}', a.outcome.nothing)],
    ['rate_limited', a.err.generic.replace('{outcome}', a.outcome.nothing)],
    ['result_rejected', a.err.rejected.replace('{outcome}', a.outcome.nothing)],
    ['refused', a.err.refused],
    ['cost_cap_upgrade', a.note.capUpgrade],
    ['cost_cap_top_plan', a.note.capTop],
    ['cost_cap_platform', a.note.capPlatform],
    ['disabled', a.note.killed],
    ['owner_off', a.note.killed],
  ];
  for (const [code, expected] of CODES) {
    it(`terminal code ${code} maps to its designed state`, async () => {
      const fake = fakeAssistant();
      fake.turns['t1'] = turn({ status: 'failed', code });
      const { ui } = mount({ fake });
      await openPanel(ui);
      if (code === 'disabled') fake.config.available = false;
      if (code === 'owner_off') fake.config.ownerEnabled = false;
      type(ui, 'שאלה'); fireEvent.click(sendBtn(ui));
      await waitFor(() => assert.ok(ui.getByText(expected as string)));
      if (code.startsWith('cost_cap') || code === 'disabled' || code === 'owner_off') {
        // input disabled (cap) or replaced (kill switch); the log is never dimmed or removed
        assert.ok(ui.getByRole('log'));
      } else {
        assert.equal(box(ui).disabled, false, 'input re-enabled');
      }
      if (code === 'refused') assert.ok(within(ui.getByRole('complementary')).queryByRole('button', { name: a.err.retry }) === null, 'retrying the same text refuses again');
      if (['deadline', 'internal', 'result_rejected'].includes(code)) assert.equal(within(ui.getByRole('complementary')).getAllByRole('button', { name: a.err.retry }).length, 1);
    });
  }

  it('cap codes disable the input with the reason as its placeholder; the upgrade variant carries the plans button, the platform one never does', async () => {
    for (const [code, plans] of [['cost_cap_upgrade', true], ['cost_cap_platform', false]] as const) {
      const fake = fakeAssistant(); fake.turns['t1'] = turn({ status: 'failed', code });
      const { ui } = mount({ fake });
      await openPanel(ui);
      type(ui, 'שאלה'); fireEvent.click(sendBtn(ui));
      await waitFor(() => assert.equal(box(ui).disabled, true));
      assert.equal(box(ui).getAttribute('placeholder'), a.input.unavailable);
      assert.equal(Boolean(ui.queryByRole('link', { name: a.note.plans })), plans);
      cleanup();
    }
  });

  it('two provider_unavailable in 5 minutes show the sticky provider-down note; one does not', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn({ status: 'failed', code: 'provider_unavailable' });
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'א'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(/העוזר לא הצליח לענות/)));
    assert.ok(ui.queryByText(a.note.down) === null);
    assert.equal(box(ui).disabled, false);
    fireEvent.click(inPanel(ui).getByRole('button', { name: a.err.retry }));
    await waitFor(() => assert.ok(ui.getByText(a.note.down)));
    assert.equal(box(ui).disabled, true);
    assert.ok(inPanel(ui).getByRole('link', { name: hs.setupNav.manualButton }), 'a way out to the manual path');
  });

  it('a poll failure backs off and keeps the log; it resumes when the network returns', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn();
    let fail = 2;
    const base = fake.routes()['GET /api/assistant/turns/t1']!;
    const { ui } = mount({ fake, extra: { 'GET /api/assistant/turns/t1': (r) => (fail-- > 0 ? err(500, 'internal') : base(r)) } });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await wait(80);
    fake.messages = [{ seq: 1, role: 'owner', text: 'x' }, { seq: 2, role: 'assistant', text: 'חזרתי' }];
    fake.turns['t1'] = turn({ status: 'completed', reply: 'חזרתי' });
    await waitFor(() => assert.ok(ui.getByText('חזרתי')));
  });

  it('the poll keeps running with the panel closed; the pill then shows the text badge and a hidden status (P5-11)', async () => {
    const fake = fakeAssistant();
    fake.turns['t1'] = turn();
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.thinking)));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => assert.ok(ui.queryByRole('log') === null));
    fake.messages = [{ seq: 1, role: 'owner', text: 'x' }, { seq: 2, role: 'assistant', text: 'ענו' }];
    fake.turns['t1'] = turn({ status: 'completed', reply: 'ענו' });
    await waitFor(() => assert.ok(ui.getByText('1 מחכה')));
    assert.ok(ui.getByText(a.pill.newReply));
    fireEvent.click(pill(ui)!);
    await waitFor(() => assert.ok(ui.getByText('ענו')));
    assert.equal(ui.queryByText('1 מחכה'), null, 'opening clears the badge');
  });
});

describe('resume (doc 21 §2.6)', () => {
  it('renders the stored conversation, in stored order, with the owner text and cards from the record', async () => {
    const fake = fakeAssistant({ messages: [
      { seq: 1, role: 'owner', text: 'הודעה ישנה' }, { seq: 2, role: 'assistant', text: 'תשובה ישנה' },
      { seq: 3, role: 'card', kind: 'handoff_settings', id: null },
    ] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('תשובה ישנה')));
    const text = ui.getByRole('log').textContent!;
    assert.ok(text.indexOf('הודעה ישנה') < text.indexOf('תשובה ישנה') && text.indexOf('תשובה ישנה') < text.indexOf(a.card.handoffSettings.title));
  });

  it('runningTurnId on load adopts the turn with עצירה at once, polls it, and does not duplicate a stored card', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'שאלה' }, { seq: 2, role: 'card', kind: 'handoff_settings', id: null }], runningTurnId: 't1' });
    fake.turns['t1'] = turn({ events: [{ seq: 1, kind: 'card', effect: null, refId: null, cardKind: 'handoff_settings', code: null }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByRole('button', { name: a.stop })));
    assert.equal(ui.getAllByText(a.card.handoffSettings.title).length, 1);
    fake.messages.push({ seq: 3, role: 'assistant', text: 'סיימתי' });
    fake.runningTurnId = null;
    fake.turns['t1'] = turn({ status: 'completed', reply: 'סיימתי', events: fake.turns['t1']!.events });
    await waitFor(() => assert.ok(ui.getByText('סיימתי')));
  });

  it('a last owner message with nothing after it shows P5-14 and נסו שוב, which sends that text again', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'שאלה שלא נענתה' }] });
    fake.turns['t1'] = turn({ status: 'completed', reply: 'ok' });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.err.unanswered)));
    fireEvent.click(inPanel(ui).getByRole('button', { name: a.err.retry }));
    await waitFor(() => assert.deepEqual(fake.posted, ['שאלה שלא נענתה']));
  });

  it('a failed conversation load shows the error with a retry and the manual path; nothing else is lost', async () => {
    let n = 0;
    const { ui } = mount({ extra: { 'GET /api/assistant/conversation': () => (n++ === 0 ? err(500, 'internal') : ok({ messages: [], runningTurnId: null })) } });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.panel.loadFailed)));
    assert.ok(inPanel(ui).getByRole('button', { name: a.panel.retry }));
    fireEvent.click(inPanel(ui).getByRole('button', { name: a.panel.retry }));
    await waitFor(() => assert.ok(ui.queryByText(a.panel.loadFailed) === null));
  });
});

describe('409 turn_in_progress: adopt, keep the typed text, never auto-send', () => {
  it('follows the other turn, keeps the draft byte-identical, disables send with the visible reason, and frees it after', async () => {
    const fake = fakeAssistant();
    fake.onPost = () => err(409, 'turn_in_progress', { turnId: 't2' });
    fake.turns['t2'] = turn();
    const { ui } = mount({ fake });
    await openPanel(ui);
    const typed = '  שלום  \n  עולם ';
    type(ui, typed); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByRole('button', { name: a.stop })));
    assert.equal(box(ui).value, typed);
    assert.ok(ui.getByText(a.busy.elsewhere));
    assert.equal(sendBtn(ui).disabled, true);
    assert.equal(box(ui).disabled, false, 'still typeable');
    fake.turns['t2'] = turn({ status: 'completed', reply: 'מהחלון השני' });
    fake.messages = [{ seq: 1, role: 'owner', text: 'מהחלון השני?' }, { seq: 2, role: 'assistant', text: 'מהחלון השני' }];
    await waitFor(() => assert.ok(ui.getByText(a.busy.done)));
    assert.equal(box(ui).value, typed, 'byte-identical after the turn ended');
    assert.equal(sendBtn(ui).disabled, false);
    assert.deepEqual(fake.posted, [typed], 'only the one attempt: nothing was auto-sent');
    await waitFor(() => assert.ok(ui.queryByText(a.busy.done) === null));
  });
});

describe('400 message_too_long and the counter (code points)', () => {
  it('no counter below 90%; near: remaining; over: exceeded + error + disabled send; never truncated', async () => {
    const { ui } = mount();
    await openPanel(ui);
    type(ui, 'א'.repeat(1700));
    assert.ok(ui.queryByText(/נותרו/) === null);
    type(ui, 'א'.repeat(1900));
    assert.ok(ui.getAllByText('נותרו 100 תווים').length >= 1);
    assert.equal(sendBtn(ui).disabled, false);
    type(ui, 'א'.repeat(2005));
    assert.ok(ui.getAllByText('חרגתם ב-5 תווים').length >= 1);
    assert.ok(ui.getAllByText(a.count.tooLong).length >= 1);
    assert.equal(sendBtn(ui).disabled, true);
    assert.equal(box(ui).value.length, 2005, 'text is never cut');
    assert.equal(box(ui).hasAttribute('maxlength'), false);
    assert.equal(box(ui).getAttribute('aria-invalid'), 'true');
  });

  it('counts Unicode code points: 2,000 emoji (4,000 UTF-16 units) are exactly at the limit, not over', async () => {
    const { ui } = mount();
    await openPanel(ui);
    type(ui, '😀'.repeat(2000));
    assert.ok(ui.queryByText(a.count.tooLong) === null);
    assert.equal(sendBtn(ui).disabled, false);
    type(ui, '😀'.repeat(2001));
    assert.ok(ui.getAllByText(a.count.tooLong).length >= 1);
  });

  it('the singular and dual forms of the counter', async () => {
    const fake = fakeAssistant(); fake.config.messageMaxChars = 20;
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.queryByRole('log')));
    type(ui, 'ב'.repeat(19)); assert.ok(ui.getAllByText('נותר תו אחד').length >= 1);
    type(ui, 'ב'.repeat(18)); assert.ok(ui.getAllByText('נותרו שני תווים').length >= 1);
    type(ui, 'ב'.repeat(21)); assert.ok(ui.getAllByText('חרגתם בתו אחד').length >= 1);
    type(ui, 'ב'.repeat(22)); assert.ok(ui.getAllByText('חרגתם בשני תווים').length >= 1);
  });

  it('the limit comes from /config when present (messageMaxChars) and falls back to 2000 when null', async () => {
    const fake = fakeAssistant(); fake.config.messageMaxChars = null;
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'א'.repeat(2000));
    assert.equal(sendBtn(ui).disabled, false);
    type(ui, 'א'.repeat(2001));
    assert.equal(sendBtn(ui).disabled, true);
  });

  it('a server 400 message_too_long (count mismatch) restores the draft exactly, shows the over state, no toast, focus stays', async () => {
    const fake = fakeAssistant();
    fake.onPost = () => err(400, 'message_too_long');
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'הודעה ארוכה לדעת השרת');
    fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.count.tooLong)));
    assert.equal(box(ui).value, 'הודעה ארוכה לדעת השרת');
    assert.equal(sendBtn(ui).disabled, true);
    type(ui, 'הודעה קצרה יותר');
    assert.equal(ui.queryByText(a.count.tooLong), null, 'editing clears the over state');
  });
});

describe('429, 5xx and the kill switch on send', () => {
  it('429 rate_limited without retryAfterSeconds: P5-15, send stays enabled, draft untouched', async () => {
    const fake = fakeAssistant(); fake.onPost = () => err(429, 'rate_limited');
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'עוד אחת'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.err.hourly)));
    assert.equal(box(ui).value, 'עוד אחת');
    assert.equal(sendBtn(ui).disabled, false);
  });

  it('429 with retryAfterSeconds names the time (under a minute, one, two, many minutes)', async () => {
    for (const [secs, expect] of [[30, 'פחות מדקה'], [60, 'דקה אחת'], [120, 'שתי דקות'], [600, '10 דקות']] as const) {
      const fake = fakeAssistant(); fake.onPost = () => err(429, 'rate_limited', { retryAfterSeconds: secs });
      const { ui } = mount({ fake });
      await openPanel(ui);
      type(ui, 'x'); fireEvent.click(sendBtn(ui));
      await waitFor(() => assert.ok(ui.getByText(a.err.hourlyAfter.replace('{time}', expect))));
      cleanup();
    }
  });

  it('network failure: P5-16 with נסו שוב, the draft is untouched; נסו שוב sends the draft again', async () => {
    const fake = fakeAssistant();
    let n = 0;
    fake.onPost = () => (n++ === 0 ? err(500, 'internal') : ok({ turnId: 't1', diverted: false }));
    fake.turns['t1'] = turn({ status: 'completed', reply: 'ok' });
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'שלחו אותי'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.err.sendFailed)));
    assert.equal(box(ui).value, 'שלחו אותי');
    fireEvent.click(inPanel(ui).getByRole('button', { name: a.err.retry }));
    await waitFor(() => assert.equal(fake.posted.length, 2));
  });

  it('503 disabled on send: the footer is replaced by the kill-switch sentence; after close the bubble unmounts', async () => {
    const fake = fakeAssistant(); fake.onPost = () => { fake.config.available = false; return err(503, 'disabled'); };
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.note.killed)));
    assert.ok(ui.queryByRole('textbox', { name: a.input.label }) === null);
    fireEvent.click(ui.getByRole('button', { name: a.panel.close }));
    await waitFor(() => assert.ok(pill(ui) === null));
  });

  it('403 owner_off behaves the same', async () => {
    const fake = fakeAssistant(); fake.onPost = () => { fake.config.ownerEnabled = false; return err(403, 'owner_off'); };
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.note.killed)));
  });
});

describe('a diverted message (the PII gate)', () => {
  it('POST diverted: the textarea and the sessionStorage draft are cleared, the conversation is refetched, no thinking row, no poll', async () => {
    const fake = fakeAssistant();
    fake.onPost = () => {
      fake.messages = [
        { seq: 1, role: 'owner', text: '', diverted: true, removedLines: 3 },
        { seq: 2, role: 'card', kind: 'import_review', id: 'b1' },
        { seq: 3, role: 'assistant', text: PASTE_DIVERSION_REPLY },
      ];
      return ok({ turnId: 't1', diverted: true });
    };
    const { ui, log } = mount({ fake, extra: { '/api/imports/b1': () => ok({ id: 'b1', filename: null, sheetCount: null, encodingOverride: null, source: 'chat_paste', status: 'ready', errorCode: null, rowCount: 3, detectedEncoding: null, headers: null, mapping: null, counts: { new: 3 }, suggestedMapping: null, reviewDigest: null, consentBasis: null, readyAt: null, readyExpiresAt: null, stagedExpiresAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), committedAt: null, haltedAt: null, haltReason: null, progress: { invitesScheduled: 0, invitesSent: 0, confirmed: 0, objections: 0, bounces: 0, estimatedFinishAt: null }, commitEnabled: true, createdAt: new Date().toISOString() }), '/api/imports/config': () => ok({ commitEnabled: true, xlsxEnabled: false, stagedTtlHours: 72, readyTtlDays: 30, maxRows: 5000, maxBytes: 1000000, consentBasisOptions: [], attestationVersion: 1, attestationText: '' }) } });
    await openPanel(ui);
    window.sessionStorage.setItem('swenlly.assistant.draft', 'moshe@example.com');
    type(ui, 'david@example.com\nmoshe@example.com\nsara@example.com');
    fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.withheld.line)));
    assert.equal(box(ui).value, '');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.draft'), null);
    assert.ok(ui.getByText('3 שורות לא נשמרו.'));
    assert.ok(ui.queryByText(a.thinking) === null);
    assert.equal(ui.container.innerHTML.includes('david@example.com'), false, 'no address is rendered anywhere');
    assert.equal(calls(log, 'GET', '/api/assistant/turns/t1').length, 0, 'a diverted turn is never polled');
    // stored order, no client reordering: marker, then card, then the reply
    const html = ui.getByRole('log').textContent!;
    assert.ok(html.indexOf(a.withheld.line) < html.indexOf(a.card.reviewTitle) || html.indexOf(a.withheld.line) < html.indexOf(a.card.pasteTitle));
    assert.ok(html.indexOf(a.card.pasteTitle) < html.indexOf('קיבלתי את ההודעה'));
  });

  for (const [n, expected] of [[1, 'שורה אחת לא נשמרה.'], [2, 'שתי שורות לא נשמרו.'], [12, '12 שורות לא נשמרו.']] as const) {
    it(`the marker for ${n} removed line(s): "${expected}", and no text of the message`, async () => {
      const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: '', diverted: true, removedLines: n }] });
      const { ui } = mount({ fake });
      await openPanel(ui);
      await waitFor(() => assert.ok(ui.getByText(expected)));
      assert.ok(ui.getByText(a.withheld.line));
      assert.equal(ui.container.querySelector('.msg--withheld')?.getAttribute('role'), null, 'never an alert');
    });
  }

  it('removedLines of 0 or missing: the count line is omitted entirely (never "0 שורות")', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: '', diverted: true, removedLines: 0 }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.withheld.line)));
    assert.equal(ui.container.querySelector('.msg__withheld-count'), null);
    assert.ok(ui.queryByText(/(^|\D)0 שורות/) === null, String(ui.queryByText(/0 שורות/)?.outerHTML));
  });

  it('a draft that looks like it holds an address or a number is never written to sessionStorage', async () => {
    const { ui } = mount();
    await openPanel(ui);
    type(ui, 'שלום, הכתובת a@b.co');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.draft'), null);
    type(ui, 'התקשרו 050-1234567');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.draft'), null);
    type(ui, 'טיוטה רגילה');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.draft'), 'טיוטה רגילה');
  });
});

describe('the over-long conversation (context_too_long), driven by the REAL API\'s recorded answers (QA 93 M-1)', () => {
  // `fixtures/recorded/overflow-context-too-long.json` is written by the acceptance test FT2.web-client-real-api (RECORD_FIXTURES=1) from
  // the real /turns/:id and /conversation answers of an over-long turn, and that test fails if the API stops sending exactly this.
  const wire = JSON.parse(readFileSync(new URL('./fixtures/recorded/overflow-context-too-long.json', import.meta.url), 'utf8')) as {
    turn: Parameters<typeof turn>[0]; conversationBefore: { messages: Fake['messages'] }; conversationAfter: { messages: Fake['messages'] };
  };

  it('keeps the log and its cards, appends the SERVER\'s notice (read from the poll, not the app copy) and the divider, offers no new-conversation button, never refetches', async () => {
    assert.equal(wire.turn?.code, 'context_too_long');
    const notice = wire.turn!.reply!;
    assert.ok(notice.length > 0 && notice !== a.restarted.line, 'the recorded notice is the API\'s own, not the egress line');
    const fake = fakeAssistant({ messages: wire.conversationBefore.messages });
    fake.turns['t1'] = turn(wire.turn);
    const { ui, log } = mount({ fake });
    await openPanel(ui);
    const lastOld = wire.conversationBefore.messages.filter((m) => m.role === 'assistant').map((m) => String(m['text'])).at(-1)!;
    await waitFor(() => assert.ok(ui.getAllByText(lastOld).length >= 1));
    const convBefore = calls(log, 'GET', '/api/assistant/conversation').length;
    fake.messages = wire.conversationAfter.messages;     // the server archived it: the next read is empty
    type(ui, 'ועוד אחת'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(notice)));
    assert.ok(ui.getByText(a.restarted.divider));
    assert.ok(ui.getAllByText(lastOld).length >= 1, 'the visible log stays');
    assert.equal(calls(log, 'GET', '/api/assistant/conversation').length, convBefore, 'no refetch of the archived (empty) conversation');
    assert.equal(ui.queryAllByRole('button', { name: a.panel.newConversation }).filter((b) => !b.closest('[role="menu"]')).length, 0, 'no new-conversation button on the row');
    assert.equal(calls(log, 'DELETE', '/api/assistant/conversation').length, 0);
    assert.equal(box(ui).disabled, false, 'the owner can keep writing: the next message opens the clean conversation');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), '1');
  });
});

describe('the restarted conversation (egress_blocked)', () => {
  const restartFake = () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'ישן' }, { seq: 2, role: 'assistant', text: 'תשובה ישנה' }, { seq: 3, role: 'card', kind: 'handoff_settings', id: null }] });
    fake.turns['t1'] = turn({ status: 'failed', code: 'egress_blocked', reply: CONVERSATION_RESTARTED_REPLY });
    return fake;
  };

  it('the app copy equals the API constant (a drift guard)', () => {
    assert.equal(a.restarted.line, CONVERSATION_RESTARTED_REPLY);
  });

  it('keeps the old log with its live cards, appends the warning row (P5-03/04) and the divider, no retry button, input enabled; never refetches the (now empty) conversation', async () => {
    const fake = restartFake();
    const { ui, log } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('תשובה ישנה')));
    type(ui, 'חדש'); 
    const convBefore = calls(log, 'GET', '/api/assistant/conversation').length;
    fake.messages = [];                                  // the server archived it: the next read is empty
    fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.restarted.line)));
    assert.ok(ui.getByText(a.restarted.note));
    assert.ok(ui.getByText(a.restarted.divider));
    assert.ok(ui.getByText('תשובה ישנה'), 'the old log stays');
    assert.ok(ui.getByRole('link', { name: a.card.handoffSettings.button }), 'old cards still work');
    assert.ok(within(ui.getByRole('complementary')).queryByRole('button', { name: a.err.retry }) === null);
    assert.equal(box(ui).disabled, false);
    assert.equal(calls(log, 'GET', '/api/assistant/conversation').length, convBefore, 'no refetch after egress_blocked');
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), '1', 'a boolean only');
    assert.equal(ui.container.querySelector('.assistant-row--error')?.getAttribute('role'), 'status');
  });

  it('after a reload the old conversation is gone: the empty log shows the divider and note once, then the plain empty state after the next send', async () => {
    window.sessionStorage.setItem('swenlly.assistant.restarted', '1');
    const fake = fakeAssistant();                        // the server answers an empty conversation
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(new RegExp(a.restarted.note))));
    assert.equal(ui.queryByText(a.empty.text), null, 'instead of the never-used empty state');
    fake.turns['t1'] = turn({ status: 'completed', reply: 'ok' });
    type(ui, 'שלום'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), null));
  });

  it('with the panel closed it badges the pill and announces politely', async () => {
    const fake = restartFake();
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'חדש'); fireEvent.click(sendBtn(ui));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => assert.ok(ui.getByText('1 מחכה')));
  });
});

describe('cards keep working with the assistant endpoint returning 503 (doc 21 §4.5)', () => {
  it('every button on the cards still does its job', async () => {
    const fake = fakeAssistant({ messages: [
      { seq: 1, role: 'card', kind: 'import_upload', id: null }, { seq: 2, role: 'card', kind: 'handoff_settings', id: null },
      { seq: 3, role: 'card', kind: 'handoff_subscribers', id: null }, { seq: 4, role: 'card', kind: 'group_assign', id: null },
      { seq: 5, role: 'card', kind: 'composer', id: 'd1' }, { seq: 6, role: 'card', kind: 'manual_setup', id: null },
    ] });
    fake.onPost = () => err(503, 'disabled');
    const { ui, log } = mount({ fake, extra: {
      'POST /api/assistant/messages': () => err(503, 'disabled'),
      '/api/imports/config': () => ok({ commitEnabled: true, xlsxEnabled: false, stagedTtlHours: 72, readyTtlDays: 30, maxRows: 5000, maxBytes: 1000000, consentBasisOptions: [], attestationVersion: 1, attestationText: '' }),
      'POST /api/imports/paste': () => ok({ id: 'b9', status: 'staged', source: 'paste_card', errorCode: null }),
    } });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getAllByText(a.card.addTitle).length >= 1));
    // the add-recipients card: the paste tab posts to the import pipeline, never to chat
    fireEvent.click(ui.getAllByRole('tab', { name: a.card.tabs.paste })[0]!);
    const ta = await waitFor(() => { const el = document.querySelector('.import-paste textarea') as HTMLTextAreaElement; assert.ok(el); return el; });
    fireEvent.change(ta, { target: { value: 'x@example.com' } });
    fireEvent.submit(ta.closest('form')!);
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/imports/paste').length, 1));
    assert.equal(calls(log, 'POST', '/api/assistant/messages').length, 0, 'pasted text never goes to the chat endpoint');
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/subscribers/import/b9'));
    // hand-off links are real links
    await waitFor(() => assert.ok(ui.getByRole('link', { name: a.card.handoffSettings.button })));
    assert.equal(ui.getByRole('link', { name: a.card.handoffSettings.button }).getAttribute('href'), '/settings');
    assert.equal(ui.getByRole('link', { name: a.card.handoffSubscribers.button }).getAttribute('href'), '/subscribers');
    assert.equal(ui.getByRole('link', { name: a.card.groupsOpen }).getAttribute('href'), '/subscribers/groups');
    assert.equal(ui.getByRole('link', { name: a.card.handoffSend.button }).getAttribute('href'), '/broadcasts/new?draft=d1');
    // every card carries the real-text source label
    for (const c of ui.container.querySelectorAll('.sys-card')) {
      const label = c.querySelector('.sys-card__source');
      assert.equal(label?.textContent, a.card.source);
      assert.equal(label?.closest('[aria-hidden="true"]'), null);
    }
  });

  it('a card whose record is gone says so in a sentence, with no actions', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'card', kind: 'import_review', id: 'gone' }] });
    const { ui } = mount({ fake, extra: { '/api/imports/gone': () => err(404, 'not_found'), '/api/imports/config': () => err(404, 'not_found') } });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.card.stale)));
  });

  it('the stored notice renders the "הכנתי" card with open links and no Undo it cannot honour', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'notice', effects: [{ effect: 'group_created', ref_id: 'g1' }, { effect: 'template_created', ref_id: 't7' }] }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.card.prepared.replace('{kinds}', `${a.card.effectGroup}${a.outcome.kindSeparator}${a.card.effectTemplate}`))));
    assert.equal(ui.getByRole('link', { name: a.card.openAria.replace('{what}', a.card.effectGroup) }).getAttribute('href'), '/subscribers/groups/g1');
    assert.ok(ui.queryByRole('button', { name: /ביטול הפעולה/ }) === null);
  });
});

describe('the setup-mode switch (doc 23 §15.6)', () => {
  it('הגדרה ידנית still navigates to /#setup AND records the choice, with the toast', async () => {
    const { ui, log } = mount({ path: '/files' });
    await waitFor(() => assert.ok(pill(ui)));
    fireEvent.click(ui.getByRole('link', { name: hs.setupNav.manualButton }));
    await waitFor(() => assert.equal(calls(log, 'PATCH', '/api/setup/mode').length, 1));
    assert.deepEqual(calls(log, 'PATCH', '/api/setup/mode')[0]!.body, { mode: 'manual' });
    await waitFor(() => assert.ok(ui.getByText(a.mode.toManualToast)));
    assert.equal(ui.getByTestId('where').textContent, '/');
  });

  it('a failed PATCH is silent and never blocks the owner', async () => {
    const { ui } = mount({ path: '/files', extra: { 'PATCH /api/setup/mode': () => err(500, 'internal') } });
    await waitFor(() => assert.ok(pill(ui)));
    fireEvent.click(ui.getByRole('link', { name: hs.setupNav.manualButton }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/'));
  });

  it('with the assistant unavailable the button does not PATCH and nothing about modes renders', async () => {
    const fake = fakeAssistant(); fake.config.available = false;
    const { ui, log } = mount({ fake, path: '/files', setup: { mode: 'manual', lastMode: null } });
    fireEvent.click(await ui.findByRole('link', { name: hs.setupNav.manualButton }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, '/'));
    await wait(40);
    assert.equal(calls(log, 'PATCH', '/api/setup/mode').length, 0);
    assert.ok(ui.queryByText(a.mode.isManual) === null);
    assert.ok(ui.queryByRole('button', { name: a.mode.toAssistant }) === null);
  });

  it('Home, manual mode: the sentence and "להמשיך עם העוזר"; pressing it PATCHes assistant, toasts, opens the panel with the stored conversation', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'ישן' }, { seq: 2, role: 'assistant', text: 'תשובה שמורה' }] });
    const { ui, log } = mount({ fake, path: '/#setup', setup: { mode: 'manual', lastMode: 'manual' } });
    await waitFor(() => assert.ok(ui.getByText(a.mode.isManual)));
    fireEvent.click(ui.getByRole('button', { name: a.mode.toAssistant }));
    await waitFor(() => assert.ok(calls(log, 'PATCH', '/api/setup/mode').some((c) => (c.body as { mode: string }).mode === 'assistant')));
    await waitFor(() => assert.ok(ui.getByText(a.mode.toast)));
    await waitFor(() => assert.ok(ui.getByRole('log')));
    await waitFor(() => assert.ok(ui.getByText('תשובה שמורה')));
    await waitFor(() => assert.ok(ui.getByText(a.mode.isAssistant)));
    assert.equal(ui.queryByRole('button', { name: a.mode.toAssistant }), null, 'a no-op button is removed');
    assert.ok(ui.getByText(/ברוכים השבים\. נשארנו בצעד 1: נרשמים\./));
  });

  it('a failed PATCH still opens the panel and shows P5-20 quietly', async () => {
    const { ui } = mount({ path: '/#setup', setup: { mode: 'manual', lastMode: 'manual' }, extra: { 'PATCH /api/setup/mode': () => err(500, 'internal') } });
    await waitFor(() => assert.ok(ui.getByText(a.mode.isManual)));
    fireEvent.click(ui.getByRole('button', { name: a.mode.toAssistant }));
    await waitFor(() => assert.ok(ui.getByText(a.mode.saveFailed)));
    assert.ok(ui.getByRole('log'));
    assert.equal(ui.getByText(a.mode.saveFailed).getAttribute('role'), 'status');
  });

  it('if the server answers mode manual (the assistant became unavailable) nothing opens', async () => {
    const { ui } = mount({ path: '/#setup', setup: { mode: 'manual', lastMode: 'manual' }, extra: { 'PATCH /api/setup/mode': () => ok(setupBody({ mode: 'manual', lastMode: 'assistant' })) } });
    await waitFor(() => assert.ok(ui.getByText(a.mode.isManual)));
    fireEvent.click(ui.getByRole('button', { name: a.mode.toAssistant }));
    await wait(80);
    assert.ok(ui.queryByRole('log') === null);
  });

  it('a checklist row click in assistant mode appends an app turn and its card (no model call); in manual mode it is the real link', async () => {
    const { ui, log } = mount({ path: '/#setup', setup: { mode: 'assistant', lastMode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.mode.isAssistant)));
    fireEvent.click(within(ui.container.querySelector('.checklist') as HTMLElement).getByRole('link', { name: /נרשמים/ }));
    await waitFor(() => assert.ok(ui.getByText(a.start.stepTurn.recipients)));
    assert.ok(ui.getAllByText(a.card.addTitle).length >= 1);
    assert.equal(calls(log, 'POST', '/api/assistant/messages').length, 0);
    assert.equal(ui.getByTestId('where').textContent, '/', 'did not navigate');
    cleanup();
    const m = mount({ path: '/#setup', setup: { mode: 'manual', lastMode: 'manual' } });
    await waitFor(() => assert.ok(m.ui.getByText(a.mode.isManual)));
    assert.equal(within(m.ui.container.querySelector('.checklist') as HTMLElement).getAllByRole('link', { name: /נרשמים/ })[0]!.getAttribute('href'), '/subscribers/import');
  });
});

describe('/start', () => {
  it('opens with a short first message, the add-recipients card, the three chips and the checklist rail; הגדרה ידנית in the bar AND the rail', async () => {
    const { ui } = mount({ path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    const msg = ui.container.querySelector('.msg--first')!.textContent!;
    assert.match(msg, /תוכנה, לא אדם, וייתכן שאטעה/); assert.doesNotMatch(msg, /OpenAI/, 'where the words go is said where they are typed');
    assert.ok(ui.getAllByText(a.card.addTitle).length >= 1);
    for (const c of [a.start.chips.pending, a.start.chips.why, a.start.chips.noFile]) assert.ok(ui.getByRole('button', { name: c }));
    assert.ok(ui.container.querySelector('.start__rail .checklist'));
    assert.equal(ui.getAllByRole('link', { name: hs.setupNav.manualButton }).length, 2);
    assert.equal(ui.container.querySelector('.msg--first span[lang="en"]')?.textContent, 'Swenlly');
  });

  it('"אין לי קובץ" yields the fixed assistant text and the card with the paste tab focused, without a model call; chips then disappear', async () => {
    const { ui, log } = mount({ path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    fireEvent.click(ui.getByRole('button', { name: a.start.chips.noFile }));
    await waitFor(() => assert.ok(ui.getByText(a.start.noFile[0]!)));
    assert.equal(calls(log, 'POST', '/api/assistant/messages').length, 0);
    assert.ok(ui.queryByRole('button', { name: a.start.chips.why }) === null);
    assert.equal(ui.getAllByRole('tab', { name: a.card.tabs.paste }).some((t) => t.getAttribute('aria-selected') === 'true'), true);
  });

  it('a model chip sends its text as an owner message', async () => {
    const fake = fakeAssistant(); fake.turns['t1'] = turn({ status: 'completed', reply: 'ok' });
    fake.onPost = (text) => { fake.messages.push({ seq: 1, role: 'owner', text }); return ok({ turnId: 't1', diverted: false }); };
    const { ui } = mount({ fake, path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    fireEvent.click(ui.getByRole('button', { name: a.start.chips.why }));
    await waitFor(() => assert.ok(ui.container.querySelector('.assistant-disclosure')));
    assert.deepEqual(fake.posted, [], 'nothing leaves before the owner has read where it goes');
    fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.deepEqual(fake.posted, [a.start.chips.why]));
    await waitFor(() => assert.ok(ui.container.querySelector('.assistant-disclosure') === null, 'said once in a conversation'));
  });

  it('says who gets the words, for how long and how to turn it off, at the first touch of the box and before any can be sent; here and in the panel', async () => {
    const said = (el: ParentNode) => { const d = el.querySelector('.assistant-disclosure')?.textContent ?? ''; for (const x of [/OpenAI/, /30 יום/, /90 יום/, /לכבות/]) assert.match(d, x); };
    const { ui } = mount({ path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    assert.ok(ui.container.querySelector('.assistant-disclosure') === null);
    fireEvent.focus(box(ui)); said(ui.container);
    cleanup(); window.sessionStorage.clear();
    const p = mount(); await openPanel(p.ui);
    type(p.ui, 'שאלה'); said(p.ui.container);
    assert.ok(box(p.ui).getAttribute('aria-describedby')!.includes(p.ui.container.querySelector('.assistant-disclosure')!.id));
  });

  it('asks for the sender details before anything else is written, once, and says so when they are there', async () => {
    let line = '';
    const settingsNow = () => { const f = settingsFixture() as { settings: object }; return ok({ ...f, settings: { ...f.settings, senderIdentityLine: line } }); };
    const t = firstHour.senderAsk;
    const { ui, log } = mount({ path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' },
      extra: { '/api/settings': settingsNow, 'PATCH /api/settings': (req) => { line = String(req.body!['senderIdentityLine']); return settingsNow(); } } });
    const field = await ui.findByLabelText(t.label);
    fireEvent.change(field, { target: { value: ' רחוב האלה 5 ' } });
    fireEvent.click(ui.getByRole('button', { name: t.save }));
    await waitFor(() => assert.ok(ui.getByText(t.ready)));
    assert.deepEqual(calls(log, 'PATCH', '/api/settings')[0]!.body, { senderIdentityLine: 'רחוב האלה 5' });
    assert.ok(ui.queryByLabelText(t.label) === null);
  });

  it('a checklist row click on /start appends the app turn and card in the same log', async () => {
    const { ui } = mount({ path: '/start', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    fireEvent.click(ui.getByRole('link', { name: /קבוצות/ }));
    await waitFor(() => assert.ok(ui.getByText(a.start.stepTurn.groups)));
    assert.ok(ui.getByRole('link', { name: a.card.groupsOpen }));
  });
});

describe('the owner off-switch (Settings, doc 21 §4.6)', () => {
  const settings = {};
  it('switching off PATCHes {enabled:false}, toasts, and the bubble disappears; switching on brings it back', async () => {
    const fake = fakeAssistant();
    const { ui, log } = mount({ fake, path: '/settings/connections', extra: settings });
    await waitFor(() => assert.ok(ui.getByRole('radio', { name: a.settings.off })));
    await waitFor(() => assert.ok(pill(ui)));
    fireEvent.click(ui.getByRole('radio', { name: a.settings.off }));
    await waitFor(() => assert.deepEqual(calls(log, 'PATCH', '/api/settings/assistant')[0]!.body, { enabled: false }));
    await waitFor(() => assert.ok(pill(ui) === null));
    assert.ok(ui.getByText(a.settings.toastOff));
    fireEvent.click(ui.getByRole('radio', { name: a.settings.on }));
    await waitFor(() => assert.ok(pill(ui)));
  });

  it('the section is not there when the assistant does not exist for this deployment', async () => {
    const fake = fakeAssistant(); fake.config.available = false;
    const { ui } = mount({ fake, path: '/settings/connections', extra: settings });
    await wait(80);
    assert.ok(ui.queryByRole('radio', { name: a.settings.off }) === null);
  });
});

describe('accessibility and bidi', () => {
  it('nothing in the panel is assertive: no role=alert, no aria-live=assertive, across the error states', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: '', diverted: true, removedLines: 2 }, { seq: 2, role: 'owner', text: 'שאלה' }] });
    fake.turns['t1'] = turn({ status: 'failed', code: 'deadline' });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.err.unanswered)));
    type(ui, 'א'.repeat(2100));
    const panel = ui.getByRole('complementary');
    assert.equal(panel.querySelector('[role="alert"], [aria-live="assertive"]'), null);
    assert.equal(ui.getByRole('log').getAttribute('aria-live'), 'polite');
    assert.equal(ui.getByRole('log').getAttribute('aria-relevant'), 'additions');
    assert.equal(ui.getByRole('log').getAttribute('aria-label'), a.panel.logLabel);
  });

  it('the thinking row is a status node; the counter is not live (a hidden status changes on state change only)', async () => {
    const fake = fakeAssistant(); fake.turns['t1'] = turn();
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'x'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.equal(ui.getByText(a.thinking).getAttribute('role'), 'status'));
    cleanup();
    const m = mount();
    await openPanel(m.ui);
    type(m.ui, 'א'.repeat(1900));
    const counter = m.ui.getAllByText('נותרו 100 תווים').find((e) => e.classList.contains('assistant-count'))!;
    assert.equal(counter.closest('[aria-live]'), null);
    assert.equal(counter.closest('[role="status"]'), null);
  });

  it('every message has its visually hidden prefix; the card label is real text', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'שאלה' }, { seq: 2, role: 'assistant', text: 'תשובה' }, { seq: 3, role: 'card', kind: 'handoff_settings', id: null }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('תשובה')));
    for (const p of [a.prefix.owner, a.prefix.assistant, a.prefix.card]) assert.ok(ui.getAllByText(p)[0]!.classList.contains('visually-hidden'));
  });

  it('the textarea is dir=auto, has a real label, and the helper line is wired with aria-describedby', async () => {
    const { ui } = mount();
    await openPanel(ui);
    assert.equal(box(ui).getAttribute('dir'), 'auto');
    const ids = box(ui).getAttribute('aria-describedby')!.split(' ');
    assert.ok(ids.some((id) => document.getElementById(id)?.textContent === a.input.helper));
  });

  it('the assistant stylesheet follows the logical-property rule (the CI grep of 15 §3.4, applied to this file too)', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../src/styles/assistant.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/(margin|padding|border)-(left|right)\s*:|^\s*(left|right)\s*:|text-align\s*:\s*(left|right)/m.test(css), false);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'zero new colours: no hex in this file');
  });
});

describe('the Hebrew register marks (F-C)', () => {
  it('every string of P5-01..P5-21 is marked F-C pending in heAssistant.ts so the review can find them', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/i18n/heAssistant.ts', import.meta.url), 'utf8');
    for (const key of ['withheld: {', 'line: \'ההודעה לא מוצגת', 'toAssistant', 'isManual', 'isAssistant', 'saveFailed', 'toast:', 'refused:', 'unanswered', 'hourly:', 'sendFailed', 'divider:', 'noNew']) {
      const line = src.split('\n').find((l) => l.includes(key) && !key.endsWith('{'));
      if (key.endsWith('{')) continue;
      assert.ok(line, `no line for ${key}`);
      assert.match(line!, /F-C pending/, `${key} is not marked`);
    }
  });
});

describe('QA 86 regressions (keyboard focus, bidi, skip link)', () => {
  it('K1: sending by the button keeps focus in the textarea', async () => {
    const fake = fakeAssistant(); fake.turns['t1'] = turn();
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'שלום');
    sendBtn(ui).focus();
    fireEvent.submit(box(ui).closest('form')!);
    await waitFor(() => assert.equal(fake.posted.length, 1));
    assert.ok(document.activeElement === box(ui));
    await waitFor(() => assert.equal(sendBtn(ui).disabled, true));
    assert.ok(document.activeElement === box(ui));
  });

  it('K2: after the new-conversation confirm closes, focus is in the textarea, not on the body', async () => {
    const { ui } = mount();
    await openPanel(ui);
    fireEvent.click(ui.getByRole('button', { name: a.panel.menu }));
    fireEvent.click(ui.getByRole('menuitem', { name: a.panel.newConversation }));
    fireEvent.click(ui.getByRole('button', { name: a.newConversationConfirm.cancel }));
    await waitFor(() => assert.ok(document.activeElement === box(ui)));
  });

  it('R1: an address inside an assistant paragraph is its own bdi run', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'assistant', text: 'שלחתי אל moshe@example.com, ואל sara@walla.example.' }] });
    const { ui } = mount({ fake });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('moshe@example.com')));
    assert.equal(ui.getByText('moshe@example.com').tagName, 'BDI');
    assert.equal(ui.getByText('sara@walla.example').tagName, 'BDI');
  });

  it('S1: the skip link targets the pill, which exists, and opens the panel', async () => {
    const { ui } = mount();
    await waitFor(() => assert.ok(pill(ui)));
    const link = ui.getByRole('link', { name: a.skipLink });
    assert.equal(link.getAttribute('href'), '#assistant-pill');
    assert.ok(document.getElementById('assistant-pill'));
    fireEvent.click(link);
    await waitFor(() => assert.ok(ui.getByRole('log')));
  });
});

// ---------------------------------------------------------------------------------------------
// Phase 6 fix round (code review 89 M1 M2 m1 m2 m6 m8 m9; QA 88 D-2 D-4)
// ---------------------------------------------------------------------------------------------
describe('review 89 M1: retry after a failed SEND resends the text that failed, not the last answered one', () => {
  it('A answered, B fails, נסו שוב posts B (posted = [A, B, B])', async () => {
    const fake = fakeAssistant();
    let n = 0;
    fake.onPost = (t) => {
      n += 1;
      if (n === 2) return err(500, 'internal');
      fake.messages.push({ seq: fake.messages.length + 1, role: 'owner', text: t }, { seq: fake.messages.length + 2, role: 'assistant', text: 'תשובה' });
      return ok({ turnId: 't1', diverted: false });
    };
    fake.turns['t1'] = turn({ status: 'completed', reply: 'תשובה' });
    const { ui } = mount({ fake });
    await openPanel(ui);
    type(ui, 'אלף'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText('תשובה')));
    type(ui, 'בית'); fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.err.sendFailed)));
    fireEvent.click(inPanel(ui).getByRole('button', { name: a.err.retry }));
    await waitFor(() => assert.equal(fake.posted.length, 3));
    assert.deepEqual(fake.posted, ['אלף', 'בית', 'בית']);
  });
});

describe('review 89 M2: Settings "delete conversation" clears what is on screen too', () => {
  it('after an egress restart, deleting from Settings leaves an empty log (frozen rows, restart flag and all)', async () => {
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'owner', text: 'ישן' }, { seq: 2, role: 'assistant', text: 'תשובה ישנה' }] });
    fake.turns['t1'] = turn({ status: 'failed', code: 'egress_blocked', reply: CONVERSATION_RESTARTED_REPLY });
    const { ui } = mount({ fake, path: '/settings/connections' });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText('תשובה ישנה')));
    type(ui, 'חדש'); fake.messages = [];
    fireEvent.click(sendBtn(ui));
    await waitFor(() => assert.ok(ui.getByText(a.restarted.line)));
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), '1');
    fireEvent.click(ui.getByRole('button', { name: a.panel.close }));
    fireEvent.click(ui.getByRole('button', { name: a.settings.clear }));
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: a.settings.clearDo }));
    await waitFor(() => assert.ok(ui.getByText(a.settings.cleared)));
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), null);
    fireEvent.click(pill(ui)!);
    await waitFor(() => assert.ok(ui.getByRole('log')));
    assert.equal(ui.queryByText('תשובה ישנה'), null, 'the deleted history is not on screen');
    assert.equal(ui.queryByText(a.restarted.line), null);
  });
});

describe('the button behind a dialog', () => {
  it('is gone the moment one opens and back the moment it closes, not a while after', async () => {
    const { ui } = mount({ path: '/settings/connections' });
    await waitFor(() => assert.ok(pill(ui)));
    fireEvent.click(await ui.findByRole('button', { name: a.settings.clear }));
    assert.ok(ui.getByRole('dialog') && pill(ui) === null);
    fireEvent.click(within(ui.getByRole('dialog')).getByRole('button', { name: a.settings.clearCancel }));
    // No waiting here on purpose: a slow computer showed the page without the button for up to 0.8 s.
    assert.ok(ui.queryByRole('dialog') === null && pill(ui) !== null);
  });
});

describe('review 89 m2: a first conversation load that failed still adopts a running turn on retry', () => {
  it('the retry polls the running turn', async () => {
    const fake = fakeAssistant(); fake.runningTurnId = 't1'; fake.turns['t1'] = turn();
    let first = true;
    const { ui, log } = mount({ fake, extra: { 'GET /api/assistant/conversation': () => {
      if (first) { first = false; return err(500, 'internal'); }
      return ok({ messages: fake.messages, runningTurnId: fake.runningTurnId });
    } } });
    await openPanel(ui);
    await waitFor(() => assert.ok(ui.getByText(a.panel.loadFailed)));
    assert.equal(calls(log, 'GET', '/api/assistant/turns/t1').length, 0);
    fireEvent.click(inPanel(ui).getAllByRole('button', { name: a.panel.retry })[0]!);
    await waitFor(() => assert.ok(calls(log, 'GET', '/api/assistant/turns/t1').length > 0));
    await waitFor(() => assert.ok(ui.getByText(a.thinking)));
  });
});

describe('review 89 m1: sign-out removes the assistant draft and the restart flag from the tab', () => {
  it('signOut() clears both keys', async () => {
    window.sessionStorage.setItem('swenlly.assistant.draft', 'טיוטה של בעלים קודם');
    window.sessionStorage.setItem('swenlly.assistant.restarted', '1');
    installFetch({ 'POST /api/auth/logout': () => ok({}) });
    const Probe = () => { const au = hooks.useAuth(); return <button onClick={() => void au.signOut()}>out</button>; };
    const ui = render(<hooks.ToastProvider><hooks.AuthProvider><Probe /></hooks.AuthProvider></hooks.ToastProvider>);
    fireEvent.click(await ui.findByRole('button', { name: 'out' }));
    await waitFor(() => assert.equal(window.sessionStorage.getItem('swenlly.assistant.draft'), null));
    assert.equal(window.sessionStorage.getItem('swenlly.assistant.restarted'), null);
  });
});

describe('review 89 m6: owner-authored text is never a String.replace replacement or concatenated into a Hebrew title', () => {
  it('a display name with $& is shown as typed on /start', async () => {
    const { ui } = mount({ path: '/start', setup: { lastMode: null, mode: 'assistant' }, extra: {
      '/api/auth/me': () => ok({ ...hooksMe(), user: { id: 'u1', email: 'o@example.com', displayName: 'משה $& $\'', role: 'owner' } }),
    } });
    await waitFor(() => assert.ok(ui.getByText(a.start.cta)));
    assert.ok(ui.getByText(a.start.greeting.replace('{name}', () => 'משה $& $\'')));
  });

  it('the group card title isolates the group name in a bdi', async () => {
    const G = '33333333-3333-4333-8333-333333333333';
    const fake = fakeAssistant({ messages: [{ seq: 1, role: 'card', kind: 'group_assign', id: G }] });
    const { ui } = mount({ fake, extra: { [`/api/groups/${G}`]: () => ok({ group: { id: G, name: 'VIP Club', members: 3, active: 2, pending: 1, createdByAssistant: false, ownerSaved: true, createdAt: '2026-12-01T00:00:00Z' } }) } });
    await openPanel(ui);
    const h = await waitFor(() => { const e = ui.container.querySelector('.sys-card__title'); assert.ok(e && e.textContent?.includes('VIP')); return e!; });
    const b = h.querySelector('bdi');
    assert.ok(b, 'the name is inside a bdi');
    assert.equal(b!.textContent, 'VIP Club');
    assert.equal(b!.getAttribute('dir'), 'auto');
  });
});
const hooksMe = () => ({ tenant: { id: 't1', slug: 'shop', displayName: 'חנות', ownerEmail: 'o@example.com', consentMode: 'double_opt_in', assistantEnabled: false }, addresses: { subscribe: 's@x', bare: 'b@x' }, csrfToken: 'csrf' });

describe('review 89 m8: only a plain left click on a setup row is intercepted', () => {
  it('ctrl, meta, shift and middle clicks keep the link default; a plain click opens the panel', async () => {
    const { ui } = mount({ path: '/#setup', setup: { lastMode: 'assistant', mode: 'assistant' } });
    await waitFor(() => assert.ok(ui.container.querySelector('a.setup-row__link')));
    const link = ui.container.querySelector('a.setup-row__link')!;
    assert.equal(fireEvent.click(link, { ctrlKey: true }), true, 'ctrl-click not prevented');
    assert.equal(fireEvent.click(link, { metaKey: true }), true, 'meta-click not prevented');
    assert.equal(fireEvent.click(link, { shiftKey: true }), true, 'shift-click not prevented');
    assert.equal(fireEvent.click(link, { button: 1 }), true, 'middle-click not prevented');
    assert.equal(fireEvent.click(link), false, 'a plain click is intercepted');
  });
});

describe('review 89 m9: the mobile sheet leaves the toast region live', () => {
  it('everything else is inert, the toast host is not', async () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
    try {
      const { ui } = mount();
      await openPanel(ui);
      await waitFor(() => assert.ok(ui.container.querySelector('[inert]')));
      const host = ui.container.querySelector('.toast-region');
      assert.ok(host, 'the toast host exists');
      assert.equal(host!.hasAttribute('inert'), false);
    } finally { window.matchMedia = orig; }
  });
});

describe('QA 88 D-4: an assistant-made broadcast draft is labelled', () => {
  const row = (over: Record<string, unknown>) => campaignFixture({ subject: 'דיוור א', ...over });
  it('the list shows the chip for aiAssisted:true and none for false or an absent field', async () => {
    const { ui } = mount({ path: '/broadcasts?tab=drafts', extra: { '/api/campaigns': ({ path }: { path: string }) => ok(campaignPageFixture([row({ id: 'b1', aiAssisted: true }), row({ id: 'b2', subject: 'דיוור ב', aiAssisted: false }), row({ id: 'b3', subject: 'דיוור ג' })], path)) } });
    await waitFor(() => assert.ok(ui.getAllByText('דיוור ב').length > 0));
    const he_ = await import('../src/i18n/he.ts');
    assert.equal(ui.getAllByText(he_.broadcasts.assistantChip).length, ui.getAllByText('דיוור א').length, 'one chip per rendering of the row of b1, none for b2 or b3');
    assert.ok(ui.getAllByText('דיוור א')[0]!.closest('td, li, div')!.textContent!.includes(he_.broadcasts.assistantChip));
  });
});

describe('QA 88 D-4: the composer labels an assistant-made draft it opens', () => {
  const B = '44444444-4444-4444-8444-444444444444';
  const review = (over: Record<string, unknown>) => ({
    id: B, status: 'draft', contentVersion: 1, contentDigest: 'd1', resumable: false, alreadyReceived: 0, remaining: 0, subject: 'נושא', bodyText: 'גוף',
    bodyHtml: null, sendLockedAt: null, fromTemplateId: null,
    audience: { kind: null, groupId: null, groupName: null, groupArchived: false, choiceRequired: true, sendable: 0, excluded: { pending: 0, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 } }, ...over,
  });
  for (const [label, over, shown] of [['true', { aiAssisted: true }, true], ['false', { aiAssisted: false }, false], ['absent', {}, false]] as const) {
    it(`aiAssisted ${label}: chip ${shown ? 'shown' : 'not shown'}`, async () => {
      const he_ = await import('../src/i18n/he.ts');
      const { ui } = mount({ path: `/broadcasts/new?draft=${B}`, extra: {
        [`/api/broadcasts/${B}/review`]: () => ok(review(over)),
        [`/api/broadcasts/${B}`]: () => ok({ id: B, subject: 'נושא', status: 'draft' }),
        '/api/files': () => ok({ files: [] }), '/api/groups': () => ok({ groups: [] }),
      } });
      await waitFor(() => assert.equal((ui.container.querySelector('.composer__subject input') as HTMLInputElement | null)?.value, 'נושא'));
      assert.equal(ui.queryAllByText(he_.broadcasts.assistantChip).length > 0, shown);
    });
  }
});

describe('QA 93 m-4: the "assistant draft" chip is for a draft, not for a mailing already sent', () => {
  const report = (over: Record<string, unknown>) => ({ ...JSON.parse(readFileSync(new URL('./fixtures/recorded/broadcast-report-paused.json', import.meta.url), 'utf8')), aiAssisted: true, ...over });
  const R = '5e40d401-92f2-48d0-b2fe-200cb25db77c';
  const listRow = (over: Record<string, unknown>) => campaignFixture({ aiAssisted: true, ...over });
  it('the list: chip on the draft row only; the sent, cancelled and failed rows of the same assistant origin carry none', async () => {
    const he_ = await import('../src/i18n/he.ts');
    const rows = [listRow({ id: 'b1', subject: 'דיוור טיוטה' }), listRow({ id: 'b2', subject: 'דיוור נשלח', status: 'sent' }), listRow({ id: 'b3', subject: 'דיוור בוטל', status: 'cancelled' }), listRow({ id: 'b4', subject: 'דיוור נכשל', status: 'failed' })];
    const { ui } = mount({ path: '/broadcasts?tab=drafts', extra: { '/api/campaigns': ({ path }: { path: string }) => ok(campaignPageFixture(rows, path)) } });
    await waitFor(() => assert.equal(ui.getAllByText('דיוור טיוטה').length, 1));
    assert.equal(ui.getAllByText(he_.broadcasts.assistantChip).length, 1);
    fireEvent.click(ui.getByRole('tab', { name: /נשלחו/ }));
    await waitFor(() => assert.equal(ui.getAllByText('דיוור נכשל').length, 1));
    for (const name of ['דיוור נשלח', 'דיוור בוטל']) assert.equal(ui.getAllByText(name).length, 1);
    assert.equal(ui.queryAllByText(he_.broadcasts.assistantChip).length, 0);
  });
  for (const [status, shown] of [['sent', false], ['draft', true]] as const) {
    it(`the report of a ${status} mailing: chip ${shown ? 'shown' : 'not shown'}`, async () => {
      const he_ = await import('../src/i18n/he.ts');
      const { ui } = mount({ path: `/broadcasts/${R}`, extra: { [`/api/broadcasts/${R}`]: () => ok(report({ status, pausedReason: null, resumable: false })) } });
      await waitFor(() => assert.ok(ui.getAllByText(he_.broadcasts.statuses[status]!).length > 0));
      assert.equal(ui.queryAllByText(he_.broadcasts.assistantChip).length > 0, shown);
    });
  }
});
