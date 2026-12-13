/**
 * R2 — the import breaker is fed by the REAL delivery-event path, from webhook to halt.
 *
 * Counters that nothing increments make a halt rule that can never fire. These tests send real
 * invites through the real worker, POST real (signed) provider events to the webhook, and assert the
 * batch HALTS and its queued invites are cancelled. The rule is unit-tested in
 * `test/unit/import-breaker.test.ts`; this file is the wiring.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { assertAudited } from '../helpers/assertAudit.ts';
import { postDeliveryEvents } from '../helpers/broadcast.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { commitList, getBatch, HOUR, importOwner } from '../helpers/imports.ts';
import type { DeliveryEvent } from '../../src/ports/types.ts';

const addrs = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}@lists.example`);

describe('R2: delivery events halt an import', () => {
  const apps: TestApp[] = [];
  after(async () => { for (const a of apps) await a.drop(); });

  async function boot(label: string, wave: number): Promise<{ t: TestApp; shop: TestTenant }> {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    const t = await createTestApp({ label, clock: manualClock(), env: { IMPORT_FIRST_WAVE_MAX: String(wave), IMPORT_FIRST_WAVE_PCT: '100' } });
    apps.push(t);
    return { t, shop: await createTenant(t.db, 'shop') };
  }

  const inviteSends = (t: TestApp, shopId: string) => t.db.withTenant(shopId, async (tx) => (await tx.query<{ id: string; email: string }>(
    `SELECT provider_message_id AS id, email::text AS email FROM outbound_sends WHERE template_id = 'import_invite' ORDER BY sent_at, id`)).rows);

  async function post(t: TestApp, type: DeliveryEvent['type'], send: { id: string; email: string }, n: number) {
    const ev: DeliveryEvent = { providerEventId: `evt-${type}-${n}-${send.id}`, type, email: send.email, occurredAt: t.clock.now(), providerMessageId: send.id, reason: 'test' };
    await postDeliveryEvents(t, [ev]);
    await t.app.worker.drain();
  }

  it('2 hard bounces on 30 sent halt the batch (bounce), cancel the queued rest, and alert the operator', async () => {
    const { t, shop } = await boot('r2bounce', 30);
    const owner = await importOwner(t, shop);
    const b = await commitList(t, owner, addrs('b', 40));
    await (t.clock as ManualClock).advance(2 * HOUR); await t.app.worker.drain();
    const sends = await inviteSends(t, shop.id);
    assert.equal(sends.length, 30, 'the first wave of 30 went out; the other 10 wait behind the 24h hold');
    assert.equal((await getBatch(t, owner, b.id)).progress.invitesSent, 30);

    await post(t, 'hard_bounce', sends[0]!, 1);
    assert.equal((await getBatch(t, owner, b.id)).status, 'committed', 'ONE bounce on 30 sent (3.3%) does not halt');
    await post(t, 'hard_bounce', sends[1]!, 2);
    const after = await getBatch(t, owner, b.id);
    assert.equal(after.status, 'halted'); assert.equal(after.haltReason, 'bounce');

    const queued = await t.db.withSystem(async (tx) => (await tx.query<{ state: string }>(
      `SELECT state::text AS state FROM jobs WHERE kind = 'send_mail' AND payload->>'templateId' = 'import_invite' AND payload->>'importBatchId' = $1 AND run_after > $2`,
      [b.id, new Date(t.clock.now().getTime() - 1)])).rows);
    assert.ok(queued.length > 0 && queued.every((j) => j.state === 'dead'), 'every invite not yet sent is cancelled');
    await (t.clock as ManualClock).advance(48 * HOUR); await t.app.worker.drain();
    assert.equal((await inviteSends(t, shop.id)).length, 30, 'nothing more is mailed after the halt');
    await assertAudited(t.db, 'import.halted', shop.id);
    const alerts = await t.db.withSystem(async (tx) => (await tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'import.halted'`)).rowCount);
    assert.equal(alerts, 1);
  });

  it('3 complaints on 100 invites halt the batch (objection); 2 do not', async () => {
    const { t, shop } = await boot('r2complaint', 100);
    const owner = await importOwner(t, shop);
    const b = await commitList(t, owner, addrs('c', 100));
    await (t.clock as ManualClock).advance(2 * HOUR); await t.app.worker.drain();
    const sends = await inviteSends(t, shop.id);
    assert.equal(sends.length, 100);
    await post(t, 'complaint', sends[0]!, 1); await post(t, 'complaint', sends[1]!, 2);
    assert.equal((await getBatch(t, owner, b.id)).status, 'committed');
    await post(t, 'complaint', sends[2]!, 3);
    const after = await getBatch(t, owner, b.id);
    assert.equal(after.status, 'halted'); assert.equal(after.haltReason, 'objection');
  });

  it('a complaint that arrives AFTER the subscriber was purged still resolves through the batch id', async () => {
    const { t, shop } = await boot('r2late', 100);
    const owner = await importOwner(t, shop);
    const b = await commitList(t, owner, addrs('l', 100));
    await (t.clock as ManualClock).advance(2 * HOUR); await t.app.worker.drain();
    const sends = await inviteSends(t, shop.id);
    await t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM subscribers WHERE import_batch_id = $1`, [b.id]));   // the 7-day purge
    for (const [i, s] of sends.slice(0, 3).entries()) await post(t, 'complaint', s, i + 1);
    const after = await getBatch(t, owner, b.id);
    assert.equal(after.progress.objections, 3, 'the late complaints were counted');
    assert.equal(after.status, 'halted');
  });

  it('an objection reply and a delivery complaint are ONE rule: 2 replies + 1 complaint halts', async () => {
    const { t, shop } = await boot('r2combined', 100);
    const owner = await importOwner(t, shop);
    const b = await commitList(t, owner, addrs('m', 100));
    await (t.clock as ManualClock).advance(2 * HOUR); await t.app.worker.drain();
    const sends = await inviteSends(t, shop.id);
    const { deliverInbound } = await import('../helpers/inbound.ts');
    for (const [i, body] of ['לא ביקשתי', 'הסר'].entries()) {
      const row = (await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ confirm_token: string; email: string }>(
        `SELECT confirm_token, email::text FROM subscribers WHERE email = $1::citext`, [sends[i]!.email])).rows[0]!));
      await deliverInbound(t, { to: shop.address(`+confirm-${row.confirm_token}`), from: row.email, body, messageId: `<m-${i}>` });
    }
    assert.equal((await getBatch(t, owner, b.id)).status, 'committed');
    await post(t, 'complaint', sends[2]!, 1);
    assert.equal((await getBatch(t, owner, b.id)).status, 'halted');
  });
});
