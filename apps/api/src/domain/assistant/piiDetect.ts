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
 *    HTML entities, ` at `, `-at-` and `_at_` followed by a dotted domain, `dot` / `נקודה`, and `שטרודל`;
 *  - dingbat and negative-circled digits become digits (NFKC does not touch them); blank fillers (U+3164, U+2800, U+115F,
 *    U+1160, U+FFA0) become a space.
 *
 * Linear time (review 85 M1, 84 N-1): this runs on every stored byte on every request, so no step may be quadratic. Emails are
 * found by anchoring on each `@` and expanding at most MAX_SIDE characters each way (never by an unbounded regex over the
 * text); every rewrite that starts with `\s*` is guarded by a lookbehind so a long run of spaces is tried once, not at every
 * position; the lookaheads that read a domain are bounded. Time-bound tests pin this.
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
/** Characters that render as blank but are letters or symbols to Unicode (so they are not dropped as format characters). */
const BLANK_FILLER = new Set([0x3164, 0x2800, 0x115f, 0x1160, 0xffa0]);

/** Digits NFKC leaves alone: dingbat circled digits, negative circled and double circled digits. Returns the digits, or null. */
function dingbatDigits(cp: number): string | null {
  if (cp >= 0x2776 && cp <= 0x277e) return String(cp - 0x2776 + 1);          // ❶-❾
  if (cp === 0x277f) return '10';                                           // ❿
  if (cp >= 0x2780 && cp <= 0x2788) return String(cp - 0x2780 + 1);          // ➀-➈
  if (cp === 0x2789) return '10';                                           // ➉
  if (cp >= 0x278a && cp <= 0x2792) return String(cp - 0x278a + 1);          // ➊-➒
  if (cp === 0x2793) return '10';                                           // ➓
  if (cp >= 0x24eb && cp <= 0x24f4) return String(cp - 0x24eb + 11);        // ⓫-⓴
  if (cp >= 0x24f5 && cp <= 0x24fe) return String(cp - 0x24f5 + 1);         // ⓵-⓾
  if (cp === 0x24ff) return '0';                                            // ⓿
  return null;
}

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
  if (cp === 0x85 || BLANK_FILLER.has(cp)) r = ' ';
  else if (dingbatDigits(cp) !== null) r = dingbatDigits(cp)!;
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

/** The character before ` at ` / `-at-`: not a hyphen, so a run of hyphens is entered once (at its first character), not at every one. */
const LOCAL_END = '[\\p{L}\\p{N}._%+]';
/**
 * A dotted domain ahead. With `spacedDot` also `y . com`: only after a literal `@` or a bracketed `(at)`, never after the bare word
 * `at` ("look at this . Then" is prose). The run is bounded so that a long hyphen-and-letter text is not rescanned at every `-at-`.
 */
const domainAhead = (spacedDot: boolean): string => `(?=[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,255}${spacedDot ? '(?:\\.|\\s+\\.\\s*)' : '\\.'}[\\p{L}\\p{N}])`;
/** Each rewrite names the substrings (lower case) one of which must be present, so a plain text skips the regex work.
 *  A leading `(?<!\s)\s*` means "the whitespace before it too, tried once per run of whitespace" (linear), same matches as a bare `\s*`. */
