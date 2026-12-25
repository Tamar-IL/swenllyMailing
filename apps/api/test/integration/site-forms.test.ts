/**
 * test/integration/site-forms.test.ts: forms that appear on the owner's own site, through the real routes. The code itself runs in a
 * browser in `apps/web/test/e2e/form-snippet.e2e.mjs`; here is what we hand out, what comes back, and what must not get easier.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { addPicture, JPEG, png } from '../helpers/pictures.ts';
import type { FormContent } from '../../src/domain/forms/model.ts';
import type { FormView } from '../../src/domain/forms/service.ts';
import { INLINE_PICTURE_MAX } from '../../src/domain/forms/popup.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type Form = FormView & { url: string };
type Share = { url: string; html: string; kind: string; mark: string; scriptHash: string | null; leftOut: string[]; copied: { at: string; same: boolean } | null };
let t: TestApp, clock: ManualClock, shop: TestTenant, s: Session, other: Session;
let names = 0;

const share = async (f: Form): Promise<Share> => { const r = await api<Share>(t, s, 'GET', `/api/forms/${f.id}/share`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
async function save(f: Form, change: Partial<FormContent>): Promise<Form> {
  const saved = await api<{ rev: number; error?: string }>(t, s, 'POST', `/api/forms/${f.id}/draft`, { content: { ...f.content, ...change }, rev: f.rev });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const live = await api<{ form: Form }>(t, s, 'POST', `/api/forms/${f.id}/publish`, { rev: saved.body.rev });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  return live.body.form;
}
async function make(design: string, change: (c: FormContent) => Partial<FormContent> = () => ({})): Promise<Form> {
  const made = await api<{ form: Form }>(t, s, 'POST', '/api/forms', { name: `טופס ${++names}`, design });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return save(made.body.form, change(made.body.form.content));
}
const uploadPicture = async (who: Session, bytes: Buffer = JPEG): Promise<string> => { const r = await addPicture(t, who, bytes); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.picture.id; };
const post = (f: Form, body: Record<string, string>, ip = '10.9.0.1') => t.app.http.inject({ method: 'POST', url: `/f/${f.token}`, remoteAddress: ip,
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://their-shop.example' }, payload: new URLSearchParams(body).toString() });
const stampIn = (html: string): string => /name="s" value="([^"]*)"/.exec(html)![1]!;

before(async () => {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  clock = manualClock('2026-09-07T09:00:00.000Z');
  t = await createTestApp({ label: 'siteforms', clock });
  shop = await createTenant(t.db, 'shop', { displayName: 'חנות אור' });
  const rival = await createTenant(t.db, 'rival', { displayName: 'אחרים' });
  for (const x of [shop, rival]) await configureSender(t.db, x.id);
  s = await signIn(t, shop, { email: shop.ownerEmail }); other = await signIn(t, rival, { email: rival.ownerEmail });
});
after(async () => { await t?.drop(); });

describe('a form that appears on the owner’s site', () => {
  it('starts from a design of its kind, and its page still works for whoever has only the link', async () => {
    const designs = (await api<{ designs: { id: string; kind: string; use: string }[] }>(t, s, 'GET', '/api/form-designs')).body.designs;
    assert.ok(designs.length >= 24 && ['page', 'embedded', 'popup', 'corner', 'bar'].every((k) => designs.some((d) => d.kind === k)));
    const f = await make('gift');
    assert.deepEqual([f.kind, f.content.place.kind], ['popup', 'popup']);
    const page = await t.app.http.inject({ method: 'GET', url: `/f/${f.token}` });
    assert.equal(page.statusCode, 200); assert.ok(page.body.includes(f.content.title) && !page.body.includes('<script'));
    assert.equal(page.headers['x-frame-options'], 'DENY'); assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'$/);
  });

  it('asks the same two steps and the same "yes" by mail, with the evidence of any form', async () => {
    const f = await make('welcome', (c) => ({ consentTick: true, consent: c.consent }));
    const email = 'pop@mail.example';
    const code = await share(f);
    assert.ok(code.html.includes(f.content.consent) && code.html.includes(`"action":"${f.url}"`), 'the sentence is in the window');
    // What the browser sends from there: no stamp of ours.
    const first = await post(f, { email, consent: '1', website: '' });
    assert.equal(first.statusCode, 200);
    assert.ok(first.body.includes(f.content.consent) && !first.body.includes(email), 'and once more, from us');
    assert.equal(Number((await t.db.withTenant(shop.id, (tx) => tx.query(`SELECT count(*)::int AS n FROM signup_form_submissions WHERE form_id = $1`, [f.id]))).rows[0]!['n']), 0);
    await clock.advance(2_000);
    const done = await post(f, { s: stampIn(first.body) });
    assert.deepEqual([done.statusCode, done.headers['location']], [303, `/f/${f.token}/thanks`]);
    await t.app.worker.drain();
    const person = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string }>(`SELECT status::text AS status FROM subscribers WHERE email = $1::citext`, [email]))).rows[0]?.status;
    assert.equal(await person(), undefined, 'nobody joins before their own answer');
    const confirm = /\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(t.outbound.to(email).at(-1)))![1]!;
    await deliverInbound(t, { to: shop.address(`+confirm-${confirm}`), from: email, body: 'כן', messageId: '<pop@x>' });
    await t.app.worker.drain();
    assert.equal(await person(), 'ACTIVE');
    const [row] = (await t.db.withTenant(shop.id, (tx) => tx.query<{ mode: string; text: string }>(`SELECT mode::text AS mode, request_raw_text AS text FROM consent_records WHERE signup_form_id = $1`, [f.id]))).rows;
    assert.equal(row!.mode, 'double_opt_in'); assert.ok(row!.text.includes(f.content.consent) && row!.text.includes('סימן את התיבה'));
  });

  it('a window that was pasted without the box ticked, or by a robot, gets no further than any other', async () => {
    const f = await make('welcome', () => ({ consentTick: true }));
    const no = await post(f, { email: 'x@mail.example', website: '' });
    assert.equal(no.statusCode, 422); assert.ok(no.body.includes('צריך לסמן') && !no.body.includes('x@mail.example'));
    assert.equal((await post(f, { email: 'x@mail.example', consent: '1', website: 'spam' })).statusCode, 303);
    await t.app.worker.drain(); assert.equal(t.outbound.to('x@mail.example').length, 0);
    // A place to go afterwards is not something the sender may name.
    for (const extra of ['next', 'redirect', 'return', 'url']) assert.equal((await post(f, { email: 'x@mail.example', website: 'spam', [extra]: 'https://evil.example' })).headers['location'], `/f/${f.token}/thanks`);
  });

  it('paused or archived, the pasted code sends people to a page that says so', async () => {
    const f = await make('cornernote');
    await api(t, s, 'POST', `/api/forms/${f.id}/status`, { change: 'pause' });
    assert.ok((await post(f, { email: 'p@mail.example' })).body.includes('סגורה כרגע'));
  });
});

describe('the code that was copied', () => {
  const copied = (f: Form, mark: unknown, who = s) => api<{ copied: { mark: string } }>(t, who, 'POST', `/api/forms/${f.id}/code-copied`, { mark });
  it('says nothing until it was copied here, then whether the form still gives that code', async () => {
    let f = await make('topbar');
    const first = await share(f);
    assert.equal(first.copied, null);
    assert.equal((await copied(f, first.mark)).status, 200);
    assert.deepEqual([(await share(f)).copied?.same, (await share(f)).copied?.at], [true, clock.now().toISOString()]);
    f = await save(f, { thanksText: 'אחר' });
    assert.equal((await share(f)).copied!.same, true, 'what is only on our page needs no new paste');
    f = await save(f, { title: 'כותרת אחרת' });
    assert.equal((await share(f)).copied!.same, false);
    assert.equal((await copied(f, (await share(f)).mark)).status, 200); assert.equal((await share(f)).copied!.same, true);
    // The brand is in the code too, and changes without the form.
    f = await save(f, { look: { ...f.content.look, brand: true } }); await copied(f, (await share(f)).mark);
    assert.equal((await api(t, s, 'PATCH', '/api/brand', { palette: 'forest', accent: null, font: 'classic', masthead: true, logoPictureId: null })).status, 200);
    assert.equal((await share(f)).copied!.same, false);
  });
  it('that is behind the form is said in the list too, and only for a form that is open', async () => {
    const old = async (f: Form) => (await api<{ forms: { id: string; codeOld: boolean }[] }>(t, s, 'GET', '/api/forms')).body.forms.find((x) => x.id === f.id)!.codeOld;
    let f = await make('topbar'); assert.equal(await old(f), false, 'never copied');
    await copied(f, (await share(f)).mark); assert.equal(await old(f), false);
    const draft = await api<{ rev: number }>(t, s, 'POST', `/api/forms/${f.id}/draft`, { content: { ...f.content, title: 'טיוטה' }, rev: f.rev });
    assert.equal(await old(f), false, 'what is not published is not in the code');
    f = await save({ ...f, rev: draft.body.rev }, { title: 'אחרת' }); assert.equal(await old(f), true);
    await copied(f, (await share(f)).mark); assert.equal(await old(f), false);
    await copied(f, '00000000'); assert.equal(await old(f), true);
    await api(t, s, 'POST', `/api/forms/${f.id}/status`, { change: 'pause' }); assert.equal(await old(f), true, 'it still stands on the site');
    await api(t, s, 'POST', `/api/forms/${f.id}/status`, { change: 'archive' }); assert.equal(await old(f), false);
  });
  it('is the owner’s to note, for a form of their own, and only as a mark', async () => {
    const f = await make('topbar');
    assert.equal((await copied(f, 'abcdef12', other)).status, 404);
    for (const bad of [undefined, 'xyz', '<script>', 12345678]) assert.equal((await copied(f, bad)).status, 400);
    assert.equal((await share(f)).copied, null);
  });
});

describe('a picture beside the form', () => {
  it('is served by the form’s own address, only that one, only while the form is open, and never from the code', async () => {
    const id = await uploadPicture(s), hidden = await uploadPicture(s);
    let f = await make('panel', (c) => ({ look: { ...c.look, picture: id } }));
    const pic = () => t.app.http.inject({ method: 'GET', url: `/f/${f.token}/picture` });
    const page = await t.app.http.inject({ method: 'GET', url: `/f/${f.token}` });
    assert.ok(page.body.includes(`src="/f/${f.token}/picture"`)); assert.match(String(page.headers['content-security-policy']), /img-src 'self'/);
    assert.equal((await pic()).statusCode, 200); assert.match(String((await pic()).headers['content-type']), /^image\/jpeg$/);
    const live = f; f = await save(f, { look: { ...f.content.look, layout: 'card' } }); assert.equal((await pic()).statusCode, 404, 'a layout that shows no picture opens none');
    f = await save(f, { look: live.content.look }); assert.equal((await pic()).statusCode, 200);
    for (const piece of ['/#/cart', '#/members']) for (const key of ['only', 'not']) {
      const r = await api<{ error: string }>(t, s, 'POST', `/api/forms/${f.id}/draft`, { content: { ...f.content, place: { ...f.content.place, [key]: [piece] } }, rev: f.rev });
      assert.deepEqual([r.status, r.body.error], [400, 'form_invalid'], `${key} ${piece}`);
    }
    // Taken out of the library while a form shows it: still there, and the library says where it is used.
    const uses = (await api<{ uses: { kind: string; id: string }[] }>(t, s, 'GET', `/api/pictures/${id}`)).body.uses;
    assert.deepEqual(uses.map((u) => [u.kind, u.id]), [['form', f.id]]);
    assert.equal((await api(t, s, 'DELETE', `/api/pictures/${id}`)).status, 200); assert.equal((await pic()).statusCode, 200);
    f = await save(f, { title: 'עוד פעם' }); assert.equal((await pic()).statusCode, 200, 'and the form can still be changed');
    // One that is gone, and one of somebody else's.
    await api(t, s, 'DELETE', `/api/pictures/${hidden}`);
    const theirs = await uploadPicture(other);
    for (const bad of [hidden, theirs]) {
      const r = await api<{ error: string }>(t, s, 'POST', `/api/forms/${f.id}/draft`, { content: { ...f.content, look: { ...f.content.look, picture: bad } }, rev: f.rev });
      assert.deepEqual([r.status, r.body.error], [400, 'picture_not_found']);
    }
    await api(t, s, 'POST', `/api/forms/${f.id}/status`, { change: 'archive' }); assert.equal((await pic()).statusCode, 404);
  });
  it('goes inside the code of a window when it is small, and is said to be left out when it is not', async () => {
    const small = await uploadPicture(s);
    assert.ok(JPEG.length < INLINE_PICTURE_MAX);
    const f = await make('catalogue', (c) => ({ look: { ...c.look, picture: small } }));
    const code = await share(f);
    assert.ok(code.html.includes('data:image/jpeg;base64,')); assert.deepEqual(code.leftOut, []);
    const f2 = await save(f, { look: { ...f.content.look, picture: await uploadPicture(s, png(120, 120, { noise: true })) } });
    const without = await share(f2);
    assert.deepEqual(without.leftOut, ['picture']); assert.ok(!without.html.includes('data:image')); assert.ok(Buffer.byteLength(without.html) < 12_000);
  });
});
