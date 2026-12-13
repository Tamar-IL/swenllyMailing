/**
 * apps/web/test/ft2-send.dom.test.tsx — the audience choice and the review-bound send modal:
 * the digest travels from the review into the lock and the schedule, a 409 `content_changed` from
 * any call re-renders the review (never sends the old digest), the three audience refusals each
 * have their own copy, and a double click is one schedule.
 */
import { rtl, React, router, hooks, he, installFetch, calls, wait } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { SendModal } = await import('../src/components/sendModal.tsx');
const { AudiencePicker } = await import('../src/components/audience.tsx');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
import type { BroadcastReview, GroupView } from '../src/lib/api.ts';

const B = '33333333-3333-4333-8333-333333333333';
const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '11111111-1111-4111-8111-111111111112';

const group = (over: Partial<GroupView> = {}): GroupView => ({
  id: G1, name: 'לקוחות', nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true,
  createdAt: '2026-12-01T10:00:00Z', archivedAt: null, members: 84, active: 80, pending: 4, ...over,
});
const review = (over: Partial<BroadcastReview> = {}, aud: Partial<BroadcastReview['audience']> = {}): BroadcastReview => ({
  id: B, status: 'draft', contentVersion: 3, contentDigest: 'd1', subject: '[פרסומת] מבצע', bodyText: 'גוף ההודעה', bodyHtml: null,
  sendLockedAt: null, fromTemplateId: null,
  audience: { kind: 'group', groupId: G1, groupName: 'לקוחות', groupArchived: false, choiceRequired: true, sendable: 80, excluded: { pending: 4, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 }, ...aud },
  ...over,
});
const okOutcome = { ok: true, broadcast: {}, sendAt: '2026-12-13T12:01:00Z', jobId: null, lint: {} };

type Overrides = Partial<React.ComponentProps<typeof SendModal>>;
function mountModal(over: Overrides = {}) {
  const spies = { scheduled: 0, refused: [] as unknown[], closed: 0, audience: [] as unknown[] };
  const ui = render(
    <hooks.ToastProvider>
      <SendModal
        open broadcastId={B} groups={[group(), group({ id: G2, name: 'ריקה', active: 0, members: 3, pending: 3 })]} activeTotal={128}
        ownerEmail="o@example.com" displayName="חנות" lintWarned={false} acknowledgeWarnings={false}
        onAudienceChange={async (a) => { spies.audience.push(a); }}
        onClose={() => { spies.closed += 1; }} onScheduled={() => { spies.scheduled += 1; }}
        onRefused={(o) => { spies.refused.push(o); }}
        {...over}
      />
    </hooks.ToastProvider>,
  );
  return { ui, spies };
}

afterEach(() => cleanup());

/** The send button is a different element while the review loads (disabled, with its reason), so wait for the live one. */
async function readySend(ui: ReturnType<typeof render>): Promise<HTMLElement> {
  await waitFor(() => assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), false));
  return ui.getByRole('button', { name: he.composer.send });
}

