/**
 * apps/api/src/domain/billing/lifecycle.ts — the account state machine (§5.1), as PURE functions.
 *
 * Every rule about WHEN an account moves lives here and nowhere else, so the whole diagram is
 * unit-testable without a database or a provider (`test/unit/billing-lifecycle.test.ts`). The
 * database side (`account.ts`, `renewal.ts`) only loads a snapshot, asks this file what to do, and
 * writes the patch it gets back.
 *
 *   TRIALING ──(trial ends, unpaid)──▶ TRIAL_EXPIRED ──(30 days)──▶ CANCELED
 *   ACTIVE ──(renewal declined)──▶ PAST_DUE ──(retries d1/d3/d5/d7 declined)──▶ SUSPENDED ──(30 days)──▶ CANCELED
 *   ACTIVE ──(period end, cancel_at_period_end)──▶ CANCELED
 *   any payable state ──(charge succeeds)──▶ ACTIVE
 *
 * RETRIES COUNT FROM WHEN THE ACCOUNT BECAME PAST DUE (`pastDueSince`), not from the period start:
 * after scheduler downtime the renewal can run days late, and anchoring on the period start would
 * make every retry already "due" — four ticks, no real grace, suspended (code review SF-2).
 *
 * PAST_DUE keeps the NEW period. At the renewal date the account enters the period it is being
 * charged for (service continues through the 7-day grace, §5.2), so the quota resets on the
 * anniversary as promised (§5.3) and a success during grace changes nothing but the state.
 */
import { addBillingMonths, addDays, anchorDayOf } from './periods.ts';

export type BillingState = 'trialing' | 'trial_expired' | 'active' | 'past_due' | 'suspended' | 'canceled';

export type AccountSnapshot = {
  state: BillingState;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  anchorDay: number | null;
  cancelAtPeriodEnd: boolean;
  failedAttempts: number;
  pastDueSince: Date | null;
  suspendedAt: Date | null;
  trialExpiredAt: Date | null;
  hasPaymentMethod: boolean;
};

/** §5.1: retries on days 1, 3, 5 and 7 after the failed renewal (day 0 = the renewal date). */
export const RETRY_DAYS = [1, 3, 5, 7] as const;
/** §5.1: SUSPENDED and TRIAL_EXPIRED each become CANCELED after this many days. */
export const GRACE_TO_CANCEL_DAYS = 30;
/** §5.1 / AC-L4: a CANCELED account's data is kept this long for reactivation. */
export const CANCELED_RETENTION_DAYS = 90;

/** States in which broadcasts may be sent (§5.2's first row). */
export const SENDING_STATES: readonly BillingState[] = ['trialing', 'active', 'past_due'];
/** States in which new files may be uploaded (§5.2). */
export const UPLOAD_STATES: readonly BillingState[] = ['trialing', 'active', 'past_due'];
/** States in which payment is owed and a successful charge returns the account to ACTIVE (AC-L6). */
export const PAYABLE_STATES: readonly BillingState[] = ['trialing', 'trial_expired', 'past_due', 'suspended', 'canceled'];

export type DueAction =
  | { kind: 'none' }
  | { kind: 'expire_trial' }
  | { kind: 'cancel'; reason: 'period_end' | 'suspended_timeout' | 'trial_expired_timeout' }
  /** Charge for `period`. `attempt` 0 is the renewal date itself; 1..4 are the §5.1 retries. */
  | { kind: 'charge_renewal'; period: { start: Date; end: Date }; attempt: number };

/** What the scheduler must do for this account at `now`, if anything. */
export function decideDueAction(a: AccountSnapshot, now: Date): DueAction {
  switch (a.state) {
    case 'trialing':
      return now >= a.currentPeriodEnd ? { kind: 'expire_trial' } : { kind: 'none' };
    case 'trial_expired':
      return a.trialExpiredAt && now >= addDays(a.trialExpiredAt, GRACE_TO_CANCEL_DAYS)
        ? { kind: 'cancel', reason: 'trial_expired_timeout' } : { kind: 'none' };
    case 'suspended':
      return a.suspendedAt && now >= addDays(a.suspendedAt, GRACE_TO_CANCEL_DAYS)
        ? { kind: 'cancel', reason: 'suspended_timeout' } : { kind: 'none' };
    case 'active': {
      if (now < a.currentPeriodEnd) return { kind: 'none' };
      if (a.cancelAtPeriodEnd) return { kind: 'cancel', reason: 'period_end' };
      const anchor = a.anchorDay ?? anchorDayOf(a.currentPeriodStart);
      return {
        kind: 'charge_renewal', attempt: 0,
        period: { start: a.currentPeriodEnd, end: addBillingMonths(a.currentPeriodEnd, anchor) },
      };
    }
    case 'past_due': {
      const base = a.pastDueSince ?? a.currentPeriodStart;
      // Canceled while past due (§5.1): no more charges; access lasts through the grace window
      // (the instant the day-7 retry would have suspended it), then CANCELED.
      if (a.cancelAtPeriodEnd) {
        return now >= addDays(base, RETRY_DAYS[RETRY_DAYS.length - 1]!)
          ? { kind: 'cancel', reason: 'period_end' } : { kind: 'none' };
      }
      const retryIndex = a.failedAttempts - 1; // failedAttempts ≥ 1 in PAST_DUE
      const day = RETRY_DAYS[retryIndex];
      if (day === undefined) return { kind: 'none' }; // unreachable: the 5th decline suspends
      if (now < addDays(base, day)) return { kind: 'none' };
      return { kind: 'charge_renewal', attempt: a.failedAttempts, period: { start: a.currentPeriodStart, end: a.currentPeriodEnd } };
    }
    case 'canceled':
      return { kind: 'none' };
  }
}

