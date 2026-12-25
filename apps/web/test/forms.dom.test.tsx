/** The sign-up form screens in a real DOM with a scripted API: the list, making one, writing it, sharing it, who signed up, and axe on each. */
import { rtl, React, router, hooks, installFetch, calls, wait, type Handler } from './helpers/dom.tsx';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import axe from 'axe-core';
import type { FormContent } from '../src/lib/forms.ts';

const { render, cleanup, fireEvent, waitFor, within } = rtl;
const { MemoryRouter, Route, Routes, useLocation } = router;
const { Toast } = await import('../src/components/primitives.tsx');
const t = await import('../src/i18n/heForms.ts');
const { FormsScreen } = await import('../src/pages/Forms.tsx');
const { FormDetailScreen } = await import('../src/pages/FormDetail.tsx');
const { draftFromRule, toRule } = await import('../src/components/ruleBuilder.tsx');

const F1 = 'f0000000-0000-4000-8000-000000000001', F2 = 'f0000000-0000-4000-8000-000000000002', G1 = '11111111-1111-4111-8111-111111111111', G2 = '22222222-1111-4111-8111-111111111111', CITY = 'cccccccc-1111-4111-8111-111111111111';
const group = (id: string, name: string) => ({ id, name, nameOrigin: 'owner_typed', createdByAssistant: false, ownerSaved: true, createdAt: '2026-12-01T09:00:00Z', archivedAt: null, members: 2, active: 2, pending: 0 });
const content: FormContent = {
  title: 'הצטרפו', intro: 'עדכון בשבוע', button: 'שלחו לי', consent: 'אני מסכים לקבל הודעות', consentTick: false, thanksTitle: 'כמעט סיימנו', thanksText: 'השיבו כן',
  look: { layout: 'card', big: false, brand: false, palette: 'navy', accent: null, font: 'modern', logo: false, corners: 'soft', align: 'start', picture: null },
  place: { kind: 'page', side: 'right', edge: 'bottom', after: 5, scroll: null, leave: false, again: 'days', days: 14, computer: true, phone: true, only: [], not: [], from: null, until: null }, fields: [{ kind: 'name', label: 'שם', required: false }], groupIds: [G1], choice: null,
};
const form = (over: Record<string, unknown> = {}) => ({
  id: F1, name: 'באתר', status: 'active', kind: 'page', token: 'tok', url: 'https://app.example/f/tok', version: 1, unpublishedChanges: false, createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z', lastRequestAt: '2026-12-20T09:00:00Z',
  counts: { requests: 12, confirmed: 7, waiting: 3, declined: 1, expired: 1, notSent: 0, existing: 2 }, attention: [], ...over,
});
const full = (over: Record<string, unknown> = {}) => ({ form: { ...form(), content, rev: 4, missing: [], ...over } });
const base: Record<string, Handler> = {
  'GET /api/groups': () => ({ json: { groups: [group(G1, 'לקוחות'), group(G2, 'מבצעים')] } }),
  'GET /api/subscriber-fields': () => ({ json: { fields: [{ id: CITY, name: 'עיר', kind: 'text', values: 3, createdAt: '2026-12-01T09:00:00Z' }], max: 30 } }),
  'GET /api/brand': () => ({ json: { saved: false, brand: { palette: 'navy', accent: null, font: 'modern', masthead: false, logo: null } } }),
};
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Signed = ({ children }: { children: React.ReactNode }) => (hooks.useAuth().state.status === 'signedIn' ? <>{children}</> : null);
const mount = (path: string) => render(
  <hooks.ToastProvider><hooks.AuthProvider><Signed>
    <MemoryRouter initialEntries={[path]}>
      <main><Routes><Route path="subscribers/forms" element={<FormsScreen />} /><Route path="subscribers/forms/:id" element={<FormDetailScreen />} /></Routes></main><Where />
    </MemoryRouter><Toast />
  </Signed></hooks.AuthProvider></hooks.ToastProvider>);
afterEach(() => cleanup());
const axeOk = async (node: Element) => {
  // The frames hold the server's own page, tested where it is made; a frame cannot be looked into from here.
  const out = await axe.run(node, { iframes: false, rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } });
  assert.deepEqual(out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), []);
};
const drafts = (log: ReturnType<typeof installFetch>) => calls(log, 'POST', `/api/forms/${F1}/draft`).map((c) => c.body as { content: FormContent; rev: number });