describe('send modal: owner_only and re-review of a paused broadcast', () => {
  it('a member session gets the owner-only sentence on schedule, and the digest was still the reviewed one', async () => {
    installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => ({ status: 403, json: { error: 'owner_only', message: 'x' } }),
    });
    const { ui, spies } = mountModal();
    fireEvent.click(await readySend(ui));
    await ui.findByText(he.sendModal.ownerOnly);
    assert.equal(spies.scheduled, 0);
  });

  it('a paused broadcast is reviewed, locked and scheduled with the NEW digest like a draft', async () => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({ status: 'paused', contentDigest: 'd9' }) }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => ({ json: okOutcome }),
    });
    const { ui, spies } = mountModal();
    fireEvent.click(await readySend(ui));
    await waitFor(() => assert.equal(spies.scheduled, 1));
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/schedule`)[0]!.body!['contentDigest'], 'd9');
  });
});

describe('send modal: renders from the review, locks that version, commits that digest', () => {
  it('reads the review, locks with its digest, shows the group and the lock line', async () => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
    });
    const { ui } = mountModal();
    await ui.findByText(he.sendModal.lockLine);
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/send-lock`)[0]!.body!['contentDigest'], 'd1');
    // The recipients fact is the group, with the number that will really receive.
    const dl = ui.getByText(/קבוצת/).closest('dd')!;
    assert.ok(dl.textContent!.includes('לקוחות') && dl.textContent!.includes('80'));
    assert.ok(dl.textContent!.includes('4 בקבוצה שעדיין ממתינים לאישור'));
    // The subject shown is the server's, not the editor's.
    ui.getByText('[פרסומת] מבצע');
  });

  it('send: schedule carries the reviewed digest, and a triple click is ONE request', async () => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: async () => { await wait(40); return { json: okOutcome }; },
    });
    const { ui, spies } = mountModal();
    const send = await readySend(ui);
    fireEvent.click(send); fireEvent.click(send); fireEvent.click(send);
    await waitFor(() => assert.equal(spies.scheduled, 1));
    const sched = calls(log, 'POST', `/api/broadcasts/${B}/schedule`);
    assert.equal(sched.length, 1);
    assert.equal(sched[0]!.body!['contentDigest'], 'd1');
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/acknowledge-warnings`).length, 0);
    // A scheduled send consumes the lock: nothing releases it afterwards.
    cleanup();
    assert.equal(calls(log, 'DELETE', `/api/broadcasts/${B}/send-lock`).length, 0);
  });

  it('acknowledged warnings are sent digest-bound before the schedule', async () => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/acknowledge-warnings`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => ({ json: okOutcome }),
    });
    const { ui, spies } = mountModal({ acknowledgeWarnings: true, lintWarned: true });
    const send = await readySend(ui);
    fireEvent.click(send);
    await waitFor(() => assert.equal(spies.scheduled, 1));
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/acknowledge-warnings`)[0]!.body!['contentDigest'], 'd1');
    const order = log.filter((c) => c.method === 'POST').map((c) => c.path.split('/').pop());
    assert.deepEqual(order, ['send-lock', 'acknowledge-warnings', 'schedule']);
  });

  it('409 content_changed on schedule: says so, re-reads the review, re-locks the NEW digest, never resends the old one', async () => {
    let reviews = 0; let scheduled = 0;
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => { reviews += 1; return { json: reviews === 1 ? review() : review({ contentDigest: 'd2', subject: '[פרסומת] מבצע חדש', contentVersion: 4 }) }; },
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => { scheduled += 1; return scheduled === 1 ? { status: 409, json: { error: 'content_changed' } } : { json: okOutcome }; },
    });
    const { ui, spies } = mountModal();
    const send = await readySend(ui);
    fireEvent.click(send);
    await ui.findByText(he.sendModal.changed);
    await ui.findByText('[פרסומת] מבצע חדש');
    ui.getByText(he.sendModal.changedRefreshed);
    assert.equal(spies.scheduled, 0, 'nothing was sent on the stale digest');
    assert.deepEqual(calls(log, 'POST', `/api/broadcasts/${B}/send-lock`).map((c) => c.body!['contentDigest']), ['d1', 'd2']);
    // The owner reads the new state and sends: the second schedule uses the new digest.
    fireEvent.click(await readySend(ui));
    await waitFor(() => assert.equal(spies.scheduled, 1));
    assert.deepEqual(calls(log, 'POST', `/api/broadcasts/${B}/schedule`).map((c) => c.body!['contentDigest']), ['d1', 'd2']);
  });

  it('409 content_changed at the lock (a membership change, an edit elsewhere) re-reads and locks again', async () => {
    let reviews = 0; let locks = 0;
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => { reviews += 1; return { json: review({ contentDigest: `d${reviews}` }) }; },
      [`POST /api/broadcasts/${B}/send-lock`]: () => { locks += 1; return locks === 1 ? { status: 409, json: { error: 'content_changed' } } : { json: { ok: true } }; },
    });
    const { ui } = mountModal();
    await ui.findByText(he.sendModal.lockLine);
    ui.getByText(he.sendModal.changed);
    assert.deepEqual(calls(log, 'POST', `/api/broadcasts/${B}/send-lock`).map((c) => c.body!['contentDigest']), ['d1', 'd2']);
  });

  it('a digest that keeps moving ends in an honest error, with nothing sent', async () => {
    let n = 0;
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => { n += 1; return { json: review({ contentDigest: `d${n}` }) }; },
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ status: 409, json: { error: 'content_changed' } }),
    });
    const { ui } = mountModal();
    await ui.findByText(he.sendModal.lockFailed);
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/schedule`).length, 0);
    assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true);
  });

  it('closing releases the lock', async () => {
    const log = installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`DELETE /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
    });
    const { ui, spies } = mountModal();
    await ui.findByText(he.sendModal.lockLine);
    fireEvent.click(ui.getByRole('button', { name: he.composer.cancel }));
    assert.equal(spies.closed, 1);
    await waitFor(() => assert.equal(calls(log, 'DELETE', `/api/broadcasts/${B}/send-lock`).length, 1));
  });

  it('a review that cannot be read is an error with nothing locked and nothing sendable', async () => {
    const log = installFetch({ [`/api/broadcasts/${B}/review`]: () => ({ status: 500, json: { error: 'x' } }) });
    const { ui } = mountModal();
    await ui.findByText(he.sendModal.loadFailed);
    assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/send-lock`).length, 0);
    assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true);
  });
});

