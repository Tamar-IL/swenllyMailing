/**
 * Decision D5 — "Honour unsubscribe intent on EVERY tenant address, including the bare catch-all
 * and the file-request addresses. Never make a person hunt for the right address to stop hearing
 * from us."
 *
 * This is NOT AC-B3. AC-B3 also needs the broadcast footer, the per-recipient `+unsub-<token>@`
 * address in it and the RFC 8058 `List-Unsubscribe` header — all Phase 4. What is proved here is
 * the inbound half, which Phase 1's classifier already produces and which would otherwise be a
 * classified intent with no handler: a person replying "הסר" and nothing happening.
 *
 * The reversibility property is asserted explicitly, because it is where this could quietly go
 * wrong: the suppression written on unsubscribe must NOT be permanent, or UX §4.3's promise
 * ("reply הצטרפות to come back") becomes a lie the schema enforces.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_MAIL_DOMAIN, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';

describe('D5: unsubscribe is honoured on every tenant address', () => {
  let t: TestApp; let shop: TestTenant;
  let counter = 0;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'd5' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  /** Take one address all the way to ACTIVE. */
  async function active(email: string): Promise<{ unsubscribeToken: string }> {
    const n = counter++;
    await deliverInbound(t, { to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: `<s${n}>` });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${row!.confirmToken}`), from: email, body: 'כן', messageId: `<c${n}>`,
    });
    const confirmed = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.equal(confirmed?.status, 'ACTIVE');
    return { unsubscribeToken: confirmed!.unsubscribeToken };
  }

  const statusOf = async (email: string): Promise<string | undefined> =>
    (await subscribers(t.db, shop.id)).find((s) => s.email === email)?.status;

  it('on the dedicated unsubscribe address, with an EMPTY body (UX §4.8: "שלחו מייל ריק")', async () => {
    const email = 'blank@example.com';
    const { unsubscribeToken } = await active(email);
    t.outbound.reset();

    await deliverInbound(t, { to: shop.address(`+unsub-${unsubscribeToken}`), from: email, body: '', messageId: '<u1>' });

    assert.equal(await statusOf(email), 'UNSUBSCRIBED');
    const ack = t.outbound.to(email);
    assert.equal(ack.length, 1);
    assert.equal(ack[0]?.subject, `הוסרתם מרשימת התפוצה של ${shop.displayName}`);
  });

  it('on the CONFIRMATION address, by keyword', async () => {
    const email = 'on-confirm@example.com';
    await deliverInbound(t, { to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: '<s-c>' });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    t.outbound.reset();

    await deliverInbound(t, {
      to: shop.address(`+confirm-${row!.confirmToken}`), from: email, body: 'הסר אותי', messageId: '<u2>',
    });

    assert.equal(await statusOf(email), 'UNSUBSCRIBED',
      'a person replying "הסר" to a confirmation is writing to an address we own and read');
  });

  it('on a FILE-REQUEST address, by keyword', async () => {
    const email = 'on-file@example.com';
    await active(email);
    t.outbound.reset();

    await deliverInbound(t, {
      to: shop.address('+file-aaaaaaaaaaaaaaaaaaaaaaaaaa'), from: email, body: 'הסר', messageId: '<u3>',
    });

    assert.equal(await statusOf(email), 'UNSUBSCRIBED');
  });

  it('on the bare catch-all, by keyword', async () => {
    const email = 'on-bare@example.com';
    await active(email);
    t.outbound.reset();

    await deliverInbound(t, { to: `cust-shop@${TEST_MAIL_DOMAIN}`, from: email, body: 'unsubscribe', messageId: '<u4>' });

    assert.equal(await statusOf(email), 'UNSUBSCRIBED');
  });

  it('the acknowledgement is sent ONCE and nothing follows it (UX §4.3)', async () => {
    const email = 'once@example.com';
    const { unsubscribeToken } = await active(email);
    t.outbound.reset();

    await deliverInbound(t, { to: shop.address(`+unsub-${unsubscribeToken}`), from: email, body: '', messageId: '<u5a>' });
    await deliverInbound(t, { to: shop.address(`+unsub-${unsubscribeToken}`), from: email, body: '', messageId: '<u5b>' });

    assert.equal(t.outbound.to(email).length, 1,
      'a second "are you sure?" would itself be an unlawful send');
  });

  it('the suppression it writes is REVERSIBLE, so §4.3\'s promise is true', async () => {
    const email = 'returns@example.com';
    const { unsubscribeToken } = await active(email);
    await deliverInbound(t, { to: shop.address(`+unsub-${unsubscribeToken}`), from: email, body: '', messageId: '<u6>' });

    const suppression = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      reason: string; permanent: boolean;
    }>(`SELECT reason::text AS reason, permanent FROM suppressions WHERE email = $1::citext`, [email])).rows[0]);
    assert.equal(suppression?.reason, 'unsubscribe');
    assert.equal(suppression?.permanent, false,
      'a permanent row here would make the A7 activation guard refuse a genuine re-opt-in');

    // …and the round trip actually works.
    t.outbound.reset();
    await deliverInbound(t, { to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: '<re1>' });
    const back = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.equal(back?.status, 'PENDING', 're-opt-in restarts at PENDING, never at ACTIVE');
    await deliverInbound(t, {
      to: shop.address(`+confirm-${back!.confirmToken}`), from: email, body: 'כן', messageId: '<re2>',
    });
    assert.equal(await statusOf(email), 'ACTIVE');

    const left = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM suppressions WHERE email = $1::citext`, [email])).rows[0]!.n);
    assert.equal(Number(left), 0, 'the stale suppression must be cleared, or Phase 4 would silently skip them');
  });

  it('an unsubscribe from an address we do not know is recorded, not acted on, and not replied to', async () => {
    t.outbound.reset();
    await deliverInbound(t, { to: `cust-shop@${TEST_MAIL_DOMAIN}`, from: 'stranger@example.com', body: 'הסר', messageId: '<u7>' });
    assert.deepEqual(t.outbound.sent, []);
    assert.ok((await auditRows(t.db, shop.id)).some((r) => r.action === 'unsubscribe.unknown'));
  });

  it('the acknowledgement replies to a machine address, because its own copy invites a command', async () => {
    const email = 'replyto@example.com';
    const { unsubscribeToken } = await active(email);
    t.outbound.reset();
    await deliverInbound(t, { to: shop.address(`+unsub-${unsubscribeToken}`), from: email, body: '', messageId: '<u8>' });
    assert.equal(t.outbound.to(email)[0]?.replyTo, `cust-shop@${TEST_MAIL_DOMAIN}`,
      'the ack says "reply הצטרפות to come back"; that reply has to reach a machine that can act');
  });
});