const REWRITES: readonly (readonly [RegExp, string, readonly string[]])[] = [
  [/%40|&#0*64;|&#x0*40;|&commat;/gi, '@', ['%40', '&#', '&commat;']],
  [/%2e|&#0*46;|&#x0*2e;|&period;/gi, '.', ['%2e', '&#', '&period;']],
  [/(?<!\s)\s*[([{<]\s*(?:dot|\.)\s*[)\]}>]\s*/gi, '.', ['dot', '(.)', '[.]', '{.}', '<.>']],
  [/(?<=[\p{L}\p{N}])\s+dot\s+(?=[\p{L}\p{N}])/giu, '.', ['dot']],
  [/(?<=[\p{L}\p{N}])\s*נקודה\s*(?=[\p{L}\p{N}])/gu, '.', ['נקודה']],
  // "at" spelled in brackets or as a word needs a dotted domain after it, so "(at)" or "look at this" in prose stays prose.
  [new RegExp(`(?<!\\s)\\s*[([{<]\\s*(?:at|@)\\s*[)\\]}>]\\s*${domainAhead(true)}`, 'giu'), '@', ['at', '@']],
  [/(?<!\s)\s*שטרודל\s*/gu, '@', ['שטרודל']],
  // ` at `, `-at-` (and `_at_`, which became `-at-` above) between an address start and a dotted domain.
  [new RegExp(`(?<=${LOCAL_END})[\\s-]+at[\\s-]+${domainAhead(false)}`, 'giu'), '@', ['at']],
  // A spaced @ ("moshe @ gmail.com", "moshe@ gmail.com", "x @ y . com"): only with a dotted domain after it, so "a @ b" in prose stays prose.
  [/(?<=[^\s<>"'(),;:@])(?:\s+@\s*|\s*@\s+)(?=[^\s@<>"'(),;]*(?:\.[\p{L}\p{N}]|\s+\.\s*[\p{L}\p{N}]))/gu, '@', ['@']],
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

/** How far an address is followed from its `@`, each way. A real address is at most 254 characters; longer text is not one address. */
const MAX_SIDE = 320;
const LEFT_STOP = /[\s<>"'(),;:]/;
const RIGHT_STOP = /[\s<>"'(),;]/;
const ALNUM = /^[\p{L}\p{N}]$/u;
const isWs = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/** `m o s h e @`: single letters or digits, each one space apart, at least three of them. Returns the new start, or `a`. */
function spacedLeft(n: string, a: number, floor: number): number {
  if (!ALNUM.test(n[a]!)) return a;
  let k = a; let count = 1;
  while (k - 2 >= floor && n[k - 1] === ' ' && ALNUM.test(n[k - 2]!) && (k - 3 < floor || n[k - 3] === ' ') && a - k < MAX_SIDE) { k -= 2; count++; }
  return count >= 3 ? k : a;
}

/** `@ g m a i l . c o m`: single characters one space apart, at least three more, with a dot among them. Returns the new end, or `r`. */
function spacedRight(n: string, r: number): number {
  let k = r; let count = 0; let dot = false;
  while (k + 1 < n.length && n[k] === ' ' && (ALNUM.test(n[k + 1]!) || n[k + 1] === '.') && (k + 2 >= n.length || n[k + 2] === ' ') && k - r < MAX_SIDE) {
    if (n[k + 1] === '.') dot = true;
    k += 2; count++;
  }
  return count >= 3 && dot ? k : r;
}

/**
 * The email-shaped spans of the canonical text: from each `@` (every spelled-out form is already `@`) the run of address
 * characters on its left and on its right, at most MAX_SIDE each. The same shape as the old unbounded `x@y` pattern, found in
 * time linear in the text. Spans do not overlap; an `@` inside a span is swallowed by it; an `@` with no character on one
 * side is not an address. Two more forms of a spaced address: `x@y . com` (a dot with spaces around it, while the domain has
 * no dot yet) and letters typed one by one (`m o s h e @ g m a i l . c o m`).
 */
function emailSpans(n: string): [number, number][] {
  const out: [number, number][] = [];
  let pos = 0;
  for (let j = n.indexOf('@'); j >= 0; j = n.indexOf('@', Math.max(pos, j + 1))) {
    if (j + 1 >= n.length) continue;
    if (n[j + 1] === ' ' && n[j - 1] === ' ' && j - 2 >= pos && ALNUM.test(n[j - 2]!) && (j - 3 < pos || n[j - 3] === ' ')) {
      // `m o s h e @ g m a i l . c o m`: both sides typed letter by letter, with the spaces round the @ kept.
      const ls = spacedLeft(n, j - 2, pos); const re = spacedRight(n, j + 1);
      if (ls < j - 2 && re > j + 1) { out.push([ls, re]); pos = re; }
      continue;
    }
    if (RIGHT_STOP.test(n[j + 1]!)) continue;
    let a = j;
    while (a > pos && j - a < MAX_SIDE && !LEFT_STOP.test(n[a - 1]!)) a--;
    if (a === j) continue;
    let r = j + 1;
    const runEnd = (from: number): number => { let k = from; while (k < n.length && k - j <= MAX_SIDE && !RIGHT_STOP.test(n[k]!)) k++; return k; };
    r = runEnd(r);
    // `y . com`: whitespace, a dot, optional whitespace, then the next label; only while the domain has no dot of its own yet.
    let hopped = false;
    for (let hop = 0; hop < 8; hop++) {
      if (!(hopped || !n.slice(j + 1, r).includes('.'))) break;
      let k = r; while (k < n.length && k - r < 4 && isWs(n[k])) k++;
      if (k === r || n[k] !== '.') break;
      k++; while (k < n.length && k - r < 8 && isWs(n[k])) k++;
      if (k >= n.length || !ALNUM.test(n[k]!)) break;
      r = runEnd(k); hopped = true;
    }
    if (!hopped && r - (j + 1) === 1) r = spacedRight(n, r);
    if (j - a === 1) a = spacedLeft(n, a, pos);
    out.push([a, r]);
    pos = r;
  }
  return out;
}

/** Digit groups joined by `[\s().-]`, or by one or two other symbols (`050*123*4567`): the wide chain a phone can hide in. */
const J = '[^\\p{L}\\p{N}\\s().\\-@\\u27e6\\u27e7\\u0001]';
const SEP = `(?:[\\s().-]+(?:${J}[\\s().-]*){0,2}|(?:${J}[\\s().-]*){1,2})`;
const WIDE = new RegExp(`\\+?\\(?\\d(?:\\d|${SEP}\\d)*`, 'gu');
const NARROW = /\+?\(?\d[\d\s().-]{5,}\d/g;
const NARROW_ONLY = /^[\d\s().-]*$/;
/** A chain with two or more digit groups joined by symbols counts as one number only once it holds this many digits. */
const WIDE_MIN_DIGITS = 9;

/** What the digits of one candidate are, or null. Any run of 9 or more digits is flagged (over-capture on purpose, see the corpus test). */
function classify(m: string): PiiKind | null {
  const digits = m.replace(/\D/g, '');
  const plus = m.startsWith('+');
  if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'card';
  if (digits.length === 9 && !/^0[2-9]/.test(digits) && idOk(digits)) return 'id';
  if (plus || /^0\d{8,9}$/.test(digits) || /^972\d{8,9}$/.test(digits) || (digits.length >= 9 && digits.length <= 15 && /^0/.test(digits))) return 'phone';
  if (digits.length >= 10 && digits.length <= 12) return 'phone';       // 85 m10: "212 555 1234", "44 20 7946 0958"
  if (digits.length === 9 || digits.length >= 13) return digits.length === 9 ? 'id' : 'card';
  return null;
}

export function detectPii(text: string): PiiSpan[] {
  const t = prepare(text);
  const n = t.n;
  const found: PiiSpan[] = [];
  // Emails: wide on purpose. Anything of the shape x@y with a dot or not in y. One pass builds the masked copy.
  const mails = emailSpans(n);
  let masked = n;
  if (mails.length > 0) {
    const parts: string[] = []; let at = 0;
    for (const [a, b] of mails) { found.push({ kind: 'email', start: a, end: b }); parts.push(n.slice(at, a), MASK.repeat(b - a)); at = b; }
    parts.push(n.slice(at));
    masked = parts.join('');
  }
  // Digit runs separated by space, dash, dot or parenthesis: candidate numbers. They are found on the string with the emails
  // masked, so a run that touches an address is cut at its edge and judged on its own (H-2), not dropped.
  for (const w of masked.matchAll(WIDE)) {
    const base = w.index!;
    const body = w[0].replace(/^\+?\(?/, '');
    const digitsAll = w[0].replace(/\D/g, '').length;
    let any = false;
    for (const m of w[0].matchAll(NARROW)) {
      const kind = classify(m[0]);
      if (kind) { found.push({ kind, start: base + m.index!, end: base + m.index! + m[0].length }); any = true; }
    }
    // Digits joined by one or two symbols (`050*123*4567`, `050:123:4567`): one number once the chain holds 9 digits, unless its
    // plain pieces were already found.
    if (!any && !NARROW_ONLY.test(body) && digitsAll >= WIDE_MIN_DIGITS) {
      const kind = classify(w[0]) ?? 'id';
      found.push({ kind, start: base, end: base + w[0].length });
    }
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

/** Drops NUL and lone surrogates: Postgres refuses both in `jsonb` and `text`, so a stored string must not carry them (84 N-6). */
export const stripUnpaired = (text: string): string =>
  text.replace(/\u0000/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

export const hasPii = (text: string): boolean => detectPii(text).length > 0;
