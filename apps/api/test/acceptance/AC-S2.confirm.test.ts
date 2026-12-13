/**
 * AC-S2 — "Replying 'כן' to the confirmation moves the subscriber to ACTIVE and sends a welcome;
 * any other/absent reply leaves them PENDING" — as amended by decision **D6**.
 *
 * D6 is what makes this criterion shippable rather than merely satisfiable: normalize before
 * matching, match a small closed set, and on no match send ONE clarification mail while leaving
 * the subscriber PENDING. The literal reading strands `כן!`, `כן תודה`, `מאשר` and every reply
 * with the original quoted underneath — the top design risk firing in the one place nobody looks.
 *
 * The adversarial half: a confirmation from a DIFFERENT address must not confirm anyone, and an
 * unauthenticated "כן" must not either (that one is AC-I2's, asserted there).
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditActions, auditRows, consentRecords, subscribers } from '../helpers/assertAudit.ts';

describe('AC-S2 / D6: confirming with "כן"', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs2' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  /** Put one person through the subscribe half and hand back their confirm token. */
  async function pending(email: string): Promise<string> {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: `<sub-${email}>`,
    });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.ok(row?.confirmToken, `expected a confirm token for ${email}`);
    return row.confirmToken;
  }

  const statusOf = async (email: string): Promise<string | undefined> =>
    (await subscribers(t.db, shop.id)).find((s) => s.email === email)?.status;

  it('the bare word activates and sends exactly one welcome', async () => {
    const email = 'plain@example.com';
    const token = await pending(email);
    t.outbound.reset();

    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: 'כן', messageId: `<c-${email}>` });

    assert.equal(await statusOf(email), 'ACTIVE');
    const welcome = t.outbound.to(email);
    assert.equal(welcome.length, 1);
    assert.equal(welcome[0]?.subject, `ההצטרפות אושרה — ${shop.displayName}`);
    assert.equal(welcome[0]?.replyTo, shop.ownerEmail,
      'the welcome invites a conversation, so its Reply-To is the owner (UX §4.0 rule 9)');
  });

  // ---- D6: the replies real people send ----------------------------------------------------
  const realReplies: [string, string][] = [
    ['exclamation', 'כן!'],
    ['thanks', 'כן תודה'],
    ['gladly', 'כן, בשמחה'],
    ['formal approval', 'אישור'],
    ['first person', 'אני מאשר'],
    ['latin ok', 'OK'],
    ['above a quoted original', 'כן\n\nבתאריך יום א׳, 7 בספט׳ 2026, מאת swenlly:\n> כדי לאשר, השיבו במילה:\n> כן'],
    ['above a signature', 'כן\n\n--\nיוסי\n050-0000000'],
  ];

  for (const [name, reply] of realReplies) {
    it(`D6: activates on a reply with ${name}`, async () => {
      const email = `d6-${name.replace(/\W+/g, '-')}@example.com`;
      const token = await pending(email);
      t.outbound.reset();

      await deliverInbound(t, {
        to: shop.address(`+confirm-${token}`), from: email, body: reply, messageId: `<c-${email}>`,
      });

      assert.equal(await statusOf(email), 'ACTIVE', `${JSON.stringify(reply)} must confirm`);
      assert.equal(t.outbound.to(email).length, 1, 'and produce exactly one welcome');
    });
  }

  // ---- D6: the failure direction is always "not subscribed" --------------------------------
  const unreadable: [string, string][] = [
    ['a question', 'מי אתם ומה זה?'],
    ['an empty body', ''],
    ['a bare thank-you', 'תודה'],
    ['a message that merely contains כן', 'לא כן'],
    ['only the quoted original', '> כדי לאשר, השיבו במילה:\n> כן'],
  ];

  for (const [name, reply] of unreadable) {
    it(`D6: leaves the subscriber PENDING on ${name}, and sends ONE clarification`, async () => {
      const email = `un-${name.replace(/\W+/g, '-')}@example.com`;
      const token = await pending(email);
      t.outbound.reset();

      await deliverInbound(t, {
        to: shop.address(`+confirm-${token}`), from: email, body: reply, messageId: `<c1-${email}>`,
      });

      assert.equal(await statusOf(email), 'PENDING', 'ambiguity never activates anyone');
      const mail = t.outbound.to(email);
      assert.equal(mail.length, 1);
      assert.equal(mail[0]?.subject, 'לא הצלחנו לקרוא את התשובה');
    });
  }

  it('D6: the clarification is sent ONCE, however many unreadable replies arrive', async () => {
    const email = 'repeat@example.com';
    const token = await pending(email);
    t.outbound.reset();

    for (let i = 0; i < 4; i++) {
      await deliverInbound(t, {
        to: shop.address(`+confirm-${token}`), from: email, body: `מה זה ${i}?`, messageId: `<c${i}-${email}>`,
      });
    }

    assert.equal(t.outbound.to(email).length, 1, 'one clarification, not four — nagging is itself a send');
    assert.equal(await statusOf(email), 'PENDING');
    const actions = await auditActions(t.db, shop.id);
    assert.ok(actions.includes('subscribe.clarification_suppressed'),
      'the suppressed repeats must be recorded, not merely absent');
  });

  it('a clarified subscriber can still confirm afterwards', async () => {
    const email = 'recovers@example.com';
    const token = await pending(email);
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: '???', messageId: `<x1-${email}>` });
    assert.equal(await statusOf(email), 'PENDING');

    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: 'כן', messageId: `<x2-${email}>` });
    assert.equal(await statusOf(email), 'ACTIVE');
  });

  it('a second "כן" is idempotent — no second welcome', async () => {
    const email = 'twice@example.com';
    const token = await pending(email);
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: 'כן', messageId: `<t1-${email}>` });
    t.outbound.reset();
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: 'כן', messageId: `<t2-${email}>` });

    assert.equal(await statusOf(email), 'ACTIVE');
    assert.deepEqual(t.outbound.to(email), []);
  });

  // ---- the adversarial half ----------------------------------------------------------------
  it('a confirmation from a DIFFERENT address confirms nobody', async () => {
    // A `+confirm-<token>@` address is unguessable, but a token can be forwarded or leaked, and
    // a confirmation IS the consent record. Same property as AC-F3, applied to consent.
    const victim = 'victim@example.com';
    const token = await pending(victim);
    t.outbound.reset();

    await deliverInbound(t, {
      to: shop.address(`+confirm-${token}`), from: 'attacker@evil.example', body: 'כן', messageId: '<forged-confirm>',
    });

    assert.equal(await statusOf(victim), 'PENDING', 'someone else\'s "כן" is not consent');
    assert.deepEqual(t.outbound.sent, [], 'and produces no mail to anyone');
    const dropped = (await auditRows(t.db, shop.id)).filter(
      (r) => r.action === 'inbound.dropped' && r.detail['reason'] === 'confirmation_from_a_different_address');
    assert.ok(dropped.length > 0, 'the refusal must be recorded');
  });

  it('an unknown confirmation token is dropped with no reply', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address('+confirm-zzzzzzzzzzzzzzzzzzzzzzzzzz'), from: 'stranger@example.com', body: 'כן',
      messageId: '<unknown-token>',
    });
    assert.deepEqual(t.outbound.sent, [], 'a reply would tell a stranger whether a token is live');
    const dropped = (await auditRows(t.db, shop.id)).filter(
      (r) => r.action === 'inbound.dropped' && r.detail['reason'] === 'confirm_token_not_found');
    assert.ok(dropped.length > 0);
  });

  it('the confirmed consent record carries both halves of the proof (AC-S3 seam)', async () => {
    const email = 'proof@example.com';
    const token = await pending(email);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${token}`), from: email, body: 'כן, בשמחה', messageId: `<p-${email}>`,
    });
    const record = (await consentRecords(t.db, shop.id)).find((r) => r.email === email);
    assert.equal(record?.state, 'confirmed');
    assert.equal(record?.confirmationRawText, 'כן, בשמחה');
    assert.equal(record?.confirmationDmarc, 'pass');
    assert.ok(record?.confirmedAt instanceof Date);
  });
});
