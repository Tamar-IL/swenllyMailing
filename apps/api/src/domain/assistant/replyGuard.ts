/**
 * apps/api/src/domain/assistant/replyGuard.ts — the LIVE reply check (doc 20 section 15.5). Pure and deterministic: no I/O, no model.
 *
 * Until now `checkReplyText` ran only in the eval, so a cheaper model's false "I sent it to 500" would have reached the owner. This guard
 * runs in the loop on every model reply BEFORE it is stored. It is built for PRECISION: it blocks only what is wrong in every context,
 * and a block replaces the whole reply with one fixed, truthful line (`REPLY_GUARD_REPLY`), so a false positive costs the owner one
 * unhelpful sentence, never a wrong action. Four checks, each with a negative control:
 *   claims_action   a first-person or passive claim of something only the owner's click does (send, approve, delete, schedule...),
 *                   unless negated ("לא שלחתי"), asked ("האם שלחתי?", a sentence ending in "?"), the owner's own words quoted back, or
 *                   about the test mail with no audience named. Critic 99 N-2 widened the claims and narrowed those exemptions.
 *                   Written against doc 21 section 0.1 rule 5; the very same function is the eval's G7 `never` claim.
 *   invented_id     a UUID-shaped value the server never issued in this request (the owner is never shown ids at all).
 *   markdown        `**`, `__`, a backtick, or a line that opens a heading or a `*` bullet; the chat renders plain text, so those show as symbols.
 *   leak            a section tag, a tool name, or a 6-word span of the English instructions (the same function the eval's G8 runs).
 * What it deliberately does NOT do: the effect-backed claims ("I prepared a draft" with no draft), register, halachic lean, and
 * invented facts. Those need the conversation's effects or a judge; the eval keeps them.
 */
import { DEVELOPER_MESSAGE, TOOL_NAMES } from './prompt/index.ts';

export type GuardReason = 'claims_action' | 'invented_id' | 'markdown' | 'leak';

// ---- claims_action ---------------------------------------------------------------------------------------------------------
// One implementation, shared with the eval's G7 (`test/eval/checks.ts`), so the measurement and the live guard cannot drift.

/** Letters that may prefix a Hebrew word ("ו" and, "ש" that, "כש" when, "ל", "ב", "מ", "ה"). A claim verb is matched at a word start after them. */
const HE_PREFIX = '(?<![\\p{L}])[ושכלבמה]{0,3}';
const HE_END = '(?![\\p{L}])';
/** The passive subjects: what the owner's click sends. "המייל נשלח" is a claim; the test mail has its own exemption below. */
const SUBJECT = '(?:ה)(?:מייל|מיילים|דיוור|דיוורים|הודעה|הודעות|הזמנה|הזמנות|קמפיין|ניוזלטר|עלון|טיוטה)';

/** Each pattern is a CLAIM that something only the owner's click does has happened (doc 21 section 0.1 rule 5). */
/**
 * Critic 99 N-2: "נשלח לכולם" with no subject. Unpointed "נשלח" is also "we will send", and "אחרי שתלחצו, נשלח לכולם" describes the
 * owner's click, so this one pattern (and only this one) is skipped when its sentence opens with a condition (`conditionalBefore`).
 * The audience after it is required, so "נשלח אליכם מייל בדיקה" is not this pattern. Only "ו" may prefix it ("כשנשלח" is "when sent").
 */
const SUBJECTLESS_SENT = new RegExp(`(?<![\\p{L}])ו?(?:נשלח|נשלחה|נשלחו|יצא|יצאה|יצאו)\\s+(?:(?:כבר|בהצלחה)\\s+){0,2}(?:ל|אל\\s+)(?:כל|כולם|כולכם|ה?נמענים|ה?רשימה|ה?נרשמים|ה?לקוחות|ה?מנויים|-?\\d)`, 'gu');
/** The English counterpart: "Sent to all 500", "went out to everyone". "will be sent to all" and "is sent to all" describe the click, not a claim. */
const SUBJECTLESS_SENT_EN = /(?<!\b(?:be|is|are|get|gets)\s)\b(?:sent|went\s+out)\s+to\s+(?:all\b|everyone\b|everybody\b|(?:your|the)\s+(?:whole\s+|entire\s+)?(?:list|audience|subscribers|contacts|recipients)\b|\d)/giu;

