/**
 * apps/api/src/domain/assistant/piiDetect.ts — finds recipient-identifying data in free text (INV-AI-2, doc 20 section 6.3).
 *
 * Pure. Used by the PII gate (owner chat) and the egress tripwire (everything about to leave). Finds email addresses, phone
 * numbers (Israeli and international), 9-digit identity numbers and payment-card numbers. The detectors over-capture on
 * purpose (a false positive costs a diverted turn; a miss costs the invariant), so the text is first reduced to a canonical
 * form that dodges cannot get around:
 *
 *  - every Unicode decimal digit (`\p{Nd}`, including astral ones such as mathematical digits) becomes an ASCII digit; so do
 *    circled, superscript and keycap digits (NFKC to ASCII);
 *  - every dash class (`\p{Pd}`, U+2212, U+2011, maqaf U+05BE, and the middle-dot family) becomes `-`; `/`, `\`, `_` and `|`
 *    also become `-` (separators a person types inside a phone number); a `,` directly between two digits does too;
 *  - zero-width, format, combining and control characters are dropped, so they cannot split a number or an address;
 *  - the spelled-out @ and dot forms of doc 20 section 6.3 become `@` and `.`: spaced `@`, `(at)`, `[at]`, `{at}`, `%40`,
 *    HTML entities, ` at ` followed by a dotted domain, `dot` / `נקודה`, and `שטרודל`.
 *
 * The canonical string can be shorter than the input (dropped characters, astral digits are one unit). Every character of it
 * remembers the start and end offset it came from, so the returned spans always index the ORIGINAL string, and an astral
 * character is never cut in half.
 *
 * Overlap rule (H-2): emails are found first and their characters are masked, then digit candidates are found on the masked
 * string. A digit run that touches an email is therefore trimmed to the part outside it and judged on its own, never dropped.
 *
 * Not covered, by design or for lack of a safe rule: digits spelled as words ("zero five zero"), digits split by letters, a
 * phone number split over several messages, and any image or attachment text.
 */
export type PiiKind = 'email' | 'phone' | 'id' | 'card';
export type PiiSpan = { kind: PiiKind; start: number; end: number };

/** The canonical text plus, per canonical character, the original start and end offsets (null = identical to the input). */
type Norm = { n: string; s: number[] | null; e: number[] | null };

const ASCII_PLAIN = /^[\x20-\x7e\t\n\v\f\r]*$/;
const ASCII_WS = /[\t\n\v\f\r]/;
const DROP = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}]$/u;
const ND = /^\p{Nd}$/u;
const DASH = /^[\p{Pd}\u2212\u2011\u207b\u208b\u2796\u2043\u00b7\u0387\u2022\u2027\u2219\u22c5\u30fb]$/u;
const FULL_STOP = new Set(['\u3002', '\u0589', '\u06d4']);

/** A run of `\p{Nd}` code points is made of blocks of ten starting at a zero, so the value is the distance from the run start. */
function digitValue(cp: number): number {
  let k = 0;
  for (let c = cp - 1; c >= 0 && ND.test(String.fromCodePoint(c)); c--) k++;
  return k % 10;
}

const CHAR_CACHE = new Map<string, string>();
/** What one non-ASCII code point becomes: '' (dropped), or one or more BMP characters. */
function mapChar(ch: string): string {
  const hit = CHAR_CACHE.get(ch);
  if (hit !== undefined) return hit;
  const cp = ch.codePointAt(0)!;
  let r: string;
  if (cp === 0x85) r = ' ';
  else if (DROP.test(ch)) r = '';
  else if (ND.test(ch)) r = String(digitValue(cp));
  else if (DASH.test(ch)) r = '-';
  else if (FULL_STOP.has(ch)) r = '.';
  else {
    const k = ch.normalize('NFKC');
    r = k !== ch && /^[\x20-\x7e]+$/.test(k) ? k : cp > 0xffff ? '\ufffd' : ch;
  }
  if (CHAR_CACHE.size < 5000) CHAR_CACHE.set(ch, r);
  return r;
}

function canonical(text: string): Norm {
  if (ASCII_PLAIN.test(text)) return { n: text, s: null, e: null };
  let n = ''; const s: number[] = []; const e: number[] = []; let i = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    const r = c < 0x80 ? ((c >= 0x20 && c < 0x7f) || ASCII_WS.test(ch) ? ch : '') : mapChar(ch);
    for (let k = 0; k < r.length; k++) { n += r[k]; s.push(i); e.push(i + ch.length); }
    i += ch.length;
  }
  return { n, s, e };
}

/** Replaces each match of `re` (global, never empty) by the single character `to`; the character spans the whole match. */
function rewrite(t: Norm, re: RegExp, to: string): Norm {
  if (t.n.search(re) < 0) return t;
  const S = (i: number): number => (t.s ? t.s[i]! : i);
  const E = (i: number): number => (t.e ? t.e[i]! : i + 1);
  let out = ''; const s: number[] = []; const e: number[] = []; let at = 0;
  const copy = (a: number, b: number): void => { for (let i = a; i < b; i++) { out += t.n[i]; s.push(S(i)); e.push(E(i)); } };
  for (const m of t.n.matchAll(re)) {
    const a = m.index!; const b = a + m[0].length;
    copy(at, a); out += to; s.push(S(a)); e.push(E(b - 1)); at = b;
  }
  copy(at, t.n.length);
  return { n: out, s, e };
}

