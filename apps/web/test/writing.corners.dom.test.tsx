/**
 * apps/web/test/writing.corners.dom.test.tsx — the corners of "nothing typed is lost": answers that never came, a new
 * message beside an old one, signing in again or out in another tab, and a draft that is locked or replaced meanwhile.
 * `writing.machine.dom.test.tsx` plays the same page at random.
 */
import { rtl, router, hooks, he, me, calls, wait } from './helpers/dom.tsx';
import { draftServer, elsewhereMe, other } from './helpers/draftServer.ts';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { render, cleanup, fireEvent, waitFor, act } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hw = await import('../src/i18n/heWriting.ts');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const { SignOutGuard } = await import('../src/components/LeaveGuard.tsx');
const { testSendMessage } = await import('../src/components/testSend.tsx');
const { ApiError } = await import('../src/lib/api.ts');
const { handover } = await import('../src/i18n/heFirstHour.ts');
const u = await import('../src/lib/unsaved.ts');

const Out = () => { const { signOut, state, businessChanged } = hooks.useAuth(); return businessChanged ? <p>business changed</p> : state.status === 'signedIn' ? <button type="button" onClick={() => void signOut()}>sign out</button> : <p>login page</p>; };
const Signed = () => (hooks.useAuth().state.status === 'signedIn' ? <><SignOutGuard /><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /><Route path="*" element={<p>list page</p>} /></Routes></> : null);
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const mount = (path: string) => {
  window.history.replaceState(null, '', path);
  return render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter initialEntries={[path]}><Signed /><Out /><Where /></MemoryRouter><Toast /></hooks.AuthProvider></hooks.ToastProvider>);
};
type Ui = ReturnType<typeof mount>;
afterEach(() => { cleanup(); window.localStorage.clear(); });
const kept = (): string[] => Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!).filter((k) => k.startsWith('swenlly.unsaved.'));
/** The browser holds its own copy of these words: a reload now loses nothing. */
const keptWords = (words: string) => waitFor(() => assert.ok(kept().some((k) => window.localStorage.getItem(k)!.includes(words)), words));
const field = (ui: Ui) => ui.getByLabelText(he.composer.body) as HTMLTextAreaElement;
const subject = (ui: Ui) => ui.getByLabelText(he.composer.subject) as HTMLInputElement;
const type = (ui: Ui, v: string) => fireEvent.change(field(ui), { target: { value: v } });
const title = (ui: Ui, v: string) => fireEvent.change(subject(ui), { target: { value: v } });
const WHO = `${me.user.id}/${me.tenant.id}`;
const L = {};   // how long is one number for every test: helpers/dom.tsx
const open = async (s: ReturnType<typeof draftServer>) => { const ui = mount(`/broadcasts/new?draft=${s.row.id}`); await waitFor(() => { assert.equal(field(ui).value, 'ראשון'); assert.equal(field(ui).readOnly, false); }); return ui; };
const fresh = async () => { const ui = mount('/broadcasts/new'); await ui.findByLabelText(he.composer.subject); return ui; };
const settled = (ui: Ui) => waitFor(() => ui.getByText(new RegExp(`^${hw.save.saved}`)), L);
const has = (ui: Ui, t: string) => ui.queryAllByText(t).length > 0;
const copy = (over: Partial<import('../src/lib/unsaved.ts').Unsaved> = {}) => ({ v: 1 as const, at: Date.now() - 1000, baseVersion: null, subject: 'ישן', body: 'גוף ישן', mode: 'text' as const, subjectB: null, design: null, audience: { kind: null, groupId: null }, ...over });

