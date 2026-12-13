/**
 * apps/api/src/domain/billing/cardData.ts — the "no card data, ever" guard (§8).
 *
 * Swenlly stores a provider TOKEN and a display label, never a card number. A person pasting the
 * wrong thing into a support console is the realistic way a PAN gets in, so every free-text value
 * that reaches a billing write passes through `assertNoCardData` — in the domain, not just the CLI,
 * so a future dashboard form cannot skip it. (Migration 0300's label CHECK is the last line behind
 * this.)
 *
 * Two strengths, because the fields differ:
 *
 *   - FREE TEXT (a label, a customer reference, an operator name) has no business holding a long
 *     number at all: any run of 13+ digits — through spaces, dots or hyphens — is refused.
 *   - A PAYMENT-METHOD REFERENCE may legitimately be numeric (some providers' tokens are), so it is
 *     refused only when a 13–19-digit run passes the Luhn check, or — for a run too long to be a
 *     card — when its leading 13–19 digits do (a PAN with a CVV or expiry pasted after it). A false positive is a visible
 *     refusal, never a silent store — the safe direction. Once the UPAY adapter exists, its own
 *     token-format check is the precise rule and this stays as the backstop.
 */
import { AppError } from '../../lib/errors.ts';

export class CardDataRefusedError extends AppError {
  constructor(field: string) {
    super('card_data_refused',
      `${field} looks like it contains a card number. Never enter card data in Swenlly (§8): `
      + "enter the card in the payment provider's own page or virtual terminal, and use the token it returns.",
      { field });
  }
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const digitRuns = (value: string): string[] =>
  (value.match(/\d(?:[ .-]?\d)*/g) ?? []).map((run) => run.replace(/\D/g, ''));

/** A payment-method reference: Luhn-valid 13–19-digit run, or such a run's leading digits. */
export function containsCardNumber(value: string): boolean {
  for (const digits of digitRuns(value)) {
    if (digits.length < 13) continue;
    // A whole 13–19-digit run is tested as itself only (a random numeric token passes Luhn ~1 in
    // 10). Only a run too long to BE a card is searched for one at its start (a PAN + CVV/expiry).
    if (digits.length <= 19) { if (luhnValid(digits)) return true; continue; }
    for (let len = 13; len <= 19; len++) {
      if (luhnValid(digits.slice(0, len))) return true;
    }
  }
  return false;
}

/** Free text: any run of 13 or more digits at all. */
export function containsLongNumber(value: string): boolean {
  return digitRuns(value).some((digits) => digits.length >= 13);
}

export function assertNoCardData(input: {
  paymentMethodRef?: string | null;
  freeText?: Record<string, string | null | undefined>;
}): void {
  if (input.paymentMethodRef && containsCardNumber(input.paymentMethodRef)) {
    throw new CardDataRefusedError('paymentMethodRef');
  }
  for (const [field, value] of Object.entries(input.freeText ?? {})) {
    if (value && containsLongNumber(value)) throw new CardDataRefusedError(field);
  }
}
