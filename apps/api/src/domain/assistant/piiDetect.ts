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
 * Phase 6 additions (review 91 RT91-07, review 92): quotes and brackets touching an `@` are dropped; a run of ANY length of symbols may
 * join digit groups; base64 (standard and URL-safe, 4 alignments, two levels) of an address or a number; `x.at.y.com`, `(a)`, Hebrew
 * `אט` / `דוט`, `x at y . com` (common TLD only); runs of two or more English / Hebrew digit words (or one next to a digit);
 * `O` / `o` / `I` / `l` typed for digits inside a 9-character, 5-true-digit run; percent-escapes and numeric entities of ASCII;
 * `detectAcross` reads a number or address split over the last owner messages (wired in service.ts beginTurn).
 *
 * Not covered, for lack of a sound rule (docs/review/92 lists the reasons): digits split by other letters, number words other than
 * the 0-9 words (`fifty`, `עשרים`) and other languages, base64 of mostly non-Hebrew non-ASCII text or of a spelled-out form, base64
 * nested three deep or wrapped over several lines, hex / ROT13 / other encodings, a detail split over more than the last three owner
 * messages or across a tool result, and any image or attachment text.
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

/**
 * Replaces each match of `re` (global, never empty) by `to`: a string, or a function of the match. Every output character remembers
 * the whole match as its source, so a span built from it indexes the original text. An empty replacement deletes the match.
 */
function rewrite(t: Norm, re: RegExp, to: string | ((m: string, at: number) => string)): Norm {
  if (t.n.search(re) < 0) return t;
  const S = (i: number): number => (t.s ? t.s[i]! : i);
  const E = (i: number): number => (t.e ? t.e[i]! : i + 1);
  let out = ''; const s: number[] = []; const e: number[] = []; let at = 0;
  const copy = (a: number, b: number): void => { for (let i = a; i < b; i++) { out += t.n[i]; s.push(S(i)); e.push(E(i)); } };
  for (const m of t.n.matchAll(re)) {
    const a = m.index!; const b = a + m[0].length;
    const r = typeof to === 'string' ? to : to(m[0], a);
    copy(at, a);
    if (r === m[0]) { copy(a, b); at = b; continue; }   // unchanged: keep the exact per-character offsets
    for (let k = 0; k < r.length; k++) { out += r[k]; s.push(S(a)); e.push(E(b - 1)); }
    at = b;
  }
  copy(at, t.n.length);
  return { n: out, s, e };
}