describe('an answer that never came', () => {
  it('going back to the last saved words is a save too: the mistake does not stay on the server', async () => {
    const s = draftServer(); const ui = await open(s);
    s.fate = 'lost'; type(ui, 'טעות');
    await waitFor(() => assert.equal(s.row.bodyText, 'טעות'), L); await ui.findAllByText(hw.save.offline);
    type(ui, 'ראשון');
    await waitFor(() => assert.equal(s.row.bodyText, 'ראשון'), L); await settled(ui);
    assert.equal(kept().length, 0); assert.equal(has(ui, hw.conflict.title), false);
  });
  it('a page of a filter in the place of the answer is no answer', async () => {
    const s = draftServer(); const ui = await open(s);
    s.fate = 'page'; type(ui, 'נכתב');
    await ui.findAllByText(hw.save.offline, undefined, L); assert.equal(kept().length, 1);
    s.fate = 'ok'; window.dispatchEvent(new Event('online')); await waitFor(() => assert.equal(s.row.bodyText, 'נכתב'), L);
  });
  it('a conflict is not over because the words are the old ones again', async () => {
    const s = draftServer(); const ui = await open(s);
    s.elsewhere(s.row.id, 'של אחרים'); type(ui, 'שלי');
    await ui.findByText(hw.conflict.title, undefined, L);
    type(ui, 'ראשון'); await wait(1300);
    assert.equal(has(ui, hw.conflict.title), true); assert.equal(has(ui, hw.save.saved), false); assert.equal(s.row.bodyText, 'של אחרים');
    assert.equal(kept().length, 1, 'and what is on the screen is kept');
  });
  it('a new message whose create was lost is one draft, with the newest words, even after a reload', async () => {
    const s = draftServer(); let ui = await fresh();
    s.fate = 'lost'; title(ui, 'נושא א');
    await waitFor(() => assert.equal(s.rows.size, 2), L); await ui.findAllByText(hw.save.offline);
    title(ui, 'נושא אב'); await keptWords('נושא אב');
    s.fate = 'dropped'; await act(async () => { cleanup(); }); s.fate = 'ok';
    ui = await fresh();
    fireEvent.click(await ui.findByRole('button', { name: hw.restore.use }));
    await settled(ui);
    assert.equal(s.rows.size, 2); assert.equal([...s.rows.values()][1]!.subject, 'נושא אב'); assert.equal(kept().length, 0);
  });
  it('and one that somebody opened and changed since is a conflict, not a place to write over', async () => {
    const s = draftServer(); const ui = await fresh();
    s.fate = 'lost'; title(ui, 'נושא א');
    await waitFor(() => assert.equal(s.rows.size, 2), L);
    const made = [...s.rows.values()][1]!; s.elsewhere(made.id, 'של אחרים');
    await ui.findByText(hw.conflict.title, undefined, L); assert.equal(made.bodyText, 'של אחרים');
  });
  it('a reload between the lost answer and the next save is not somebody else', async () => {
    const s = draftServer(); let ui = await open(s);
    s.fate = 'lost'; type(ui, 'הגיע'); await waitFor(() => assert.equal(s.row.bodyText, 'הגיע'), L); await ui.findAllByText(hw.save.offline);
    type(ui, 'הגיע, ועוד'); await keptWords('הגיע, ועוד');
    s.fate = 'dropped'; await act(async () => { cleanup(); }); s.fate = 'ok';
    ui = mount(`/broadcasts/new?draft=${s.row.id}`);
    fireEvent.click(await ui.findByRole('button', { name: hw.restore.use }));
    await waitFor(() => assert.equal(s.row.bodyText, 'הגיע, ועוד'), L); assert.equal(has(ui, hw.conflict.title), false);
  });
});

describe('an old message that was never saved', () => {
  it('is offered only into an empty page, never over words or over a draft', async () => {
    window.localStorage.setItem(u.unsavedKey(WHO, null, 'old'), JSON.stringify(copy()));
    const s = draftServer(); const ui = await fresh();
    await ui.findByRole('button', { name: hw.restore.use });
    title(ui, 'חדש'); assert.equal(ui.queryAllByRole('button', { name: hw.restore.use }).length, 0);
    await waitFor(() => assert.equal(s.rows.size, 2), L); await settled(ui);
    assert.equal(ui.queryAllByRole('button', { name: hw.restore.use }).length, 0);
    assert.equal(kept().length, 1, 'it waits for the next new message');
  });
});

