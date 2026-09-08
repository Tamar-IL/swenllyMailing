/**
 * AC-S1 — "A valid subscribe email creates a subscriber in PENDING state and sends a
 * confirmation; the subscriber is NOT on the sendable list at this point (assert no broadcast
 * can reach a pending subscriber)."
 *
 * The "not on the sendable list" half is asserted against the DATABASE, not against a query the
 * application happens to write: the schema makes a PENDING recipient unrepresentable (a
 * composite FK to a generated `is_active` column), so the test tries to break it directly. If
 * that ever succeeds, AC-S4 has quietly become "the application remembers to check".
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_MAIL_DOMAIN, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditActions, consentRecords, subscribers } from '../helpers/assertAudit.ts';

describe('AC-S1: a subscribe request creates a PENDING row and asks for confirmation', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs1' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });
  // Deliberately NO reset between cases: these tests read the artefacts of the first one, which
  // is how the flow actually behaves — one request, one row, one mail.

  it('creates the subscriber PENDING and sends exactly one confirmation', async () => {
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות' });

    const rows = await subscribers(t.db, shop.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'PENDING');
    assert.ok(rows[0]?.confirmToken, 'a confirmation token must be minted');
    assert.ok(rows[0]?.unsubscribeToken, 'and a single-purpose unsubscribe token');

    const mail = t.outbound.to('reader@example.com');
    assert.equal(mail.length, 1, 'exactly one confirmation');
    assert.equal(mail[0]?.subject, `אישור הצטרפות לרשימת התפוצה של ${shop.displayName}`);
  });

  it('the confirmation replies to a MACHINE address, not the owner (decision A2)', async () => {
    const rows = await subscribers(t.db, shop.id);
    const mail = t.outbound.to('reader@example.com')[0];
    assert.equal(mail?.replyTo, `cust-shop+confirm-${rows[0]?.confirmToken}@${TEST_MAIL_DOMAIN}`,
      'a "כן" that lands in the owner\'s mailbox cannot activate anybody');
    assert.equal(mail?.fromName, shop.displayName, 'the owner\'s NAME still fronts the message');
    assert.equal(mail?.fromAddress, `no-reply@${TEST_MAIL_DOMAIN}`);
  });

  it('the confirmation contains no link at all (decision A9)', async () => {
    const mail = t.outbound.to('reader@example.com')[0];
    assert.doesNotMatch(mail?.textBody ?? '', /https?:\/\//);
    assert.ok((mail?.textBody ?? '').split('\n').includes('כן'));
  });

  it('writes a PENDING consent record carrying the raw request text', async () => {
    const records = await consentRecords(t.db, shop.id);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.state, 'pending');
    assert.equal(records[0]?.requestRawText, 'הצטרפות');
    assert.equal(records[0]?.requestDmarc, 'pass');
    assert.equal(records[0]?.confirmedAt, null);
  });

  it('AC-S1/AC-S4: the database REFUSES to put a PENDING subscriber on a send list', async () => {
    const subscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM subscribers WHERE email = 'reader@example.com'::citext`)).rows[0]!.id);

    const broadcastId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, lint_status,
          has_advertising_label, has_sender_identification, has_optout_instructions)
       VALUES ($1,'עדכון','גוף','pass'::broadcast_lint_status,true,true,true) RETURNING id`,
      [shop.id])).rows[0]!.id);

    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
         VALUES ($1,$2,$3,'reader@example.com')`, [shop.id, broadcastId, subscriberId])),
      'a PENDING subscriber must be unrepresentable as a broadcast recipient');
  });

  it('the bare catch-all reaches the SAME pending/confirm flow via a keyword, never further', async () => {
    await deliverInbound(t, { to: `cust-shop@${TEST_MAIL_DOMAIN}`, from: 'keyword@example.com', body: 'הצטרפות' });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === 'keyword@example.com');
    assert.equal(row?.status, 'PENDING');
    assert.equal(t.outbound.to('keyword@example.com').length, 1);
  });

  it('a repeat request does not create a second row or a second consent record', async () => {
    const before = await subscribers(t.db, shop.id);
    const consentBefore = await consentRecords(t.db, shop.id);
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות',
      messageId: '<second-request@example.com>',
    });
    assert.equal((await subscribers(t.db, shop.id)).length, before.length);
    assert.equal((await consentRecords(t.db, shop.id)).length, consentBefore.length,
      'one person emailing twice has made ONE request; two proof records would make the dashboard a guess');
  });

  it('D12: the owner subscribing their own address is flagged is_test', async () => {
    await deliverInbound(t, { to: shop.address('+subscribe'), from: shop.ownerEmail, body: 'הצטרפות' });
    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === shop.ownerEmail);
    assert.equal(row?.isTest, true, 'the self-test must not pollute the list or the consent counts');
  });

  it('records the decision trail the dashboard reads', async () => {
    const actions = await auditActions(t.db, shop.id);
    assert.ok(actions.includes('subscribe.requested'));
    assert.ok(actions.includes('subscribe.confirmation_sent'));
    assert.ok(actions.includes('mail.sent'));
  });
});
