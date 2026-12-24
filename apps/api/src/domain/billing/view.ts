/**
 * apps/api/src/domain/billing/view.ts — what the owner's dashboard shows about billing (AC-BD1):
 * the plan, the state, the next charge, and usage against every limit.
 *
 * Read-only and tenant-scoped (it runs inside `withTenant`, so RLS bounds it to the caller's own
 * account — AC-BD2). Never returns the payment-method REFERENCE, only its display label (§8).
 */
import type { Tx } from '../../db/pool.ts';
import { activeSubscriberCount, loadAccount, sendsHandedOverInPeriod, sendsUsedInPeriod, subscriberHardCeiling } from './account.ts';
import type { BillingState } from './lifecycle.ts';

export type BillingView = {
  state: BillingState;
  plan: { code: string; nameHe: string; priceAgorot: number; isTrial: boolean };
  period: { start: string; end: string };
  /** When the account will next be charged, or null (trial, canceling, canceled, suspended). */
  /** `isRetry`: PAST_DUE — this is the next dunning retry, not the regular renewal date. */
  nextCharge: { at: string; amountAgorot: number; isRetry: boolean } | null;
  cancelAtPeriodEnd: boolean;
  paymentMethodLabel: string | null;
  hasPaymentMethod: boolean;
  trialSendsApproved: boolean | null;
  usage: {
    /** `used` counts what the limit counts: already handed over (`sent`) and held for messages on their way (`reserved`). */
    sends: { used: number; sent: number; reserved: number; limit: number };
    activeSubscribers: { count: number; limit: number; ceiling: number };
    storage: { limitBytes: number };
  };
};

export async function readBillingView(tx: Tx, tenantId: string): Promise<BillingView | null> {
  const a = await loadAccount(tx, tenantId);
  if (!a) return null;
  const used = await sendsUsedInPeriod(tx, tenantId, a.currentPeriodStart);
  const sent = Math.min(used, await sendsHandedOverInPeriod(tx, tenantId, a.currentPeriodStart));
  const active = await activeSubscriberCount(tx, tenantId);
  const willCharge = (a.state === 'active' || a.state === 'past_due') && !a.cancelAtPeriodEnd;
  return {
    state: a.state,
    plan: { code: a.plan.code, nameHe: a.plan.nameHe, priceAgorot: a.plan.priceAgorot, isTrial: a.plan.isTrial },
    period: { start: a.currentPeriodStart.toISOString(), end: a.currentPeriodEnd.toISOString() },
    nextCharge: willCharge && a.nextActionAt
      ? { at: a.nextActionAt.toISOString(), amountAgorot: a.plan.priceAgorot, isRetry: a.state === 'past_due' } : null,
    cancelAtPeriodEnd: a.cancelAtPeriodEnd,
    paymentMethodLabel: a.paymentMethodLabel,
    hasPaymentMethod: a.hasPaymentMethod,
    trialSendsApproved: a.state === 'trialing' ? a.sendsApprovedAt !== null : null,
    usage: {
      sends: { used, sent, reserved: used - sent, limit: a.plan.periodBroadcastSends },
      activeSubscribers: { count: active, limit: a.plan.maxActiveSubscribers, ceiling: subscriberHardCeiling(a.plan) },
      storage: { limitBytes: a.plan.storageBytes },
    },
  };
}