describe('the list of forms', () => {
  it('says what each form brought in, what is wrong with it, and keeps the archive apart', async () => {
    installFetch({ ...base, 'GET /api/forms': () => ({ json: { max: 50, mailAddress: 'a@b', forms: [form({ attention: ['group_gone'], codeOld: true }), form({ id: F2, name: 'ישן', status: 'archived' })] } }) });
    const ui = mount('/subscribers/forms');
    const card = (await ui.findByRole('link', { name: 'באתר' })).closest('li')!;
    assert.deepEqual([...card.querySelectorAll('dd')].map((d) => d.textContent), ['12', '7', '3']);
    assert.ok(within(card).getByText(t.list.attention['group_gone']!) && within(card).getByText(t.status.active.word));
    assert.ok(within(card).getByText(t.list.codeOld));
    assert.match(within(card).getByRole('link', { name: t.action.of(t.list.codeOldGo, 'באתר') }).getAttribute('href')!, /tab=share$/);
    assert.equal(ui.queryByRole('link', { name: 'ישן' }) === null, true);
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('tab', { name: t.list.archive(1) }));
    assert.ok(ui.getByRole('link', { name: 'ישן' }));
    assert.equal(ui.queryByRole('link', { name: t.action.of(t.action.share, 'ישן') }) === null, true, 'an archived form has nothing to share');
  });
  it('makes one from a ready design, and shows a refused name beside the field', async () => {
    let taken = true;
    const log = installFetch({ ...base, 'GET /api/forms': () => ({ json: { max: 50, mailAddress: 'a@b', forms: [] } }), 'GET /api/form-designs': () => ({ json: { designs: [{ id: 'simple', name: 'פשוט', about: 'א', kind: 'page', use: 'general' }, { id: 'sale', name: 'מבצע', about: 'ב', kind: 'page', use: 'shop' }] } }),
      'POST /api/forms': () => (taken ? { status: 409, json: { error: 'form_name_taken' } } : { json: full() }), [`GET /api/forms/${F1}`]: () => ({ json: full() }) });
    const ui = mount('/subscribers/forms');
    fireEvent.click(await ui.findByRole('button', { name: t.list.create }));
    const dialog = await ui.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: /מבצע/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: t.create.go }));
    assert.ok(within(dialog).getByText(t.errors['form_name_required']!));
    assert.equal(calls(log, 'POST', '/api/forms').length, 0);
    fireEvent.change(within(dialog).getByLabelText(t.create.name), { target: { value: 'באתר' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t.create.go }));
    await within(dialog).findByText(t.errors['form_name_taken']!);
    await axeOk(dialog);
    taken = false;
    fireEvent.click(within(dialog).getByRole('button', { name: t.create.go }));
    await waitFor(() => assert.equal(ui.getByTestId('where').textContent, `/subscribers/forms/${F1}`));
    assert.deepEqual(calls(log, 'POST', '/api/forms').at(-1)!.body, { name: 'באתר', design: 'sale' });
  });
  it('a form that closed itself says why, in the list and on its own page, with the way to open it again', async () => {
    const paused = { status: 'paused', pausedReason: 'few_answers' };
    const log = installFetch({ ...base, 'GET /api/forms': () => ({ json: { max: 50, mailAddress: 'a@b', forms: [form(paused), form({ id: F2, name: 'שלי', status: 'paused', pausedReason: null })] } }),
      [`GET /api/forms/${F1}`]: () => ({ json: full(paused) }), [`POST /api/forms/${F1}/status`]: () => ({ json: full({ status: 'active', pausedReason: null }) }) });
    const list = mount('/subscribers/forms');
    assert.equal((await list.findAllByText(t.selfPaused.reason['few_answers']!)).length, 1);
    list.unmount();
    const ui = mount(`/subscribers/forms/${F1}`);
    assert.ok(await ui.findByText(t.selfPaused.reason['few_answers']!) && ui.getByText(t.selfPaused.what));
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('tab', { name: t.page.tabs.share }));
    assert.ok(ui.getByText(t.selfPaused.what) && ui.queryByText(t.share.paused) === null, 'one notice, not two');
    fireEvent.click(ui.getByRole('tab', { name: t.page.tabs.edit }));
    fireEvent.click(ui.getByRole('button', { name: t.action.resume }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', `/api/forms/${F1}/status`)[0]?.body, { change: 'resume' }));
  });
  it('deleting asks first, and says what happens to the people and to the links', async () => {
    const log = installFetch({ ...base, 'GET /api/forms': () => ({ json: { max: 50, mailAddress: 'a@b', forms: [form()] } }), [`DELETE /api/forms/${F1}`]: () => ({ json: { ok: true } }) });
    const ui = mount('/subscribers/forms');
    fireEvent.click(await ui.findByRole('button', { name: t.action.more('באתר') }));
    fireEvent.click(ui.getByRole('menuitem', { name: t.action.remove }));
    const dialog = await ui.findByRole('dialog');
    assert.ok(within(dialog).getByText(t.dialog.removeBody) && within(dialog).getByText(t.dialog.removeKept(7)) && within(dialog).getByText(t.dialog.removeWaiting(3)));
    assert.equal(calls(log, 'DELETE', `/api/forms/${F1}`).length, 0);
    fireEvent.click(within(dialog).getByRole('button', { name: t.dialog.removeGo }));
    await waitFor(() => assert.equal(calls(log, 'DELETE', `/api/forms/${F1}`).length, 1));
  });
});

