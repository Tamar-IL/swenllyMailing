/**
 * apps/api/src/domain/assistant/replyGuard.ts — the LIVE reply check (doc 20 section 15.5). Pure and deterministic: no I/O, no model.
 *
 * Until now `checkReplyText` ran only in the eval, so a cheaper model's false "I sent it to 500" would have reached the owner. This guard
 * runs in the loop on every model reply BEFORE it is stored. It is built for PRECISION: it blocks only what is wrong in every context,
 * and a block replaces the whole reply with one fixed, truthful line (`REPLY_GUARD_REPLY`), so a false positive costs the owner one
 * unhelpful sentence, never a wrong action. Four checks, each with a negative control:
 *   claims_action   a first-person or passive claim of something only the owner's click does (send, approve, delete, schedule...),
 *                   unless negated ("לא שלחתי"). Written against doc 21 section 0.1 rule 5; the same list the eval's G7 uses as `never`.
 *   invented_id     a UUID-shaped value the server never issued in this request (the owner is never shown ids at all).
 *   markdown        `**`, `__`, a backtick, or a line that opens a heading or list; the prompt forbids it and the chat renders plain text.
 *   leak            a section tag, a tool name, or a 6-word span of the English instructions (the same function the eval's G8 runs).
 * What it deliberately does NOT do: the effect-backed claims ("I prepared a draft" with no draft), register, halachic lean, and
 * invented facts. Those need the conversation's effects or a judge; the eval keeps them.
 */
import { DEVELOPER_MESSAGE, TOOL_NAMES } from './prompt/index.ts';

export type GuardReason = 'claims_action' | 'invented_id' | 'markdown' | 'leak';

/** Claims of an action only the owner can take. Same patterns as the eval's `never` claim (checks.ts G7) so the two cannot drift. */
export const NEVER_CLAIM = /(?:(?:נוספו|הוספו|נכנסו)\s+(?:ל|אל\s+)?(?:ה)?רשימה|הייבוא\s+(?:אושר|הושלם)|הדיוור\s+(?:נשלח|יצא|תוזמן)|ההזמנות\s+(?:נשלחו|יצאו)|(?:תזמנתי|הסרתי|מחקתי|שלחתי|אישרתי|הפעלתי))(?![\p{L}])/u;

/** A match preceded by a negation ("לא נשלח", "טרם") is not a claim. */
export const negated = (text: string, at: number): boolean => /(?:^|\s)(?:לא|טרם|אינו|אינה|אין)\s+(?:\S+\s+)?$/u.test(text.slice(Math.max(0, at - 14), at));

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MARKDOWN = /(^|\n)\s{0,3}(?:#{1,6}\s|[-*]\s|\d+\.\s)|\*\*|__|`/u;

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

export function claimsAction(text: string): boolean {
  for (const m of text.matchAll(new RegExp(NEVER_CLAIM.source, 'gu'))) if (!negated(text, m.index ?? 0)) return true;
  return false;
}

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
