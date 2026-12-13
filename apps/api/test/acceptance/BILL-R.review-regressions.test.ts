/**
 * BILL-R — regressions for the findings of the billing review gates (code review + AppSec, before
 * the first push). Each case reproduces the reported failure; the assertions are the fix contract.
 *
 *   CR-M1  a declined charge poisoned its idempotency key: a NEW card could never be charged.
 *   CR-M1b the same, from PAST_DUE — and a pay-now decline must count as a dunning attempt.
 *   CR-SF1 (AC-Q8) a provider-refused / skipped recipient was still counted while the broadcast
 *          was in flight.
 *   AS-H1  swenlly_app could rewrite its own billing state, plan and charge ledger.
 *   AS-M1  the card-number guard was a CLI regex, bypassable, and missed the label.
 *   ledger a settled charge must be immutable for every role.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import {
  BILLING_ON, accountRow, activate, billingDeps, chargeRows, insertPlan, payment, setAccount,
} from '../helpers/billing.ts';
import { attachPaymentMethod, processDueAccount, startPlan } from '../../src/domain/billing/renewal.ts';
import { sendsUsedInPeriod } from '../../src/domain/billing/account.ts';
import { skipInactiveRecipients } from '../../src/domain/broadcast/materialize.ts';
import { CardDataRefusedError } from '../../src/domain/billing/cardData.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const DAY = 24 * 3_600_000;
const START = new Date('2026-01-15T08:00:00.000Z');
const END = new Date('2026-02-15T08:00:00.000Z');
const op = { type: 'operator', name: 'ops-test' } as const;

describe('BILL-R: billing review regressions', () => {
  let t: TestApp;
  let plan: { id: string; code: string };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // One send per day at the provider, so a broadcast stays IN FLIGHT for CR-SF1.
    t = await createTestApp({ label: 'bill-r', env: { ...BILLING_ON }, scenario: scenarios.sendBudgetExhausted(1) });
    plan = await insertPlan(t, { priceAgorot: 8900, periodBroadcastSends: 5 });
  });
  after(async () => { await t?.drop(); });

  it('CR-M1: after a declined first payment, a NEW card is actually charged', async () => {
    const shop = await createTenant(t.db, 'newcard');
    await setAccount(t, shop.id, { state: 'trial_expired', trialExpiredAt: START, paymentMethodRef: 'tok_dead' });
    payment(t).declineTokens.add('tok_dead');
    const at = new Date(START.getTime() + DAY);

    const first = await startPlan(billingDeps(t), shop.id, plan.code, at, op);
    assert.ok(first.ok && first.result.status === 'declined');
    // The same card again replays the stored decline WITHOUT asking the provider.
    const callsBefore = payment(t).calls.length;
    const same = await startPlan(billingDeps(t), shop.id, plan.code, at, op);
    assert.ok(same.ok && same.result.status === 'declined');
    assert.equal(payment(t).calls.length, callsBefore, 'a declined key is never re-sent');

    await attachPaymentMethod(t.db, shop.id, { provider: 'fake-payment', paymentMethodRef: 'tok_fresh', label: 'Visa ····1111', customerRef: null }, op);
    const charged = payment(t).charges.length;
    const second = await startPlan(billingDeps(t), shop.id, plan.code, at, op);
    assert.ok(second.ok && second.result.status === 'succeeded', JSON.stringify(second));
    assert.equal(payment(t).charges.length - charged, 1, 'the new card moved money exactly once');
    assert.equal((await accountRow(t, shop.id)).state, 'active');
  });

  it('CR-M1b: from PAST_DUE, a pay-now decline counts as an attempt, and a new card then pays', async () => {
    const shop = await createTenant(t.db, 'pastdue');
    await activate(t, shop.id, plan.id, START, END);
    await setAccount(t, shop.id, { paymentMethodRef: 'tok_broke' });
    payment(t).declineTokens.add('tok_broke');
    await processDueAccount(billingDeps(t), shop.id, END); // attempt 0 declined → PAST_DUE
    assert.equal((await accountRow(t, shop.id)).failed_attempts, 1);

    // Pay now with the same (bad) card: an attempt, counted — the next scheduled retry is new.
    const now = new Date(END.getTime() + DAY / 2);
    const r = await startPlan(billingDeps(t), shop.id, plan.code, now, op);
    assert.ok(r.ok && r.result.status === 'declined');
    assert.equal((await accountRow(t, shop.id)).failed_attempts, 2);

    await attachPaymentMethod(t.db, shop.id, { provider: 'fake-payment', paymentMethodRef: 'tok_good2', label: null, customerRef: null }, op);
    const paid = await startPlan(billingDeps(t), shop.id, plan.code, now, op);
    assert.ok(paid.ok && paid.result.status === 'succeeded', JSON.stringify(paid));
    const a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active');
    assert.equal(a.current_period_start.toISOString(), END.toISOString(), 'pays the period already owed');
    assert.equal((await chargeRows(t, shop.id)).filter((c) => c.status === 'succeeded').length, 1);
  });

  it('CR-SF1 (AC-Q8): a recipient skipped mid-flight is released from the count before the broadcast ends', async () => {
    const shop = await createTenant(t.db, 'inflight');
    await configureSender(t.db, shop.id);
    const period = { start: new Date(Date.now() - DAY), end: new Date(Date.now() + 29 * DAY) };
    await activate(t, shop.id, plan.id, period.start, period.end);
    for (const n of [1, 2, 3]) await subscribeAndConfirm(t, shop, `f${n}@inflight.example`, `fl-${n}`);
    const { broadcast } = await composeBroadcast(t, shop.id);
    await t.app.worker.drain();
    const usage = () => t.db.withTenant(shop.id, (tx) => sendsUsedInPeriod(tx, shop.id, period.start));
    assert.equal(await usage(), 3, 'in flight (1 sent, 2 queued behind the provider budget): all 3 reserved');

    // One queued recipient unsubscribes; the send loop marks them skipped.
    await t.db.withTenant(shop.id, async (tx) => {
      await tx.query(`UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = now()
                       WHERE email = 'f3@inflight.example'::citext`);
      await skipInactiveRecipients(tx, shop.id, broadcast.id);
    });
    const status = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ status: string }>(
      `SELECT status::text AS status FROM broadcasts WHERE id = $1`, [broadcast.id])).rows[0]!.status);
    assert.notEqual(status, 'sent', 'the broadcast is still in flight');
    assert.equal(await usage(), 2, 'the skipped recipient no longer counts, while the broadcast is still sending');
  });

  it('AS-H1: swenlly_app cannot change its own billing state, plan, approval or charges', async () => {
    const shop = await createTenant(t.db, 'escalate');
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO billing_charges (tenant_id, idempotency_key, kind, plan_id, period_start, period_end,
          amount_agorot, vat_rate_bp, net_agorot, vat_agorot, provider, attempted_at)
       VALUES ($1, 'escalate-test-key', 'initial', $2, now(), now() + interval '1 month', 8900, 1800, 7542, 1358, 'fake', now())`,
      [shop.id, plan.id]));
    for (const sql of [
      `UPDATE billing_accounts SET state = 'active' WHERE tenant_id = $1`,
      `UPDATE billing_accounts SET sends_approved_at = now() WHERE tenant_id = $1`,
      `UPDATE billing_accounts SET current_period_end = '2099-01-01' WHERE tenant_id = $1`,
      `UPDATE billing_charges SET status = 'succeeded', settled_at = now() WHERE tenant_id = $1`,
      `INSERT INTO billing_charges (tenant_id, idempotency_key, kind, plan_id, period_start, period_end,
          amount_agorot, vat_rate_bp, net_agorot, vat_agorot, provider, attempted_at)
       SELECT $1, 'forged-key-123', 'initial', plan_id, now(), now(), 0, 0, 0, 0, 'x', now() FROM billing_accounts WHERE tenant_id = $1`,
    ]) {
      await assert.rejects(() => t.db.withTenant(shop.id, (tx) => tx.query(sql, [shop.id])), /permission denied/, sql);
    }
    assert.equal((await accountRow(t, shop.id)).state, 'trialing');
    // ...but it can still READ its own account (the dashboard needs it).
    const read = await t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT state FROM billing_accounts`)).rows);
    assert.equal(read.length, 1);
  });

  it('ledger: a settled charge is immutable, even for the system role', async () => {
    const shop = await createTenant(t.db, 'ledger');
    await activate(t, shop.id, plan.id, START, END);
    await processDueAccount(billingDeps(t), shop.id, END);
    await assert.rejects(() => t.db.withSystem((tx) => tx.query(
      `UPDATE billing_charges SET amount_agorot = 1, net_agorot = 1, vat_agorot = 0 WHERE tenant_id = $1`, [shop.id])),
      /immutable/);
    await assert.rejects(() => t.db.withSystem((tx) => tx.query(
      `UPDATE billing_charges SET status = 'failed' WHERE tenant_id = $1`, [shop.id])), /immutable/);
  });

  it('AS-M1: card data is refused in the token, the label, the customer ref and the operator name — in the domain', async () => {
    const shop = await createTenant(t.db, 'pan');
    const attempts: Parameters<typeof attachPaymentMethod>[2][] = [
      { provider: 'fake', paymentMethodRef: '4111.1111.1111.1111', label: null, customerRef: null },
      { provider: 'fake', paymentMethodRef: '4111111111111111/12/29', label: null, customerRef: null },
      { provider: 'fake', paymentMethodRef: 'tok_ok', label: 'card 4111 1111 1111 1111', customerRef: null },
      { provider: 'fake', paymentMethodRef: 'tok_ok', label: null, customerRef: '5555-5555-5555-4444' },
    ];
    for (const method of attempts) {
      await assert.rejects(() => attachPaymentMethod(t.db, shop.id, method, op), CardDataRefusedError, JSON.stringify(method));
    }
    await assert.rejects(() => attachPaymentMethod(t.db, shop.id,
      { provider: 'fake', paymentMethodRef: 'tok_ok', label: null, customerRef: null },
      { type: 'operator', name: 'dana 4111111111111111' }), CardDataRefusedError);
    // The database refuses it too, if a future path forgets the guard.
    await assert.rejects(() => t.db.withSystem((tx) => tx.query(
      `UPDATE billing_accounts SET payment_method_label = 'Visa 4111 1111 1111 1111' WHERE tenant_id = $1`, [shop.id])),
      /check constraint/);
    // A legitimate token and label are accepted.
    await attachPaymentMethod(t.db, shop.id, { provider: 'fake', paymentMethodRef: 'tok_9f8e7d', label: 'Visa ····1111', customerRef: 'cust_42' }, op);
  });
});
