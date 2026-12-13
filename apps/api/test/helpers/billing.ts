/**
 * Test helpers for subscription billing (`docs/06-prd-subscription-billing.md`).
 *
 * The billing suites run with `BILLING_ENABLED=true` (the pre-billing suites pin it off — see
 * `testEnv`). Limits in the shipped plans are in the thousands, so the suites put a tenant on a
 * deliberately TINY plan to make the arithmetic legible: the mechanism (a locked reservation
 * against a period quota) is scale-free, the same reasoning RT3-05 gives for its tiny upload quota.
 *
 * Plans are append-only and neither application role may INSERT one (a new price is a migration),
 * so `insertPlan` uses the OWNER role, the same role migrations run as. Moving an account into a
 * state uses the SYSTEM pool, which holds UPDATE on the DUAL-class `billing_accounts`.
 */
import pg from 'pg';
import { url } from './db.ts';
import type { TestApp } from './app.ts';
import type { FakePayment } from '../../src/adapters/fakes/fakePayment.ts';
import type { BillingDeps } from '../../src/domain/billing/renewal.ts';

export const BILLING_ON = { BILLING_ENABLED: 'true' } as const;

export const payment = (t: TestApp): FakePayment => t.app.ports.payment as FakePayment;

export const billingDeps = (t: TestApp): BillingDeps => ({
  db: t.db, payment: t.app.ports.payment, vatRateBp: t.config.billing.vatRateBp,
});

let planSeq = 0;

export type PlanSpec = {
  priceAgorot?: number;
  maxActiveSubscribers?: number;
  periodBroadcastSends?: number;
  dailyBroadcastSends?: number | null;
  storageBytes?: number;
};

/** Insert a non-trial plan with tiny limits; returns its id and code. */
export async function insertPlan(t: TestApp, spec: PlanSpec = {}): Promise<{ id: string; code: string }> {
  const code = `tiny${++planSeq}${process.pid % 1000}`;
  const owner = new pg.Client({ connectionString: url('swenlly_owner', t.database) });
  await owner.connect();
  try {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO billing_plans (code, version, name_he, price_agorot, max_active_subscribers,
          period_broadcast_sends, daily_broadcast_sends, storage_bytes, is_trial, trial_days)
       VALUES ($1, 1, 'בדיקה', $2, $3, $4, $5, $6, false, NULL) RETURNING id`,
      [code, spec.priceAgorot ?? 8900, spec.maxActiveSubscribers ?? 10, spec.periodBroadcastSends ?? 5,
       spec.dailyBroadcastSends ?? null, spec.storageBytes ?? 1024 * 1024]);
    return { id: r.rows[0]!.id, code };
  } finally {
    await owner.end();
  }
}

export type AccountOverrides = Partial<{
  state: string;
  planId: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  anchorDay: number | null;
  failedAttempts: number;
  pastDueSince: Date | null;
  suspendedAt: Date | null;
  trialExpiredAt: Date | null;
  canceledAt: Date | null;
  nextActionAt: Date | null;
  sendsApprovedAt: Date | null;
  paymentMethodRef: string | null;
  cancelAtPeriodEnd: boolean;
}>;

const COLUMN: Record<keyof AccountOverrides, string> = {
  state: 'state', planId: 'plan_id', currentPeriodStart: 'current_period_start',
  currentPeriodEnd: 'current_period_end', anchorDay: 'anchor_day', failedAttempts: 'failed_attempts',
  pastDueSince: 'past_due_since', suspendedAt: 'suspended_at', trialExpiredAt: 'trial_expired_at',
  canceledAt: 'canceled_at', nextActionAt: 'next_action_at', sendsApprovedAt: 'sends_approved_at',
  paymentMethodRef: 'payment_method_ref', cancelAtPeriodEnd: 'cancel_at_period_end',
};

/** Put an account into an exact shape (the fixture side of the state machine). */
export async function setAccount(t: TestApp, tenantId: string, o: AccountOverrides): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [tenantId];
  for (const [k, column] of Object.entries(COLUMN) as [keyof AccountOverrides, string][]) {
    if (o[k] === undefined) continue;
    values.push(o[k]);
    sets.push(k === 'state' ? `state = $${values.length}::billing_state` : `${column} = $${values.length}`);
  }
  if ('paymentMethodRef' in o) {
    values.push(o.paymentMethodRef === null ? null : 'fake-payment');
    sets.push(`payment_provider = $${values.length}`);
  }
  await t.db.withSystem((tx) => tx.query(`UPDATE billing_accounts SET ${sets.join(', ')} WHERE tenant_id = $1`, values));
}

/** An ACTIVE paid account on `planId`, in a period that started at `start`, with a card on file. */
export async function activate(t: TestApp, tenantId: string, planId: string, start: Date, end: Date): Promise<void> {
  await setAccount(t, tenantId, {
    state: 'active', planId, currentPeriodStart: start, currentPeriodEnd: end,
    anchorDay: null, failedAttempts: 0, nextActionAt: end, paymentMethodRef: 'tok_good',
  });
}

export type AccountRow = {
  state: string; plan_id: string; current_period_start: Date; current_period_end: Date;
  failed_attempts: number; next_action_at: Date | null; cancel_at_period_end: boolean;
  suspended_at: Date | null; canceled_at: Date | null; trial_expired_at: Date | null;
};

export const accountRow = (t: TestApp, tenantId: string): Promise<AccountRow> =>
  t.db.withSystem(async (tx) => (await tx.query<AccountRow>(
    `SELECT state::text AS state, plan_id, current_period_start, current_period_end, failed_attempts,
            next_action_at, cancel_at_period_end, suspended_at, canceled_at, trial_expired_at
       FROM billing_accounts WHERE tenant_id = $1`, [tenantId])).rows[0]!);

export type ChargeRow = {
  kind: string; status: string; amount_agorot: number; net_agorot: number; vat_agorot: number;
  vat_rate_bp: number; failure_code: string | null; idempotency_key: string;
};

export const chargeRows = (t: TestApp, tenantId: string): Promise<ChargeRow[]> =>
  t.db.withSystem(async (tx) => (await tx.query<ChargeRow>(
    `SELECT kind, status, amount_agorot, net_agorot, vat_agorot, vat_rate_bp, failure_code, idempotency_key
       FROM billing_charges WHERE tenant_id = $1 ORDER BY attempted_at, created_at`, [tenantId])).rows);