describe('writing a form', () => {
  it('saves while typing, once, on the revision it saw, and publishes the revision it saved', async () => {
    let rev = 4;
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full() }), [`POST /api/forms/${F1}/draft`]: () => ({ json: { rev: ++rev, missing: [] } }),
      [`POST /api/forms/${F1}/publish`]: ({ body }) => ({ json: full({ rev: body!['rev'], version: 2 }) }) });
    const ui = mount(`/subscribers/forms/${F1}`);
    const title = await ui.findByLabelText(t.editor.text.title);
    assert.ok(ui.getByText(t.editor.upToDate));
    await axeOk(ui.container);
    fireEvent.change(title, { target: { value: 'הצ' } }); fireEvent.change(title, { target: { value: 'הצטרפו היום' } });
    await waitFor(() => assert.equal(drafts(log).length, 1));
    assert.deepEqual([drafts(log)[0]!.rev, drafts(log)[0]!.content.title], [4, 'הצטרפו היום']);
    fireEvent.click(await ui.findByRole('button', { name: t.editor.ask.addField }));
    fireEvent.click(within(await ui.findByRole('dialog')).getAllByRole('button')[0]!);
    fireEvent.click(ui.getByRole('button', { name: 'עיר' }));
    // Publishing at once must not leave the last change behind.
    fireEvent.click(ui.getByRole('button', { name: t.editor.publishChanges }));
    await waitFor(() => assert.equal(calls(log, 'POST', `/api/forms/${F1}/publish`).length, 1));
    assert.deepEqual([drafts(log).length, drafts(log)[1]!.rev, drafts(log)[1]!.content.fields.length], [2, 5, 2]);
    assert.deepEqual(calls(log, 'POST', `/api/forms/${F1}/publish`)[0]!.body, { rev: 6 });
    await ui.findByText(t.editor.upToDate);
  });
  it('a form changed in another window is not written over', async () => {
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full() }), [`POST /api/forms/${F1}/draft`]: () => ({ status: 409, json: { error: 'form_changed_elsewhere' } }) });
    const ui = mount(`/subscribers/forms/${F1}`);
    fireEvent.change(await ui.findByLabelText(t.editor.text.title), { target: { value: 'א' } });
    await ui.findByText(t.editor.conflict);
    fireEvent.change(ui.getByLabelText(t.editor.text.title), { target: { value: 'אב' } });
    await wait(1000);
    assert.equal(drafts(log).length, 1);
    fireEvent.click(ui.getByRole('button', { name: t.editor.reload }));
    await waitFor(() => assert.equal((ui.getByLabelText(t.editor.text.title) as HTMLInputElement).value, 'הצטרפו'));
  });
  it('words typed while the refused save is on its way are not sent after it', async () => {
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full() }), [`POST /api/forms/${F1}/draft`]: () => ({ status: 409, json: { error: 'form_changed_elsewhere' } }) });
    // A slow line: the refusal arrives after the next save is already waiting for it.
    const quick = globalThis.fetch;
    globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { const res = await quick(...a); if (String(a[0]).endsWith('/draft')) await wait(1500); return res; }) as typeof fetch;
    const ui = mount(`/subscribers/forms/${F1}`);
    fireEvent.change(await ui.findByLabelText(t.editor.text.title), { target: { value: 'א' } });
    await waitFor(() => assert.equal(drafts(log).length, 1));
    fireEvent.change(ui.getByLabelText(t.editor.text.title), { target: { value: 'אב' } });
    await ui.findByText(t.editor.conflict);
    await wait(300);
    assert.equal(drafts(log).length, 1);
  });
  it('leaving within the pause of typing still saves the last words', async () => {
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full() }), [`POST /api/forms/${F1}/draft`]: () => ({ json: { rev: 5, missing: [] } }) });
    const ui = mount(`/subscribers/forms/${F1}`);
    fireEvent.change(await ui.findByLabelText(t.editor.text.button), { target: { value: 'קדימה' } });
    ui.unmount();
    await waitFor(() => assert.equal(drafts(log)[0]?.content.button, 'קדימה'));
  });
  it('cannot be published while something is missing, and says what', async () => {
    installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ status: 'draft', version: null, missing: ['title', 'consent'], content: { ...content, title: '', consent: '' } }) }) });
    const ui = mount(`/subscribers/forms/${F1}`);
    const b = await ui.findByRole('button', { name: t.editor.publish }) as HTMLButtonElement;
    assert.equal(b.disabled, true);
    assert.ok(ui.getByText(`${t.editor.missingLead} ${t.editor.missing['title']}, ${t.editor.missing['consent']}`));
  });
  it('a group everybody joins is not also a choice', async () => {
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ content: { ...content, groupIds: [], choice: { label: 'על מה?', options: [{ groupId: G1, label: 'חדשות' }] } } }) }), [`POST /api/forms/${F1}/draft`]: () => ({ json: { rev: 5, missing: [] } }) });
    const ui = mount(`/subscribers/forms/${F1}`);
    fireEvent.click((await ui.findAllByRole('checkbox', { name: 'לקוחות' }))[0]!);
    await waitFor(() => assert.equal(drafts(log).length, 1));
    assert.deepEqual([drafts(log)[0]!.content.groupIds, drafts(log)[0]!.content.choice!.options], [[G1], []]);
  });
});

