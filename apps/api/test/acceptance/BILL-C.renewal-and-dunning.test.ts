/**
 * BILL-C — recurring payment, dunning and the lifecycle against a real database and the fake
 * provider (`docs/06-prd-subscription-billing.md` §5.1, §7.3; AC-C2, AC-L1, AC-L5, AC-L6, AC-P3,
 * AC-X3, AC-A1).
 *
 * Time is passed explicitly (`processDueAccount(deps, tenantId, at)`), so a month of renewals and a
 * week of retries run in milliseconds without a sleeping clock. The last case drives the real
 * scheduler → queue → `billing_renew` handler path once, to prove the wiring, not just the domain.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import {
  BILLING_ON, accountRow, activate, billingDeps, chargeRows, insertPlan, payment, setAccount,
} from '../helpers/billing.ts';
import { attachPaymentMethod, cancelAccount, processDueAccount, startPlan } from '../../src/domain/billing/renewal.ts';
import { scheduleBillingSteps } from '../../src/domain/billing/schedule.ts';

const DAY = 24 * 3_600_000;
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const START = new Date('2026-01-15T08:00:00.000Z');
const END = new Date('2026-02-15T08:00:00.000Z');

describe('BILL-C: renewal, dunning and the lifecycle (billing ON)', () => {
  let t: TestApp;
  let clock: ManualClock;
  let plan: { id: string; code: string };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-01-15T08:00:00.000Z');
    t = await createTestApp({ label: 'bill-c', clock, env: { ...BILLING_ON } });
    plan = await insertPlan(t, { priceAgorot: 8900 });
  });
  after(async () => { await t?.drop(); });

  const auditActions = (tenantId: string) => t.db.withSystem(async (tx) => (await tx.query<{ action: string }>(
    `SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'billing.%' ORDER BY occurred_at, id`,
    [tenantId])).rows.map((r) => r.action));

  it('AC-C2 / AC-P3: a renewal charges ONCE however many times the job runs, and stores the VAT split', async () => {
    const shop = await createTenant(t.db, 'renew');
    await activate(t, shop.id, plan.id, START, END);
    const before = payment(t).charges.length;

    const first = await processDueAccount(billingDeps(t), shop.id, END);
    assert.equal(first.kind, 'charged');
    // The job re-runs (a retry, a second worker, a duplicated schedule): nothing more is due.
    const again = await processDueAccount(billingDeps(t), shop.id, END);
    assert.equal(again.kind, 'none');

    assert.equal(payment(t).charges.length - before, 1, 'money moved exactly once');
    const a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active');
    assert.equal(a.current_period_start.toISOString(), END.toISOString());
    assert.equal(a.current_period_end.toISOString(), '2026-03-15T08:00:00.000Z');

    const charges = await chargeRows(t, shop.id);
    assert.equal(charges.length, 1);
    assert.deepEqual(
      { kind: charges[0]!.kind, status: charges[0]!.status, amount: charges[0]!.amount_agorot,
        net: charges[0]!.net_agorot, vat: charges[0]!.vat_agorot, rate: charges[0]!.vat_rate_bp },
      { kind: 'renewal', status: 'succeeded', amount: 8900, net: 7542, vat: 1358, rate: 1800 });
  });

  it('AC-C2: a crash after the charge row is written re-sends the SAME key — the provider dedupes', async () => {
    const shop = await createTenant(t.db, 'crashy');
    await activate(t, shop.id, plan.id, START, END);
    // An outage on the first call: the job throws (the queue would retry it). No decline recorded.
    payment(t).outageNext = 1;
    await assert.rejects(() => processDueAccount(billingDeps(t), shop.id, END), /simulated provider outage/);
    let a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active', 'an outage is never a failed attempt against the customer');
    assert.equal(a.failed_attempts, 0);
    assert.equal((await chargeRows(t, shop.id))[0]?.status, 'pending');

    const retried = await processDueAccount(billingDeps(t), shop.id, END);
    assert.equal(retried.kind, 'charged');
    const keys = payment(t).calls.filter((c) => c.idempotencyKey.includes(shop.id)).map((c) => c.idempotencyKey);
    assert.equal(new Set(keys).size, 1, `every call for this renewal carried one key: ${keys.join(', ')}`);
    a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active');
    assert.equal((await chargeRows(t, shop.id)).length, 1, 'still one charge row');
  });

  it('AC-L1: declines → PAST_DUE → retries on days 1/3/5/7 → SUSPENDED, every step audited', async () => {
    const shop = await createTenant(t.db, 'dunning');
    await activate(t, shop.id, plan.id, START, END);
    await setAccount(t, shop.id, { paymentMethodRef: 'tok_declines' });
    payment(t).declineTokens.add('tok_declines');

    assert.equal((await processDueAccount(billingDeps(t), shop.id, END)).kind, 'charged');
    let a = await accountRow(t, shop.id);
    assert.equal(a.state, 'past_due');
    assert.equal(a.current_period_start.toISOString(), END.toISOString(), 'past due IN the new period');
    assert.equal(a.next_action_at?.toISOString(), plusDays(END, 1).toISOString());

    // Not due between retries.
    assert.equal((await processDueAccount(billingDeps(t), shop.id, plusDays(END, 0.5))).kind, 'none');

    for (const day of [1, 3, 5]) {
      await processDueAccount(billingDeps(t), shop.id, plusDays(END, day));
      a = await accountRow(t, shop.id);
      assert.equal(a.state, 'past_due', `still past due after the day-${day} retry`);
    }
    await processDueAccount(billingDeps(t), shop.id, plusDays(END, 7));
    a = await accountRow(t, shop.id);
    assert.equal(a.state, 'suspended');
    assert.equal(a.failed_attempts, 5);
    assert.equal(a.next_action_at?.toISOString(), plusDays(plusDays(END, 7), 30).toISOString());

    const charges = await chargeRows(t, shop.id);
    assert.equal(charges.length, 5, 'one charge row per attempt (day 0, 1, 3, 5, 7)');
    assert.ok(charges.every((c) => c.status === 'failed' && c.failure_code === 'declined'));
    assert.equal(new Set(charges.map((c) => c.idempotency_key)).size, 5, 'each attempt is its own intent');

    const actions = await auditActions(shop.id);
    assert.equal(actions.filter((x) => x === 'billing.charge_declined').length, 5);
    assert.ok(actions.includes('billing.suspended'));

    // AC-L5: 30 days suspended → CANCELED.
    await processDueAccount(billingDeps(t), shop.id, plusDays(END, 37));
    a = await accountRow(t, shop.id);
    assert.equal(a.state, 'canceled');
    assert.equal(a.next_action_at, null);
  });

  it('a success on a retry returns to ACTIVE in the period already entered', async () => {
    const shop = await createTenant(t.db, 'recovers');
    await activate(t, shop.id, plan.id, START, END);
    payment(t).declineNext = 1;
    await processDueAccount(billingDeps(t), shop.id, END);
    assert.equal((await accountRow(t, shop.id)).state, 'past_due');
    await processDueAccount(billingDeps(t), shop.id, plusDays(END, 1));
    const a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active');
    assert.equal(a.failed_attempts, 0);
    assert.equal(a.current_period_start.toISOString(), END.toISOString());
  });

  it('no card on file: the renewal is a decline without calling the provider', async () => {
    const shop = await createTenant(t.db, 'nocard');
    await activate(t, shop.id, plan.id, START, END);
    await setAccount(t, shop.id, { paymentMethodRef: null });
    const calls = payment(t).calls.length;
    await processDueAccount(billingDeps(t), shop.id, END);
    assert.equal(payment(t).calls.length, calls, 'nothing to charge, so nobody was asked');
    assert.equal((await accountRow(t, shop.id)).state, 'past_due');
    assert.equal((await chargeRows(t, shop.id))[0]?.failure_code, 'no_payment_method');
  });

  it('AC-X3: cancel keeps the paid period, then CANCELED at period end with no charge', async () => {
    const shop = await createTenant(t.db, 'leaving');
    await activate(t, shop.id, plan.id, START, END);
    const r = await cancelAccount(t.db, shop.id, plusDays(START, 3), { type: 'user', userId: null });
    assert.ok(r.ok && r.effectiveAt.toISOString() === END.toISOString());
    assert.equal((await accountRow(t, shop.id)).state, 'active', 'full access until the paid period ends');

    const calls = payment(t).calls.length;
    const due = await processDueAccount(billingDeps(t), shop.id, END);
    assert.deepEqual(due, { kind: 'canceled', reason: 'period_end' });
    assert.equal(payment(t).calls.length, calls, 'a canceled renewal is never charged');
    assert.deepEqual((await auditActions(shop.id)).slice(-2), ['billing.cancel_requested', 'billing.canceled']);
  });

  it('AC-L5 / AC-L6: the trial expires, then paying starts a fresh ACTIVE period today on the chosen plan', async () => {
    const shop = await createTenant(t.db, 'trialist');
    const trialEnd = new Date('2026-02-14T08:00:00.000Z');
    await setAccount(t, shop.id, { currentPeriodStart: new Date('2026-01-15T08:00:00.000Z'), currentPeriodEnd: trialEnd, nextActionAt: trialEnd });

    assert.deepEqual(await processDueAccount(billingDeps(t), shop.id, trialEnd), { kind: 'trial_expired' });
    assert.equal((await accountRow(t, shop.id)).state, 'trial_expired');

    await attachPaymentMethod(t.db, shop.id, {
      provider: 'fake-payment', paymentMethodRef: 'tok_new', label: 'Visa ····4242', customerRef: null,
    }, { type: 'operator', name: 'ops-test' });
    const payAt = new Date('2026-02-20T09:00:00.000Z');
    const paid = await startPlan(billingDeps(t), shop.id, plan.code, payAt, { type: 'operator', name: 'ops-test' });
    assert.ok(paid.ok && paid.result.status === 'succeeded', JSON.stringify(paid));
    // A double-run of the same command sends the same key: no second charge, no second period.
    const twice = await startPlan(billingDeps(t), shop.id, plan.code, payAt, { type: 'operator', name: 'ops-test' });
    assert.equal(twice.ok, false, 'already ACTIVE — the second run is refused, not re-charged');

    const a = await accountRow(t, shop.id);
    assert.equal(a.state, 'active');
    assert.equal(a.plan_id, plan.id);
    assert.equal(a.current_period_start.toISOString(), payAt.toISOString());
    assert.equal(a.current_period_end.toISOString(), '2026-03-20T09:00:00.000Z');
    assert.equal((await chargeRows(t, shop.id)).filter((c) => c.kind === 'initial').length, 1);

    // The card itself never entered the audit trail — only the label (§8).
    const attach = await t.db.withSystem(async (tx) => (await tx.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_log WHERE tenant_id = $1 AND action = 'billing.payment_method_attached'`, [shop.id])).rows[0]!);
    assert.equal(attach.detail['label'], 'Visa ····4242');
    assert.ok(!JSON.stringify(attach.detail).includes('tok_new'), 'the token ref stays out of the audit row');
  });

  it('a declined first payment changes nothing but the audit trail', async () => {
    const shop = await createTenant(t.db, 'declinedfirst');
    await setAccount(t, shop.id, { paymentMethodRef: 'tok_bad' });
    payment(t).declineTokens.add('tok_bad');
    const r = await startPlan(billingDeps(t), shop.id, plan.code, new Date('2026-01-20T08:00:00.000Z'), { type: 'operator', name: 'ops' });
    assert.ok(r.ok && r.result.status === 'declined');
    assert.equal((await accountRow(t, shop.id)).state, 'trialing');
  });

  it('startPlan refuses the trial plan, an unknown plan, and a plan change on an ACTIVE account (not built yet)', async () => {
    const shop = await createTenant(t.db, 'refusals');
    const op = { type: 'operator', name: 'ops' } as const;
    assert.deepEqual(await startPlan(billingDeps(t), shop.id, 'trial', START, op), { ok: false, reason: 'trial_plan' });
    assert.deepEqual(await startPlan(billingDeps(t), shop.id, 'nope', START, op), { ok: false, reason: 'unknown_plan' });
    await activate(t, shop.id, plan.id, START, END);
    assert.deepEqual(await startPlan(billingDeps(t), shop.id, 'business', START, op), { ok: false, reason: 'plan_change_not_supported' });
  });

  it('wiring: the worker tick schedules the due step and the billing_renew handler charges it', async () => {
    const shop = await createTenant(t.db, 'wired');
    const renewAt = new Date(clock.now().getTime() - 60_000);
    await activate(t, shop.id, plan.id, new Date(renewAt.getTime() - 30 * DAY), renewAt);
    const before = payment(t).charges.length;

    const enqueued = await scheduleBillingSteps(t.db, t.app.queue, clock.now());
    assert.ok(enqueued >= 1);
    // Scheduling again while the job is queued collapses into the same job.
    await scheduleBillingSteps(t.db, t.app.queue, clock.now());
    await t.app.worker.drain();

    assert.equal(payment(t).charges.length - before, 1);
    assert.equal((await accountRow(t, shop.id)).state, 'active');
    assert.ok((await accountRow(t, shop.id)).current_period_end > clock.now());
  });
});
