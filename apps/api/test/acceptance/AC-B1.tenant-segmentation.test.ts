/**
 * AC-B1 — "A broadcast can only be addressed to `subscribers WHERE tenant_id = self`; there is no
 * code path by which customer A's broadcast reaches customer B's subscribers (cross-tenant
 * isolation test)."
 *
 * "No code path" is a strong claim, so this test does not settle for "the query we happened to
 * write has a WHERE clause". It attacks the boundary from four directions:
 *
 *   1. the normal path — A's broadcast materialises A's list and only A's list;
 *   2. a FORGED RECIPIENT ID — the caller hands the insert customer B's real subscriber id;
 *   3. a forged id under B's OWN tenant setting, so RLS would permit the row — the composite
 *      foreign key has to be what stops it;
 *   4. a caller-supplied ADDRESS — the recipient row is addressed to a mailbox of the attacker's
 *      choosing rather than to the subscriber's own.
 *
 * The last three are where the guarantee actually lives, and none of them is enforced by the
 * application: they are a composite foreign key and a trigger, so the failure mode "an engineer
 * forgot the WHERE clause" cannot produce a cross-tenant send.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import {
  broadcastRecipients, composeBroadcast, configureSender, outboundSends, subscribeAndConfirm,
} from '../helpers/broadcast.ts';

describe('AC-B1: a broadcast can only ever reach its own tenant\'s subscribers', () => {
  let t: TestApp;
  let shop: TestTenant;
  let rival: TestTenant;
  let rivalSubscriberId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb1' });
    shop = await createTenant(t.db, 'shop');
    rival = await createTenant(t.db, 'rival');
    await configureSender(t.db, shop.id);
    await configureSender(t.db, rival.id);

    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'shop1');
    await subscribeAndConfirm(t, shop, 'second@shop.example', 'shop2');
    rivalSubscriberId = await subscribeAndConfirm(t, rival, 'reader@rival.example', 'rival1');
  });
  after(async () => { await t?.drop(); });

  it('materialises exactly the tenant\'s own ACTIVE subscribers and sends to nobody else', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id);
    await t.app.worker.drain();

    const recipients = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(recipients.map((r) => r.email).sort(),
      ['reader@shop.example', 'second@shop.example']);

    const delivered = t.outbound.sent.filter((m) => m.subject.includes('שעות פתיחה'));
    assert.deepEqual(delivered.map((m) => m.to).sort(), ['reader@shop.example', 'second@shop.example']);
    assert.ok(!delivered.some((m) => m.to.endsWith('@rival.example')),
      'the rival tenant\'s subscriber must not appear in any message this broadcast sent');
  });

  it('the rival tenant\'s own list is untouched by it', async () => {
    assert.deepEqual(await broadcastRecipients(t.db, rival.id), []);
    const sends = await outboundSends(t.db, rival.id);
    assert.deepEqual(sends.filter((s) => s.messageClass === 'broadcast'), []);
  });

  it('ADVERSARIAL: a FORGED recipient id — B\'s subscriber inserted into A\'s broadcast — is refused', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'ניסיון' });
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id)
         VALUES ($1,$2,$3)`, [shop.id, broadcast.id, rivalSubscriberId])),
      'a subscriber id belonging to another tenant must be unrepresentable as a recipient');
  });

  it('ADVERSARIAL: and it is still refused when the ATTACKER supplies their own tenant id', async () => {
    // The nastier shape: run under the rival's own tenant setting, so RLS would happily let the
    // subscriber be read — and point the row at the shop's broadcast. The composite foreign key
    // is the only thing standing here, because PostgreSQL's referential-integrity checks
    // deliberately bypass row security.
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'ניסיון שני' });
    await assert.rejects(
      t.db.withTenant(rival.id, (tx) => tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id)
         VALUES ($1,$2,$3)`, [rival.id, broadcast.id, rivalSubscriberId])),
      'the (tenant_id, broadcast_id) foreign key must not resolve to another tenant\'s broadcast');
  });

  it('ADVERSARIAL: a caller-supplied ADDRESS is discarded — the row is addressed from the subscriber', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'כתובת מזויפת' });
    const shopSubscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM subscribers WHERE email='reader@shop.example'::citext`)).rows[0]!.id);

    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
       VALUES ($1,$2,$3,'attacker@evil.example')`, [shop.id, broadcast.id, shopSubscriberId]));

    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => r.email), ['reader@shop.example'],
      'the guard trigger overwrites the address with the subscriber\'s own');
  });

  it('ADVERSARIAL: the address stays immutable once materialised', async () => {
    const rows = await broadcastRecipients(t.db, shop.id);
    const victim = rows[0]!;
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE broadcast_recipients SET email='attacker@evil.example' WHERE tenant_id=$1 AND id=$2`,
        [shop.id, victim.id])),
      'a recipient address may not be rewritten after the list was built');
  });

  it('every message that left carries the tenant\'s OWN sender identity (architecture §11)', async () => {
    const message = t.outbound.to('reader@shop.example').find((m) => m.subject.includes('שעות פתיחה'));
    assert.ok(message);
    assert.equal(message.fromName, shop.displayName);
    assert.equal(message.fromAddress, 'broadcast@mg.swenlly.test');
    assert.equal(message.replyTo, shop.ownerEmail, 'Reply-To is the owner\'s mailbox — the locked decision');
  });
});
