/**
 * AC-S4 — "No marketing/broadcast message is ever sent to a PENDING or unconfirmed address —
 * provable from the send log against the consent log (zero sends without a matching confirmed
 * consent record)."
 *
 * The criterion names its own proof, so this test performs it literally: a SQL query that joins
 * `outbound_sends` (PRD §5 Flow B step 3's "per-tenant send log") against `consent_records` and
 * asserts the result is empty. Everything else in the file exists to make that query non-trivial
 * — a list with a PENDING row, an unsubscribed row, a suppressed row and a race — because a join
 * over a list where every member is happy proves nothing.
 *
 * The race is the interesting one. A subscriber can unsubscribe AFTER the list is materialised
 * and BEFORE their turn comes up in a paced send. That window is real, and it is closed by the
 * database, not by this code: `ON UPDATE CASCADE` flips `subscriber_is_active` on every already
 * materialised row in the same statement as the unsubscribe, and the send-path trigger then
 * refuses to move that row to `sent`.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  broadcastRecipients, composeBroadcast, configureSender, outboundSends, subscribeAndConfirm,
} from '../helpers/broadcast.ts';

/** The criterion, as SQL. Every broadcast message that has no live confirmed consent behind it. */
const SENDS_WITHOUT_CONSENT = `
  SELECT o.email::text AS email
    FROM outbound_sends o
   WHERE o.message_class = 'broadcast'
     AND NOT EXISTS (
           SELECT 1 FROM consent_records c
            WHERE c.tenant_id = o.tenant_id
              AND c.email = o.email
              AND c.state = 'confirmed')`;

describe('AC-S4: zero broadcast sends without a matching confirmed consent record', () => {
  let t: TestApp;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs4' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);

    // Confirmed, and will receive.
    await subscribeAndConfirm(t, shop, 'confirmed@shop.example', 'ok1');
    await subscribeAndConfirm(t, shop, 'alsoconfirmed@shop.example', 'ok2');

    // PENDING: asked to join, never replied "כן".
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'pending@shop.example', body: 'הצטרפות', messageId: '<p1>',
    });

    // Confirmed and then unsubscribed — the address is suppressed AND the consent is revoked.
    await subscribeAndConfirm(t, shop, 'gone@shop.example', 'gone');
    const gone = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ unsubscribe_token: string }>(
      `SELECT unsubscribe_token FROM subscribers WHERE email='gone@shop.example'::citext`)).rows[0]!);
    await deliverInbound(t, {
      to: shop.address(`+unsub-${gone.unsubscribe_token}`), from: 'gone@shop.example', body: '',
      messageId: '<u1>',
    });
  });
  after(async () => { await t?.drop(); });

  it('the fixture really does contain the states this criterion is about', async () => {
    const statuses = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      email: string; status: string;
    }>(`SELECT email::text AS email, status::text AS status FROM subscribers ORDER BY email`)).rows);
    assert.deepEqual(statuses, [
      { email: 'alsoconfirmed@shop.example', status: 'ACTIVE' },
      { email: 'confirmed@shop.example', status: 'ACTIVE' },
      { email: 'gone@shop.example', status: 'UNSUBSCRIBED' },
      { email: 'pending@shop.example', status: 'PENDING' },
    ]);
  });

  it('a broadcast addresses only the two confirmed subscribers', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id);
    await t.app.worker.drain();
    const recipients = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(recipients.map((r) => `${r.email}:${r.status}`).sort(), [
      'alsoconfirmed@shop.example:sent',
      'confirmed@shop.example:sent',
    ]);
  });

  it('THE CRITERION, run as the query it names: the send log has no unconsented row', async () => {
    const orphans = await t.db.withTenant(shop.id, async (tx) =>
      (await tx.query<{ email: string }>(SENDS_WITHOUT_CONSENT)).rows);
    assert.deepEqual(orphans, [],
      'every broadcast message in the send log must have a confirmed consent record behind it');
  });

  it('the send log carries the consent record id that permitted each message', async () => {
    const sends = (await outboundSends(t.db, shop.id)).filter((s) => s.messageClass === 'broadcast');
    assert.equal(sends.length, 2);
    for (const send of sends) {
      assert.ok(send.consentRecordId, `${send.email} was sent without a recorded consent id`);
    }
  });

  it('the PENDING address never appears in the send log at all', async () => {
    const sends = await outboundSends(t.db, shop.id);
    const broadcasts = sends.filter((s) => s.messageClass === 'broadcast').map((s) => s.email);
    assert.ok(!broadcasts.includes('pending@shop.example'));
    // The confirmation mail DID go to them — that is transactional, not marketing, and it is what
    // makes the distinction the criterion draws visible in one table.
    assert.ok(sends.some((s) => s.messageClass === 'system' && s.email === 'pending@shop.example'));
  });

  it('THE RACE: unsubscribing AFTER materialisation stops the message before it leaves', async () => {
    const late = await subscribeAndConfirm(t, shop, 'late@shop.example', 'late');
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'מרוץ' });

    // Materialise, but do not send: the job runs the whole broadcast, so instead we materialise
    // directly and then unsubscribe underneath it — exactly the multi-day window F6 creates.
    await t.db.withTenant(shop.id, async (tx) => {
      const { materializeRecipients } = await import('../../src/domain/broadcast/materialize.ts');
      await materializeRecipients(tx, {
        tenantId: shop.id, broadcastId: broadcast.id, isSelfTest: false, at: t.clock.now(),
      });
    });
    const before = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.ok(before.some((r) => r.email === 'late@shop.example' && r.subscriberIsActive));

    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE subscribers SET status='UNSUBSCRIBED' WHERE tenant_id=$1 AND id=$2`, [shop.id, late]));

    // ON UPDATE CASCADE has already propagated to the materialised row, in the same statement.
    const after = await broadcastRecipients(t.db, shop.id, broadcast.id);
    const row = after.find((r) => r.email === 'late@shop.example');
    assert.equal(row?.subscriberIsActive, false, 'the FK cascade flips the flag, not the application');

    // And the database refuses to mark it sent, whatever the application believes.
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE broadcast_recipients SET status='sent' WHERE tenant_id=$1 AND id=$2`, [shop.id, row!.id])),
      'a recipient who left ACTIVE may not be marked sent');
  });

  it('and the paced send then SKIPS them, with the reason on the row', async () => {
    await t.app.worker.drain();
    const rows = await broadcastRecipients(t.db, shop.id);
    const skipped = rows.filter((r) => r.email === 'late@shop.example');
    assert.ok(skipped.length > 0);
    for (const row of skipped) {
      assert.ok(['skipped', 'queued'].includes(row.status), `unexpected status ${row.status}`);
      if (row.status === 'skipped') assert.equal(row.skipReason, 'no_longer_active');
    }
    assert.ok(!t.outbound.to('late@shop.example').some((m) => m.subject.includes('מרוץ')),
      'no message may have reached them');
  });

  it('THE CRITERION again, after the race: still zero', async () => {
    const orphans = await t.db.withTenant(shop.id, async (tx) =>
      (await tx.query<{ email: string }>(SENDS_WITHOUT_CONSENT)).rows);
    assert.deepEqual(orphans, []);
  });
});
