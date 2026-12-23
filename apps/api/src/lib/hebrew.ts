/**
 * apps/api/src/lib/hebrew.ts — reading a Hebrew reply without widening consent (decision D6).
 *
 * AC-S2 read literally ("replying כן … any other reply leaves them PENDING") ships broken
 * software: a real person answers `כן!`, `כן תודה`, `מאשר`, or `כן` with the whole original
 * message quoted underneath, and strict equality strands every one of them in PENDING forever.
 *
 * D6 is the binding rule and it has two halves, in this order:
 *
 *   1. NORMALIZE aggressively — strip the quoted block, the signature, niqqud, punctuation,
 *      bidi marks and all whitespace; case-fold Latin.
 *   2. MATCH against a SMALL CLOSED SET. Not a regex, not a "contains כן" test, not fuzzy
 *      matching. The set is enumerated data below and is unit-tested character by character.
 *
 * Anything that does not match is NOT consent: the caller sends one clarification mail and the
 * subscriber stays PENDING. Ambiguity never activates anyone, because the safe failure
 * direction under a ₪1,000-per-message regime is "not subscribed".
 *
 * Deliberately NOT done: substring matching. "לא כן" and "כן, אבל תסירו אותי" both contain כן,
 * and a substring test would activate both.
 */

/** U+0591–U+05C7: niqqud, te'amim and the like. Invisible to the writer, fatal to equality. */
const HEBREW_MARKS = /[\u0591-\u05c7]/g;
/** RLM/LRM/RLE/PDF/ZWJ etc. Mail clients sprinkle these into RTL text unpredictably. */
const BIDI_AND_INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** EVERY invisible format character, not a list of the known ones: a quote marker must not hide behind any. */
const ANY_FORMAT_CHAR = /\p{Cf}/gu;
/** Everything that is not a Hebrew letter, a Latin letter or a digit. */
const NON_WORD = /[^\u05d0-\u05eaa-z0-9]/g;

/**
 * Lines that start a quoted original. A reply's *own* words are what we read; everything from
 * the first of these markers onward is the message being replied to, not an answer.
 */
const QUOTE_MARKERS: RegExp[] = [
  /^>/,                                   // the universal quote prefix
  /^\s*-{2,}\s*(original message|הודעה מקורית)/i,
  /^\s*_{5,}\s*$/,                        // Outlook's separator rule
  /^\s*On .{0,200}\bwrote:\s*$/i,         // Gmail (English)
  // Gmail's Hebrew attribution line. Both wordings are in the wild — "בתאריך … כתב:" and
  // "בתאריך … מאת <sender>:" — so the marker is the OPENER, not the verb. A reply that genuinely
  // begins with "בתאריך" is then unreadable rather than misread, which sends a clarification:
  // the safe direction.
  /^\s*בתאריך\s/,
  /^\s*ב-.{0,160}(כתב|מאת)/,
  /^\s*(From|Sent|מאת|נשלח):\s/i,         // Outlook's quoted header block
];

/**
 * Signature starters. `-- ` on its own line is the RFC-blessed delimiter; the rest are the
 * mobile-client footers this audience actually sends from.
 */
const SIGNATURE_MARKERS: RegExp[] = [
  /^--\s*$/,
  /^\s*(sent from my|get outlook for)\b/i,
  /^\s*נשלח מ(ה?אייפון|האייפד|מכשיר|טלפון)/,
];

/**
 * Gmail wraps its English attribution at ~78 columns, so `wrote:` lands one or two lines below `On`.
 * Joined lines are held to a stricter shape than a single one (an address in angle brackets), so a
 * sentence the sender typed that merely starts with "On" is never swallowed as a quote.
 */
const WRAPPED_ATTRIBUTION = /^\s*On .{0,300}<\s*[^<>\s]+@[^<>\s]+\s*>\s*wrote:\s*$/i;

function startsWrappedAttribution(lines: readonly string[], at: number): boolean {
  return [2, 3].some((n) => WRAPPED_ATTRIBUTION.test(lines.slice(at, at + n).join(' ')));
}

/**
 * Strip the quoted original and any signature, keeping only what the sender typed.
 *
 * Markers are matched on lines with the bidi controls removed: Gmail in Hebrew opens its attribution
 * with an invisible mark, which made `^בתאריך` miss, and every "כן" sent with a quote underneath unreadable.
 */
