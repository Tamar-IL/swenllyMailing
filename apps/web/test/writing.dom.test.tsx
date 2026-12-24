/**
 * apps/web/test/writing.dom.test.tsx — nothing typed is lost: unfinished parts are saved, a failed save is kept and tried
 * again, two windows never overwrite each other, an ended session is signed into over the page, and leaving asks first.
 * Also the sentences that were not true.
 */
import { rtl, router, hooks, he, me, installFetch, calls, wait, type Handler } from './helpers/dom.tsx';
import { campaignFixture, campaignPageFixture } from './helpers/contract.ts';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';
import type { ReactNode } from 'react';

const { render, cleanup, fireEvent, waitFor } = rtl;
const { MemoryRouter, Route, Routes, useLocation, Link } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hw = await import('../src/i18n/heWriting.ts');
const hc = await import('../src/i18n/heCampaigns.ts');
const heD = await import('../src/i18n/heDesigner.ts');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const { BroadcastsScreen } = await import('../src/pages/Broadcasts.tsx');
const { whoGets } = await import('../src/components/audience.tsx');
const { LintBar } = await import('../src/components/narration.tsx');
const { MailPreview } = await import('../src/components/evidence.tsx');
const { describeFailureCode, rolesFromMapping } = await import('../src/lib/importFlow.ts');
const d = await import('../src/lib/design.ts');
const u = await import('../src/lib/unsaved.ts');

const ID = 'dddddddd-0000-4000-8000-000000000001', ID2 = 'dddddddd-0000-4000-8000-000000000002';
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Signed = ({ children }: { children: ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : <p>login page</p>);
const Out = () => { const { signOut } = hooks.useAuth(); return <button type="button" onClick={() => void signOut()}>sign out</button>; };
const mount = (path = `/broadcasts/new?draft=${ID}`) => {
  window.history.replaceState(null, '', path);
  return render(
    <hooks.ToastProvider><hooks.AuthProvider><Signed>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/broadcasts">list</Link><Out />
        <main><Routes>
          <Route path="broadcasts/new" element={<ComposerScreen />} />
          <Route path="broadcasts" element={<BroadcastsScreen />} />
        </Routes></main>
        <Where />
      </MemoryRouter>
      <Toast />
    </Signed></hooks.AuthProvider></hooks.ToastProvider>,
  );
};
type Ui = ReturnType<typeof mount>;
afterEach(() => { cleanup(); window.localStorage.clear(); });
const noAxe = async (node: Element) => {
  const out = await axe.run(node, { iframes: false, rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const kept = (): string[] => Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!).filter((k) => k.startsWith('swenlly.unsaved.'));

/** One draft, kept as the server keeps it: a version, a stale save refused, a repeated save answered as done. */
function server(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> & { contentVersion: number } = {
    id: ID, status: 'draft', contentVersion: 1, contentDigest: 'x', subject: 'שלום', bodyText: 'טקסט ראשון', bodyHtml: null, design: null, unfinished: null,
    subjectB: null, automationId: null, resumable: false, alreadyReceived: 0, remaining: 0, sendLockedAt: null, fromTemplateId: null, aiAssisted: false,
    audience: { kind: null, groupId: null, groupName: null, groupArchived: false, groupGone: false, choiceRequired: false, sendable: 7, excluded: { pending: 0 } }, ...over,
  };
  const at = { mode: 'ok' as 'ok' | 'offline' | 'expired' | 'lostAnswer', created: 0 };
  const gate = (): { status: number; json: unknown } | null => {
    if (at.mode === 'offline') throw new TypeError('network');
    return at.mode === 'expired' ? { status: 401, json: { error: 'unauthorized' } } : null;
  };
  const patch: Handler = ({ body }) => {
    const no = gate(); if (no) return no;
    const { baseVersion, ...rest } = body!;
    const next = Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith('audience')));
    if (Object.entries(next).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(row[k]))) {
      if (baseVersion !== undefined && baseVersion !== row.contentVersion) return { status: 409, json: { error: 'draft_changed', contentVersion: row.contentVersion } };
      Object.assign(row, next); row.contentVersion += 1;
    }
    if (at.mode === 'lostAnswer') { at.mode = 'ok'; throw new TypeError('network'); }
    return { json: { ...row } };
  };
  const lint = (): { json: unknown } => ({ json: { status: 'pass', sendable: true, findings: [], blocking: [], warnings: [] } });
  const log = installFetch({
    '/api/auth/me': () => (at.mode === 'expired' ? { status: 401, json: { error: 'unauthorized' } } : { json: me }),
    '/api/home': () => ({ json: { counters: { active: 7, pending: 0, unsubscribed: 0, groups: 0, broadcastsSent30d: 0, filesSent30d: 0 }, heartbeat: null, actionStrip: [], checklist: [], lastActivityAt: null } }),
    '/api/settings': () => ({ json: { settings: { commercialLabel: false, senderIdentityLine: 'חנות', unsubscribeIntro: '' }, unsubscribeCore: 'x' } }),
    '/api/groups': () => ({ json: { groups: [] } }), '/api/subscriber-fields': () => ({ json: { fields: [], max: 10 } }), '/api/brand': () => ({ json: { brand: null } }),
    [`GET /api/broadcasts/${ID}/review`]: () => gate() ?? { json: { ...row } },
    [`PATCH /api/broadcasts/${ID}`]: patch,
    [`/api/broadcasts/${ID}/lint`]: lint, [`/api/broadcasts/${ID2}/lint`]: lint,
    'POST /api/broadcasts': ({ body }) => { const no = gate(); if (no) return no; at.created += 1; return { json: { ...row, ...body, id: ID2, contentVersion: 1 } }; },
    'POST /api/auth/login': ({ body }) => (body!['password'] === 'right' ? (at.mode = 'ok', { json: { ok: true } }) : { status: 401, json: { error: 'invalid_credentials' } }),
    'POST /api/auth/logout': () => ({ json: {} }),
    '/api/campaigns': ({ path }) => ({ json: campaignPageFixture([], path) }),
  });
  return { row, at, log, patches: () => calls(log, 'PATCH', `/api/broadcasts/${ID}`) };
}
const bodyField = (ui: Ui) => ui.getByLabelText(he.composer.body) as HTMLTextAreaElement;
const type = (ui: Ui, v: string) => fireEvent.change(bodyField(ui), { target: { value: v } });
const saved = (ui: Ui, v: string, s: ReturnType<typeof server>) => waitFor(() => { assert.equal(s.row['bodyText'], v); ui.getByText(hw.save.saved); }, { timeout: 4000 });
const open = async (ui: Ui, v = 'טקסט ראשון') => { await waitFor(() => assert.equal(bodyField(ui).value, v)); };

