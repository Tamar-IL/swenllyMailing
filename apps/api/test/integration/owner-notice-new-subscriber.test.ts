/**
 * "Somebody joined" reaches the owner once for each new person, through every door a person joins by: the mailed request, a
 * sign-up form, one address added by hand, an import and the public API. The asking is counted at the queue, so a second call
 * that the hourly key would swallow is seen too.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { commitList, sendAllInvites } from '../helpers/imports.ts';
import { CONSENT, makeKey, v1 } from '../helpers/v1.ts';
import { manualDigest } from '../../src/domain/import/service.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

describe('the new-subscriber notice, by every way of joining', () => {
  let t: TestApp, shop: TestTenant, s: Session, clock: ManualClock, asked = 0;

  before(async () => {
    clock = manualClock('2026-06-02T09:00:00.000Z');
    t = await createTestApp({ label: 'joinnotice', clock, env: { IMPORT_COMMIT_ENABLED: 'true' } });
    shop = await createTenant(t.db, 'joinshop'); s = await signIn(t, shop); await configureSender(t.db, shop.id);
    assert.equal((await api(t, s, 'PATCH', '/api/settings', { notifyNewSubscribers: true })).status, 200);
    const enqueue = t.app.queue.enqueue.bind(t.app.queue);
    t.app.queue.enqueue = (tx, job) => { if (job.kind === 'new_subscribers_notice') asked += 1; return enqueue(tx, job); };
  });
  after(async () => { await t?.drop(); });

  const yes = async (email: string) => {
    const mail = t.outbound.to(email).at(-1)!;
    await deliverInbound(t, { to: mail.replyTo!, from: email, subject: 'כן', body: 'כן', messageId: `<yes-${email}>` });
    await t.app.worker.drain();
  };
  /** One person joins by `how`; the owner is asked about once, and one mail says one person. */
  const once = async (email: string, how: () => Promise<void>) => {
    const before = { asked, mails: t.outbound.to(shop.ownerEmail).length };
    await how();
    const active = await t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT 1 FROM subscribers WHERE email = $1 AND status = 'ACTIVE'`, [email])).rowCount);
    assert.equal(active, 1, `${email} did not join`);
    assert.equal(asked - before.asked, 1, `${email}: asked ${asked - before.asked} times`);
    await clock.advance(61 * 60_000); await t.app.worker.drain();
    const mails = t.outbound.to(shop.ownerEmail).slice(before.mails).filter((m) => m.tag === 'dashboard:new_subscribers_notice');
    assert.equal(mails.length, 1, email);
    assert.equal(mails[0]!.subject, 'נרשם חדש הצטרף לרשימה', email);
    // A second yes is the same person.
    await yes(email).catch(() => {});
    assert.equal(asked - before.asked, 1, `${email}: a second answer asked again`);
  };

  it('by email', () => once('mail@x.example', async () => { await subscribeAndConfirm(t, shop, 'mail@x.example'); }));

  it('through a sign-up form', () => once('form@x.example', async () => {
    const made = await api<{ form: { id: string; content: object } }>(t, s, 'POST', '/api/forms', { name: 'טופס', design: 'simple' });
    const live = await api<{ form: { token: string } }>(t, s, 'POST', `/api/forms/${made.body.form.id}/publish`, { rev: 1 });
    const url = `/f/${live.body.form.token}`;
    const page = await t.app.http.inject({ method: 'GET', url });
    await clock.advance(10_000);
    const stamp = /name="s" value="([^"]*)"/.exec(page.body)![1]!;
    const sent = await t.app.http.inject({ method: 'POST', url, remoteAddress: '10.1.2.3', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ email: 'form@x.example', s: stamp, consent: 'yes' }).toString() });
    assert.ok(sent.statusCode < 400, sent.body);
    await t.app.worker.drain();
    await yes('form@x.example');
  }));

  it('added by hand', () => once('hand@x.example', async () => {
    const added = await api(t, s, 'POST', '/api/subscribers/manual', { email: 'hand@x.example', attest: true, consentBasis: 'paper_form', reviewDigest: manualDigest('hand@x.example', null, 'new') });
    assert.ok(added.status < 300, JSON.stringify(added.body));
    await t.app.worker.drain(); await sendAllInvites(t); await yes('hand@x.example');
  }));

  it('from an import', () => once('list@x.example', async () => {
    await commitList(t, s, ['list@x.example']); await sendAllInvites(t); await yes('list@x.example');
  }));

  it('through the public API', () => once('api@x.example', async () => {
    const key = (await makeKey(t, s, ['subscribers'])).secret;
    const invited = await v1(t, key, 'POST', '/subscribers', { email: 'api@x.example', consent: CONSENT });
    assert.equal(invited.body['result'], 'invited', JSON.stringify(invited.body));
    await t.app.worker.drain(); await sendAllInvites(t); await yes('api@x.example');
  }));
});
