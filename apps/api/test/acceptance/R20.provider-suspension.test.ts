/**
 * R20-5 — an account-wide sending pause is a PLATFORM HALT, not 10,000 recipient failures.
 *
 * SES pauses the whole AWS account at 10% bounces / 0.5% complaints; every later send is then
 * refused identically. The old behaviour for a non-retryable provider error was "fail this
 * recipient, carry on", which would walk a whole list into `failed`. Here the pause is injected
 * MID-BROADCAST (after the first accepted send) and the assertions are about what does NOT happen:
 * no recipient failed, no attempt was spent, no job went dead, one alert, no second tenant sending.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { assertAudited, auditRows } from '../helpers/assertAudit.ts';
import { broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { clearProviderHalt, readProviderHalt } from '../../src/domain/broadcast/outboundGate.ts';

const START = '2026-11-29T09:00:00.000Z';

const alertsOfClass = (t: TestApp, cls: string) => t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
  `SELECT count(*)::text AS n FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = $1`, [cls])).rows[0]!.n)
  .then(Number);
/** SendEmail ATTEMPTS that reached the (fake) SES client, including the ones it refused. */
const attempts = (t: TestApp) => t.ses!.client.commands.filter((c) => c === 'SendEmail').length;
const deadJobs = (t: TestApp) => t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
  `SELECT count(*)::text AS n FROM jobs WHERE state = 'dead'`)).rows[0]!.n).then(Number);

describe('R20-5: SendingPaused mid-broadcast halts every broadcast platform-wide', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;
  let cafe: TestTenant;
  let shopBroadcastId = '';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock(START);
    t = await createTestApp({ label: 'r20halt', clock, outbound: 'ses' });
    shop = await createTenant(t.db, 'shop');
    cafe = await createTenant(t.db, 'cafe');
    for (const tenant of [shop, cafe]) await configureSender(t.db, tenant.id);
    for (let i = 1; i <= 4; i++) await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `s${i}`);
    await subscribeAndConfirm(t, cafe, 'guest@cafe.example', 'c1');
    // The account is paused after exactly ONE more accepted send.
    t.ses!.pauseAfter(t.ses!.client.sends.length + 1);
  });
  after(async () => { await t?.drop(); });

  it('sends one, then HALTS: the rest are untouched, not failed, not attempted, nothing is dead', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור לפני ההשהיה' });
    shopBroadcastId = broadcast.id;
    await t.app.worker.drain();

    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.equal(rows.filter((r) => r.status === 'sent').length, 1);
    assert.equal(rows.filter((r) => r.status === 'queued').length, 3, 'the other three wait');
    assert.equal(rows.filter((r) => r.status === 'failed').length, 0, 'NOTHING goes failed recipient-by-recipient');
    assert.ok(rows.filter((r) => r.status === 'queued').every((r) => r.sendAttempts === 0),
      'the recipient that hit the pause gets its attempt back; it did nothing wrong');
    assert.equal(await deadJobs(t), 0);

    const halt = await t.db.withSystem((tx) => readProviderHalt(tx, 'ses'));
    assert.ok(halt, 'the halt is durable, so a restart does not forget it');
    assert.equal(halt!.haltedAt.toISOString(), START);
    await assertAudited(t.db, 'outbound.provider_suspended', null);
  });

  it('raises ONE critical operator alert, once per window, however many broadcasts hit the halt', async () => {
    assert.equal(await alertsOfClass(t, 'outbound.provider_suspended'), 1);
    await t.app.worker.drain();
    await t.app.worker.drain();
    assert.equal(await alertsOfClass(t, 'outbound.provider_suspended'), 1);
    const row = (await auditRows(t.db, null)).filter((r) => r.action === 'outbound.provider_suspended');
    assert.equal(row.length, 1, 'the halt is audited once');
  });

  it('a DIFFERENT tenant\'s broadcast is held too: nothing is sent, and it is not marked failed', async () => {
    const before = attempts(t);
    const { broadcast } = await composeBroadcast(t, cafe.id, { subject: 'דיוור הקפה' });
    await t.app.worker.drain();
    assert.equal(attempts(t), before, 'not a single send is even ATTEMPTED against SES during a halt');
    const rows = await broadcastRecipients(t.db, cafe.id, broadcast.id);
    assert.ok(rows.every((r) => r.status !== 'sent' && r.status !== 'failed'), JSON.stringify(rows));
    assert.equal(await alertsOfClass(t, 'outbound.provider_suspended'), 1, 'still one alert');
  });

  it('time passing does NOT lift a halt; only an operator does', async () => {
    // Even if AWS has quietly lifted the pause, a recorded halt holds until an operator clears it.
    t.ses!.pauseAfter(1_000_000);
    const before = attempts(t);
    await clock.advance(6 * 3_600_000);
    await t.app.worker.drain();
    assert.equal(attempts(t), before);
    assert.ok(await t.db.withSystem((tx) => readProviderHalt(tx, 'ses')));
  });

  it('after the operator clears the halt every held broadcast completes', async () => {
    const cleared = await t.db.withSystem((tx) => clearProviderHalt(tx, 'ses'));
    assert.equal(cleared, true);
    await clock.advance(16 * 60_000);          // the next re-check
    await t.app.worker.drain();

    const shopRows = await broadcastRecipients(t.db, shop.id, shopBroadcastId);
    assert.deepEqual(shopRows.map((r) => r.status), ['sent', 'sent', 'sent', 'sent']);
    const cafeRows = await broadcastRecipients(t.db, cafe.id);
    assert.deepEqual(cafeRows.map((r) => r.status), ['sent']);
    assert.equal(await deadJobs(t), 0);
  });

  it('clearing a halt that does not exist is reported, not silently true', async () => {
    assert.equal(await t.db.withSystem((tx) => clearProviderHalt(tx, 'ses')), false);
  });
});