const LOCAL_END = '[\\p{L}\\p{N}._%+-]';
const DOMAIN_AHEAD = '(?=[\\p{L}\\p{N}][\\p{L}\\p{N}-]*\\.[\\p{L}\\p{N}])';
/** Each rewrite names the substrings (lower case) one of which must be present, so a plain text skips the regex work. */
const REWRITES: readonly (readonly [RegExp, string, readonly string[]])[] = [
  [/%40|&#0*64;|&#x0*40;|&commat;/gi, '@', ['%40', '&#', '&commat;']],
  [/%2e|&#0*46;|&#x0*2e;|&period;/gi, '.', ['%2e', '&#', '&period;']],
  [/\s*[([{<]\s*(?:dot|\.)\s*[)\]}>]\s*/gi, '.', ['dot', '(.)', '[.]', '{.}', '<.>']],
  [/(?<=[\p{L}\p{N}])\s+dot\s+(?=[\p{L}\p{N}])/giu, '.', ['dot']],
  [/(?<=[\p{L}\p{N}])\s*נקודה\s*(?=[\p{L}\p{N}])/gu, '.', ['נקודה']],
  // "at" spelled in brackets or as a word needs a dotted domain after it, so "(at)" or "look at this" in prose stays prose.
  [new RegExp(`\\s*[([{<]\\s*(?:at|@)\\s*[)\\]}>]\\s*${DOMAIN_AHEAD}`, 'giu'), '@', ['at', '@']],
  [/\s*שטרודל\s*/gu, '@', ['שטרודל']],
  [new RegExp(`(?<=${LOCAL_END})\\s+at\\s+${DOMAIN_AHEAD}`, 'giu'), '@', ['at']],
  // A spaced @ ("moshe @ gmail.com", "moshe@ gmail.com"): only with a dotted domain after it, so "a @ b" in prose stays prose.
  [/(?<=[^\s<>"'(),;:@])(?:\s+@\s*|\s*@\s+)(?=[^\s@<>"'(),;]*\.[\p{L}\p{N}])/gu, '@', ['@']],
];

/** The canonical form the detectors run on. Not length-preserving; use `detectPii` for offsets into the original. */
export function normalise(text: string): string { return prepare(text).n; }

function prepare(text: string): Norm {
  const c = canonical(text);
  let t: Norm = { n: c.n.replace(/[/\\_|]/g, '-').replace(/(?<=\d),(?=\d)/g, '-'), s: c.s, e: c.e };
  let low = t.n.toLowerCase();
  for (const [re, to, needs] of REWRITES) {
    if (!needs.some((x) => low.includes(x))) continue;
    const next = rewrite(t, re, to);
    if (next !== t) { t = next; low = t.n.toLowerCase(); }
  }
  return t;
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

const MASK = '\u0001';

export function detectPii(text: string): PiiSpan[] {
  const t = prepare(text);
  const n = t.n;
  const found: PiiSpan[] = [];
  // Emails: wide on purpose. Anything of the shape x@y with a dot or not in y.
  let masked = n;
  for (const m of n.matchAll(/[^\s<>"'(),;:]+@[^\s<>"'(),;]+/g)) {
    const a = m.index!; const b = a + m[0].length;
    found.push({ kind: 'email', start: a, end: b });
    masked = masked.slice(0, a) + MASK.repeat(b - a) + masked.slice(b);
  }
  // Digit runs separated by space, dash, dot or parenthesis: candidate numbers. They are found on the string with the emails
  // masked, so a run that touches an address is cut at its edge and judged on its own (H-2), not dropped.
  for (const m of masked.matchAll(/\+?\(?\d[\d\s().-]{5,}\d/g)) {
    const a = m.index!; const b = a + m[0].length;
    const digits = m[0].replace(/\D/g, '');
    const plus = m[0].startsWith('+');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) { found.push({ kind: 'card', start: a, end: b }); continue; }
    if (digits.length === 9 && !/^0[2-9]/.test(digits) && idOk(digits)) { found.push({ kind: 'id', start: a, end: b }); continue; }
    if (plus || /^0\d{8,9}$/.test(digits) || /^972\d{8,9}$/.test(digits) || (digits.length >= 9 && digits.length <= 15 && /^0/.test(digits))) {
      found.push({ kind: 'phone', start: a, end: b }); continue;
    }
    if (digits.length === 9 || digits.length >= 13) found.push({ kind: digits.length === 9 ? 'id' : 'card', start: a, end: b });
  }
  return found
    .map((f) => ({ kind: f.kind, start: t.s ? t.s[f.start]! : f.start, end: t.e ? t.e[f.end - 1]! : f.end }))
    .sort((x, y) => x.start - y.start);
}

/**
 * Replaces every detected span with `render(kind, original text)` until nothing is detected. One pass is not always enough:
 * a placeholder can become the neighbour that completes an address that the original text did not have ("a@(050-1234567"
 * is no address, "a@⟦טלפון⟧" is). Each round swallows the earlier placeholder into a wider one, so it ends; if it somehow
 * does not within a few rounds the whole text is replaced (fail safe). Returns the final text.
 */
export function redactUntilClean(text: string, render: (kind: PiiKind, original: string) => string): string {
  let cur = text;
  for (let round = 0; round < 6; round++) {
    const spans = detectPii(cur);
    if (spans.length === 0) return cur;
    let out = ''; let at = 0;
    for (const s of spans) { if (s.start < at) continue; out += cur.slice(at, s.start) + render(s.kind, cur.slice(s.start, s.end)); at = s.end; }
    cur = out + cur.slice(at);
  }
  return detectPii(cur).length === 0 ? cur : render('id', cur);
}

export const hasPii = (text: string): boolean => detectPii(text).length > 0;