describe('send modal: the audience', () => {
  for (const reason of ['audience_unchosen', 'audience_group_unusable', 'audience_empty'] as const) {
    it(`schedule refusal ${reason} has its own copy and sends nothing`, async () => {
      let reviews = 0;
      installFetch({
        [`/api/broadcasts/${B}/review`]: () => { reviews += 1; return { json: review() }; },
        [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
        [`POST /api/broadcasts/${B}/schedule`]: () => ({ json: { ok: false, reason } }),
      });
      const { ui, spies } = mountModal();
      const send = await readySend(ui);
      fireEvent.click(send);
      await ui.findByText(he.audience.refusal[reason]!);
      assert.equal(spies.scheduled, 0);
      assert.equal(spies.refused.length, 0, 'an audience refusal stays in the modal, where it can be fixed');
      assert.ok(reviews >= 2, 'the review is re-read so the numbers on screen are true');
    });
  }

  it('choice required and none made: send is disabled with the reason, and picking "all" saves it and re-reviews', async () => {
    let reviews = 0; let kind: 'all' | null = null;
    installFetch({
      [`/api/broadcasts/${B}/review`]: () => { reviews += 1; return { json: review({ contentDigest: `d${reviews}` }, { kind, groupId: null, groupName: null, sendable: kind ? 128 : 0 }) }; },
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
    });
    const { ui, spies } = mountModal({ onAudienceChange: async (a) => { spies.audience.push(a); kind = a.kind as 'all'; } });
    await ui.findByText(he.sendModal.lockLine);
    const send = ui.getByRole('button', { name: he.composer.send });
    assert.equal(send.hasAttribute('disabled'), true);
    ui.getByText(he.sendModal.chooseFirst, { selector: '.btn__reason' });
    fireEvent.click(ui.getByLabelText(he.audience.all, { exact: false }));
    await waitFor(() => assert.deepEqual(spies.audience, [{ kind: 'all', groupId: null }]));
    await waitFor(() => assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), false));
    assert.equal(reviews, 2, 'the changed audience is a new review with a new digest');
  });

  it('a group with no active subscribers cannot be sent to, and says why', async () => {
    installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({}, { sendable: 0, excluded: { pending: 3, unsubscribed: 0, bounced: 0, suppressed: 0, test: 0 }, groupId: G2, groupName: 'ריקה' }) }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
    });
    const { ui } = mountModal();
    await ui.findAllByText(he.audience.zeroActive);
    assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true);
  });

  it('lint, labelling or billing refusals go back to the composer rail', async () => {
    installFetch({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review() }),
      [`POST /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
      [`POST /api/broadcasts/${B}/schedule`]: () => ({ json: { ok: false, reason: 'lint_blocking', lint: { findings: [], blocking: [], warnings: [], status: 'pass', sendable: false, labelling: {} } } }),
    });
    const { ui, spies } = mountModal();
    const send = await readySend(ui);
    fireEvent.click(send);
    await waitFor(() => assert.equal(spies.refused.length, 1));
  });
});

describe('AudiencePicker', () => {
  const mountPicker = (value: { kind: 'all' | 'group' | null; groupId: string | null }, onChange = () => undefined) => render(
    <AudiencePicker groups={[group(), group({ id: G2, name: 'ריקה', active: 0 }), group({ id: 'x', name: 'ארכיון', archivedAt: '2026-12-01T00:00:00Z' })]}
      value={value} onChange={onChange} activeTotal={128} />,
  );

  it('neither radio is pre-checked, the help line shows, and archived groups are not offered', () => {
    const ui = mountPicker({ kind: null, groupId: null });
    const radios = ui.getAllByRole('radio') as HTMLInputElement[];
    assert.equal(radios.length, 2);
    assert.ok(radios.every((r) => !r.checked));
    ui.getByText(he.audience.help);
    const options = ui.getAllByRole('option').map((o) => o.textContent!);
    assert.ok(!options.some((t) => t.includes('ארכיון')));
    const empty = ui.getAllByRole('option').find((o) => o.textContent!.includes('ריקה')) as HTMLOptionElement;
    assert.equal(empty.disabled, true);
    assert.ok(empty.textContent!.includes('אין פעילים'));
  });

  it('is a fieldset with a legend, and the group select has a label', () => {
    const ui = mountPicker({ kind: null, groupId: null });
    assert.equal(ui.getByRole('group', { name: he.audience.legend }).tagName, 'FIELDSET');
    ui.getByLabelText(he.audience.selectLabel);
  });

  it('choosing a group reports a group choice (which checks its radio)', () => {
    const seen: unknown[] = [];
    const ui = mountPicker({ kind: null, groupId: null }, ((a: unknown) => seen.push(a)) as never);
    fireEvent.change(ui.getByLabelText(he.audience.selectLabel), { target: { value: G1 } });
    assert.deepEqual(seen, [{ kind: 'group', groupId: G1 }]);
  });
});

describe('composer: audience and the review-bound send', () => {
  const composerFetch = (groups: GroupView[]) => installFetch({
    '/api/home': () => ({ json: { counters: { active: 128, pending: 6 } } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות · o@example.com', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
    '/api/files': () => ({ json: { files: [] } }),
    '/api/groups': () => ({ json: { groups } }),
    'POST /api/broadcasts': () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
    [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
    [`POST /api/broadcasts/${B}/lint`]: () => ({ json: { findings: [], blocking: [], warnings: [], status: 'pass', sendable: true, labelling: {} } }),
  });
  /** The screens read the principal with `useMe`, so they render only once the session has loaded. */
  function SignedIn({ children }: { children: React.ReactNode }) {
    const { state } = hooks.useAuth();
    return state.status === 'signedIn' ? <>{children}</> : null;
  }
  const mount = (path = '/broadcasts/new') => render(
    <hooks.ToastProvider><hooks.AuthProvider><SignedIn>
      <MemoryRouter initialEntries={[path]}><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /></Routes></MemoryRouter>
    </SignedIn></hooks.AuthProvider></hooks.ToastProvider>,
  );

  it('with no group, the recipients line is exactly what it always was and nothing new appears', async () => {
    composerFetch([]);
    const ui = mount();
    await ui.findByText(he.interpolate(he.composer.recipientsCount, { n: '128' }).join(''));
    assert.equal(ui.queryByRole('group', { name: he.audience.legend }), null);
    assert.equal(ui.queryAllByRole('radio').length, 0);
  });

  it('with a group, the choice is required: send is disabled with "בחרו למי לשלוח", and the choice is saved on the draft', async () => {
    const log = composerFetch([group()]);
    const ui = mount();
    await ui.findByRole('group', { name: he.audience.legend });
    fireEvent.change(ui.getByLabelText(he.composer.body), { target: { value: 'תוכן' } });
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'נושא' } });
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/broadcasts').length, 1), { timeout: 3000 });
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/broadcasts/${B}/lint`).length >= 1, true), { timeout: 3000 });
    const send = ui.getByRole('button', { name: he.composer.send });
    assert.equal(send.hasAttribute('disabled'), true);
    assert.ok(ui.getAllByText(he.audience.help).length >= 1);
    assert.equal(calls(log, 'POST', '/api/broadcasts')[0]!.body!['audienceKind'], undefined, 'no choice, none sent');

    fireEvent.change(ui.getByLabelText(he.audience.selectLabel), { target: { value: G1 } });
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length >= 1, true), { timeout: 3000 });
    const patch = calls(log, 'PATCH', `/api/broadcasts/${B}`).at(-1)!;
    assert.equal(patch.body!['audienceKind'], 'group');
    assert.equal(patch.body!['audienceGroupId'], G1);
    await waitFor(() => assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), false), { timeout: 3000 });
  });

  it('started from a group page: that group is preselected', async () => {
    composerFetch([group()]);
    const ui = mount(`/broadcasts/new?group=${G1}`);
    await waitFor(() => assert.equal((ui.getByLabelText(he.audience.selectLabel) as HTMLSelectElement).value, G1));
    assert.equal((ui.getAllByRole('radio') as HTMLInputElement[]).filter((r) => r.checked).length, 1);
  });

  it('opened from a template (?draft=): the draft is loaded from the server review, without its locked label', async () => {
    const log = composerFetch([]);
    installFetch({
      '/api/home': () => ({ json: { counters: { active: 128, pending: 6 } } }),
      '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'x', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
      '/api/files': () => ({ json: { files: [] } }),
      '/api/groups': () => ({ json: { groups: [] } }),
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({ subject: '[פרסומת] מבצע', bodyText: 'גוף התבנית' }, { kind: null, groupId: null, groupName: null, choiceRequired: false }) }),
      [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
      [`POST /api/broadcasts/${B}/lint`]: () => ({ json: { findings: [], blocking: [], warnings: [], status: 'pass', sendable: true, labelling: {} } }),
    });
    void log;
    const ui = mount(`/broadcasts/new?draft=${B}`);
    await waitFor(() => assert.equal((ui.getByLabelText(he.composer.subject) as HTMLInputElement).value, 'מבצע'));
    assert.equal((ui.getByLabelText(he.composer.body) as HTMLTextAreaElement).value, 'גוף התבנית');
  });
});