/** The columns a transition writes. `undefined` = leave as is. */
export type AccountPatch = {
  state?: BillingState;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  anchorDay?: number;
  cancelAtPeriodEnd?: boolean;
  failedAttempts?: number;
  pastDueSince?: Date | null;
  suspendedAt?: Date | null;
  trialExpiredAt?: Date | null;
  canceledAt?: Date | null;
  nextActionAt: Date | null;
};

export function expireTrial(now: Date): AccountPatch {
  return { state: 'trial_expired', trialExpiredAt: now, nextActionAt: addDays(now, GRACE_TO_CANCEL_DAYS) };
}

export function cancelNow(now: Date): AccountPatch {
  return { state: 'canceled', canceledAt: now, cancelAtPeriodEnd: false, nextActionAt: null };
}

/** A renewal (or retry) succeeded: ACTIVE in `period`, retry state cleared. */
export function renewalSucceeded(period: { start: Date; end: Date }): AccountPatch {
  return {
    state: 'active', currentPeriodStart: period.start, currentPeriodEnd: period.end,
    failedAttempts: 0, pastDueSince: null, suspendedAt: null, nextActionAt: period.end,
  };
}

/**
 * A renewal (or retry) was declined. Attempt 0 enters PAST_DUE *in the new period*; a decline of
 * the last retry (day 7) suspends.
 */
export function renewalDeclined(
  a: AccountSnapshot, period: { start: Date; end: Date }, now: Date,
): AccountPatch {
  const failedAttempts = a.failedAttempts + 1;
  const nextRetryDay = RETRY_DAYS[failedAttempts - 1];
  if (nextRetryDay === undefined) {
    return {
      state: 'suspended', failedAttempts, suspendedAt: now,
      nextActionAt: addDays(now, GRACE_TO_CANCEL_DAYS),
    };
  }
  const pastDueSince = a.pastDueSince ?? now;
  return {
    state: 'past_due', currentPeriodStart: period.start, currentPeriodEnd: period.end,
    failedAttempts, pastDueSince,
    nextActionAt: addDays(pastDueSince, nextRetryDay),
  };
}

/**
 * A charge taken outside the renewal schedule — the first payment after a trial, or "pay now"
 * from TRIAL_EXPIRED / SUSPENDED / CANCELED (AC-L6) — succeeded. A fresh period starts NOW and the
 * anniversary moves to today (§5.1: "the date of the first paid charge").
 */
export function startPaidPeriod(now: Date, anchorDay: number): AccountPatch {
  const end = addBillingMonths(now, anchorDay);
  return {
    state: 'active', currentPeriodStart: now, currentPeriodEnd: end, anchorDay,
    cancelAtPeriodEnd: false, failedAttempts: 0, pastDueSince: null, suspendedAt: null,
    trialExpiredAt: null, canceledAt: null, nextActionAt: end,
  };
}

export type CancelOutcome =
  | { ok: true; patch: AccountPatch; effectiveAt: Date }
  | { ok: false; reason: 'already_canceled' };

/**
 * The owner asked to cancel (§5.1, AC-X3). ACTIVE keeps everything it paid for until period end.
 * PAST_DUE gets the same flag: no more charges, access through the grace window, then CANCELED
 * (§5.2 — service continues through grace). A TRIAL and the never-paid states end now — there is
 * nothing paid for to keep. (Consumer-law timing is pending legal review, §11 Q7: an immediate-with-refund
 * variant is a second branch here, not a redesign.)
 */
export function requestCancel(a: AccountSnapshot, now: Date): CancelOutcome {
  if (a.state === 'canceled' || (a.state === 'active' && a.cancelAtPeriodEnd)) return { ok: false, reason: 'already_canceled' };
  if (a.state === 'active') {
    return { ok: true, effectiveAt: a.currentPeriodEnd, patch: { cancelAtPeriodEnd: true, nextActionAt: a.currentPeriodEnd } };
  }
  if (a.state === 'past_due') {
    if (a.cancelAtPeriodEnd) return { ok: false, reason: 'already_canceled' };
    const graceEnd = addDays(a.pastDueSince ?? a.currentPeriodStart, RETRY_DAYS[RETRY_DAYS.length - 1]!);
    return { ok: true, effectiveAt: graceEnd, patch: { cancelAtPeriodEnd: true, nextActionAt: graceEnd } };
  }
  return { ok: true, effectiveAt: now, patch: cancelNow(now) };
}
