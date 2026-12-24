/**
 * Paced sending across daily windows (decision **F6**), the 60-second cancel window (UX §2.4),
 * per-recipient send idempotency, and the self-test lane (D12).
 *
 * F6 is not an optimisation. On Brevo's free tier a 1,000-person broadcast is a four-day
 * operation, and UX §2.5 makes that a first-class, honestly reported state rather than a spinner
 * over a multi-day silence. This file is where "a broadcast that spans days" is actually walked,
 * with a manual clock, from the first message to the last.
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import {
  broadcastById, broadcastRecipients, composeBroadcast, configureSender, outboundSends,
  subscribeAndConfirm,
} from '../helpers/broadcast.ts';
import { cancelBroadcast } from '../../src/domain/broadcast/compose.ts';

/** Noon Israel time on a September day, so the 08:00 window opened at 05:00Z this morning. */
const START = '2026-09-08T09:00:00.000Z';

describe('F6: a broadcast paced across daily send windows', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({ label: 'pace', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 5; i++) {
      await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `r${i}`);
    }
    // Their confirmations and welcomes count against the limit too (`send-limits.test.ts`). This file is about the
    // mailing's own walk across windows, so the meter starts from zero.
    await t.db.withSystem((tx) => tx.query(`DELETE FROM outbound_handoffs`));
    // The owner's "your mailing went out" counts too, so it is off here.
    // Two a day, so five recipients is a three-day operation. Set on the tenant, which is where
    // support sets a real one.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET daily_send_budget = 2, settings = settings || '{"notify_done": false}'::jsonb WHERE id = $1`, [shop.id]));
  });
  after(async () => { await t?.drop(); });

  it('sends only this window\'s budget, then STOPS — it does not drain the list', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור מדורג' });
    await t.app.worker.drain();

    const sent = t.outbound.sent.filter((m) => m.subject.includes('דיוור מדורג'));
    assert.equal(sent.length, 2, 'the tenant\'s daily budget is 2');

    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.equal(rows.filter((r) => r.status === 'sent').length, 2);
    assert.equal(rows.filter((r) => r.status === 'queued').length, 3);
  });

  it('stays `sending` and reports WHEN it resumes and WHEN it expects to finish (UX §2.5)', async () => {
    const [row] = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM broadcasts ORDER BY created_at DESC LIMIT 1`)).rows);
    const broadcast = await broadcastById(t.db, shop.id, row!.id);

    assert.equal(broadcast?.status, 'sending', 'paced is a first-class state, not an error');
    assert.equal(broadcast?.dailyCap, 2);
    assert.equal(broadcast?.nextWindowAt?.toISOString(), '2026-09-09T05:00:00.000Z',
      'tomorrow at 08:00 Israel time');
    assert.equal(broadcast?.estimatedCompletionAt?.toISOString(), '2026-09-10T05:00:00.000Z',
      '3 left at 2 a window = two more windows');

    const paced = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'broadcast.paced');
    assert.equal(paced.length, 1, 'the wait is an audited event, not a gap in the log');
    assert.equal(paced[0]?.detail['remaining'], 3);
  });

  it('does NOTHING before the window opens, however often the worker runs', async () => {
    await clock.advance(4 * 3_600_000);   // +4h, still inside the same window
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('דיוור מדורג')).length, 2);
  });

  it('resumes when the next window opens, and again the window after that', async () => {
    await clock.advance(20 * 3_600_000);  // now past 2026-09-09T05:00Z
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('דיוור מדורג')).length, 4);

    await clock.advance(24 * 3_600_000);
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('דיוור מדורג')).length, 5);
  });

  it('finishes as `sent`, with every recipient addressed exactly once', async () => {
    const [row] = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM broadcasts ORDER BY created_at DESC LIMIT 1`)).rows);
    const broadcast = await broadcastById(t.db, shop.id, row!.id);
    assert.equal(broadcast?.status, 'sent');
    assert.ok(broadcast?.completedAt instanceof Date);
    assert.equal(broadcast?.nextWindowAt, null, 'nothing more is coming, so nothing is promised');

    const rows = await broadcastRecipients(t.db, shop.id, row!.id);
    assert.equal(rows.length, 5);
    assert.deepEqual([...new Set(rows.map((r) => r.status))], ['sent']);
    assert.deepEqual([...new Set(rows.map((r) => r.sendAttempts))], [1],
      'exactly one provider call per recipient across the whole three-day run');

    const log = (await outboundSends(t.db, shop.id)).filter((s) => s.broadcastId === row!.id);
    assert.equal(log.length, 5);
    assert.equal(new Set(log.map((s) => s.email)).size, 5, 'no address appears twice in the send log');
  });

  it('the cap is per TENANT, not per broadcast: a second broadcast shares the same window', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור נוסף' });
    await t.app.worker.drain();
    // The window that carried the last message of the previous broadcast still has 1 left in it.
    const sent = t.outbound.sent.filter((m) => m.subject.includes('דיוור נוסף'));
    assert.equal(sent.length, 1,
      'the daily cap is the tenant\'s reputation budget with the provider, not a per-broadcast allowance');
    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.equal(rows.filter((r) => r.status === 'queued').length, 4);
  });
});