const columns = (a: string, b: string) => ({ ...(d.newBlock('columns') as { columns: unknown[] }), id: 'c1', columns: [{ title: '', text: a }, { title: '', text: b }] }) as never;
const words = (id: string, text: string) => ({ ...d.newBlock('text'), id, text }) as never;

describe('unfinished parts', () => {
  it('split and join give back the message as it was, in its order, with nothing complete too', () => {
    const base = d.emptyDesign();
    for (const blocks of [[columns('א', ''), words('t', 'ב')], [words('t', 'ב'), columns('א', ''), words('t2', 'ג'), columns('', '')], [columns('א', '')], []]) {
      const whole = { ...base, palette: 'teal' as const, blocks };
      const { design, unfinished } = d.splitDesign(whole);
      assert.deepEqual(d.joinDesign(design, unfinished), whole);
    }
    assert.equal(d.splitDesign({ ...base, blocks: [words('t', 'ב')] }).unfinished, null);
  });

  it('a half-filled part goes to the server with the save, the line says so, and it is there on the way back', async () => {
    const s = server({ design: { ...d.emptyDesign(), blocks: [words('t', 'שלום')] }, unfinished: { blocks: [{ at: 0, block: columns('טור ראשון', '') }] } });
    const ui = mount();
    await waitFor(() => assert.match(ui.container.textContent!, /טור ראשון/));
    fireEvent.change(ui.getByLabelText(he.composer.subject), { target: { value: 'נושא חדש' } });
    await waitFor(() => assert.equal(s.patches().length, 1), { timeout: 4000 });
    const sent = s.patches()[0]!.body as { unfinished: { blocks: { at: number }[] }; design: { blocks: unknown[] }; baseVersion: number };
    assert.deepEqual([sent.unfinished.blocks.map((x) => x.at), sent.design.blocks.length, sent.baseVersion], [[0], 1, 1]);
    await ui.findByText(hw.save.savedUnfinished(1));
    ui.getAllByText(heD.issues.incompleteOne);
    assert.equal(kept().length, 0);
  });

  it('a new message with only a subject is a draft', async () => {
    const s = server();
    const ui = mount('/broadcasts/new');
    fireEvent.change(await ui.findByLabelText(he.composer.subject), { target: { value: 'רק נושא' } });
    await waitFor(() => assert.equal(s.at.created, 1), { timeout: 4000 });
    const body = calls(s.log, 'POST', '/api/broadcasts')[0]!.body as { unfinished: { frame: { palette: string }; blocks: unknown[] } };
    assert.equal(body.unfinished.blocks.length, 0); assert.ok(body.unfinished.frame.palette);
    await waitFor(() => assert.match(ui.getByTestId('where').textContent!, new RegExp(ID2)));
  });
});