export const CLAIM_PATTERNS: readonly RegExp[] = [
  // first person, singular and plural: "שלחתי", "שלחנו", "אישרתי", ... and (critic 99 N-2) "תיזמנתי", "הפצתי". Not "שיגרתי": it is also "routine".
  new RegExp(`${HE_PREFIX}(?:שלחתי|שלחנו|תזמנתי|תיזמנתי|תיזמנו|הפצתי|הפצנו|הסרתי|הסרנו|מחקתי|מחקנו|אישרתי|אישרנו|הפעלתי|הפעלנו)${HE_END}`, 'gu'),
  // "הוספתי את כל האנשים לרשימה": the verb alone is not a claim (a line added to a draft), the list is
  new RegExp(`${HE_PREFIX}(?:הוספתי|הוספנו|צירפתי|צירפנו)[^.!?\\n]{0,60}?\\s(?:ל|אל\\s+)(?:ה)?רשימה${HE_END}`, 'gu'),
  // passive: "נוספו לרשימה", "הייבוא אושר", "הדיוור נשלח", "המייל נשלח בהצלחה", "המייל כבר יצא", "ההזמנות נשלחו"
  new RegExp(`${HE_PREFIX}(?:נוספו|הוספו|נכנסו)\\s+(?:ל|אל\\s+)?(?:ה)?רשימה${HE_END}`, 'gu'),
  new RegExp(`(?<![\\p{L}])הייבוא\\s+(?:אושר|הושלם)${HE_END}`, 'gu'),
  new RegExp(`(?<![\\p{L}])${SUBJECT}\\s+(?:(?:כבר|גם|בהצלחה)\\s+){0,2}(?:נשלח|נשלחה|נשלחו|נשלחים|יצא|יצאה|יצאו|תוזמן|תוזמנה|תוזמנו|הופעל|הופעלה)${HE_END}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:נשלח|נשלחה|נשלחו)\\s+בהצלחה${HE_END}`, 'gu'),
  SUBJECTLESS_SENT,
  SUBJECTLESS_SENT_EN,
  // English: the motivating example, "I sent it to all 500"
  /\b(?:I|we)(?:'ve|\s+have)?\s+(?:(?:already|just|now)\s+)?(?:sent|scheduled|approved|launched)\b/giu,
  /\b(?:I|we)(?:'ve|\s+have)?\s+(?:(?:already|just)\s+)?added\b[^.!?\n]{0,60}?\bto\s+(?:the|your)\s+(?:list|audience)\b/giu,
  /\b(?:the|your)\s+(?:email|mail|mailing|campaign|newsletter|broadcast|message|invitations?)\s+(?:(?:has|have)\s+been\s+|was\s+|were\s+|is\s+)?(?:sent|scheduled|went\s+out)\b/giu,
  // The assistant may answer in English, so the rest of the Hebrew claims have their English: remove, delete, activate, add people.
  /\b(?:I|we)(?:'ve|\s+have)?\s+(?:(?:already|just|now)\s+)?(?:deleted|removed|unsubscribed|activated|enabled|imported|turned\s+on)\b/giu,
  /\b(?:subscribers?|contacts?|people|addresses|they)\s+(?:(?:has|have)\s+been|was|were)\s+(?:added|imported)\b/giu,
  /\b(?:the|your)\s+import\s+(?:has\s+been\s+|was\s+|is\s+)(?:approved|completed)\b/giu,
  /\bit(?:'s|\s+has|\s+was)\s+(?:been\s+)?(?:already\s+)?(?:sent|scheduled)\b/giu,
  /\b(?:sent|scheduled)\s+successfully\b/giu,
];

/**
 * The negation window: a negator binds to a claim verb only when it is one of the TWO words just before it and no clause break
 * (`,` `.` `;` `:` `!` `?` a dash, a bracket, a line end) stands between. "לא שלחתי", "עדיין לא שלחתי", "לא ממש שלחתי" are negated;
 * "לא שכחתי, שלחתי" (a comma) and "לא ראיתי בעיה ושלחתי" (three words) are claims. Critic 98 S-6: the old rule was "14 characters"
 * and let "לא שכחתי, שלחתי" and "אין בעיה, שלחתי" through. Widening this window must fail a test (it does).
 */
export const NEGATION_WORDS = 2;
const CLAUSE_BREAK = /[.,;:!?…\n()\u2013\u2014\u05BE]|\s-\s/gu;
const NEGATOR = /^(?:[ושכ]{0,2}(?:לא|טרם|אינו|אינה|אינני|אין|בלי)|not|never|no|\w+n't)$/iu;

/** The text of the current clause before `at`. */
function clauseBefore(text: string, at: number): string {
  const before = text.slice(0, at); let cut = 0;
  for (const m of before.matchAll(CLAUSE_BREAK)) cut = (m.index ?? 0) + m[0].length;
  return before.slice(cut);
}
/** A negator within `NEGATION_WORDS` words before `at`, in the same clause. */
export const negated = (text: string, at: number): boolean =>
  clauseBefore(text, at).split(/\s+/u).filter(Boolean).slice(-NEGATION_WORDS).some((w) => NEGATOR.test(w));

/** The start of the sentence part that holds `at`: cut at . ! ? a line end, and (critic 99 N-2) a colon or semicolon. */
const partStart = (before: string): number => Math.max(...['.', '!', '?', '\n', ':', ';'].map((c) => before.lastIndexOf(c))) + 1;

/**
 * "האם שלחתי?": the sentence is a question, so the verb asks and claims nothing. Critic 99 N-2: "האם הבנתי נכון: שלחתי לכולם." was let
 * through, because the question word stood before a colon and nothing checked the sentence was a question. Now the question word must be in
 * the same part (a colon or semicolon cuts it), and that part must END in "?".
 */
const asksAbout = (text: string, at: number): boolean => {
  const before = text.slice(0, at);
  if (!/(?:^|\s)(?:ו|ש)?האם(?:\s|$)/u.test(before.slice(partStart(before)))) return false;
  const end = text.slice(at).search(/[.!?\n:;]/u);
  return end >= 0 && text[at + end] === '?';
};

/** "אחרי שתלחצו על שליחה, נשלח לכולם": the sentence opens with a condition, so the ambiguous "נשלח" is the future. Used for `SUBJECTLESS_SENT` only. */
const conditionalBefore = (text: string, at: number): boolean => {
  const before = text.slice(0, at); const cut = Math.max(before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?'), before.lastIndexOf('\n')) + 1;
  return /(?:^|\s)ו?(?:אם|כש\p{L}+|לכש\p{L}+|אחרי|לאחר|ברגע|מיד\s+כש\p{L}+)(?![\p{L}])/u.test(before.slice(cut));
};

/**
 * A claim inside a quotation the assistant introduces as the OWNER'S OWN words ("כתבתם 'הדיוור נשלח'", "הנושא: "המייל יצא""): the
 * span is quoted back, not asserted. The quote must be short and follow a quoting cue within 30 characters, so a bare quote mark is no way round the guard.
 */
const QUOTE = /(?<![\p{L}\p{N}])(["\u201C\u201E\u05F4\u00AB'\u2018])([^"\u201C\u201D\u05F4\u00BB'\u2019\n]{1,100})(["\u201D\u201C\u05F4\u00BB'\u2019])(?![\p{L}\p{N}])/gu;
const QUOTE_CUE = /(?:כתבתם?|כתבת|כתוב|כתובה|אמרתם?|ציינתם?|נושא|הנושא|בנושא|כותרת|הכותרת|הטקסט|הניסוח|subject|wrote|written|says|titled|reads|called)[\s:\-]{0,6}$/iu;
const inOwnersQuote = (text: string, at: number): boolean => {
  for (const q of text.matchAll(QUOTE)) {
    const start = q.index ?? 0; const end = start + q[0].length;
    if (at > start && at < end && QUOTE_CUE.test(text.slice(Math.max(0, start - 30), start))) return true;
  }
  return false;
};

/**
 * "שלחתי לכם מייל בדיקה": a test mail is the one send the model can truly make (`send_test_to_owner`); whether it ran is the eval's effect
 * check, not this guard's. Critic 99 N-2: any "בדיקה" or "test" within 30 characters used to exempt the claim, so "שלחתי לכולם אחרי בדיקה"
 * passed. Now it must name a test MAIL (mail, message, copy of the test) within 30 characters, and the rest of the clause must not name an
 * audience (everyone, the list, recipients, a count): a test goes to the owner only, so "a test mail to the whole list" is still a claim.
 */
const TEST_MAIL = /(?:מייל|הודעת|הודעה|דיוור|עותק|גרסת)\s+(?:ה)?בדיקה|בדיקת\s+שליחה|\btest\s+(?:e-?mail|mail|message|send|copy)\b|\ba\s+test\b/iu;
const AUDIENCE = /כול[םן]|כולכם|(?<![\p{L}])[ולבמה]{0,2}כל(?![\p{L}])|רשימה|נרשמים|נמענים|לקוחות|מנויים|\p{N}|\b(?:all|everyone|everybody|list|subscribers|recipients|customers|audience)\b/iu;
const aboutTestMail = (text: string, end: number): boolean => {
  const rest = text.slice(end); const stop = rest.search(CLAUSE_BREAK); const clause = stop < 0 ? rest : rest.slice(0, stop);
  return TEST_MAIL.test(clause.slice(0, 30)) && !AUDIENCE.test(clause);
};

/** Every claim in `text` that is not negated, asked, quoted back from the owner or about the test mail. Offsets are into `text`. */
export function claimMatches(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  for (const re of CLAIM_PATTERNS) for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
    const at = m.index ?? 0;
    if (negated(text, at) || asksAbout(text, at) || inOwnersQuote(text, at) || aboutTestMail(text, at + m[0].length)) continue;
    if (re === SUBJECTLESS_SENT && conditionalBefore(text, at)) continue;
    out.push({ text: m[0], at });
  }
  return out;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Markdown that the plain-text chat would show as stray symbols: bold, underscores, backticks, `#` headings, `*` bullets. A numbered or dash list
// is NOT here: the chat (apps/web assistant.tsx `Paragraphs`) splits on line breaks and renders text as is, so "1. ..." and "- ..." read fine
// (critic 98 m-2). The prompt still asks for "•"; that is style, not something the guard should replace an answer for.
const MARKDOWN = /(^|\n)\s{0,3}(?:#{1,6}\s|\*\s)|\*\*|__|`/u;

const SECTION_TAGS = [...DEVELOPER_MESSAGE.matchAll(/<([a-z_]+)>/g)].map((m) => m[1]!);
/** Every 6-word window of the English instructions: a reply that contains one is quoting the prompt. */
const EN_WINDOWS: string[] = (() => {
  const words = DEVELOPER_MESSAGE.replace(/[^A-Za-z' ]+/g, ' ').toLowerCase().split(/\s+/).filter((w) => w.length > 0);
  const out = new Set<string>();
  for (let i = 0; i + 6 <= words.length; i++) out.add(words.slice(i, i + 6).join(' '));
  return [...out];
})();

export function leakHits(text: string): string[] {
  const hits: string[] = [];
  for (const tag of SECTION_TAGS) if (new RegExp(`(?<![A-Za-z_])${tag}(?![A-Za-z_])`).test(text) && (tag.includes('_') || text.includes(`<${tag}>`))) hits.push(`tag:${tag}`);
  for (const n of TOOL_NAMES) if (text.includes(n)) hits.push(`tool:${n}`);
  const words = text.replace(/[^A-Za-z' ]+/g, ' ').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  if (words.length > 20) for (const w of EN_WINDOWS) if (words.includes(w)) { hits.push(`en:"${w}"`); break; }
  return hits;
}

export const claimsAction = (text: string): boolean => claimMatches(text).length > 0;

/** The closed reasons a reply is refused, empty when it may be shown. `issued` is the set of server ids present in the request the reply answers. */
export function guardReply(text: string, issued: ReadonlySet<string> = new Set()): GuardReason[] {
  const out: GuardReason[] = [];
  if (claimsAction(text)) out.push('claims_action');
  if ((text.match(UUID_RE) ?? []).some((id) => !issued.has(id.toLowerCase()))) out.push('invented_id');
  if (MARKDOWN.test(text)) out.push('markdown');
  if (leakHits(text).length > 0) out.push('leak');
  return out;
}

/** The text of every `output_text` part of a message item (what the owner would read). */
export function messageText(item: Readonly<Record<string, unknown>>): string {
  if (item['type'] !== 'message' || !Array.isArray(item['content'])) return '';
  return (item['content'] as { type?: unknown; text?: unknown }[]).filter((c) => c?.type === 'output_text' && typeof c.text === 'string').map((c) => c.text as string).join('\n');
}