describe('the continuation chain inside ONE window (the per-run batch limit)', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    clock = manualClock(START);
    // A generous daily cap and a TINY per-run batch, so one window needs several job runs. This
    // is the path where a clock-scoped continuation key silently collided under a frozen clock
    // and stranded the broadcast in `sending` forever.
    t = await createTestApp({ label: 'batch', clock, env: { BROADCAST_SEND_BATCH: '2' } });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 5; i++) await subscribeAndConfirm(t, shop, `reader${i}@shop.example`, `b${i}`);
  });
  after(async () => { await t?.drop(); });

  it('chains job runs until the list is finished, without the clock moving at all', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'אצווה' });
    await t.app.worker.drain();

    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('אצווה')).length, 5,
      'three job runs of two, two and one — with a frozen clock throughout');
    assert.equal((await broadcastById(t.db, shop.id, broadcast.id))?.status, 'sent');
    assert.deepEqual(
      [...new Set((await broadcastRecipients(t.db, shop.id, broadcast.id)).map((r) => r.sendAttempts))], [1]);
  });
});

describe('a recipient that can never be sent to does not stall the broadcast', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    clock = manualClock(START);
    t = await createTestApp({ label: 'stuck', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'stuck@shop.example', 'k1');
  });
  after(async () => { await t?.drop(); });

  it('a row left `sending` by a crashed process, with its attempts spent, is retired as failed', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'תקוע', immediate: false });

    // Materialise, then simulate the crash: claimed, attempts spent, never resolved.
    await t.db.withTenant(shop.id, async (tx) => {
      const { materializeRecipients } = await import('../../src/domain/broadcast/materialize.ts');
      await materializeRecipients(tx, {
        tenantId: shop.id, broadcastId: broadcast.id, isSelfTest: false, at: clock.now(),
      });
      await tx.query(
        `UPDATE broadcast_recipients
            SET status='sending', sending_at = $3, send_attempts = 3
          WHERE tenant_id=$1 AND broadcast_id=$2`,
        [shop.id, broadcast.id, new Date(clock.now().getTime() - 3_600_000)]);
    });

    await clock.advance(120_000);
    await t.app.worker.drain();

    const rows = await broadcastRecipients(t.db, shop.id, broadcast.id);
    assert.deepEqual(rows.map((r) => r.status), ['failed']);
    assert.equal(rows[0]?.skipReason, 'send_attempts_exhausted');
    assert.equal((await broadcastById(t.db, shop.id, broadcast.id))?.status, 'sent',
      'the broadcast finishes rather than sitting in `sending` for ever');
    assert.equal(t.outbound.to('stuck@shop.example').filter((m) => m.subject.includes('תקוע')).length, 0,
      'and the message is never re-sent past its attempt budget');
  });
});

describe('UX §2.4: the 60-second cancel window is a hard stop before the first message leaves', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  beforeEach(async () => {
    clock = manualClock(START);
    t = await createTestApp({ label: 'cancel', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'c1');
  });
  // Each case gets its OWN app, so each must drop its own. A `beforeEach` paired with a single
  // `after` leaks two live connection pools, and node:test then finishes every assertion and
  // never exits — the exact failure `docs/lessons.md` records for the database teardown: a suite
  // that hangs reports nothing at all, while a suite that fails names the defect.
  afterEach(async () => { await t?.drop(); });

  it('nothing leaves during the countdown', async () => {
    await composeBroadcast(t, shop.id, { subject: 'ספירה לאחור', immediate: false });
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('ספירה')).length, 0,
      'the job is enqueued with a delay; draining before it is due must send nothing');
  });

  it('cancelling inside the window means NOT ONE message was sent', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'בוטל', immediate: false });
    await clock.advance(30_000);

    const outcome = await t.db.withTenant(shop.id, (tx) =>
      cancelBroadcast(tx, shop.id, broadcast.id, clock.now()));
    assert.equal(outcome.cancelled, true);
    assert.equal(outcome.alreadySent, 0);

    await clock.advance(120_000);
    await t.app.worker.drain();

    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('בוטל')).length, 0);
    const row = await broadcastById(t.db, shop.id, broadcast.id);
    assert.equal(row?.status, 'cancelled');
    assert.ok(row?.cancelledAt instanceof Date);
  });

  it('and it goes out normally once the window elapses without a cancel', async () => {
    const { broadcast, sendAt } = await composeBroadcast(t, shop.id, { subject: 'יצא', immediate: false });
    assert.equal(sendAt.getTime() - clock.now().getTime(), 60_000, 'the configured cancel window');

    await clock.advance(61_000);
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('יצא') && !(m.fromAddress ?? '').startsWith('no-reply@')).length, 1);
    assert.equal((await broadcastById(t.db, shop.id, broadcast.id))?.status, 'sent');
  });
});

describe('D12: the self-test lane never touches the real list', () => {
  let t: TestApp;
  let shop: TestTenant;

  before(async () => {
    t = await createTestApp({ label: 'selftest' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'st1');
    // B5: a subscribe request from the tenant's OWN owner address is the self-test row.
    await subscribeAndConfirm(t, shop, shop.ownerEmail, 'st2');
  });
  after(async () => { await t?.drop(); });

  it('an ordinary broadcast excludes the owner\'s own test row', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'דיוור אמיתי' });
    await t.app.worker.drain();
    assert.deepEqual(
      (await broadcastRecipients(t.db, shop.id, broadcast.id)).map((r) => r.email),
      ['reader@shop.example']);
  });

  it('a self-test addresses ONLY the test row, and never a real subscriber', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'בדיקה', isSelfTest: true });
    await t.app.worker.drain();
    assert.deepEqual(
      (await broadcastRecipients(t.db, shop.id, broadcast.id)).map((r) => r.email),
      [shop.ownerEmail]);
    assert.equal(t.outbound.to('reader@shop.example').filter((m) => m.subject.includes('בדיקה')).length, 0);
  });
});
