/**
 * apps/api/src/domain/billing/renewal.ts — moving money, and moving accounts (§5.1, §7.3).
 *
 * THE CHARGE IS THREE STEPS, AND ONLY THE MIDDLE ONE TALKS TO THE PROVIDER:
 *
 *   1. (tx) lock the account, decide, and write a `pending` charge row under an idempotency key
 *      derived from WHAT is being paid for — never from a timestamp of this run. A re-run of the
 *      same intent computes the same key, finds the same row, and re-sends the same key.
 *   2. call `PaymentPort.charge` with that key — OUTSIDE any transaction, so a slow provider never
 *      holds a row lock (the reasoning `tenant/provision.ts` gives for its own network call).
 *   3. (tx) lock the account again, check it is still the account we decided on, settle the charge
 *      row and apply the lifecycle patch — together, so a settled charge without its state change
 *      (or the reverse) is not a reachable state.
 *
 * EVERY WRITE HERE RUNS ON THE SYSTEM POOL (`db.withSystem`), keyed by a tenant id the caller took
 * from the session or the job — never on swenlly_app, which may only READ billing (AppSec H1:
 * a bug in any tenant-scoped route must not be able to make an account paid or approved).
 *
 * THE KEY NAMES THE INTENT AND THE CARD: what is being paid for, which attempt, and a fingerprint
 * of the payment method. Re-running the same intent with the same card re-uses the key (and the
 * stored result — a declined key is never re-sent); attaching a NEW card is a new intent, so the
 * new card is actually tried (code review M1: a decline used to poison the key for good).
 *
 * A crash between 1 and 3 leaves a `pending` row; the next run re-sends its key and the provider's
 * idempotency returns the first result instead of charging again (AC-C2). A provider OUTAGE throws
 * out of step 2 — the job retries, and an outage is never counted as a failed attempt against the
 * customer (only a decline is).
 */
