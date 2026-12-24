/**
 * TEAM — an editor finishes a draft: a test to their own mailbox, "ready for your approval", and an owner who sends it or gives
 * it back. Nothing here may bring the editor any closer to sending.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type Handover = { ready: { at: string; by: string } | null; returned: { at: string; by: string; note: string | null } | null };
type Review = Handover & { contentVersion: number; contentDigest: string };
type Notice = { kind: string; count: number; broadcastId: string; unread: boolean };

describe('TEAM: a draft handed to the owner', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let owner: Session; let editor: Session;
  const draft = async (subject = 'שיעור חדש', extra: object = {}): Promise<string> =>
    (await api<{ id: string }>(t, editor, 'POST', '/api/broadcasts', { subject, bodyText: 'שלום לכולם, השיעור ביום ראשון.', audienceKind: 'all', ...extra })).body.id;
  const review = async (id: string, s = editor): Promise<Review> => (await api<Review>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body;
  const ready = async (id: string) => api<Handover & { error?: string }>(t, editor, 'POST', `/api/broadcasts/${id}/ready`, { contentVersion: (await review(id)).contentVersion });
  const bell = async (s: Session): Promise<Notice[]> => (await api<{ items: Notice[] }>(t, s, 'GET', '/api/notices')).body.items.filter((i) => i.kind.startsWith('drafts_'));

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    t = await createTestApp({ label: 'teamready', clock });
    shop = await createTenant(t.db, 'readyshop', { displayName: 'חנות אור' });
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@mail.example').catch(() => undefined);
    owner = await signIn(t, shop, { email: shop.ownerEmail }); editor = await signInEditor(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the owner gets a bell and a mail with nothing to press, and opens what was called ready', async () => {
    const id = await draft('מבצע www.evil.example');
    const r = await ready(id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.ready);
    assert.equal((await ready(id)).status, 200, 'said twice');
    await t.app.worker.drain();
    const mails = t.outbound.to(shop.ownerEmail).filter((m) => m.subject === 'דיוור מוכן ומחכה לאישור שלכם');
    assert.equal(mails.length, 1, 'one mail, however often it is said');
    assert.doesNotMatch(mails[0]!.textBody, /https?:|www\.|evil\.example/);
    const [card] = await bell(owner);
    assert.deepEqual([card!.kind, card!.count, card!.broadcastId, card!.unread], ['drafts_ready', 1, id, true]);
    assert.deepEqual(await bell(editor), [], 'the owner\'s to act on');
    const row = (await api<{ rows: { id?: string; broadcastId?: string; readyAt: string | null }[] }>(t, editor, 'GET', '/api/campaigns?tab=drafts')).body.rows[0]!;
    assert.ok(row.readyAt, 'the list shows it waits');
    // Sending is still the owner's alone.
    const { contentDigest } = await review(id);
    for (const step of ['send-lock', 'acknowledge-warnings', 'schedule', 'return']) assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/${step}`, { contentDigest, note: 'x' })).status, 403, step);
    assert.equal((await api(t, owner, 'POST', `/api/broadcasts/${id}/send-lock`, { contentDigest })).status, 200);
    assert.ok((await review(id, owner)).ready, 'opening the review does not clear it');
    await api(t, owner, 'DELETE', `/api/broadcasts/${id}/send-lock`);
  });

  it('any change after "ready" clears it, whoever makes it and whatever it is; a save that changes nothing does not', async () => {
    for (const [who, change] of [[editor, { bodyText: 'אחר לגמרי.' }], [owner, { subject: 'נושא אחר' }], [editor, { subjectB: 'נושא שני' }], [owner, { audienceKind: null }]] as const) {
      const id = await draft();
      assert.equal((await ready(id)).status, 200);
      assert.equal((await api(t, editor, 'PATCH', `/api/broadcasts/${id}`, { bodyText: 'שלום לכולם, השיעור ביום ראשון.' })).status, 200);
      assert.ok((await review(id)).ready, 'the same words');
      assert.equal((await api(t, who, 'PATCH', `/api/broadcasts/${id}`, change)).status, 200);
      assert.equal((await review(id)).ready, null, JSON.stringify(change));
      await api(t, owner, 'DELETE', `/api/broadcasts/${id}`);
    }
  });

  it('is about the words the editor saw, and not about a message with a piece missing', async () => {
    const id = await draft();
    const old = (await review(id)).contentVersion;
    await api(t, owner, 'PATCH', `/api/broadcasts/${id}`, { bodyText: 'הבעלים שינה.' });
    const stale = await api(t, editor, 'POST', `/api/broadcasts/${id}/ready`, { contentVersion: old });
    assert.deepEqual([stale.status, (await review(id)).ready], [409, null]);
    const empty = await ready(await draft(''));
    assert.deepEqual([empty.status, empty.body.error], [409, 'draft_unfinished']);
    assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/ready`, {})).status, 400);
  });

  it('the owner gives it back with a note: the editor hears, and "ready" again clears the note', async () => {
    const id = await draft('חוזר');
    await ready(id);
    const back = await api<Handover>(t, owner, 'POST', `/api/broadcasts/${id}/return`, { note: 'חסרה השעה.\nראו www.evil.example' });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([back.body.ready, back.body.returned!.note], [null, 'חסרה השעה.\nראו www.evil.example']);
    await t.app.worker.drain();
    const m = t.outbound.to(editor.email!).at(-1)!;
    assert.match(m.subject, /חזר אליכם לתיקון/); assert.match(m.textBody, /חסרה השעה/); assert.doesNotMatch(m.textBody, /evil\.example/);
    assert.deepEqual((await bell(editor)).map((c) => [c.kind, c.broadcastId]), [['drafts_returned', id]]);
    assert.equal((await bell(owner)).some((c) => c.kind === 'drafts_returned'), false);
    assert.equal((await api(t, owner, 'POST', `/api/broadcasts/${id}/return`, { note: '' })).status, 409, 'nothing waits');
    assert.equal((await api(t, owner, 'POST', `/api/broadcasts/${id}/return`, { note: 'x'.repeat(501) })).status, 400);
    await ready(id);
    assert.equal((await review(id)).returned, null);
    assert.deepEqual(await bell(editor), []);
  });

  it('a test goes to the editor\'s own mailbox and to no other, within the limits everybody shares', async () => {
    const id = await draft('בדיקה עצמית');
    for (const body of [{ email: 'x@attacker.example' }, { verifiedAddressId: id }, { to: shop.ownerEmail }]) {
      assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/test-to-me`, body)).status, 400, JSON.stringify(body));
    }
    const before = { owner: t.outbound.to(shop.ownerEmail).length, reader: t.outbound.to('reader@mail.example').length };
    const sent = await api<{ testSend: { id: string } }>(t, editor, 'POST', `/api/broadcasts/${id}/test-to-me`);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await t.app.worker.drain();
    assert.match(t.outbound.to(editor.email!).at(-1)!.subject, /^בדיקה: /);
    assert.deepEqual({ owner: t.outbound.to(shop.ownerEmail).length, reader: t.outbound.to('reader@mail.example').length }, before);
    const own = await api<{ testSend: { status: string; sentTo: string } }>(t, editor, 'GET', `/api/test-sends/${sent.body.testSend.id}`);
    assert.deepEqual([own.body.testSend.status, own.body.testSend.sentTo], ['sent', editor.email]);
    // The owner's tests carry the owner's address.
    const theirs = await api<{ testSend: { id: string } }>(t, owner, 'POST', '/api/test-sends', { source: 'neutral' });
    assert.equal((await api(t, editor, 'GET', `/api/test-sends/${theirs.body.testSend.id}`)).status, 404);
    for (let i = 0; i < 3; i++) assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/test-to-me`)).status, 200);
    const over = await api<{ error: string }>(t, editor, 'POST', `/api/broadcasts/${id}/test-to-me`);
    assert.deepEqual([over.status, over.body.error], [429, 'test_send_rate_limited']);
  });
});
