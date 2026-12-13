/**
 * apps/api/src/ports/payment.ts — the payment-provider seam (`docs/06-prd-subscription-billing.md`
 * §7.1). Provider-agnostic by the same rule as `ports/types.ts`: a UPAY field name or response
 * code that reaches this file is a design bug.
 *
 * WHAT THE PROVIDER OWNS, AND WHAT WE OWN. The provider charges a saved payment method and keeps
 * the card; Swenlly owns everything else — the plan, the period, the retry schedule, the quota
 * (§7.1: "we own the subscription logic"). So the port is deliberately narrow: charge a token we
 * were handed earlier, idempotently. Saving a card happens on the provider's own hosted page or
 * virtual terminal (§6.4), and the only thing that crosses back is an opaque token reference and
 * a display label (§8: no card data in Swenlly systems, ever).
 *
 * IDEMPOTENCY IS PART OF THE CONTRACT (§7.3, AC-C2). The caller passes the same `idempotencyKey`
 * for a retry of the SAME attempt (a crashed job re-running); an adapter must forward it to the
 * provider's own idempotency mechanism, or — if the provider has none — look the key up before
 * charging. An adapter that cannot guarantee this must not be wired.
 */

export type ChargeRequest = {
  customerRef: string | null;
  paymentMethodRef: string;
  amountAgorot: number;
  currency: 'ILS';
  idempotencyKey: string;
  /** Shown on the customer's statement / provider dashboard. No PII beyond the tenant's name. */
  description: string;
};

export type ChargeResult =
  | { status: 'succeeded'; providerChargeRef: string }
  /**
   * A DECLINE, not an outage: the card was refused (insufficient funds, expired, blocked). This is
   * what moves an account into PAST_DUE. `code` is a short machine string the adapter normalizes
   * (`declined`, `expired_card`, …) — never the provider's raw message, which can carry PII.
   */
  | { status: 'declined'; code: string };

export interface PaymentPort {
  readonly provider: string;
  /**
   * Charge a saved payment method. Resolves with a decline as a VALUE; THROWS a `ProviderError`
   * (`lib/errors.ts`) for an outage, a timeout or a malformed response — the job layer retries
   * those without counting them as a failed attempt against the customer.
   */
  charge(req: ChargeRequest): Promise<ChargeResult>;
}