/** The character before ` at ` / `-at-`: not a hyphen, so a run of hyphens is entered once (at its first character), not at every one. */
/** Top-level domains a spaced dot may precede after the bare word "at". */
const TLDS = 'com|net|org|co|il|edu|gov|info|biz|io|me|ac|uk|de|ru|fr';
/** Same without `.`: a rule whose separator class holds a dot must not be entered after every dot of a run of dots (linear time). */
const LOCAL_BEFORE_DOT = '[\\p{L}\\p{N}_%+]';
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
  // Quotes and brackets that touch an @ ("moshe.cohen"@x.com, (moshe)@x.com, moshe@"x.com", moshe@<x.com>) are RFC 5322 / address-book
  // wrapping, not part of the address: dropped, so the @ has a local part and a domain again (RT91-07a-e). Entered once per run
  // (the lookbehind), the whitespace lookahead is read once per run.
  [/(?<![`"'()<>[\]{}])[`"'()<>[\]{}]+(?=\s*@)/g, '', ['@']],
  [/(?<=@)[`"'(<[{]+/g, '', ['@']],
  [/(?<!\s)\s*[([{<]\s*(?:dot|\.)\s*[)\]}>]\s*/gi, '.', ['dot', '(.)', '[.]', '{.}', '<.>']],
  [/(?<=[\p{L}\p{N}])\s+(?:dot|דוט)\s+(?=[\p{L}\p{N}])/giu, '.', ['dot', 'דוט']],
  [/(?<=[\p{L}\p{N}])\s*נקודה\s*(?=[\p{L}\p{N}])/gu, '.', ['נקודה']],
  // "at" spelled in brackets or as a word needs a dotted domain after it, so "(at)" or "look at this" in prose stays prose.
  [new RegExp(`(?<!\\s)\\s*[([{<]\\s*(?:at|@|a)\\s*[)\\]}>]\\s*${domainAhead(true)}`, 'giu'), '@', ['at', '@', 'a']],
  [/(?<!\s)\s*שטרודל\s*/gu, '@', ['שטרודל']],
  // ` at `, `-at-` (and `_at_`, which became `-at-` above) between an address start and a dotted domain.
  [new RegExp(`(?<=${LOCAL_BEFORE_DOT})[\\s.-]+at[\\s.-]+${domainAhead(false)}`, 'giu'), '@', ['at']],
  // `moshe at gmail . com`: the spaced dot is read after a bare "at" only when a common top-level domain follows it (prose never
  // spaces a dot before "com"), so "look at this . Then" stays prose.
  [new RegExp(`(?<=${LOCAL_BEFORE_DOT})[\\s.-]+at[\\s.-]+(?=[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,255}\\s+\\.\\s*(?:${TLDS})(?![\\p{L}\\p{N}]))`, 'giu'), '@', ['at']],
  // Hebrew "at" written as a word: `משה אט gmail.com`.
  [new RegExp(`(?<=${LOCAL_END})\\s+אט\\s+${domainAhead(false)}`, 'giu'), '@', ['אט']],
  // A spaced @ ("moshe @ gmail.com", "moshe@ gmail.com", "x @ y . com"): only with a dotted domain after it, so "a @ b" in prose stays prose.
  [/(?<=[^\s<>"'(),;:@])(?:\s+@\s*|\s*@\s+)(?=[^\s@<>"'(),;]*(?:\.[\p{L}\p{N}]|\s+\.\s*[\p{L}\p{N}]))/gu, '@', ['@']],
];

/** The canonical form the detectors run on. Not length-preserving; use `detectPii` for offsets into the original. */
export function normalise(text: string): string { return prepare(text).n; }

/** Digit words (English, Hebrew), by exact word. A run of two or more, or one next to a digit, is read as digits (RT91 residual: "zero five zero ..."). */
const WORD_DIGITS: Record<string, string> = {
  zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  'אפס': '0', 'אחד': '1', 'אחת': '1', 'שניים': '2', 'שתיים': '2', 'שנים': '2', 'שתי': '2', 'שני': '2', 'שלוש': '3', 'שלושה': '3',
  'ארבע': '4', 'ארבעה': '4', 'חמש': '5', 'חמישה': '5', 'שש': '6', 'שישה': '6', 'שבע': '7', 'שבעה': '7', 'שמונה': '8', 'תשע': '9', 'תשעה': '9',
};
const DIGIT_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|ו?(?:אפס|אחד|אחת|שניים|שתיים|שנים|שתי|שני|שלושה|שלוש|ארבעה|ארבע|חמישה|חמש|שישה|שש|שבעה|שבע|שמונה|תשעה|תשע))';
/** The lookahead sits inside the group, so a run that ends in a longer word is cut there and the match never has to be redone from the next word (linear). */
const WORD_RUN = new RegExp(`(?<![\\p{L}\\p{N}])${DIGIT_WORD}(?![\\p{L}\\p{N}])(?:[\\s,-]+${DIGIT_WORD}(?![\\p{L}\\p{N}]))*`, 'giu');
const WORD_SPLIT = /[\s,-]+/;
/** Letters that stand in for digits when typed into a number: `05O1234567`, `O5O-l234567`. Needs 9 characters and 5 true digits to count. */
const LOOKALIKE_RUN = /(?<![\p{L}\p{N}])[0-9OoIl](?:[0-9OoIl]|[\s().-](?=[0-9OoIl]))*/gu;

function spellDigits(t: Norm): Norm {
  const low = t.n.toLowerCase();
  if (!/(zero|oh|one|two|three|four|five|six|seven|eight|nine|[\u05d0-\u05ea])/.test(low)) return t;
  return rewrite(t, WORD_RUN, (m, at) => {
    const words = m.toLowerCase().split(WORD_SPLIT);
    const digit = (w: string): string => WORD_DIGITS[w] ?? WORD_DIGITS[w.slice(1)] ?? '';
    if (words.length < 2) {
      const before = t.n.slice(Math.max(0, at - 4), at); const after = t.n.slice(at + m.length, at + m.length + 4);
      if (!/\d[\s-]*$/.test(before) && !/^[\s-]*\d/.test(after)) return m;
    }
    const ds = words.map(digit);
    return ds.some((d) => d === '') ? m : ds.join(' ');
  });
}

function lookalikes(t: Norm): Norm {
  if (!/[OoIl]/.test(t.n) || !/\d/.test(t.n)) return t;
  return rewrite(t, LOOKALIKE_RUN, (m) => {
    const chars = m.replace(/[\s().-]/g, '');
    if (chars.length < 9 || (chars.match(/\d/g) ?? []).length < 5 || !/[OoIl]/.test(chars)) return m;
    return m.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
  });
}

/** `%6d%6f` and `&#109;&#x6f;`: any run of percent-escapes or numeric entities of printable ASCII, decoded. A longer escape or a non-ASCII one is left. */
const ESCAPE_RUN = /(?:%[0-9a-f]{2}|&#(?:[0-9]{1,4}|x[0-9a-f]{1,4});)+/gi;
function unescapeRuns(t: Norm): Norm {
  if (!t.n.includes('%') && !t.n.includes('&#')) return t;
  return rewrite(t, ESCAPE_RUN, (m) => m.replace(/%([0-9a-f]{2})|&#(?:([0-9]{1,4})|x([0-9a-f]{1,4}));/gi, (all, p, d, h) => {
    const cp = p ? parseInt(p, 16) : d ? parseInt(d, 10) : parseInt(h, 16);
    if (cp < 0x20 || cp > 0x7e) return all;
    const ch = String.fromCharCode(cp);
    return '/\\_|'.includes(ch) ? '-' : ch;   // the same dash rule as the plain characters
  }));
}

function prepare(text: string): Norm {
  const c = canonical(text);
  let t: Norm = { n: c.n.replace(/[/\\_|]/g, '-').replace(/(?<=\d),(?=\d)/g, '-'), s: c.s, e: c.e };
  t = spellDigits(unescapeRuns(t));
  t = lookalikes(t);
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

/**
 * Digit groups joined by `[\s().-]`, or by a run of any other symbols of ANY length (`050*123*4567`, `050***123***4567`, a run of
 * emoji): the wide chain a phone can hide in. `J` and `[\s().-]` are disjoint, so each alternation consumes a character in exactly
 * one way and the match cannot backtrack exponentially (RT91-07f-h: the bound was 2 symbols, now none).
 */
const J = '[^\\p{L}\\p{N}\\s().\\-@\\u27e6\\u27e7\\u0001]';
const SEP = `(?:[\\s().-]+(?:${J}[\\s().-]*)*|(?:${J}[\\s().-]*)+)`;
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


/**
 * Base64 (standard and URL-safe) of an address, a phone or an id: the model decodes it, so it is the same disclosure (RT91-07i-j).
 * A token of 8 or more base64 characters is decoded at each of the 4 alignments (text typed right before it shifts the groups), and
 * counts only if the result is TEXT: at least 80% of its characters printable (a random id decodes to about 37% printable, so it
 * never passes) AND the detector finds something in it. The decoded text goes through the same detector once more, so a
 * base64 of a base64 is caught (two levels; deeper nesting is a documented gap). Linear: one regex pass, at most 4 + 1 decodes of a
 * token, and the second level decodes only from alignment 0. Spans index `text` directly (the token is pure ASCII).
 */
const B64_TOKEN = /[A-Za-z0-9+/_-]{8,}={0,2}/g;
const B64_MAX_DEPTH = 2;
/**
 * Inside a decoded base64 only the PLAIN shapes count: an address (`x@y.z`), a chain of digits and phone separators, or another
 * base64 token. A short random token can decode, by chance, to six or nine printable bytes, and the detector's wide forms (spelled
 * `at`, symbols between digit groups) would then fire on noise; the plain shapes cannot (about 1 in 10^9 per token).
 */
const plainShape = (x: string): boolean => /^[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(x) || /^[\d\s().+-]+$/.test(x) || /^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(x);
function decodesToPii(token: string, depth: number): boolean {
  for (let k = 0; k < (depth === 0 ? 4 : 1); k++) {
    const body = token.slice(k).replace(/=+$/, '');
    if (body.length < 8) break;
    const raw = Buffer.from(body, 'base64');
    if (raw.length < 6) continue;
    const str = raw.toString('utf8');
    // Text, not bytes: ASCII printable and whitespace, or a Hebrew letter. Any other character (a control, U+FFFD, an Arabic or CJK
    // letter that random bytes happen to form) counts as junk; the decoded string is cut at every junk character and each piece is
    // judged alone, so junk can never bridge two pieces into a match. Under 15 characters no junk is tolerated at all.
    const pieces: string[] = []; let cur = ''; let bad = 0; let len = 0;
    for (const ch of str) {
      const c = ch.codePointAt(0)!; len++;
      if ((c >= 0x20 && c <= 0x7e) || c === 9 || c === 10 || c === 13 || (c >= 0x5d0 && c <= 0x5ea)) cur += ch;
      else { bad++; if (cur) pieces.push(cur); cur = ''; }
    }
    if (cur) pieces.push(cur);
    if (bad * 5 > len || (len < 15 && bad > 0)) continue;
    for (const piece of pieces) if (piece.length >= 6 && detectInner(piece, depth + 1).some((h) => plainShape(piece.slice(h.start, h.end)))) return true;
  }
  return false;
}
/** The spans of base64 tokens that decode to a contact detail. Exported for the false-positive test. */
export function base64Spans(text: string, depth = 0): PiiSpan[] {
  if (depth >= B64_MAX_DEPTH || text.length < 8) return [];
  const out: PiiSpan[] = [];
  for (const m of text.matchAll(B64_TOKEN)) {
    if (decodesToPii(m[0], depth)) out.push({ kind: 'id', start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/**
 * OPTION B (review 94, approved by the founder 2026-12-20, M-1 / 84 N-3; accepted hole: one number deliberately written as clock times passes, about 99% of random numbers can be regrouped so): a chain of digit groups that is only clock times
 * (`9:00-13:00` or `10.30-12.30`), only dates (`1.1.2027`, `5/3/27`, with an optional clock time), or a strictly ascending list of 5 or more
 * numbers of 1-4 digits, is not a phone, an ID or a card.
 */
const CLOCK_TOK = /^(?:[01]?\d|2[0-3])[:.][0-5]\d$/;
const DATE_TOK = /^(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])(?:[./-](?:\d{2}|\d{4}))?$/;
/** The canonical text turns `/` between digits into `-`, so a date and a range of times share one separator; a token is judged whole first, then by its `-` parts. */
export function isTimeOrDateChain(chain: string): boolean {
  if (chain.startsWith('+')) return false;
  const ok = (x: string) => CLOCK_TOK.test(x) || DATE_TOK.test(x);
  const toks = chain.split(/[\s,;|()]+/).filter((x) => /\d/.test(x));
  if (toks.length > 0 && toks.every((x) => ok(x) || (x.includes('-') && x.split('-').filter(Boolean).every(ok)))) return true;
  return isAscendingList(chain);
}
/** 5 or more numbers of 1-4 digits, no leading zero, each larger than the one before, joined by space, comma, semicolon or dash (sizes, prices, a list of times written without colons). */
function isAscendingList(chain: string): boolean {
  if (/[^\d\s,;-]/.test(chain)) return false;
  const g = chain.split(/[\s,;-]+/).filter(Boolean);
  return g.length >= 5 && g.every((x, i) => /^[1-9]\d{0,3}$/.test(x) && (i === 0 || Number(x) > Number(g[i - 1])));
}

export function detectPii(text: string): PiiSpan[] { return detectInner(text, 0); }

function detectInner(text: string, depth: number): PiiSpan[] {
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
    if (isTimeOrDateChain(w[0])) continue;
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
    .concat(base64Spans(text, depth))
    .sort((x, y) => x.start - y.start || y.end - x.end)
    .reduce<PiiSpan[]>((acc, sp) => {
      // Spans of different rules (an address, a number, a base64 token) can overlap in the ORIGINAL text, because a rewritten run
      // maps every character it made to the whole run. Overlaps are merged into one wider span, never dropped.
      const last = acc[acc.length - 1];
      if (last && sp.start < last.end) last.end = Math.max(last.end, sp.end); else acc.push({ ...sp });
      return acc;
    }, []);
}

/**
 * A contact detail split over messages (`050` then `1234567`; `moshe@` then `gmail.com`): each message is clean alone, the model reads
 * them together. `prev` is the earlier owner messages, oldest first; only the last 40 characters of each and the first 40 of `text` are
 * joined (a contact detail is shorter), once with nothing between them and once with a newline. A hit counts only if it CROSSES the
 * boundary before `text` (a hit inside earlier messages was refused when it arrived).
 */
export function detectAcross(prev: readonly string[], text: string): PiiSpan[] {
  if (prev.length === 0 || text === '') return [];
  const head = [...text].slice(0, 40).join('');
  const out: PiiSpan[] = [];
  for (const j of ['', '\n']) {
    const before = prev.map((p) => [...p].slice(-40).join('')).join(j) + j;
    const boundary = before.length;
    const joined = before + head;
    for (const sp of detectInner(joined, 0)) {
      if (!(sp.start < boundary && sp.end > boundary)) continue;
      // With nothing between the messages, `13:00` + `16:00` reads as `13:0016:00`. A hit made only of digits and joiners is dropped when the
      // same text with ONE space at the boundary is not a hit (a time or date list is exempt there, a split phone number is not).
      if (j === '' && /^[\d\s().,:;|\/-]*$/.test(joined.slice(sp.start, sp.end)) && !detectInner(before + ' ' + head, 0).some((x) => x.start < boundary && x.end > boundary)) continue;
      out.push({ kind: sp.kind, start: 0, end: 0 });
    }
  }
  return out;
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