describe('another tab', () => {
  it('signed in again there: the save goes through with the new session, and nothing is asked', async () => {
    const s = draftServer(); const ui = await open(s);
    s.signIn(me); type(ui, 'אחרי כניסה מחדש');
    await waitFor(() => assert.equal(s.row.bodyText, 'אחרי כניסה מחדש'), L); await settled(ui);
    assert.equal(ui.queryAllByLabelText(he.login.password).length, 0);
  });
  it('and while the dialog waits, coming back to this tab is enough', async () => {
    const s = draftServer(); const ui = await open(s);
    s.signOut(); type(ui, 'נכתב'); await ui.findByLabelText(he.login.password, undefined, L);
    s.signIn(me); window.dispatchEvent(new Event('focus'));
    await waitFor(() => assert.equal(s.row.bodyText, 'נכתב'), L); assert.equal(ui.queryAllByLabelText(he.login.password).length, 0);
  });
  for (const [what, who] of [['somebody else', other], ['somebody else of this very business', { ...other, tenant: me.tenant }]] as const) {
    it(`${what} signed in there: nothing is saved for them, and signing in here as before saves it`, async () => {
      const s = draftServer(); const ui = await open(s);
      s.signIn(who); type(ui, 'שלי בלבד');
      const pass = await ui.findByLabelText(he.login.password, undefined, L);
      assert.equal(has(ui, hw.signIn.bodyOther), true); assert.equal(s.writes.length, 1); assert.equal(field(ui).value, 'שלי בלבד');
      fireEvent.change(pass, { target: { value: 'right' } }); fireEvent.submit(pass.closest('form')!);
      await waitFor(() => assert.equal(s.row.bodyText, 'שלי בלבד'), L); assert.equal(s.rows.size, 1);
    });
  }
  it('another business of mine was opened there: nothing goes to it, the words are kept, and the way back saves them here', async () => {
    const s = draftServer(); const ui = await open(s);
    s.signIn(elsewhereMe); type(ui, 'של העסק הזה');
    const back = await ui.findByRole('button', { name: hw.business.back }, L);
    assert.deepEqual([s.writes.length, s.rows.size, kept()[0]!.startsWith(`swenlly.unsaved.v1.${WHO}.`), has(ui, 'business changed')], [1, 1, true, true]);
    fireEvent.click(back);
    await waitFor(() => assert.equal(s.row.bodyText, 'של העסק הזה'), L); await settled(ui); assert.equal(has(ui, 'business changed'), false);
  });
  it('the session ended, and signing in again lands in another business: the page goes back to its own and saves there', async () => {
    const s = draftServer(); const ui = await open(s);
    s.signOut(); s.landsIn = elsewhereMe; type(ui, 'שלי');
    const pass = await ui.findByLabelText(he.login.password, undefined, L);
    fireEvent.change(pass, { target: { value: 'right' } }); fireEvent.submit(pass.closest('form')!);
    await waitFor(() => assert.equal(s.row.bodyText, 'שלי'), L); assert.equal(s.rows.size, 1); assert.equal(s.session!.who.tenant.id, me.tenant.id);
  });
  it('and somebody who no longer belongs to this business is told so, saves nowhere else, and keeps the words', async () => {
    const s = draftServer(); const ui = await open(s);
    s.signOut(); s.landsIn = elsewhereMe; s.removed = true; type(ui, 'שלי');
    const pass = await ui.findByLabelText(he.login.password, undefined, L);
    fireEvent.change(pass, { target: { value: 'right' } }); fireEvent.submit(pass.closest('form')!);
    await ui.findByText(hw.signIn.removedBody, undefined, L);
    assert.deepEqual([s.writes.length, s.rows.size, field(ui).value, kept().length], [1, 1, 'שלי', 1]);
  });
  it('a copy belongs to a person in a business: in another business of the same person it is not offered', async () => {
    window.localStorage.setItem(u.unsavedKey(`${me.user.id}/${elsewhereMe.tenant.id}`, null, 'old'), JSON.stringify(copy()));
    window.localStorage.setItem(u.unsavedKey(`${other.user.id}/${me.tenant.id}`, null, 'old'), JSON.stringify(copy()));
    draftServer(); const ui = await fresh(); await wait(100);
    assert.equal(ui.queryAllByRole('button', { name: hw.restore.use }).length, 0); assert.equal(kept().length, 2);
  });
  it('an owner made an editor while writing: the words are still saved, and sending leaves the screen', async () => {
    const s = draftServer(); const ui = await open(s);
    type(ui, 'לפני'); await waitFor(() => assert.equal(s.row.bodyText, 'לפני'), L); await settled(ui);
    const editor = { ...me, user: { ...me.user, role: 'member' } };
    s.session = { who: editor, csrf: s.session!.csrf };   // the same session: only the role changed
    s.row.locked = true; s.unlockRefused = true; type(ui, 'אחרי');
    fireEvent.click(await ui.findByRole('button', { name: he.composerFt2.unlock }, L));
    await waitFor(() => ui.getByText(handover.help), L); assert.equal(kept().length, 1);
    s.row.locked = false; cleanup(); const again = mount(`/broadcasts/new?draft=${s.row.id}`);
    fireEvent.click(await again.findByRole('button', { name: hw.restore.use }));
    await waitFor(() => assert.equal(s.row.bodyText, 'אחרי'), L);
  });
  it('signed out there: this tab writes nothing back to the browser, and says so', async () => {
    const s = draftServer(); const ui = await open(s);
    s.fate = 'dropped'; type(ui, 'סודי'); await ui.findAllByText(hw.save.offline, undefined, L); assert.equal(kept().length, 1);
    s.signOut(); u.markSignedOut(); u.dropAllUnsaved();
    await act(async () => { window.dispatchEvent(Object.assign(new Event('storage'), { key: u.SIGNED_OUT })); });
    assert.equal(has(ui, hw.save.offlineOnly), true);
    type(ui, 'סודי, ועוד'); await wait(400); window.dispatchEvent(new Event('pagehide'));
    assert.equal(kept().length, 0);
    s.signIn(me); s.fate = 'ok'; type(ui, 'סודי, ועוד קצת'); await waitFor(() => assert.equal(s.row.bodyText, 'סודי, ועוד קצת'), L); await settled(ui);
    s.fate = 'dropped'; type(ui, 'והמשך'); await ui.findAllByText(hw.save.offline, undefined, L);
    assert.equal(kept().length, 1, 'the same person is back: copies are kept again');
  });
  it('signing out here writes nothing back either, though an edit was waiting', async () => {
    const s = draftServer(); const ui = await open(s);
    s.fate = 'dropped'; type(ui, 'סודי');
    fireEvent.click(ui.getByRole('button', { name: 'sign out' }));
    fireEvent.click(await ui.findByRole('button', { name: hw.leave.go }, L));
    await ui.findByText('login page'); await wait(400);
    assert.equal(kept().length, 0);
  });
});

