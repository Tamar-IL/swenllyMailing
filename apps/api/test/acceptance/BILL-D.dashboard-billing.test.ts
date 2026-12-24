/**
 * BILL-D — the owner's billing surface over HTTP (`docs/06-prd-subscription-billing.md` AC-BD1,
 * AC-BD2, AC-X3): `GET /api/billing` shows plan, state, next charge and usage; `POST
 * /api/billing/cancel` cancels at period end. The payment-method reference never leaves the
 * server — only its label (§8).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, composeBroadcast, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { BILLING_ON, activate, insertPlan, setAccount } from '../helpers/billing.ts';

type View = {
  enabled: boolean; state: string; plan: { code: string; priceAgorot: number };
  nextCharge: { at: string; amountAgorot: number; isRetry: boolean } | null; cancelAtPeriodEnd: boolean;
  paymentMethodLabel: string | null; hasPaymentMethod: boolean;
  usage: { sends: { used: number; limit: number }; activeSubscribers: { count: number; limit: number; ceiling: number } };
};

describe('BILL-D: GET /api/billing and POST /api/billing/cancel (billing ON)', () => {
  let t: TestApp; let shop: TestTenant; let rival: TestTenant; let session: Session; let rivalSession: Session;
  const start = new Date(Date.now() - 24 * 3_600_000);
  const end = new Date(Date.now() + 29 * 24 * 3_600_000);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'bill-d', env: { ...BILLING_ON } });
    const plan = await insertPlan(t, { priceAgorot: 17900, periodBroadcastSends: 50, maxActiveSubscribers: 20 });
    shop = await createTenant(t.db, 'shop');
    rival = await createTenant(t.db, 'rival');
    await configureSender(t.db, shop.id);
    await activate(t, shop.id, plan.id, start, end);
    await t.db.withSystem((tx) => tx.query(
      `UPDATE billing_accounts SET payment_method_label = 'Visa ····4242' WHERE tenant_id = $1`, [shop.id]));
    await subscribeAndConfirm(t, shop, 'a@shop.example', 'bd-a');
    await subscribeAndConfirm(t, shop, 'b@shop.example', 'bd-b');
    await composeBroadcast(t, shop.id);
    await t.app.worker.drain();
    session = await signIn(t, shop);
    rivalSession = await signIn(t, rival);
  });
  after(async () => { await t?.drop(); });

  it('AC-BD1: shows plan, state, next charge and usage against the limits', async () => {
    const res = await api<View>(t, session, 'GET', '/api/billing');
    assert.equal(res.status, 200);
    const v = res.body;
    assert.equal(v.enabled, true);
    assert.equal(v.state, 'active');
    assert.equal(v.plan.priceAgorot, 17900);
    assert.deepEqual(v.nextCharge, { at: end.toISOString(), amountAgorot: 17900, isRetry: false });
    assert.deepEqual(v.usage.sends, { used: 2, sent: 2, reserved: 0, limit: 50 });
    assert.deepEqual(v.usage.activeSubscribers, { count: 2, limit: 20, ceiling: 22 });
    assert.equal(v.paymentMethodLabel, 'Visa ····4242');
    assert.equal(v.hasPaymentMethod, true);
    assert.ok(!JSON.stringify(v).includes('tok_good'), 'the payment-method reference never leaves the server (§8)');
  });

  it('AC-BD2: another tenant sees only its own account (its trial), never this one', async () => {
    const res = await api<View>(t, rivalSession, 'GET', '/api/billing');
    assert.equal(res.status, 200);
    assert.equal(res.body.state, 'trialing');
    assert.equal(res.body.plan.code, 'trial');
    assert.deepEqual(res.body.usage.sends, { used: 0, sent: 0, reserved: 0, limit: 2500 });
  });

  it('AC-X3: cancel needs an explicit confirm, then takes effect at period end with access kept', async () => {
    const unconfirmed = await api(t, session, 'POST', '/api/billing/cancel', {});
    assert.equal(unconfirmed.status, 400);

    const res = await api<{ ok: boolean; effectiveAt: string }>(t, session, 'POST', '/api/billing/cancel', { confirm: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, effectiveAt: end.toISOString() });

    const after = await api<View>(t, session, 'GET', '/api/billing');
    assert.equal(after.body.state, 'active', 'paid-for access continues until the period ends');
    assert.equal(after.body.cancelAtPeriodEnd, true);
    assert.equal(after.body.nextCharge, null, 'a canceling account shows no next charge');

    const audit = await t.db.withSystem(async (tx) => (await tx.query<{ actor_type: string; actor_user_id: string | null }>(
      `SELECT actor_type::text AS actor_type, actor_user_id FROM audit_log
        WHERE tenant_id = $1 AND action = 'billing.cancel_requested'`, [shop.id])).rows);
    assert.deepEqual(audit, [{ actor_type: 'user', actor_user_id: session.userId }], 'AC-A1: who canceled, by which channel');
  });

  it('a second cancel reports already-canceled once the account is CANCELED', async () => {
    await setAccount(t, shop.id, { state: 'canceled', canceledAt: new Date(), nextActionAt: null });
    const res = await api<{ ok: boolean; reason: string }>(t, session, 'POST', '/api/billing/cancel', { confirm: true });
    assert.deepEqual(res.body, { ok: false, reason: 'already_canceled' });
  });
});