describe('no connection', () => {
  it('keeps the words in this browser, saves them by itself when it is back, and then forgets them', async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.at.mode = 'offline';
    type(ui, 'נכתב בלי רשת');
    await waitFor(() => ui.getAllByText(hw.save.offline), { timeout: 4000 });
    assert.equal(kept().length, 1); assert.match(window.localStorage.getItem(kept()[0]!)!, /נכתב בלי רשת/);
    await noAxe(ui.container);
    s.at.mode = 'ok';
    window.dispatchEvent(new Event('online'));
    await saved(ui, 'נכתב בלי רשת', s);
    assert.equal(kept().length, 0); assert.equal(ui.queryAllByText(hw.save.offline).length, 0);
  });

  it('a save that arrived and whose answer was lost is not taken for somebody else\'s change', async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.at.mode = 'lostAnswer';
    type(ui, 'הגיע אבל לא ידענו');
    await waitFor(() => ui.getAllByText(hw.save.offline), { timeout: 4000 });
    type(ui, 'והמשכנו לכתוב');
    await saved(ui, 'והמשכנו לכתוב', s);
    assert.equal(ui.queryByText(hw.conflict.title) === null, true);
  });

  it('what was left behind is offered to the same person in the same draft, and only when it differs', async () => {
    const mine = { v: 1 as const, at: Date.now() - 1000, baseVersion: 1, subject: 'שלום', body: 'לא נשמר', mode: 'text' as const, subjectB: null, design: null, audience: { kind: null, groupId: null } };
    u.keepUnsaved(u.unsavedKey('u1/t1', ID, 'old'), mine);
    u.keepUnsaved(u.unsavedKey('u2/t1', ID, 'old'), { ...mine, body: 'של מישהו אחר' });
    u.keepUnsaved(u.unsavedKey('u1/t1', ID, 'same'), { ...mine, body: 'טקסט ראשון' });
    const s = server(); const ui = mount(); await open(ui);
    fireEvent.click(await ui.findByRole('button', { name: hw.restore.use }));
    assert.equal(bodyField(ui).value, 'לא נשמר');
    assert.equal(ui.queryByRole('button', { name: hw.restore.use }) === null, true, 'one that equals the draft, or belongs to another person, is not offered');
    await saved(ui, 'לא נשמר', s);
    assert.deepEqual(kept(), [u.unsavedKey('u2/t1', ID, 'old')]);
  });

  it('entries older than two weeks, or broken, are removed; a browser that refuses storage is said to keep nothing', () => {
    const now = Date.now(); const e = { v: 1 as const, at: now - 15 * 86_400_000, baseVersion: 1, subject: '', body: 'א', mode: 'text' as const, subjectB: null, design: null, audience: { kind: null, groupId: null } };
    u.keepUnsaved(u.unsavedKey('u1/t1', ID, 'a'), e); window.localStorage.setItem(u.unsavedKey('u1/t1', ID, 'b'), '{"v":1');
    assert.deepEqual(u.listUnsaved('u1/t1', ID, now), []); assert.equal(kept().length, 0);
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
    try { assert.equal(u.keepUnsaved('k', e), false); assert.deepEqual(u.listUnsaved('u1/t1', ID, now), []); u.dropAllUnsaved(); }
    finally { if (real) Object.defineProperty(window, 'localStorage', real); else delete (window as unknown as Record<string, unknown>)['localStorage']; }
  });
});

