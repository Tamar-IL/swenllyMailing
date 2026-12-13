/**
 * apps/api/src/adapters/fakes/fakePayment.ts — the deterministic payment provider.
 *
 * Models exactly the two properties the billing domain rests on, so the acceptance tests exercise
 * them for real rather than mocking them away:
 *
 *   1. IDEMPOTENCY (AC-C2). A repeated `idempotencyKey` returns the FIRST result and moves no money
 *      a second time — the property a real provider's idempotency header gives us.
 *   2. DECLINES vs OUTAGES. A token listed in `declineTokens` (or the next `declineNext` calls) is
 *      declined as a value; `outageNext` calls throw a `TransientError`, which must NOT count as a
 *      failed attempt against the customer.
 *
 * `charges` is the ledger a test asserts on: one entry per money movement, never per call.
 */
import type { ChargeRequest, ChargeResult, PaymentPort } from '../../ports/payment.ts';
import { TransientError } from '../../lib/errors.ts';

export type FakePayment = PaymentPort & {
  /** Every charge that actually moved money (succeeded), in order. */
  charges: (ChargeRequest & { providerChargeRef: string })[];
  /** Every call, including declines and idempotent replays. */
  calls: ChargeRequest[];
  declineTokens: Set<string>;
  declineNext: number;
  outageNext: number;
};

export function createFakePayment(): FakePayment {
  const results = new Map<string, ChargeResult>();
  let seq = 0;
  const fake: FakePayment = {
    provider: 'fake-payment',
    charges: [],
    calls: [],
    declineTokens: new Set<string>(),
    declineNext: 0,
    outageNext: 0,

    async charge(req: ChargeRequest): Promise<ChargeResult> {
      fake.calls.push(req);
      const seen = results.get(req.idempotencyKey);
      if (seen) return seen;
      if (fake.outageNext > 0) {
        fake.outageNext--;
        throw new TransientError('fake-payment', 'simulated provider outage');
      }
      let result: ChargeResult;
      if (fake.declineNext > 0 || fake.declineTokens.has(req.paymentMethodRef)) {
        if (fake.declineNext > 0) fake.declineNext--;
        result = { status: 'declined', code: 'declined' };
      } else {
        seq += 1;
        const providerChargeRef = `fake-charge-${seq}`;
        fake.charges.push({ ...req, providerChargeRef });
        result = { status: 'succeeded', providerChargeRef };
      }
      results.set(req.idempotencyKey, result);
      return result;
    },
  };
  return fake;
}