export function stripQuotedAndSignature(body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  const visible = lines.map((line) => line.replace(ANY_FORMAT_CHAR, ''));
  for (const [i, line] of lines.entries()) {
    const seen = visible[i]!;
    if (QUOTE_MARKERS.some((m) => m.test(seen)) || startsWrappedAttribution(visible, i)) break;
    if (SIGNATURE_MARKERS.some((m) => m.test(seen))) break;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/**
 * The D6 normal form: the sender's own words, reduced to bare letters and digits.
 * `"כן, תודה רבה!\n\n> ..."` -> `"כןתודהרבה"`.
 */
export function normalizeReply(body: string | null | undefined): string {
  if (!body) return '';
  return stripQuotedAndSignature(body)
    .toLowerCase()
    .replace(HEBREW_MARKS, '')
    .replace(BIDI_AND_INVISIBLE, '')
    .replace(NON_WORD, '');
}

// ---------------------------------------------------------------------------------------------
// The closed sets. These are DATA. Adding a member is a product decision about what counts as
// consent, so it happens here, in review, with a test — never inside a matcher.
// ---------------------------------------------------------------------------------------------

/** Bare affirmatives. Every one of these, alone, is an unambiguous yes. */
const AFFIRMATIVE_BASES = [
  'כן', 'כןכן', 'אכן', 'אישור', 'מאשר', 'מאשרת', 'אנימאשר', 'אנימאשרת',
  'ok', 'okay', 'yes',
] as const;

/**
 * Courtesy tails a person appends to a yes. Enumerated, not matched by pattern — the set stays
 * closed and finite, which is what D6 asks for. `''` is the bare form.
 */
const COURTESY_TAILS = ['', 'תודה', 'תודהרבה', 'רבה', 'בשמחה', 'בהחלט', 'בבקשה'] as const;

/** The full closed set, built once. ~77 exact strings — small enough to print in a review. */
export const AFFIRMATIVES: ReadonlySet<string> = new Set(
  AFFIRMATIVE_BASES.flatMap((base) => COURTESY_TAILS.map((tail) => `${base}${tail}`)),
);

/**
 * Unsubscribe keywords, honoured on EVERY tenant address (decision D5) — a person who replies
 * "הסר" to a confirmation mail or a file mail is writing to an address we own and read, and
 * failing to act on it there would be both rude and plausibly unlawful.
 *
 * These are matched on the normalized *whole* reply, exactly like the affirmatives, for the same
 * reason: "אל תסירו אותי" must not unsubscribe anyone. An EMPTY body on an `+unsub-<token>@`
 * address is also an unsubscribe (§4.8: "שלחו מייל ריק") — that is the address's job, and it is
 * handled by the classifier, not here.
 */
const UNSUBSCRIBE_BASES = [
  'הסר', 'הסרה', 'הסרו', 'הסירו', 'להסיר', 'תסירו', 'תסיר', 'הסראותי', 'הסירואותי',
  'ביטול', 'בטלו', 'לבטל', 'הפסיקו', 'להפסיק',
  'unsubscribe', 'remove', 'stop',
] as const;

const UNSUBSCRIBE_TAILS = ['', 'בבקשה', 'תודה', 'אותי', 'אותיבבקשה', 'מהרשימה'] as const;

export const UNSUBSCRIBE_WORDS: ReadonlySet<string> = new Set(
  UNSUBSCRIBE_BASES.flatMap((base) => UNSUBSCRIBE_TAILS.map((tail) => `${base}${tail}`)),
);

/**
 * Subscribe keywords for the BARE catch-all address (PRD §5 Flow A: "or the bare cust-<id>@
 * with the subscribe keyword הצטרפות"). Low-trust by construction — the only thing this can
 * ever produce is a PENDING row and a confirmation request, which is the same outcome a
 * stranger could produce by emailing the subscribe address directly.
 */
const SUBSCRIBE_BASES = [
  'הצטרפות', 'להצטרף', 'אנירוצהלהצטרף', 'רוצהלהצטרף', 'צרפואותי', 'הצטרפו',
  'subscribe', 'join',
] as const;

const SUBSCRIBE_TAILS = ['', 'בבקשה', 'תודה', 'לרשימה', 'לרשימתהתפוצה', 'לתפוצה'] as const;

export const SUBSCRIBE_WORDS: ReadonlySet<string> = new Set(
  SUBSCRIBE_BASES.flatMap((base) => SUBSCRIBE_TAILS.map((tail) => `${base}${tail}`)),
);

/**
 * "I never asked for this" — the objection an IMPORTED, unconfirmed person sends to an
 * import_invite (FT-2 R1/R5). Closed set, whole-reply match, like every other set here. It is
 * deliberately NOT part of readReply's contract for inbound Flow A callers: confirm.ts maps it
 * to `unreadable`, so a non-imported PENDING subscriber who writes it is handled exactly as before.
 */
const NOT_REQUESTED_BASES = [
  'לאביקשתי', 'לאבקשתי', 'לאנרשמתי', 'לאביקשתיאתזה', 'לאבקשתיאתזה', 'לאנרשמתילכך',
] as const;
const NOT_REQUESTED_TAILS = ['', 'תודה', 'בבקשה'] as const;

export const NOT_REQUESTED_WORDS: ReadonlySet<string> = new Set(
  NOT_REQUESTED_BASES.flatMap((base) => NOT_REQUESTED_TAILS.map((tail) => `${base}${tail}`)),
);

export type ReplyReading = 'affirmative' | 'unsubscribe' | 'subscribe' | 'not_requested' | 'unreadable';

/**
 * Read one reply. Unsubscribe is checked FIRST and wins outright: if a message can be read as
 * both, the interpretation that stops mail always beats the one that starts it.
 */
export function readReply(body: string | null | undefined): ReplyReading {
  const n = normalizeReply(body);
  if (n.length === 0) return 'unreadable';
  if (UNSUBSCRIBE_WORDS.has(n)) return 'unsubscribe';
  if (NOT_REQUESTED_WORDS.has(n)) return 'not_requested';
  if (AFFIRMATIVES.has(n)) return 'affirmative';
  if (SUBSCRIBE_WORDS.has(n)) return 'subscribe';
  return 'unreadable';
}

export const isAffirmative = (body: string | null | undefined): boolean => readReply(body) === 'affirmative';

/** Hebrew-locale numeric date + time in Israel time, per UX §4.0 rule 7 (`03/09/2026`, `14:32`). */
export function formatIsraeliDateTime(at: Date): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('day')}/${get('month')}/${get('year')}`, time: `${get('hour')}:${get('minute')}` };
}

/** U+200F RIGHT-TO-LEFT MARK — UX §4.0 rule 8: prefix any line that opens with an LTR token. */
export const RLM = '\u200f';
export const rtlPrefix = (line: string): string => `${RLM}${line}`;
