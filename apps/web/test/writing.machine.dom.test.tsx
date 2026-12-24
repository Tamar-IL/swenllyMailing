/**
 * apps/web/test/writing.machine.dom.test.tsx — the composer's saving, played at random against a server and a network that
 * misbehave: typing, going back to earlier words, answers lost or late, refusals, locks, changes made elsewhere, sessions
 * that end or become somebody else's, signing out here and in another tab, reloads, and every button that is on offer.
 *
 * After every step: the newest words the owner typed are on the server, or in this browser, or the owner threw them away
 * (a button that says so, or a sign-out). Nobody's change is written over unseen, nothing is saved in another person's
 * account, and one message is one draft. At the end, with everything working again, what is on the screen is what is saved.
 *
 *   WRITING_SEED=123 WRITING_GAMES=1   plays one game again, step by step
 */
import { rtl, router, hooks, he, me } from './helpers/dom.tsx';
import { draftServer, elsewhereMe, other, type Fate } from './helpers/draftServer.ts';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as soon } from 'node:timers/promises';

const { render, fireEvent, act, cleanup } = rtl;
const { MemoryRouter, Route, Routes } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const hw = await import('../src/i18n/heWriting.ts');
const { ComposerScreen } = await import('../src/pages/Composer.tsx');
const { SignOutGuard } = await import('../src/components/LeaveGuard.tsx');
const u = await import('../src/lib/unsaved.ts');

const GAMES = Number(process.env['WRITING_GAMES'] ?? 15), STEPS = Number(process.env['WRITING_STEPS'] ?? 50);
const SEED = Number(process.env['WRITING_SEED'] ?? Math.floor(Math.random() * 1e9));
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const Out = () => { const { signOut, state } = hooks.useAuth(); return state.status === 'signedIn' ? <button type="button" onClick={() => void signOut()}>sign out</button> : <p>login page</p>; };
const Signed = () => (hooks.useAuth().state.status === 'signedIn' ? <><SignOutGuard /><Routes><Route path="broadcasts/new" element={<ComposerScreen />} /><Route path="*" element={<p>elsewhere</p>} /></Routes></> : null);