describe('signing out from another page', () => {
  it('asks when a page that was left still has words here; without any, it does not', async () => {
    draftServer(); const ui = mount('/broadcasts');
    window.localStorage.setItem(u.unsavedKey(WHO, null, 'old'), JSON.stringify(copy()));
    fireEvent.click(await ui.findByRole('button', { name: 'sign out' })); await ui.findByText(hw.leave.copies);
    fireEvent.click(ui.getByRole('button', { name: hw.leave.stay })); await wait(50);
    assert.deepEqual([has(ui, 'login page'), kept().length], [false, 1]);
    fireEvent.click(ui.getByRole('button', { name: 'sign out' })); fireEvent.click(await ui.findByRole('button', { name: hw.leave.go }));
    await ui.findByText('login page'); assert.equal(kept().length, 0);
    cleanup(); draftServer(); const again = mount('/broadcasts');
    fireEvent.click(await again.findByRole('button', { name: 'sign out' })); await again.findByText('login page');
  });
});

describe('refusals', () => {
  it('a refused save can be tried again without typing', async () => {
    const s = draftServer(); const ui = await open(s);
    s.fate = 'refused'; type(ui, 'נכתב');
    const again = await ui.findByRole('button', { name: hw.save.retry }, L); assert.equal(kept().length, 1);
    s.fate = 'ok'; fireEvent.click(again); await waitFor(() => assert.equal(s.row.bodyText, 'נכתב'), L);
  });
  it('a test send that is refused for an unfinished part says so', () => {
    assert.equal(testSendMessage(new ApiError(409, 'draft_unfinished', '')), hw.testSend.unfinished);
  });
});

describe('a draft that changed hands', () => {
  it('"open the newer one" drops what is here only when the newer one is here', async () => {
    const s = draftServer(); const ui = await open(s);
    s.elsewhere(s.row.id, 'חדש יותר'); type(ui, 'שלי'); await ui.findByText(hw.conflict.title, undefined, L);
    s.reads = 'offline';
    fireEvent.click(ui.getByRole('button', { name: hw.conflict.loadNewer })); await ui.findByText(he.errors.generic);
    assert.deepEqual([field(ui).value, kept().length, has(ui, hw.conflict.title)], ['שלי', 1, true]);
    s.reads = 'ok';
    fireEvent.click(ui.getByRole('button', { name: hw.conflict.loadNewer }));
    await waitFor(() => assert.equal(field(ui).value, 'חדש יותר')); assert.equal(kept().length, 0);
  });
  it('words typed just before it was locked elsewhere are kept, and saved when it is unlocked', async () => {
    const s = draftServer(); const ui = await open(s);
    s.row.locked = true; type(ui, 'רגע לפני');
    await waitFor(() => assert.ok(ui.getAllByText(hw.save.locked).length > 0), L);
    const unlock = await ui.findByRole('button', { name: he.composerFt2.unlock }, L);
    assert.equal(kept().length, 1); assert.equal(has(ui, hw.save.saved), false);
    fireEvent.click(unlock);
    await waitFor(() => assert.equal(s.row.bodyText, 'רגע לפני'), L); await settled(ui); assert.equal(kept().length, 0);
  });
  it('nothing can be typed into a draft that is not here yet', async () => {
    const s = draftServer(); const ui = mount(`/broadcasts/new?draft=${s.row.id}`);
    const box = await ui.findByLabelText(he.composer.subject) as HTMLInputElement;
    if (box.value === '') assert.equal(box.readOnly, true);
    await waitFor(() => assert.equal(subject(ui).value, 'שלום')); assert.equal(subject(ui).readOnly, false);
  });
});