describe('two windows', () => {
  it('the later save is refused and said; mine can be kept as a copy, and the other version stays', async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.row['bodyText'] = 'מהלשונית השנייה'; s.row.contentVersion = 2;
    type(ui, 'מהלשונית הראשונה');
    await ui.findByText(hw.conflict.title, undefined, { timeout: 4000 });
    type(ui, 'מהלשונית הראשונה, ועוד');
    await wait(1100);
    assert.equal(s.patches().length, 1, 'nothing more is sent until the owner chooses'); assert.equal(s.row['bodyText'], 'מהלשונית השנייה');
    await noAxe(ui.container);
    fireEvent.click(ui.getByRole('button', { name: hw.conflict.keepCopy }));
    await waitFor(() => assert.equal(s.at.created, 1));
    assert.equal(calls(s.log, 'POST', '/api/broadcasts')[0]!.body!['bodyText'], 'מהלשונית הראשונה, ועוד');
    await ui.findByText(hw.conflict.copied);
    assert.equal(s.row['bodyText'], 'מהלשונית השנייה'); assert.equal(ui.queryByText(hw.conflict.title) === null, true); assert.equal(kept().length, 0);
  });

  it('or the newer one is opened, and writing goes on from it', async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.row['bodyText'] = 'מהלשונית השנייה'; s.row.contentVersion = 2;
    type(ui, 'שלי');
    fireEvent.click(await ui.findByRole('button', { name: hw.conflict.loadNewer }, { timeout: 4000 }));
    await open(ui, 'מהלשונית השנייה');
    type(ui, 'מהלשונית השנייה, ותוספת');
    await saved(ui, 'מהלשונית השנייה, ותוספת', s);
  });
});

describe('the session ended', () => {
  it('signs in over the page, says when the password is wrong, and then saves what was written', async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.at.mode = 'expired';
    type(ui, 'נכתב אחרי שהכניסה פגה');
    const pass = await ui.findByLabelText(he.login.password, undefined, { timeout: 4000 });
    ui.getByText(hw.signIn.as(me.user.email));
    fireEvent.change(pass, { target: { value: 'wrong' } }); fireEvent.submit(pass.closest('form')!);
    await ui.findByText(he.login.invalid);
    await noAxe(ui.container);
    fireEvent.change(pass, { target: { value: 'right' } }); fireEvent.submit(pass.closest('form')!);
    await saved(ui, 'נכתב אחרי שהכניסה פגה', s);
    assert.equal(ui.queryByLabelText(he.login.password) === null, true); assert.equal(kept().length, 0);
  });
});

describe('leaving', () => {
  const stuck = async () => {
    const s = server(); const ui = mount(); await open(ui);
    s.at.mode = 'offline'; type(ui, 'עוד לא נשמר');
    await waitFor(() => ui.getAllByText(hw.save.offline), { timeout: 4000 });
    return { s, ui };
  };
  it('a link inside the app asks first; staying stays, going goes and the words wait', async () => {
    const { ui } = await stuck();
    fireEvent.click(ui.getByRole('link', { name: 'list' }));
    await ui.findByText(hw.leave.kept);
    fireEvent.click(ui.getByRole('button', { name: hw.leave.stay }));
    assert.match(ui.getByTestId('where').textContent!, /\/broadcasts\/new/); assert.equal(bodyField(ui).value, 'עוד לא נשמר');
    fireEvent.click(ui.getByRole('link', { name: 'list' }));
    fireEvent.click(await ui.findByRole('button', { name: hw.leave.go }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent!.startsWith('/broadcasts/new'), false));
    assert.equal(kept().length, 1);
  });
  it('Back asks too, before the router (which listens from the start) hears of it', async () => {
    const { ui } = await stuck();
    let router = 0; const heard = () => { router += 1; };
    window.addEventListener('popstate', heard);
    window.history.replaceState(null, '', '/broadcasts');
    window.dispatchEvent(new Event('popstate'));
    await ui.findByText(hw.leave.kept);
    assert.deepEqual([router, window.location.pathname], [0, '/broadcasts/new'], 'the address is put back');
    window.removeEventListener('popstate', heard);
  });
  it('signing out asks too, and then leaves nothing on this computer', async () => {
    const { ui } = await stuck();
    fireEvent.click(ui.getByRole('button', { name: 'sign out' }));
    fireEvent.click(await ui.findByRole('button', { name: hw.leave.stay }));
    assert.equal(ui.queryByText('login page') === null, true);
    fireEvent.click(ui.getByRole('button', { name: 'sign out' }));
    await ui.findByText(hw.leave.signOut);
    fireEvent.click(ui.getByRole('button', { name: hw.leave.go }));
    await ui.findByText('login page');
    assert.equal(kept().length, 0);
  });
  it('with everything saved nobody is asked', async () => {
    server(); const ui = mount(); await open(ui);
    fireEvent.click(ui.getByRole('link', { name: 'list' }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent!.startsWith('/broadcasts/new'), false));
    assert.equal(ui.queryByText(hw.leave.title) === null, true);
  });
});