async function play(seed: number, say: (line: string) => void): Promise<void> {
  window.localStorage.clear(); u.sessionLives(null);
  const rnd = random(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const s = draftServer(); s.held = true;
  let ui = null as ReturnType<typeof render> | null, n = 0, messages = 0, page = '';
  /** The newest words the owner typed, until the owner throws them away. */
  let newest: string | null = null;
  const before = ['ראשון'];

  const flush = async (ms = 0) => { await act(async () => { if (ms > 0) mock.timers.tick(ms); for (let i = 0; i < 6; i += 1) await soon(); }); };
  const box = (label: string) => (ui?.queryByLabelText(label) ?? null) as HTMLInputElement | null;
  const screen = () => `${box(he.composer.subject)?.value ?? ''}|${box(he.composer.body)?.value ?? ''}`;
  const button = (name: string) => (ui?.queryAllByRole('button', { name }) ?? []).find((b) => !(b as HTMLButtonElement).disabled) ?? null;
  const copies = () => Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!).filter((k) => k.startsWith('swenlly.unsaved.v1.u1/t1.'))
    .map((k) => { const v = JSON.parse(window.localStorage.getItem(k)!) as { subject: string; body: string; mode: string }; return `${v.subject}|${v.mode === 'text' ? v.body : ''}`; });
  const safe = (t: string | null) => t === null || s.has(t) || copies().includes(t);
  /** The owner is told, in one of these sentences, that what is on the screen is not saved. */
  const told = new RegExp([hw.save.offlineOnly, hw.save.expired, hw.save.other, hw.save.business, hw.save.locked, hw.conflict.title, he.composer.draftSaveFailed].map((x) => x.slice(0, 20)).join('|'));
  const onScreen = () => ui !== null && screen() === newest;
  const check = async (when: string) => {
    assert.ok(s.wrong.length === 0, `${when}: ${s.wrong.join("; ")} ${JSON.stringify(s.writes)}`);
    assert.ok([...s.rows.values()].every((r) => r.owner === 't1'), `${when}: a draft was made in another account`);
    assert.ok(s.rows.size <= 1 + messages, `${when}: ${s.rows.size - 1} drafts for ${messages} messages`);
    if (safe(newest)) return;
    // Signed out in another tab: the browser may not keep them. They are still in front of the owner, and by the time a
    // save has been tried the owner is told that they are nowhere else.
    if (onScreen() && u.signOutMark() !== null) {
      await flush(1000);
      if (safe(newest) || (onScreen() && (s.waiting.length > 0 || ui!.queryAllByText(told).length > 0))) return;
    }
    assert.fail(`${when}: "${newest}" is nowhere. screen "${ui ? screen() : ''}" copies ${JSON.stringify(copies())} server ${JSON.stringify(s.writes)}`);
  };
  const load = async (to: string) => {
    page = to; if (to.endsWith('/new')) messages += 1;
    window.history.replaceState(null, '', to);
    ui = render(<hooks.ToastProvider><hooks.AuthProvider><MemoryRouter initialEntries={[to]}><Signed /><Out /></MemoryRouter><Toast /></hooks.AuthProvider></hooks.ToastProvider>);
    await flush();
  };
  const address = () => { const made = [...s.rows.keys()]; return rnd() < 0.3 ? '/broadcasts/new' : `/broadcasts/new?draft=${pick(made)}`; };
  const leave = async () => {
    // As a browser does it: the page is told, then its requests may still arrive, and nobody hears the answers.
    const ask = new window.Event('beforeunload', { cancelable: true }); window.dispatchEvent(ask);
    window.dispatchEvent(new Event('pagehide'));
    const wrote = newest;
    await act(async () => { cleanup(); }); ui = null;
    for (let i = 0; i < 4; i += 1) {   // the page is gone, but here its code is still running: it is let come to rest
      for (const w of s.waiting.splice(0)) { if (rnd() < 0.5) setTimeout(() => w.arrive(), Math.floor(rnd() * 3000)); w.run('dropped'); }
      await flush();
    }
    if (safe(wrote)) return;
    // The browser may not keep them after a sign-out in another tab. Then the page must have asked before it was closed.
    assert.ok(u.signOutMark() !== null && ask.defaultPrevented, `"${wrote}" is lost with the page, and nobody asked`);
    newest = null;
  };
  const click = async (name: string) => { fireEvent.click(button(name)!); await flush(); };

  const steps: [number, string, () => boolean, () => Promise<unknown>][] = [
    [30, 'type', () => box(he.composer.subject)?.readOnly === false, async () => {
      const body = box(he.composer.body), field = body && rnd() < 0.7 ? body : box(he.composer.subject)!;
      const v = rnd() < 0.25 ? pick(before) : `מילים ${n += 1}`;
      if (field.value === v) return;
      before.push(v); say(`  "${v}"`);
      fireEvent.change(field, { target: { value: v } }); newest = screen();
      await flush(260);   // the copy is written a quarter of a second after the last key
    }],
    [22, 'a while', () => true, async () => flush(pick([100, 700, 1000, 5000]))],
    [26, 'an answer', () => s.waiting.length > 0, async () => {
      const fate = pick<Fate>(['ok', 'ok', 'ok', 'ok', 'lost', 'lost', 'dropped', '500', '502', 'page', 'refused']);
      say(`  ${fate}`); s.waiting[0]!.run(fate); await flush();
    }],
    [4, 'changed elsewhere', () => true, async () => { const id = pick([...s.rows.keys()]); s.elsewhere(id, `אחר ${n += 1}`); }],
    [3, 'locked elsewhere', () => true, async () => { s.rows.get(pick([...s.rows.keys()]))!.locked = true; }],
    [3, 'the session ended', () => s.session !== null, async () => s.signOut()],
    [3, 'signed in again elsewhere', () => true, async () => { s.signIn(me); window.dispatchEvent(new Event('focus')); await flush(); }],
    [2, 'somebody else signed in elsewhere', () => true, async () => s.signIn(rnd() < 0.5 ? other : { ...other, tenant: me.tenant })],
    [3, 'another business opened elsewhere', () => true, async () => s.signIn(elsewhereMe)],
    [8, 'back to this business', () => button(hw.business.back) !== null, () => click(hw.business.back)],
    [2, 'signed out in another tab', () => true, async () => {
      s.signOut(); u.markSignedOut(); u.dropAllUnsaved();
      window.dispatchEvent(Object.assign(new Event('storage'), { key: u.SIGNED_OUT })); await flush();
      if (ui === null || screen() !== newest) newest = null;
    }],
    [4, 'reload', () => ui !== null, async () => { await leave(); if (s.session === null || s.session.who !== me) s.signIn(me); await load(address()); }],
    [8, 'sign in over the page', () => box(he.login.password) !== null, async () => {
      s.landsIn = rnd() < 0.3 ? elsewhereMe : me;
      const pass = box(he.login.password)!; fireEvent.change(pass, { target: { value: rnd() < 0.8 ? 'right' : 'wrong' } });
      fireEvent.submit(pass.closest('form')!); await flush();
    }],
    [6, 'retry', () => button(hw.save.retry) !== null, () => click(hw.save.retry)],
    [6, 'keep a copy', () => button(hw.conflict.keepCopy) !== null, async () => { messages += 1; await click(hw.conflict.keepCopy); }],
    [6, 'open the newer one', () => button(hw.conflict.loadNewer) !== null, async () => {
      s.reads = rnd() < 0.3 ? 'offline' : 'ok'; const was = screen();
      await click(hw.conflict.loadNewer); s.reads = 'ok';
      if (screen() !== was || button(hw.conflict.loadNewer) === null) newest = null;   // said on the button: what is here is thrown away
    }],
    [8, 'restore', () => button(hw.restore.use) !== null, async () => {
      const was = screen(); await click(hw.restore.use);
      await check('the words that were on the screen before the old ones came back');
      if (screen() !== was) newest = screen();
    }],
    [2, 'throw the old ones away', () => button(hw.restore.drop) !== null, async () => { const was = safe(newest); await click(hw.restore.drop); if (was && !safe(newest)) newest = null; }],
    [6, 'unlock', () => button(he.composerFt2.unlock) !== null, () => click(he.composerFt2.unlock)],
    [2, 'sign out here', () => button('sign out') !== null, async () => { await click('sign out'); }],
    [20, 'and go', () => button(hw.leave.go) !== null, async () => { await click(hw.leave.go); newest = null; }],
    [20, 'or stay', () => button(hw.leave.stay) !== null, () => click(hw.leave.stay)],
  ];

  await load(rnd() < 0.5 ? '/broadcasts/new' : `/broadcasts/new?draft=${s.row.id}`);
  for (let i = 0; i < STEPS; i += 1) {
    if (ui?.queryByText('login page')) { say('signed in on the login page'); if (!safe(newest)) newest = null; await leave(); s.signIn(me); await load(address()); }
    const can = steps.filter(([, , when]) => when());
    let at = rnd() * can.reduce((sum, x) => sum + x[0], 0);
    const [, name, , run] = can.find(([w]) => (at -= w) < 0) ?? can[0]!;
    say(name); await run(); await check(`step ${i}, ${name}`);
  }

  // Everything works again. What is on the screen becomes what is saved, or the owner is still being asked.
  s.held = false; s.fate = 'ok'; say('-- everything works again');
  while (s.waiting.length > 0) { s.waiting[0]!.run('ok'); await flush(); }
  for (const r of s.rows.values()) r.locked = false;
  s.signIn(me);
  if (button(hw.leave.stay)) await click(hw.leave.stay);
  for (let i = 0; i < 6; i += 1) {
    if (box(he.login.password)) { fireEvent.change(box(he.login.password)!, { target: { value: 'right' } }); fireEvent.submit(box(he.login.password)!.closest('form')!); await flush(); }
    if (button(he.composerFt2.unlock)) await click(he.composerFt2.unlock);
    if (button(hw.conflict.keepCopy)) { messages += 1; await click(hw.conflict.keepCopy); }
    if (button(hw.business.back)) await click(hw.business.back);
    if (button(hw.signIn.open)) await click(hw.signIn.open);
    if (button(hw.save.retry)) await click(hw.save.retry);
    await flush(31_000);
  }
  await check('at the end');
  if (ui?.queryByText('login page') || box(he.composer.subject) === null) return;
  const last = screen();
  if (last === '|') return;
  assert.ok(ui!.queryAllByText(new RegExp(`^${hw.save.saved}`)).length > 0 || newest === null, `it ends without saying that it is saved: "${last}" on ${page}; ${ui!.container.textContent}`);
  assert.ok(s.says(last), `"${last}" is on the screen as saved, and the server has ${JSON.stringify([...s.rows.values()].map((r) => `${r.subject}|${r.bodyText}`))}`);
}

describe('writing, at random', () => {
  it(`${GAMES} games of ${STEPS} steps from seed ${SEED}`, async (t) => {
    t.diagnostic(`WRITING_SEED=${SEED}`);
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-01T08:00:00Z') });
    try {
      for (let g = 0; g < GAMES; g += 1) {
        const lines: string[] = [];
        try { await play(SEED + g, (x) => { lines.push(x); if (process.env['WRITING_LOG']) process.stderr.write(`${x}\n`); }); } catch (err) {
          (err as Error).message = `WRITING_SEED=${SEED + g} WRITING_GAMES=1: ${(err as Error).message}\n${lines.join('\n')}`; throw err;
        } finally { await act(async () => { cleanup(); }); }
      }
    } finally { mock.timers.reset(); }
  });
});