import { createHash } from 'node:crypto';
import type { Db, Tx } from '../../db/pool.ts';
import type { PaymentPort, ChargeResult } from '../../ports/payment.ts';
import { enqueue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import {
  applyPatch, findOfferedPlan, lockTrialReview, requireAccount, type AuditFor, type BillingAccount, type BillingPlan,
} from './account.ts';
import {
  PAYABLE_STATES, cancelNow, decideDueAction, expireTrial, renewalDeclined, renewalSucceeded,
  requestCancel, startPaidPeriod, type AccountPatch,
} from './lifecycle.ts';
import { splitVatInclusive } from './money.ts';
import { anchorDayOf } from './periods.ts';
import { assertNoCardData } from './cardData.ts';

export type BillingDeps = { db: Db; payment: PaymentPort; vatRateBp: number };

/** A short, stable fingerprint of the payment method for idempotency keys — never the ref itself. */
function methodFingerprint(ref: string | null): string {
  return ref ? createHash('sha256').update(ref).digest('hex').slice(0, 16) : 'none';
}

function storedResult(charge: PendingCharge): ChargeResult | null {
  if (charge.status === 'succeeded') return { status: 'succeeded', providerChargeRef: charge.providerChargeRef ?? '' };
  if (charge.status === 'failed') return { status: 'declined', code: charge.failureCode ?? 'declined' };
  return null;
}

type ChargeIntent = {
  key: string;
  kind: 'initial' | 'renewal';
  plan: BillingPlan;
  period: { start: Date; end: Date };
};

type PendingCharge = { id: string; status: 'pending' | 'succeeded' | 'failed'; providerChargeRef: string | null; failureCode: string | null };

async function openCharge(tx: Tx, account: BillingAccount, intent: ChargeIntent, provider: string, vatRateBp: number, at: Date): Promise<PendingCharge> {
  const split = splitVatInclusive(intent.plan.priceAgorot, vatRateBp);
  await tx.query(
    `INSERT INTO billing_charges (tenant_id, idempotency_key, kind, plan_id, period_start, period_end,
        amount_agorot, vat_rate_bp, net_agorot, vat_agorot, provider, attempted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [account.tenantId, intent.key, intent.kind, intent.plan.id, intent.period.start, intent.period.end,
     split.grossAgorot, split.vatRateBp, split.netAgorot, split.vatAgorot, provider, at]);
  const r = await tx.query<{ id: string; status: PendingCharge['status']; provider_charge_ref: string | null; failure_code: string | null }>(
    `SELECT id, status, provider_charge_ref, failure_code FROM billing_charges WHERE idempotency_key = $1`, [intent.key]);
  const row = r.rows[0]!;
  return { id: row.id, status: row.status, providerChargeRef: row.provider_charge_ref, failureCode: row.failure_code };
}

async function settleCharge(tx: Tx, chargeId: string, result: ChargeResult, at: Date): Promise<void> {
  await tx.query(
    `UPDATE billing_charges SET status = $2, provider_charge_ref = $3, failure_code = $4, settled_at = $5
      WHERE id = $1 AND status = 'pending'`,
    [chargeId, result.status === 'succeeded' ? 'succeeded' : 'failed',
     result.status === 'succeeded' ? result.providerChargeRef : null,
     result.status === 'declined' ? result.code.slice(0, 100) : null, at]);
}

function chargeAudit(result: ChargeResult, intent: ChargeIntent, actor: AuditFor['actor']): AuditFor {
  return {
    action: result.status === 'succeeded' ? 'billing.charge_succeeded' : 'billing.charge_declined',
    actor,
    detail: {
      chargeKind: intent.kind, plan: intent.plan.code, amountAgorot: intent.plan.priceAgorot,
      periodStart: intent.period.start.toISOString(), periodEnd: intent.period.end.toISOString(),
      ...(result.status === 'succeeded' ? { providerChargeRef: result.providerChargeRef } : { code: result.code }),
    },
  };
}

/** The same snapshot, still? Step 3 refuses to apply a decision taken on a different one. */
function sameSnapshot(a: BillingAccount, b: BillingAccount): boolean {
  return a.state === b.state && a.failedAttempts === b.failedAttempts
    && a.currentPeriodStart.getTime() === b.currentPeriodStart.getTime()
    && a.plan.id === b.plan.id;
}

type ChargeFlowOutcome = { charged: false; reason: 'nothing_due' | 'stale' } | { charged: true; result: ChargeResult };

/**
 * Steps 1-3 for one intent. `decide` runs under the step-1 lock and returns the intent (or null);
 * `onResult` maps the provider's answer to the lifecycle patch step 3 applies.
 */
async function runChargeFlow(
  deps: BillingDeps, tenantId: string, at: Date, actor: AuditFor['actor'],
  decide: (tx: Tx, account: BillingAccount) => Promise<ChargeIntent | null>,
  onResult: (account: BillingAccount, intent: ChargeIntent, result: ChargeResult) => { patch: AccountPatch | null; planId?: string },
): Promise<ChargeFlowOutcome> {
  // Step 1.
  const opened = await deps.db.withSystem(async (tx) => {
    const account = await requireAccount(tx, tenantId, { forUpdate: true });
    const intent = await decide(tx, account);
    if (!intent) return null;
    const charge = await openCharge(tx, account, intent, deps.payment.provider, deps.vatRateBp, at);
    // An intent already settled (same attempt, same card) is answered from the ledger — a declined
    // key is never re-sent, and a succeeded one never charges twice. No card on file is a decline
    // we can state without asking anyone (§5.1: same dunning path as a refused card).
    const known: ChargeResult | null = storedResult(charge)
      ?? (account.paymentMethodRef ? null : { status: 'declined', code: 'no_payment_method' });
    if (known) {
      if (charge.status === 'pending') await settleCharge(tx, charge.id, known, at);
      await applyResult(tx, account, intent, known);
      return { done: known } as const;
    }
    return { account, intent, charge, paymentMethodRef: account.paymentMethodRef!, customerRef: account.providerCustomerRef } as const;
  });
  if (!opened) return { charged: false, reason: 'nothing_due' };
  if ('done' in opened) return { charged: true, result: opened.done };

  // Step 2. Outside any transaction. A `pending` row from a crashed earlier run is re-sent with
  // its original key, and the provider's idempotency returns the first answer.
  const result = await deps.payment.charge({
    customerRef: opened.customerRef, paymentMethodRef: opened.paymentMethodRef,
    amountAgorot: opened.intent.plan.priceAgorot, currency: 'ILS', idempotencyKey: opened.intent.key,
    description: `Swenlly — ${opened.intent.plan.nameHe}`,
  });

  // Step 3.
  return deps.db.withSystem(async (tx) => {
    const account = await requireAccount(tx, tenantId, { forUpdate: true });
    await settleCharge(tx, opened.charge.id, result, at);
    if (!sameSnapshot(account, opened.account)) {
      // Someone else moved the account between steps 1 and 3 (an operator, a concurrent run). The
      // charge row is settled — the evidence is kept — but no second state change is applied. If
      // money MOVED, say so: reconciliation (§7.3) and support must see an unapplied payment.
      if (result.status === 'succeeded') {
        await audit(tx, {
          tenantId, action: 'billing.charge_unapplied', decision: 'noop', actorType: 'system',
          subjectType: 'billing_account', subjectId: tenantId,
          detail: { providerChargeRef: result.providerChargeRef, plan: opened.intent.plan.code,
            stateAtCharge: opened.account.state, stateNow: account.state },
        });
      }
      return { charged: false, reason: 'stale' } as const;
    }
    await applyResult(tx, account, opened.intent, result);
    return { charged: true, result } as const;
  });

  async function applyResult(tx: Tx, account: BillingAccount, intent: ChargeIntent, r: ChargeResult): Promise<void> {
    const { patch, planId } = onResult(account, intent, r);
    if (patch) {
      await applyPatch(tx, account, patch, chargeAudit(r, intent, actor), planId ? { planId } : {});
      return;
    }
    await audit(tx, {
      tenantId, action: r.status === 'succeeded' ? 'billing.charge_succeeded' : 'billing.charge_declined',
      decision: r.status === 'succeeded' ? 'accepted' : 'denied', actorType: 'system',
      subjectType: 'billing_account', subjectId: tenantId,
      detail: { plan: intent.plan.code, ...(r.status === 'declined' ? { code: r.code } : {}),
        ...(actor.type === 'operator' ? { operator: actor.name } : {}) },
    });
  }
}

export type DueOutcome =
  | { kind: 'none' }
  | { kind: 'trial_expired' }
  | { kind: 'canceled'; reason: string }
  | { kind: 'charged'; result: ChargeResult }
  | { kind: 'stale' };

/**
 * The scheduler's per-account step (the `billing_renew` job): whatever `decideDueAction` says is
 * due at `at` — expire a trial, cancel after a grace period, or charge a renewal / retry.
 */
export async function processDueAccount(deps: BillingDeps, tenantId: string, at: Date): Promise<DueOutcome> {
  const simple = await deps.db.withSystem(async (tx) => {
    const account = await requireAccount(tx, tenantId, { forUpdate: true });
    const action = decideDueAction(account, at);
    if (action.kind === 'expire_trial') {
      await applyPatch(tx, account, expireTrial(at), { action: 'billing.trial_expired', actor: { type: 'system' } });
      return { kind: 'trial_expired' } as const;
    }
    if (action.kind === 'cancel') {
      await applyPatch(tx, account, cancelNow(at), { action: 'billing.canceled', actor: { type: 'system' }, detail: { reason: action.reason } });
      return { kind: 'canceled', reason: action.reason } as const;
    }
    if (action.kind === 'none') {
      // Nothing due, yet the scheduler found `next_action_at` in the past — a hand-edited row, or
      // a rule change since it was written. Push it a day out so the tick does not re-enqueue this
      // account forever; the next real step re-derives the true instant when it runs.
      if (account.nextActionAt && account.nextActionAt <= at && account.state !== 'canceled') {
        await tx.query(`UPDATE billing_accounts SET next_action_at = $2 WHERE tenant_id = $1`,
          [tenantId, new Date(at.getTime() + 24 * 3_600_000)]);
      }
      return { kind: 'none' } as const;
    }
    return null; // a charge — handled below, outside this transaction
  });
  if (simple) return simple;

  const flow = await runChargeFlow(
    deps, tenantId, at, { type: 'system' },
    async (_tx, account) => {
      const action = decideDueAction(account, at);
      if (action.kind !== 'charge_renewal') return null;
      return {
        key: `renewal:${tenantId}:${action.period.start.toISOString()}:${action.attempt}:${methodFingerprint(account.paymentMethodRef)}`,
        kind: 'renewal', plan: account.plan, period: action.period,
      };
    },
    (account, intent, result) => ({
      patch: result.status === 'succeeded'
        ? renewalSucceeded(intent.period)
        : renewalDeclined(account, intent.period, at),
    }),
  );
  if (!flow.charged) return flow.reason === 'stale' ? { kind: 'stale' } : { kind: 'none' };
  if (flow.result.status === 'declined') {
    // The 5th decline suspends — record it under its own action too, so "when was this account
    // suspended and why" is one audit query, not an inference from a decline count.
    await deps.db.withSystem(async (tx) => {
      const account = await requireAccount(tx, tenantId);
      if (account.state === 'suspended' && account.suspendedAt?.getTime() === at.getTime()) {
        await audit(tx, {
          tenantId, action: 'billing.suspended', decision: 'accepted', actorType: 'system',
          subjectType: 'billing_account', subjectId: tenantId,
          detail: { failedAttempts: account.failedAttempts },
        });
      }
    });
  }
  return { kind: 'charged', result: flow.result };
}

export type StartPlanOutcome =
  | { ok: true; result: ChargeResult }
  | { ok: false; reason: 'unknown_plan' | 'trial_plan' | 'not_payable' | 'plan_change_not_supported' | 'stale' };

/**
 * Pay now (AC-L6): the first payment after a trial, or reactivation from TRIAL_EXPIRED /
 * SUSPENDED / CANCELED, onto `planCode`. A success starts a fresh period today; a decline changes
 * nothing but the audit trail. From PAST_DUE it pays the period already owed (same plan only).
 *
 * The idempotency key names the account's CURRENT situation (its state and the instant it entered
 * it), so an operator re-running the same command — or a double-clicked button later — sends the
 * same key and cannot charge twice for one reactivation.
 */
export async function startPlan(
  deps: BillingDeps, tenantId: string, planCode: string, at: Date, actor: AuditFor['actor'],
): Promise<StartPlanOutcome> {
  const precheck = await deps.db.withSystem(async (tx) => {
    const plan = await findOfferedPlan(tx, planCode);
    if (!plan) return { ok: false, reason: 'unknown_plan' } as const;
    if (plan.isTrial) return { ok: false, reason: 'trial_plan' } as const;
    const account = await requireAccount(tx, tenantId);
    if (account.state === 'active') return { ok: false, reason: 'plan_change_not_supported' } as const;
    if (account.state === 'past_due' && account.plan.id !== plan.id) return { ok: false, reason: 'plan_change_not_supported' } as const;
    if (!PAYABLE_STATES.includes(account.state)) return { ok: false, reason: 'not_payable' } as const;
    return { ok: true, plan } as const;
  });
  if (!precheck.ok) return precheck;
  const plan = precheck.plan;

  const flow = await runChargeFlow(
    deps, tenantId, at, actor,
    async (_tx, account) => {
      if (account.state === 'past_due') {
        return {
          key: `renewal:${tenantId}:${account.currentPeriodStart.toISOString()}:${account.failedAttempts}:${methodFingerprint(account.paymentMethodRef)}`,
          kind: 'renewal', plan: account.plan,
          period: { start: account.currentPeriodStart, end: account.currentPeriodEnd },
        };
      }
      if (!PAYABLE_STATES.includes(account.state)) return null;
      const since = account.canceledAt ?? account.suspendedAt ?? account.trialExpiredAt ?? account.currentPeriodStart;
      const anchor = anchorDayOf(at);
      const period = startPaidPeriod(at, anchor);
      return {
        key: `initial:${tenantId}:${account.state}:${since.toISOString()}:${plan.id}:${methodFingerprint(account.paymentMethodRef)}`,
        kind: 'initial', plan, period: { start: period.currentPeriodStart!, end: period.currentPeriodEnd! },
      };
    },
    (account, intent, result) => {
      // From PAST_DUE a pay-now IS a dunning attempt: a decline counts (so the next scheduled retry
      // is a genuinely new attempt, not a replay of this one), a success ends the dunning.
      if (account.state === 'past_due') {
        return { patch: result.status === 'succeeded' ? renewalSucceeded(intent.period) : renewalDeclined(account, intent.period, at) };
      }
      if (result.status !== 'succeeded') return { patch: null };
      return { patch: startPaidPeriod(intent.period.start, anchorDayOf(intent.period.start)), planId: plan.id };
    },
  );
  // `stale`: the account moved while the provider was answering. Money may have moved (the
  // `billing.charge_unapplied` audit row says so); the operator must check status before retrying.
  if (!flow.charged) return { ok: false, reason: flow.reason === 'stale' ? 'stale' : 'not_payable' };
  if (flow.result.status === 'succeeded') {
    await deps.db.withSystem(async (tx) => {
      await releaseWaiting(tx, tenantId, false, at);
      await audit(tx, {
        tenantId, action: 'billing.plan_started', decision: 'accepted',
        actorType: actor.type === 'user' ? 'user' : 'system',
        actorUserId: actor.type === 'user' ? actor.userId : null,
        subjectType: 'billing_account', subjectId: tenantId,
        detail: { plan: plan.code, ...(actor.type === 'operator' ? { operator: actor.name } : {}) },
      });
    });
  }
  return { ok: true, result: flow.result };
}

export type CancelResult =
  | { ok: true; effectiveAt: Date }
  | { ok: false; reason: 'already_canceled' };

/**
 * The owner (or an operator on their behalf, AC-X5) asked to cancel (AC-X3). Takes the `Db`, not a
 * transaction, so the write is on the system pool by construction (see the file header).
 */
export async function cancelAccount(db: Db, tenantId: string, at: Date, actor: AuditFor['actor']): Promise<CancelResult> {
  return db.withSystem((tx) => cancelOn(tx, tenantId, at, actor));
}

async function cancelOn(tx: Tx, tenantId: string, at: Date, actor: AuditFor['actor']): Promise<CancelResult> {
  const account = await requireAccount(tx, tenantId, { forUpdate: true });
  const outcome = requestCancel(account, at);
  if (!outcome.ok) return outcome;
  await applyPatch(tx, account, outcome.patch, {
    action: outcome.patch.state === 'canceled' ? 'billing.canceled' : 'billing.cancel_requested',
    actor, detail: { effectiveAt: outcome.effectiveAt.toISOString() },
  });
  return { ok: true, effectiveAt: outcome.effectiveAt };
}

/**
 * Attach the token a provider returned from its hosted page or virtual terminal (§6.4 phone
 * payment). Only the reference and a display label are stored — never card data (§8).
 */
export async function attachPaymentMethod(
  db: Db, tenantId: string,
  method: { provider: string; paymentMethodRef: string; label: string | null; customerRef: string | null },
  actor: AuditFor['actor'],
): Promise<void> {
  return db.withSystem((tx) => attachOn(tx, tenantId, method, actor));
}

async function attachOn(
  tx: Tx, tenantId: string,
  method: { provider: string; paymentMethodRef: string; label: string | null; customerRef: string | null },
  actor: AuditFor['actor'],
): Promise<void> {
  assertNoCardData({
    paymentMethodRef: method.paymentMethodRef,
    freeText: { label: method.label, customerRef: method.customerRef, ...(actor.type === 'operator' ? { operator: actor.name } : {}) },
  });
  const account = await requireAccount(tx, tenantId, { forUpdate: true });
  await tx.query(
    `UPDATE billing_accounts SET payment_provider = $2, payment_method_ref = $3,
            payment_method_label = $4, provider_customer_ref = $5
      WHERE tenant_id = $1`,
    [tenantId, method.provider, method.paymentMethodRef, method.label, method.customerRef]);
  await audit(tx, {
    tenantId, action: 'billing.payment_method_attached', decision: 'accepted',
    actorType: actor.type === 'user' ? 'user' : 'system',
    actorUserId: actor.type === 'user' ? actor.userId : null,
    subjectType: 'billing_account', subjectId: tenantId,
    // The label ("Visa ····1234") is what a person reads; the ref itself stays out of the audit.
    detail: { provider: method.provider, label: method.label, state: account.state,
      ...(actor.type === 'operator' ? { operator: actor.name } : {}) },
  });
}

/** §5.4: an operator lets a trial account send (after looking at who they are). */
export async function approveTrialSends(db: Db, tenantId: string, operator: string, at: Date): Promise<void> {
  assertNoCardData({ freeText: { operator } });
  await db.withSystem((tx) => approveOn(tx, tenantId, operator, at));
}

const releaseWaiting = (tx: Tx, tenantId: string, approved: boolean, at: Date) =>
  enqueue(tx, { now: () => at, epochMs: () => at.getTime(), sleep: async () => {} },
    { kind: 'release_held_imports', tenantId, payload: { approved }, idempotencyKey: `release-held:${tenantId}` });

async function approveOn(tx: Tx, tenantId: string, operator: string, at: Date): Promise<void> {
  await lockTrialReview(tx, tenantId);
  const changed = await tx.query(
    `UPDATE billing_accounts SET sends_approved_at = $2, sends_approved_by = $3
      WHERE tenant_id = $1 AND sends_approved_at IS NULL`,
    [tenantId, at, operator]);
  // What the owner already clicked goes on by itself, and they are told.
  if ((changed.rowCount ?? 0) > 0) await releaseWaiting(tx, tenantId, true, at);
  await audit(tx, {
    tenantId, action: 'billing.sends_approved', decision: 'accepted', actorType: 'system',
    subjectType: 'billing_account', subjectId: tenantId, detail: { operator },
  });
}