describe('composer: a paused broadcast is reviewed again and sent', () => {
  const pausedFetch = (reason: string | null, sent = 0) => installFetch({
    '/api/home': () => ({ json: { counters: { active: 128, pending: 6 } } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות · o@example.com', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
    '/api/files': () => ({ json: { files: [] } }),
    '/api/groups': () => ({ json: { groups: [group()] } }),
    [`/api/broadcasts/${B}/review`]: () => ({ json: review({ status: 'paused', pausedReason: reason as never }) }),
    [`/api/broadcasts/${B}`]: () => ({ json: { id: B, status: 'paused', paced: { sent: sent, total: 120, nextWindowAt: null, estimatedCompletionAt: null } } }),
    [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, status: 'paused' } }),
    [`POST /api/broadcasts/${B}/lint`]: () => ({ json: { findings: [], blocking: [], warnings: [], status: 'pass', sendable: true, labelling: {} } }),
  });
  function SignedIn({ children }: { children: React.ReactNode }) {
    const { state } = hooks.useAuth();
    return state.status === 'signedIn' ? <>{children}</> : null;
  }
  const mount = () => render(
    <hooks.ToastProvider><hooks.AuthProvider><SignedIn>
      <MemoryRouter initialEntries={[`/broadcasts/new?draft=${B}`]}><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /></Routes></MemoryRouter>
    </SignedIn></hooks.AuthProvider></hooks.ToastProvider>,
  );

  it('audience_changed: names the reason, the text is read-only, send is enabled', async () => {
    pausedFetch('audience_changed');
    const ui = mount();
    await ui.findByText(he.pausedBroadcast.reasons['audience_changed']!);
    assert.equal((ui.getByLabelText(he.composer.body) as HTMLTextAreaElement).readOnly, true);
    await waitFor(() => assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), false));
  });

  it('owner_inactive: said plainly, and send stays disabled', async () => {
    pausedFetch('owner_inactive');
    const ui = mount();
    await ui.findByText(he.pausedBroadcast.reasons['owner_inactive']!);
    ui.getAllByText(he.pausedBroadcast.notResumable);
    assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true);
  });

  it('S-2: a mid-send pause states how many already received it, and never says nothing was sent', async () => {
    pausedFetch('audience_changed', 40);
    const ui = mount();
    await ui.findByText(he.pausedBroadcast.sentLine(40));
    assert.equal(ui.queryByText(/לא נשלח כלום/) === null, true);
  });

  it('a pause before any send says so, with the count 0', async () => {
    pausedFetch('audience_empty', 0);
    const ui = mount();
    await ui.findByText(he.pausedBroadcast.sentLine(0));
  });

  it('S-1: operator, no reason at all, and an unknown reason are not resumable and send stays disabled', async () => {
    for (const reason of ['operator', null, 'brand_new_reason']) {
      pausedFetch(reason, 5);
      const ui = mount();
      await ui.findByText(he.pausedBroadcast.sentLine(5));
      ui.getAllByText(he.pausedBroadcast.notResumable);
      assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true, String(reason));
      cleanup();
    }
  });
});

