/**
 * apps/api/src/domain/billing/money.ts — agorot arithmetic (`docs/06-prd-subscription-billing.md`
 * §7.3, AC-P3).
 *
 * Money is integer agorot, end to end — never a float, never a decimal string until display.
 * Prices are stored VAT-INCLUSIVE (§4: the number the customer is shown is the number they pay),
 * so the split runs backwards from the gross:
 *
 *     net = round_half_up(gross / (1 + rate))      VAT = gross − net
 *
 * which makes `net + VAT === gross` true by construction (AC-P3), whatever the rounding does.
 * The rate is basis points (1800 = 18%) so it is an integer too; `BILLING_VAT_RATE_BP` sets it —
 * configuration, not code (§4).
 */

export type VatSplit = { grossAgorot: number; netAgorot: number; vatAgorot: number; vatRateBp: number };

export function splitVatInclusive(grossAgorot: number, vatRateBp: number): VatSplit {
  if (!Number.isInteger(grossAgorot) || grossAgorot < 0) {
    throw new RangeError(`gross must be a non-negative integer number of agorot, got ${grossAgorot}`);
  }
  if (!Number.isInteger(vatRateBp) || vatRateBp < 0 || vatRateBp > 10_000) {
    throw new RangeError(`VAT rate must be an integer number of basis points in 0..10000, got ${vatRateBp}`);
  }
  // Integer-only round-half-up of gross * 10000 / (10000 + rate): no float ever touches money.
  const denominator = 10_000 + vatRateBp;
  const netAgorot = Math.floor((grossAgorot * 10_000 * 2 + denominator) / (denominator * 2));
  return { grossAgorot, netAgorot, vatAgorot: grossAgorot - netAgorot, vatRateBp };
}

/** `8900` → `"89.00"`. Display only; never parsed back. */
export function formatShekels(agorot: number): string {
  const sign = agorot < 0 ? '-' : '';
  const abs = Math.abs(agorot);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
