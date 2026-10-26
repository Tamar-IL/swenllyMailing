/**
 * Subscription billing — the pure rules (`docs/06-prd-subscription-billing.md` §5.1, §7.3,
 * AC-P3, AC-L1). No database, no provider, no clock: every edge of the state machine and every
 * agora of the VAT split is decided here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatShekels, splitVatInclusive } from '../../src/domain/billing/money.ts';
import { addBillingMonths, anchorDayOf } from '../../src/domain/billing/periods.ts';
import { CardDataRefusedError, assertNoCardData, containsCardNumber, containsLongNumber } from '../../src/domain/billing/cardData.ts';
import {
  decideDueAction, expireTrial, renewalDeclined, renewalSucceeded, requestCancel, startPaidPeriod,
  GRACE_TO_CANCEL_DAYS, RETRY_DAYS, type AccountSnapshot,
} from '../../src/domain/billing/lifecycle.ts';

const DAY = 24 * 3_600_000;
const at = (iso: string) => new Date(iso);
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

describe('billing money (AC-P3): VAT-inclusive split in integer agorot', () => {
  it('splits the proposed plan prices at 18% so that net + VAT is exactly the price', () => {
    for (const gross of [8900, 17900, 34900, 0, 1, 99, 118]) {
      const s = splitVatInclusive(gross, 1800);
      assert.equal(s.netAgorot + s.vatAgorot, gross, `gross ${gross}`);
      assert.ok(Number.isInteger(s.netAgorot) && Number.isInteger(s.vatAgorot));
    }
  });

  it('rounds the net half-up: ₪89.00 at 18% is net ₪75.42 + VAT ₪13.58', () => {
    // 8900 / 1.18 = 7542.37… → 7542
    assert.deepEqual(splitVatInclusive(8900, 1800), { grossAgorot: 8900, netAgorot: 7542, vatAgorot: 1358, vatRateBp: 1800 });
    // 118 / 1.18 = 100 exactly
    assert.equal(splitVatInclusive(118, 1800).netAgorot, 100);
  });

  it('a 0% rate (a VAT-exempt invoicing entity, §11 Q5) puts the whole price in net', () => {
    assert.deepEqual(splitVatInclusive(8900, 0), { grossAgorot: 8900, netAgorot: 8900, vatAgorot: 0, vatRateBp: 0 });
  });

  it('refuses non-integer money and out-of-range rates rather than rounding them silently', () => {
    assert.throws(() => splitVatInclusive(89.5, 1800), RangeError);
    assert.throws(() => splitVatInclusive(-1, 1800), RangeError);
    assert.throws(() => splitVatInclusive(100, 18.5), RangeError);
    assert.throws(() => splitVatInclusive(100, 10_001), RangeError);
  });

  it('formats agorot for display', () => {
    assert.equal(formatShekels(8900), '89.00');
    assert.equal(formatShekels(1358), '13.58');
    assert.equal(formatShekels(5), '0.05');
  });
});

describe('billing periods (§5.1): the anniversary is a day-of-month, clamped', () => {
  // 10:00 Asia/Jerusalem in winter (UTC+2) and summer (UTC+3).
  it('renews on the same local day and time next month', () => {
    const start = at('2026-01-15T08:00:00.000Z'); // 10:00 local, Jan 15
    assert.equal(addBillingMonths(start, 15).toISOString(), '2026-02-15T08:00:00.000Z');
  });

  it('a 31st anniversary renews on Feb 28, then returns to Mar 31 — it does not drift', () => {
    const jan31 = at('2026-01-31T08:00:00.000Z');
    const feb = addBillingMonths(jan31, 31);
    assert.equal(feb.toISOString(), '2026-02-28T08:00:00.000Z');
    const mar = addBillingMonths(feb, 31);
    assert.equal(mar.toISOString(), '2026-03-31T07:00:00.000Z', 'Mar 31 10:00 local is UTC+3 after the DST switch');
  });

  it('keeps the LOCAL time of day across the daylight-saving change', () => {
    const mar1 = at('2026-03-01T08:00:00.000Z'); // 10:00 IST (UTC+2)
    assert.equal(addBillingMonths(mar1, 1).toISOString(), '2026-04-01T07:00:00.000Z'); // 10:00 IDT (UTC+3)
  });

  it('crosses the year boundary', () => {
    assert.equal(addBillingMonths(at('2026-12-10T08:00:00.000Z'), 10).toISOString(), '2027-01-10T08:00:00.000Z');
  });

  it('reads the anchor day in Asia/Jerusalem, not UTC', () => {
    // 23:30 UTC on Jan 14 is already 01:30 on Jan 15 in Israel.
    assert.equal(anchorDayOf(at('2026-01-14T23:30:00.000Z')), 15);
  });
});

function snapshot(o: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    state: 'active',
    currentPeriodStart: at('2026-01-15T08:00:00.000Z'),
    currentPeriodEnd: at('2026-02-15T08:00:00.000Z'),
    anchorDay: 15, cancelAtPeriodEnd: false, failedAttempts: 0,
    pastDueSince: null, suspendedAt: null, trialExpiredAt: null, hasPaymentMethod: true,
    ...o,
  };
}

describe('billing lifecycle (§5.1): what is due, and when', () => {
  it('ACTIVE before the period ends: nothing due', () => {
    assert.deepEqual(decideDueAction(snapshot(), at('2026-02-15T07:59:59.000Z')), { kind: 'none' });
  });

  it('ACTIVE at period end: charge the NEXT period, attempt 0', () => {
    const due = decideDueAction(snapshot(), at('2026-02-15T08:00:00.000Z'));
    assert.equal(due.kind, 'charge_renewal');
    if (due.kind !== 'charge_renewal') return;
    assert.equal(due.attempt, 0);
    assert.equal(due.period.start.toISOString(), '2026-02-15T08:00:00.000Z');
    assert.equal(due.period.end.toISOString(), '2026-03-15T08:00:00.000Z');
  });

  it('ACTIVE at period end with cancel_at_period_end: cancel, never charge (AC-X3)', () => {
    assert.deepEqual(
      decideDueAction(snapshot({ cancelAtPeriodEnd: true }), at('2026-02-15T08:00:00.000Z')),
      { kind: 'cancel', reason: 'period_end' });
  });

  it('AC-L1: a declined renewal enters PAST_DUE in the NEW period, then retries on days 1/3/5/7, then suspends', () => {
    let a = snapshot();
    const renewalAt = at('2026-02-15T08:00:00.000Z');
    const due0 = decideDueAction(a, renewalAt);
    assert.equal(due0.kind, 'charge_renewal');
    if (due0.kind !== 'charge_renewal') return;

    let patch = renewalDeclined(a, due0.period, renewalAt);
    assert.equal(patch.state, 'past_due');
    assert.equal(patch.currentPeriodStart?.toISOString(), renewalAt.toISOString(), 'the quota resets on the anniversary even while past due');
    assert.equal(patch.nextActionAt?.toISOString(), plusDays(renewalAt, 1).toISOString());
    a = { ...a, ...patch, state: 'past_due', failedAttempts: patch.failedAttempts!, pastDueSince: patch.pastDueSince! };

    for (const [i, day] of RETRY_DAYS.entries()) {
      assert.deepEqual(decideDueAction(a, plusDays(renewalAt, day - 0.01)), { kind: 'none' }, `not before day ${day}`);
      const due = decideDueAction(a, plusDays(renewalAt, day));
      assert.equal(due.kind, 'charge_renewal', `a retry is due on day ${day}`);
      if (due.kind !== 'charge_renewal') return;
      assert.equal(due.attempt, i + 1);
      assert.equal(due.period.start.toISOString(), renewalAt.toISOString(), 'retries charge the same period');
      patch = renewalDeclined(a, due.period, plusDays(renewalAt, day));
      a = { ...a, ...patch, state: patch.state!, failedAttempts: patch.failedAttempts! } as AccountSnapshot;
    }
    assert.equal(a.state, 'suspended', 'the day-7 decline suspends');
    assert.equal(a.failedAttempts, 5);
    assert.equal(patch.nextActionAt?.toISOString(), plusDays(plusDays(renewalAt, 7), GRACE_TO_CANCEL_DAYS).toISOString());
  });

  it('a success during the retries returns to ACTIVE with retry state cleared and the period kept', () => {
    const period = { start: at('2026-02-15T08:00:00.000Z'), end: at('2026-03-15T08:00:00.000Z') };
    const patch = renewalSucceeded(period);
    assert.equal(patch.state, 'active');
    assert.equal(patch.failedAttempts, 0);
    assert.equal(patch.pastDueSince, null);
    assert.equal(patch.nextActionAt?.toISOString(), period.end.toISOString());
  });

  it('TRIALING expires at trial end; TRIAL_EXPIRED cancels 30 days later (AC-L5)', () => {
    const trial = snapshot({ state: 'trialing', anchorDay: null, hasPaymentMethod: false });
    assert.deepEqual(decideDueAction(trial, at('2026-02-15T07:00:00.000Z')), { kind: 'none' });
    assert.deepEqual(decideDueAction(trial, at('2026-02-15T08:00:00.000Z')), { kind: 'expire_trial' });

    const expiredAt = at('2026-02-15T08:00:00.000Z');
    const patch = expireTrial(expiredAt);
    assert.equal(patch.state, 'trial_expired');
    const expired = snapshot({ state: 'trial_expired', trialExpiredAt: expiredAt });
    assert.deepEqual(decideDueAction(expired, plusDays(expiredAt, 29)), { kind: 'none' });
    assert.deepEqual(decideDueAction(expired, plusDays(expiredAt, 30)), { kind: 'cancel', reason: 'trial_expired_timeout' });
  });

  it('SUSPENDED cancels after 30 days (AC-L5); CANCELED is terminal for the scheduler', () => {
    const suspendedAt = at('2026-02-22T08:00:00.000Z');
    const s = snapshot({ state: 'suspended', suspendedAt, failedAttempts: 5 });
    assert.deepEqual(decideDueAction(s, plusDays(suspendedAt, 30)), { kind: 'cancel', reason: 'suspended_timeout' });
    assert.deepEqual(decideDueAction(snapshot({ state: 'canceled' }), at('2030-01-01T00:00:00.000Z')), { kind: 'none' });
  });

  it('cancel (AC-X3): ACTIVE keeps its paid period; a trial or unpaid state ends now; twice is refused', () => {
    const now = at('2026-01-20T08:00:00.000Z');
    const active = requestCancel(snapshot(), now);
    assert.ok(active.ok);
    if (active.ok) {
      assert.equal(active.effectiveAt.toISOString(), '2026-02-15T08:00:00.000Z');
      assert.equal(active.patch.cancelAtPeriodEnd, true);
      assert.equal(active.patch.state, undefined, 'still ACTIVE until period end');
    }
    const pastDueSince = at('2026-02-15T08:00:00.000Z');
    const pd = requestCancel(snapshot({ state: 'past_due', failedAttempts: 1, pastDueSince }), now);
    assert.ok(pd.ok);
    if (pd.ok) {
      assert.equal(pd.patch.state, undefined, 'PAST_DUE keeps access through the grace window (§5.2)');
      assert.equal(pd.patch.cancelAtPeriodEnd, true);
      assert.equal(pd.effectiveAt.toISOString(), plusDays(pastDueSince, 7).toISOString());
    }
    for (const state of ['trialing', 'trial_expired', 'suspended'] as const) {
      const r = requestCancel(snapshot({ state }), now);
      assert.ok(r.ok && r.patch.state === 'canceled' && r.effectiveAt === now, state);
    }
    assert.deepEqual(requestCancel(snapshot({ state: 'canceled' }), now), { ok: false, reason: 'already_canceled' });
    assert.deepEqual(requestCancel(snapshot({ cancelAtPeriodEnd: true }), now), { ok: false, reason: 'already_canceled' });
  });

  it('PAST_DUE + canceled: no more retries — CANCELED when the grace window ends', () => {
    const since = at('2026-02-15T08:00:00.000Z');
    const a = snapshot({ state: 'past_due', failedAttempts: 1, pastDueSince: since, currentPeriodStart: since, cancelAtPeriodEnd: true });
    assert.deepEqual(decideDueAction(a, plusDays(since, 1)), { kind: 'none' }, 'the day-1 retry is NOT charged');
    assert.deepEqual(decideDueAction(a, plusDays(since, 7)), { kind: 'cancel', reason: 'period_end' });
  });

  it('SF-2: retries count from pastDueSince — a renewal that ran days late still gets the full grace', () => {
    // The scheduler was down: the renewal for a period that started Feb 15 only ran on Feb 25.
    const periodStart = at('2026-02-15T08:00:00.000Z');
    const ranAt = at('2026-02-25T08:00:00.000Z');
    const a0 = snapshot({ currentPeriodEnd: periodStart, currentPeriodStart: at('2026-01-15T08:00:00.000Z') });
    const patch = renewalDeclined(a0, { start: periodStart, end: at('2026-03-15T08:00:00.000Z') }, ranAt);
    assert.equal(patch.nextActionAt?.toISOString(), plusDays(ranAt, 1).toISOString());
    const a1 = { ...a0, ...patch, state: 'past_due', failedAttempts: 1, pastDueSince: ranAt } as AccountSnapshot;
    assert.deepEqual(decideDueAction(a1, ranAt), { kind: 'none' }, 'not immediately due just because the period is old');
    assert.equal(decideDueAction(a1, plusDays(ranAt, 1)).kind, 'charge_renewal');
  });

  it('a first payment starts a fresh period today and moves the anniversary to today', () => {
    const now = at('2026-01-31T08:00:00.000Z');
    const patch = startPaidPeriod(now, anchorDayOf(now));
    assert.equal(patch.state, 'active');
    assert.equal(patch.anchorDay, 31);
    assert.equal(patch.currentPeriodEnd?.toISOString(), '2026-02-28T08:00:00.000Z');
  });
});

describe('billing card-data guard (§8, AppSec M1)', () => {
  it('flags card numbers however they are typed, in a payment-method reference', () => {
    for (const v of ['4111111111111111', '4111 1111 1111 1111', '4111-1111-1111-1111', '4111.1111.1111.1111',
      '4111111111111111/12/29', 'card 4111111111111111', '4111 1111 1111 1111 ', '5555555555554444', '378282246310005',
      '41111111111111111234']) {
      assert.ok(containsCardNumber(v), v);
    }
  });

  it('KNOWN LIMIT, chosen: a PAN with a 3-digit CVV glued on (19 digits, no separator) is not caught in a token', () => {
    // A 13–19-digit run is tested only as itself, to keep a random numeric token's false-positive
    // rate at ~1 in 10 rather than ~1 in 3 (cardData.ts header). Free-text fields still refuse it.
    assert.equal(containsCardNumber('4111111111111111123'), false);
    assert.ok(containsLongNumber('4111111111111111123'));
  });

  it('does not flag tokens, short numbers, or long numbers that fail Luhn', () => {
    for (const v of ['tok_9f8e7d6c', 'Visa ····4242', '123456', '4111111111111112', 'cust_42', '2026-10-25']) {
      assert.equal(containsCardNumber(v), false, v);
    }
  });

  it('free text refuses ANY run of 13+ digits, Luhn or not', () => {
    assert.ok(containsLongNumber('dana 4111111111111112'));
    assert.equal(containsLongNumber('dana #1234'), false);
    assert.throws(() => assertNoCardData({ freeText: { label: 'x 1234 5678 9012 3456' } }), CardDataRefusedError);
    assert.doesNotThrow(() => assertNoCardData({ paymentMethodRef: 'tok_1', freeText: { label: 'Visa ····4242' } }));
  });
});