describe('a form for the owner\'s own site', () => {
  const popup: FormContent = { ...content, place: { ...content.place, kind: 'popup' } };
  const D = (id: string, kind: string, use: string) => ({ id, name: id, about: id, kind, use });
  const editing = (c: FormContent = content) => {
    let rev = 4;
    return installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ content: c, kind: c.place.kind }) }), [`POST /api/forms/${F1}/draft`]: () => ({ json: { rev: ++rev, missing: [] } }) });
  };
  const last = (log: ReturnType<typeof installFetch>) => drafts(log).at(-1)?.content.place;
  const share = (over: Record<string, unknown> = {}) => ({ url: 'https://app.example/f/tok', mailAddress: 'a@m.example', business: 'מאפייה', title: 'הצטרפו', kind: 'popup', html: '<script>1</script>', mark: 'abcdef12', scriptHash: 'sha256-AAA=', leftOut: [], copied: null, ...over });

  it('the gallery filters by place and by use, and makes only what is on the screen', async () => {
    const log = installFetch({ ...base, 'GET /api/forms': () => ({ json: { max: 50, mailAddress: 'a@b', forms: [] } }), 'GET /api/form-designs': () => ({ json: { designs: [D('simple', 'page', 'general'), D('sale', 'page', 'shop'), D('welcome', 'popup', 'general'), D('gift', 'popup', 'shop')] } }),
      'POST /api/forms': () => ({ json: full() }), [`GET /api/forms/${F1}`]: () => ({ json: full() }) });
    const ui = mount('/subscribers/forms');
    fireEvent.click(await ui.findByRole('button', { name: t.list.create }));
    const dialog = within(await ui.findByRole('dialog'));
    await dialog.findByText(t.create.found(4));
    fireEvent.click(dialog.getByRole('radio', { name: new RegExp(t.designs['sale']!.name) }));
    fireEvent.click(dialog.getByRole('tab', { name: t.kinds.popup.name }));
    assert.equal(dialog.getAllByRole('radio').length, 2);
    await axeOk(ui.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('tab', { name: t.uses.shop }));
    assert.equal(dialog.getAllByRole('radio').length, 1);
    fireEvent.click(dialog.getByRole('tab', { name: t.uses.event }));
    assert.ok(dialog.getByText(t.create.none));
    fireEvent.click(dialog.getByRole('tab', { name: t.uses.shop }));
    fireEvent.change(dialog.getByLabelText(t.create.name), { target: { value: 'חלון' } });
    fireEvent.click(dialog.getByRole('button', { name: t.create.go }));
    await waitFor(() => assert.deepEqual(calls(log, 'POST', '/api/forms')[0]?.body, { name: 'חלון', design: 'gift' }));
  });
  it('becomes a pop-up, with when, how often, where and until when; what is not a number is not saved', async () => {
    const log = editing();
    const ui = mount(`/subscribers/forms/${F1}`), p = t.editor.place;
    fireEvent.click(await ui.findByRole('radio', { name: new RegExp(t.kinds.popup.name) }));
    assert.equal(ui.queryByText(p.never), null);
    fireEvent.change(ui.getByLabelText(p.seconds), { target: { value: '12' } });
    fireEvent.click(ui.getByRole('checkbox', { name: p.scroll }));
    fireEvent.change(ui.getByLabelText(p.percent), { target: { value: '150' } });
    assert.ok(ui.getByText(p.number(1, 100)));
    fireEvent.click(ui.getByRole('checkbox', { name: new RegExp(p.leave) }));
    fireEvent.change(ui.getByLabelText(p.days), { target: { value: '30' } });
    fireEvent.click(ui.getByRole('checkbox', { name: p.phone }));
    fireEvent.change(ui.getByLabelText(p.only), { target: { value: '/blog\n\n /sale ' } });
    fireEvent.change(ui.getByLabelText(p.from), { target: { value: '2027-02-01' } });
    await axeOk(ui.container);
    await waitFor(() => assert.deepEqual(last(log), { ...content.place, kind: 'popup', after: 12, scroll: 50, leave: true, days: 30, phone: false, only: ['/blog', '/sale'], from: '2027-02-01' }));
    // More lines than fit: said beside the field, and nothing of it is saved.
    const n = drafts(log).length;
    fireEvent.change(ui.getByLabelText(p.not), { target: { value: Array.from({ length: 11 }, (_, i) => `/${i}`).join('\n') } });
    assert.ok(ui.getByText(p.addressesMany(10))); await wait(1000); assert.equal(drafts(log).length, n);
    fireEvent.change(ui.getByLabelText(p.not), { target: { value: '/#/cart' } });
    assert.ok(ui.getByText(p.addressHash)); await wait(1000); assert.equal(drafts(log).length, n);
  });
  it('without any way to open says it waits for a link, and a page shows none of this', async () => {
    editing({ ...popup, place: { ...popup.place, after: null } });
    const ui = mount(`/subscribers/forms/${F1}`);
    assert.ok(await ui.findByText(t.editor.place.never));
    fireEvent.click(ui.getByRole('radio', { name: new RegExp(t.kinds.page.name) }));
    assert.equal(ui.queryByText(t.editor.place.never), null); assert.equal(ui.queryByText(t.editor.place.again), null);
  });
  it('is seen on a site, on its own page and after sending, on a computer and on a phone', async () => {
    editing(popup);
    const ui = mount(`/subscribers/forms/${F1}`), v = t.editor.preview;
    const src = () => ui.container.querySelector('iframe[data-state="current"], iframe[data-state="next"]:last-child')?.getAttribute('src');
    await ui.findByRole('button', { name: v.site });
    assert.match(src()!, /view=site/);
    for (const [name, view] of [[v.page, 'page'], [v.thanks, 'thanks']] as const) { fireEvent.click(ui.getByRole('button', { name })); assert.ok([...ui.container.querySelectorAll('iframe')].some((f) => f.src.includes(`view=${view}`))); }
    fireEvent.click(ui.getByRole('button', { name: v.site })); fireEvent.click(ui.getByRole('button', { name: v.phone }));
    assert.ok([...ui.container.querySelectorAll('iframe')].some((f) => f.src.includes('view=site') && f.style.inlineSize === '390px'));
  });
  it('the code comes first, says plainly when it is older, and copying it is remembered by its own mark', async () => {
    let copied: { at: string; same: boolean } | null = { at: '2026-12-01T09:00:00Z', same: false };
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ kind: 'popup', content: popup, unpublishedChanges: true }) }), [`GET /api/forms/${F1}/share`]: () => ({ json: share({ copied, leftOut: ['picture'] }) }),
      [`POST /api/forms/${F1}/code-copied`]: () => { copied = { at: '2026-12-02T09:00:00Z', same: true }; return { json: { copied: { mark: 'abcdef12', at: copied.at } } }; } });
    const ui = mount(`/subscribers/forms/${F1}?tab=share`);
    const old = await ui.findByText(/הקוד השתנה מאז/);
    assert.ok(old.closest('.info-strip--warn') && ui.getByText(t.share.leftOut.picture) && ui.getByText(t.share.notPublished) && ui.getByText(t.share.goodCount) && ui.getByText(t.share.goodPause));
    assert.equal(ui.container.querySelector('.form-share h2')!.id, 'form-site');
    assert.ok(ui.getByText(/script-src 'sha256-AAA='/).textContent!.includes('form-action https://app.example'));
    await axeOk(ui.container);
    // By hand too: the whole of it is a copy, a piece of it is not.
    const area = ui.getByLabelText(t.share.code) as HTMLTextAreaElement;
    area.setSelectionRange(0, 3); fireEvent.copy(area); assert.equal(calls(log, 'POST', `/api/forms/${F1}/code-copied`).length, 0);
    area.select(); fireEvent.copy(area); await waitFor(() => assert.equal(calls(log, 'POST', `/api/forms/${F1}/code-copied`).length, 1));
    await ui.findByText(/אותו קוד/); log.length = 0;
    fireEvent.click(ui.getByRole('button', { name: t.share.copyCode }));
    await ui.findByText(/הוא אותו קוד שהעתקתם/);
    assert.deepEqual(calls(log, 'POST', `/api/forms/${F1}/code-copied`).map((c) => c.body), [{ mark: 'abcdef12' }]);
  });
});

