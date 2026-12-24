/**
 * apps/api/src/domain/inbound/classify.ts — intent classification, address-first.
 *
 * The rule that makes AC-F2 structural rather than aspirational: **the address decides, the body
 * never can**. A message to `+file-<tokenA>@` whose body says "send me file B" gets file A,
 * because the classifier never reads the body for a file identity at all.
 *
 * The body is consulted in exactly two places (and the subject in one, `subjectLeaves`), all safe by construction:
 *
 *   1. The BARE catch-all `cust-<slug>@` has no intent in its address, so a keyword is the only
 *      signal available. The strongest thing a keyword can produce there is a PENDING row and a
 *      confirmation request — the same outcome a stranger gets by writing to the subscribe
 *      address. It can never auto-act on a file. (PRD §5 Flow A: "subscribe-by-keyword to the
 *      bare catch-all is allowed into the pending/confirm flow only".)
 *
 *   2. UNSUBSCRIBE is honoured on EVERY tenant address (decision D5) — including the confirm and
 *      file addresses. This is a body-driven action, deliberately, because it can only ever
 *      REDUCE the mail we send. A false positive costs one person their subscription; a false
 *      negative is "we kept mailing someone who asked us to stop", which is the worse failure
 *      both morally and at ₪1,000 a message.
 *
 * An `+unsub-<token>@` address unsubscribes on an EMPTY body, because the footer tells people to
 * send a blank mail there (UX §4.8) and the address is single-purpose.
 */
import { normalizeReply, readReply, type ReplyReading } from '../../lib/hebrew.ts';
import type { IntentSlot } from '../tenant/resolveAddress.ts';
import { asksPreferences } from '../preferences/parse.ts';
import { isPlainLeaveRequest, mentionsLeaving } from '../preferences/leaving.ts';

export type Intent =
  | { kind: 'subscribe'; source: 'address' | 'keyword' }
  | { kind: 'confirm'; token: string }
  | { kind: 'file'; token: string }
  | { kind: 'unsubscribe'; token: string | null; source: 'address' | 'keyword' }
  /** About what to get. `otherwise` is what the message means when the sender may not use preferences (see dispatch). */
  | { kind: 'preferences'; token: string | null; otherwise: Intent }
  | { kind: 'unknown' };

/** The `intent` column on `inbound_messages` — a short, queryable label. */
export const intentLabel = (intent: Intent): string =>
  intent.kind === 'unknown' ? 'unknown' : intent.kind;

/**
 * Many people write "הסר" in the subject and nothing below. Read only when their own words say nothing we understand, and it can only
 * STOP mail: a subject never subscribes, confirms or fetches. With other words in the body, the ones that also cancel an order
 * ("ביטול") are not taken for leaving the list.
 */
function subjectLeaves(subject: string | null | undefined, body: string, reading: ReplyReading): boolean {
  if (reading !== 'unreadable') return false;
  const blank = normalizeReply(body) === '';
  // "לא רוצה, הסר" as a subject: the same short request that is read in a body. Above other words it must name the removal itself.
  if (isPlainLeaveRequest(subject ?? '') && (blank || /ה?סיר|הסר|unsub|remove/i.test(subject ?? ''))) return true;
  if (readReply(subject) !== 'unsubscribe') return false;
  return blank || !/^(?:ביטול|בטלו|לבטל|הפסיקו|להפסיק|stop)/.test(normalizeReply(subject));
}

/** `sent`: the owner's own texts that our preference mails carry, so a quoted copy of one is not read as the reader's. */
export function classify(slot: IntentSlot, body: string, subject?: string | null, sent: readonly string[] = []): Intent {
  const read = isPlainLeaveRequest(body) ? 'unsubscribe' : readReply(body);
  // In the preference conversation, and in a mail that asks for it, a mention of leaving is leaving: it is never read as a choice.
  const about = slot.kind === 'prefs' || ((slot.kind === 'bare' || slot.kind === 'subscribe') && asksPreferences(subject, body));
  if (about && mentionsLeaving(subject, body, sent)) return { kind: 'unsubscribe', token: null, source: 'keyword' };
  const reading = subjectLeaves(subject, body, read) ? 'unsubscribe' : read;

  // D5 first: an unsubscribe keyword wins on ANY address. A person who replies "הסר" to a
  // confirmation mail is writing to an address we own and read.
  if (reading === 'unsubscribe') {
    return { kind: 'unsubscribe', token: slot.kind === 'unsub' ? slot.token : null, source: 'keyword' };
  }

  if (about && slot.kind === 'prefs') return { kind: 'preferences', token: slot.token, otherwise: { kind: 'unknown' } };
  if (about) return { kind: 'preferences', token: null, otherwise: plain(slot, reading) };

  return plain(slot, reading);
}

function plain(slot: Exclude<IntentSlot, { kind: 'prefs' }>, reading: ReplyReading): Intent {
  switch (slot.kind) {
    case 'subscribe':
      return { kind: 'subscribe', source: 'address' };
    case 'confirm':
      return { kind: 'confirm', token: slot.token };
    case 'file':
      return { kind: 'file', token: slot.token };
    case 'unsub':
      // Single-purpose address: a blank body is the documented way to use it.
      return { kind: 'unsubscribe', token: slot.token, source: 'address' };
    case 'bare':
      if (reading === 'subscribe') return { kind: 'subscribe', source: 'keyword' };
      // An affirmative on the bare address has nothing to confirm — there is no pending row it
      // could refer to without a token — so it is not an intent.
      return { kind: 'unknown' };
  }
}