describe('composer: save is single-flight, the lock is visible, a deleted group needs a new choice', () => {
  const base = (extra: Record<string, unknown>, groups: GroupView[] = []) => installFetch({
    '/api/home': () => ({ json: { counters: { active: 128, pending: 6 } } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: true, senderIdentityLine: 'חנות · o@example.com', unsubscribeIntro: '' }, unsubscribeCore: '' } }),
    '/api/files': () => ({ json: { files: [] } }),
    '/api/groups': () => ({ json: { groups } }),
    [`POST /api/broadcasts/${B}/lint`]: () => ({ json: { findings: [], blocking: [], warnings: [], status: 'pass', sendable: true, labelling: {} } }),
    ...extra,
  } as never);
  function SignedIn({ children }: { children: React.ReactNode }) {
    const { state } = hooks.useAuth();
    return state.status === 'signedIn' ? <>{children}</> : null;
  }
  const mount = (path = '/broadcasts/new') => render(
    <hooks.ToastProvider><hooks.AuthProvider><SignedIn>
      <MemoryRouter initialEntries={[path]}><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /></Routes></MemoryRouter>
    </SignedIn></hooks.AuthProvider></hooks.ToastProvider>,
  );

  it('CR-4: two quick edits while the first POST is still in flight create ONE draft, then PATCH', async () => {
    const log = base({
      'POST /api/broadcasts': async () => { await wait(1200); return { json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }; },
      [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
    });
    const ui = mount();
    fireEvent.change(await ui.findByLabelText(he.composer.subject), { target: { value: 'נושא' } });
    fireEvent.change(ui.getByLabelText(he.composer.body), { target: { value: 'תוכן' } });
    await wait(1100); // the first save has started and is waiting on the server
    fireEvent.change(ui.getByLabelText(he.composer.body), { target: { value: 'תוכן ארוך יותר' } });
    await waitFor(() => assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 1), { timeout: 6000 });
    assert.equal(calls(log, 'POST', '/api/broadcasts').length, 1, 'never a second draft');
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`)[0]!.body!['bodyText'], 'תוכן ארוך יותר');
  });

  it('CR-4: choosing an audience saves it once, and a repeat of the same state sends nothing', async () => {
    const log = base({
      'POST /api/broadcasts': () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
      [`PATCH /api/broadcasts/${B}`]: () => ({ json: { id: B, subject: 'x', bodyText: 'y', status: 'draft' } }),
    }, [group()]);
    const ui = mount();
    await ui.findByRole('group', { name: he.audience.legend });
    fireEvent.change(ui.getByLabelText(he.composer.body), { target: { value: 'תוכן' } });
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'נושא' } });
    await waitFor(() => assert.equal(calls(log, 'POST', '/api/broadcasts').length, 1), { timeout: 3000 });
    fireEvent.change(ui.getByLabelText(he.audience.selectLabel), { target: { value: G1 } });
    await wait(2200);
    assert.equal(calls(log, 'PATCH', `/api/broadcasts/${B}`).length, 1);
  });

  it('a locked draft says so, and "ביטול נעילה" calls DELETE send-lock once and clears the notice', async () => {
    const log = base({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({ sendLockedAt: '2026-12-13T10:00:00Z' }, { kind: null, groupId: null, groupName: null, choiceRequired: false }) }),
      [`DELETE /api/broadcasts/${B}/send-lock`]: () => ({ json: { ok: true } }),
    });
    const ui = mount(`/broadcasts/new?draft=${B}`);
    await ui.findByText(he.composerFt2.locked);
    fireEvent.click(ui.getByRole('button', { name: he.composerFt2.unlock }));
    await waitFor(() => assert.equal(ui.queryByText(he.composerFt2.locked) === null, true));
    assert.equal(calls(log, 'DELETE', `/api/broadcasts/${B}/send-lock`).length, 1);
  });

  it('S-3: a draft whose group was deleted shows groupGone, needs a choice even with no groups left, and send is disabled', async () => {
    base({
      [`/api/broadcasts/${B}/review`]: () => ({ json: review({}, { kind: null, groupId: null, groupName: null, groupGone: true, choiceRequired: true, sendable: 128 }) }),
    });
    const ui = mount(`/broadcasts/new?draft=${B}`);
    await ui.findByText(he.composerFt2.groupGone);
    ui.getByRole('group', { name: he.audience.legend });
    await waitFor(() => assert.equal(ui.getByRole('button', { name: he.composer.send }).hasAttribute('disabled'), true));
  });
});