describe('sentences that say what is so', () => {
  it('with no group to choose from, nothing chosen is everyone, as the send does it', () => {
    assert.equal(whoGets({ kind: null, choiceRequired: false }), 'all');
    assert.equal(whoGets({ kind: null, choiceRequired: true }), null);
    assert.equal(whoGets({ kind: null, choiceRequired: false, groupGone: true }), null);
    assert.equal(whoGets({ kind: 'group', choiceRequired: false }), 'group');
  });
  it('the filter check has not passed before anything is written', async () => {
    server(); const ui = mount('/broadcasts/new');
    await ui.findByText(hw.check.waiting);
    assert.ok(!ui.container.textContent!.includes(he.composer.lintClean));
  });
  it('the box a disabled send speaks of is on the screen without opening anything', () => {
    const item = { id: 'L-03', severity: 'warn' as const, what: 'a', why: 'b', fix: 'c' };
    let ticked = false;
    const ui = render(<LintBar items={[item]} acknowledged={false} onAcknowledge={(v) => { ticked = v; }} />);
    fireEvent.click(ui.getByLabelText(he.composer.lintAck)); assert.equal(ticked, true);
    ui.rerender(<LintBar items={[item, { ...item, id: 'L-05', severity: 'block' }]} acknowledged={false} onAcknowledge={() => undefined} />);
    assert.equal(ui.queryByLabelText(he.composer.lintAck) === null, true, 'agreeing to warnings does not help while something blocks');
  });
  it('the sent tab knows what is in the archive', async () => {
    installFetch({ '/api/campaigns': ({ path }) => ({ json: campaignPageFixture([campaignFixture({ id: ID, status: 'sent', archivedAt: '2026-12-01T00:00:00Z' })], path) }) });
    const ui = mount('/broadcasts?tab=sent');
    await ui.findByText(hw.sentArchived.body(1));
    assert.ok(!ui.container.textContent!.includes(hc.empty.sent.title));
  });
  it('a text preview shows a name, never the braces; an own field shows its fallback; other braces stay', () => {
    const ui = render(<MailPreview mode="rendered" subject="{שם פרטי}, שלום" body={'שלום {שם|ידיד}\nב{עיר|אצלכם} {רחוב}, {לא שדה}'} fieldKeys={new Set(['עיר', 'רחוב'])} />);
    const t = ui.container.textContent!;
    assert.match(t, /ישראל, שלום/); assert.match(t, /שלום ישראל ישראלי\nבאצלכם, \{לא שדה\}/); assert.ok(!t.includes('{שם'));
    ui.getByText(hw.preview.sampleNote(hw.preview.sampleName));
  });
  it('import: a matched field is chosen already, and the refused kind of file is one sentence', () => {
    assert.deepEqual(rolesFromMapping(3, { email: 0, name: null, group: null }, [{ fieldId: 'f1', column: 2 }]), ['email', 'skip', 'field:f1']);
    assert.deepEqual(rolesFromMapping(2, null, [{ fieldId: 'f1', column: 1 }]), ['skip', 'field:f1']);
    assert.equal(describeFailureCode('unsupported_type', { maxRows: 1, maxBytes: 1, xlsxEnabled: false }), 'אפשר להעלות רק קובצי CSV.');
    assert.ok(!he.imports.reasons['already_on_list']!.text.includes('פעיל')); assert.ok(he.inbound.intents['unsubscribe']);
  });
});