describe('sharing, and who signed up', () => {
  it('hands out the link, both texts with the mail address, and the code for a site', async () => {
    installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ status: 'paused' }) }), [`GET /api/forms/${F1}/share`]: () => ({ json: { url: 'https://app.example/f/tok', mailAddress: 'cust-x+subscribe@m.example', business: 'מאפייה', title: 'הצטרפו', kind: 'page', html: '<form></form>', mark: 'abcdef12', scriptHash: null, leftOut: [], copied: null } }) });
    const ui = mount(`/subscribers/forms/${F1}?tab=share`);
    await ui.findByText(t.share.paused);
    assert.equal(ui.getAllByText('cust-x+subscribe@m.example').length, 2);
    assert.equal((ui.getByLabelText(t.share.code) as HTMLTextAreaElement).value, '<form></form>');
    await axeOk(ui.container);
  });
  it('a draft has nothing to share, and asks the server for nothing', async () => {
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full({ status: 'draft', version: null }) }) });
    const ui = mount(`/subscribers/forms/${F1}?tab=share`);
    await ui.findByText(t.share.draft);
    assert.equal(calls(log, 'GET', `/api/forms/${F1}/share`).length, 0);
  });
  it('people come a page at a time, and nobody unconfirmed is shown as joined', async () => {
    const row = (n: number, state: string) => ({ id: `s${n}`, state, email: `p${n}@x.example`, name: null, subscriberId: state === 'confirmed' ? G1 : null, submittedAt: '2026-12-20T09:00:00Z', decidedAt: null, waitingGroups: 0 });
    const log = installFetch({ ...base, [`GET /api/forms/${F1}`]: () => ({ json: full() }), [`GET /api/forms/${F1}/signups`]: ({ path }) => ({ json: path.includes('after=') ? { rows: [row(2, 'confirmed')], next: null } : { rows: [row(1, 'waiting')], next: 'N1' } }) });
    const ui = mount(`/subscribers/forms/${F1}?tab=people`);
    await ui.findAllByText('p1@x.example');
    assert.ok(ui.getAllByText(t.people.state['waiting']!).length > 0);
    await axeOk(ui.container);
    fireEvent.click(ui.getByRole('button', { name: t.people.more }));
    await ui.findAllByText('p2@x.example');
    assert.equal(ui.queryByRole('button', { name: t.people.more }) === null, true);
    assert.ok(ui.getByText(t.people.expired(1)));
    assert.equal(calls(log, 'GET', `/api/forms/${F1}/signups`).length, 2);
  });
});

it('a smart-group condition on a form survives the trip through the builder', () => {
  for (const formId of [F1, null]) assert.deepEqual(toRule(draftFromRule({ match: 'all', conditions: [{ kind: 'form', op: 'not_joined', formId }] })), { match: 'all', conditions: [{ kind: 'form', op: 'not_joined', formId }] });
});
