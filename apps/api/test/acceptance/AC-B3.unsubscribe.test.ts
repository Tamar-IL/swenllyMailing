/**
 * AC-B3 — "Every broadcast contains a reply-based unsubscribe instruction; a reply unsubscribe
 * moves the subscriber to UNSUBSCRIBED and stops all further sends to them."
 *
 * Decision **F1** is what makes this implementable at all. The locked model puts the OWNER's
 * mailbox in `Reply-To`, so a literal "reply with הסר" lands somewhere we do not read. F1 keeps
 * the lock and adds the three legs this test walks:
 *
 *   A. a **per-recipient** `cust-<slug>+unsub-<token>@` address, printed as plain text, that works
 *      on an EMPTY body (the inbound half already existed; the footer is Phase 4's);
 *   B. RFC 8058 `List-Unsubscribe` + `List-Unsubscribe-Post` on every broadcast;
 *   C. the reply path, printed honestly, plus the dashboard's one-click "mark unsubscribed".
 *
 * The half the criterion actually cares about — "stops ALL further sends" — is asserted against a
 * second broadcast sent afterwards, not against a status column.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_MAIL_DOMAIN, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { assertAudited, subscribers } from '../helpers/assertAudit.ts';
import {
  broadcastRecipients, composeBroadcast, configureSender, outboundSends, subscribeAndConfirm,
  suppressions,
} from '../helpers/broadcast.ts';

describe('AC-B3: every broadcast carries an unsubscribe, and it stops all further sends', () => {
  let t: TestApp;
  let shop: TestTenant;
  const leaver = 'leaver@shop.example';
  const stayer = 'stayer@shop.example';
  let leaverToken: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb3' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, leaver, 'l1');
    await subscribeAndConfirm(t, shop, stayer, 's1');

    await composeBroadcast(t, shop.id, { subject: 'דיוור ראשון' });
    await t.app.worker.drain();

    leaverToken = (await subscribers(t.db, shop.id)).find((s) => s.email === leaver)!.unsubscribeToken;
  });
  after(async () => { await t?.drop(); });

  it('A — the footer prints a PER-RECIPIENT address, and no two recipients share one', async () => {
    const rows = await subscribers(t.db, shop.id);
    const first = t.outbound.to(leaver).find((m) => m.subject.includes('דיוור ראשון'))!;
    const second = t.outbound.to(stayer).find((m) => m.subject.includes('דיוור ראשון'))!;

    const addressIn = (body: string) => body.match(/cust-shop\+unsub-[a-z2-7]{26}@[^\s]+/)?.[0];
    assert.equal(addressIn(first.textBody),
      `cust-shop+unsub-${rows.find((s) => s.email === leaver)!.unsubscribeToken}@${TEST_MAIL_DOMAIN}`);
    assert.notEqual(addressIn(first.textBody), addressIn(second.textBody));
  });

  it('A — the footer tells them an EMPTY message is enough, and no link is involved (A9)', () => {
    const message = t.outbound.to(leaver).find((m) => m.subject.includes('דיוור ראשון'))!;
    assert.match(message.textBody, /שלחו מייל ריק לכתובת:/);
    assert.match(message.textBody, /ההסרה מיידית ואוטומטית\./);
    assert.doesNotMatch(message.textBody, /https?:\/\//, 'no broadcast body may depend on a link resolving');
  });

  it('B — both RFC 8058 headers are on every broadcast message (F1 note 4)', () => {
    const broadcastTo = (address: string) =>
      t.outbound.to(address).find((m) => m.subject.includes('דיוור ראשון'));
    for (const message of [broadcastTo(leaver), broadcastTo(stayer)]) {
      assert.ok(message, 'the broadcast must have reached both');
      const headers = Object.fromEntries((message?.headers ?? []).map((h) => [h.name, h.value]));
      assert.match(headers['List-Unsubscribe'] ?? '', /^<mailto:cust-shop\+unsub-[a-z2-7]{26}@/);
      assert.match(headers['List-Unsubscribe'] ?? '', /<https:\/\/[^>]+\/u\/shop\/[a-z2-7]{26}>$/);
      assert.equal(headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    }
  });

  it('C — the reply path is printed too, honestly, because recipients will use it (F1 note 3)', () => {
    const message = t.outbound.to(leaver).find((m) => m.subject.includes('דיוור ראשון'))!;
    assert.match(message.textBody, new RegExp(`אפשר גם פשוט להשיב להודעה הזו במילה "הסר" ו${shop.displayName} יסיר אתכם`));
  });

  it('an EMPTY mail to the per-recipient address moves them to UNSUBSCRIBED', async () => {
    await deliverInbound(t, {
      to: shop.address(`+unsub-${leaverToken}`), from: leaver, body: '', messageId: '<u1>',
    });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === leaver);
    assert.equal(row?.status, 'UNSUBSCRIBED');
    await assertAudited(t.db, 'unsubscribe.applied', shop.id);
  });

  it('and the suppression it writes is REVERSIBLE — UX §4.3 promises "הצטרפות" brings them back', async () => {
    const rows = await suppressions(t.db, shop.id);
    const row = rows.find((s) => s.email === leaver);
    assert.equal(row?.reason, 'unsubscribe');
    assert.equal(row?.permanent, false, 'a permanent row here would make the acknowledgement copy a lie');
  });

  it('THE CRITERION: a LATER broadcast does not reach them, and does reach everyone else', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור שני' });
    await t.app.worker.drain();

    const recipients = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(recipients.map((r) => r.email), [stayer]);
    assert.equal(t.outbound.to(leaver).filter((m) => m.subject.includes('דיוור שני')).length, 0,
      'not one further message may reach an unsubscribed address');
    assert.equal(t.outbound.to(stayer).filter((m) => m.subject.includes('דיוור שני')).length, 1);
  });

  it('and the send log agrees: no broadcast row for them after the unsubscribe', async () => {
    const sends = (await outboundSends(t.db, shop.id))
      .filter((s) => s.messageClass === 'broadcast' && s.email === leaver);
    assert.equal(sends.length, 1, 'exactly the one message sent BEFORE they left');
  });

  it('B — the one-click endpoint is real: POST unsubscribes, GET refuses to act (RFC 8058 §3.1)', async () => {
    const token = (await subscribers(t.db, shop.id)).find((s) => s.email === stayer)!.unsubscribeToken;

    const get = await t.app.http.inject({ method: 'GET', url: `/u/shop/${token}` });
    assert.equal(get.statusCode, 405, 'a scanner following the link must not unsubscribe anybody');
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === stayer)?.status, 'ACTIVE');

    const post = await t.app.http.inject({ method: 'POST', url: `/u/shop/${token}` });
    assert.equal(post.statusCode, 200);
    await t.app.worker.drain();
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === stayer)?.status, 'UNSUBSCRIBED');
  });

  it('ADVERSARIAL: a one-click token from another tenant resolves to nobody', async () => {
    const rival = await createTenant(t.db, 'rival');
    await configureSender(t.db, rival.id);
    const rivalEmail = 'reader@rival.example';
    await subscribeAndConfirm(t, rival, rivalEmail, 'rv1');
    const rivalToken = (await subscribers(t.db, rival.id)).find((s) => s.email === rivalEmail)!.unsubscribeToken;

    // The rival's token, presented on the shop's path. The lookup is tenant-scoped, so it finds
    // nothing — and it must not leak whether the token exists.
    const res = await t.app.http.inject({ method: 'POST', url: `/u/shop/${rivalToken}` });
    assert.equal(res.statusCode, 200, 'the response must not distinguish a live token from a dead one');
    await t.app.worker.drain();
    assert.equal((await subscribers(t.db, rival.id)).find((s) => s.email === rivalEmail)?.status, 'ACTIVE',
      'the rival\'s subscriber must be untouched');
  });

  it('ADVERSARIAL: a malformed token is a 404 and changes nothing', async () => {
    const res = await t.app.http.inject({ method: 'POST', url: '/u/shop/not-a-token' });
    assert.equal(res.statusCode, 404);
  });
});
