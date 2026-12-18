/**
 * apps/api/src/domain/assistant/piiDetect.ts — finds recipient-identifying data in free text (INV-AI-2, doc 20 section 6.3).
 *
 * Pure. Used by the PII gate (owner chat) and the egress tripwire (everything about to leave). Finds email addresses, phone
 * numbers (Israeli and international), 9-digit identity numbers and payment-card numbers, after normalising what an owner
 * can type to dodge a naive regex: fullwidth and Arabic-Indic digits, zero-width characters, "at"/"dot" spellings are NOT
 * guessed (a false positive costs a diverted turn; a miss costs the invariant, so the digit and @ forms are strict and wide).
 */
export type PiiKind = 'email' | 'phone' | 'id' | 'card';
export type PiiSpan = { kind: PiiKind; start: number; end: number };

const ZERO_WIDTH = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad]/g;

/** Maps each char of `s` to ASCII where it is a digit or an @-like sign, keeping length so spans index the original. */
export function normalise(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    let r = ch;
    if (c >= 0x0660 && c <= 0x0669) r = String(c - 0x0660);          // Arabic-Indic
    else if (c >= 0x06f0 && c <= 0x06f9) r = String(c - 0x06f0);     // Extended Arabic-Indic
    else if (c >= 0xff10 && c <= 0xff19) r = String(c - 0xff10);     // fullwidth
    else if (c === 0xff20 || c === 0xfe6b) r = '@';
    else if (ZERO_WIDTH.test(ch)) r = '\u0000';
    ZERO_WIDTH.lastIndex = 0;
    out += r.length === ch.length ? r : r + ' '.repeat(ch.length - r.length);
  }
  return out;
}

const luhn = (digits: string): boolean => {
  let sum = 0; let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
};

/** Israeli identity-number check digit. */
const idOk = (d: string): boolean => {
  if (d.length !== 9) return false;
  let s = 0;
  for (let i = 0; i < 9; i++) { let v = (d.charCodeAt(i) - 48) * (i % 2 === 0 ? 1 : 2); if (v > 9) v -= 9; s += v; }
  return s % 10 === 0;
};

export function detectPii(text: string): PiiSpan[] {
  const n = normalise(text).replace(/\u0000/g, ' ');
  const spans: PiiSpan[] = [];
  const taken = (a: number, b: number): boolean => spans.some((s) => a < s.end && b > s.start);
  // Emails: wide on purpose. Anything of the shape x@y with a dot or not in y.
  for (const m of n.matchAll(/[^\s<>"'(),;:\u05be]+@[^\s<>"'(),;]+/g)) spans.push({ kind: 'email', start: m.index!, end: m.index! + m[0].length });
  // Digit runs separated by space, dash, dot or parenthesis: candidate numbers.
  for (const m of n.matchAll(/\+?\(?\d[\d\s().\-]{5,}\d/g)) {
    const a = m.index!; const b = a + m[0].length;
    if (taken(a, b)) continue;
    const digits = m[0].replace(/\D/g, '');
    const plus = m[0].startsWith('+');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) { spans.push({ kind: 'card', start: a, end: b }); continue; }
    if (digits.length === 9 && !/^0[2-9]/.test(digits) && idOk(digits)) { spans.push({ kind: 'id', start: a, end: b }); continue; }
    if (plus || /^0\d{8,9}$/.test(digits) || /^972\d{8,9}$/.test(digits) || (digits.length >= 9 && digits.length <= 15 && /^0/.test(digits))) {
      spans.push({ kind: 'phone', start: a, end: b }); continue;
    }
    if (digits.length === 9 || digits.length >= 13) spans.push({ kind: digits.length === 9 ? 'id' : 'card', start: a, end: b });
  }
  return spans.sort((x, y) => x.start - y.start);
}

export const hasPii = (text: string): boolean => detectPii(text).length > 0;
