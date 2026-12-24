/**
 * apps/api/src/domain/preferences/leaving.ts: is this person asking to leave? Pure.
 *
 * WHEN IN DOUBT IT IS LEAVING: a false "leaving" costs one subscription, which the person can renew; a false "choosing"
 * keeps mailing somebody who asked us to stop. Only "אל" or "לא" immediately before the word, in the same clause, says no.
 *
 * "הפסקה" (a break) is not "הפסיקו" (stop): the words here are an exact list, and "הפסקה" is deliberately not on it.
 */
import { readReply } from '../../lib/hebrew.ts';
import { fixedSentences } from '../../i18n/preferences.he.ts';
import { ownWords } from './parse.ts';

const words = (s: string): string[] => s.split(' ');
/** Forms of "remove". */
const REMOVE = words('הסר הסרר הסרה להסרה הסרו הסירו הסירי הסיר הסרי הסירוני הסירני הסרוני הסרני להסיר להסר להסירני תסיר תסירו תסירי תסרו תסירוני תסירני unsubscribe unsub');
/** Other ways to say stop. */
const STOP = words('ביטול לבטל בטל בטלו תבטל תבטלו תבטלי להפסיק הפסק הפסקו הפסיק הפסיקה הפסיקו הפסיקי תפסיק תפסיקו תפסיקי remove stop');
const ALL = new Set([...REMOVE, ...STOP]);
/** "Enough": leaving only when nothing but numbers and courtesy stands beside it. */
const ENOUGH = new Set(['די', 'מספיק']);
const BESIDE_ENOUGH = new Set(words('כבר עם זה לי תודה בבקשה רבה נא ו'));
const NEGATIONS = new Set(['אל', 'לא']);
const SEND = new Set(words('לשלוח תשלחו תשלח תשלחי שלחו'));
const WANT = new Set(words('מעוניין מעוניינת מעוניינים רוצה רוצים'));
const TAKE_OUT = new Set(words('תורידו תוריד תורידי להוריד תוציאו תוציא תוציאי להוציא'));
const MAIL_WORDS = new Set(words('יותר כלום דיוורים מיילים הודעות ממכם מכם'));
/** What a short letter that only asks to leave may hold besides the request itself. */
const FILLER = new Set(words('אותי אותנו בבקשה תודה רבה נא אבקש מבקש מבקשת אני רוצה מעוניין מעוניינת לא אל לקבל ממכם מכם מהרשימה מרשימת התפוצה מיילים הודעות דיוורים לשלוח תשלחו לי אלי אליי יותר כלום עוד את שלום היי כן בלי'));
/** The same courtesy in English, and the words that make it about the mail and not about an order ("remove this, please" is not). */
const ENGLISH_FILLER = new Set(words('me us please thanks thank you from the your this mailing list lists email emails sending i want to be would like hi hello kindly'));
const ENGLISH_ABOUT_MAIL = new Set(words('me us mailing list lists email emails unsubscribe unsub'));

const isNumber = (w: string): boolean => /^\d+$/.test(w);
const verb = (w: string): string => (ALL.has(w) ? w : w.replace(/^[וש]/, ''));

/** The clauses of a text, each as words; a number stuck to a word ("להסיר1") is its own word. */
const clauses = (text: string): string[][] => text.toLowerCase().replace(/\p{Cf}|[\u0591-\u05c7]/gu, '').replace(/(\d+)/g, ' $1 ')
  .split(/[.,;:!?()[\]{}"'״„”\n\-–—/|*]+/).map((c) => c.split(/[^\u05d0-\u05eaa-z0-9]+/).filter(Boolean)).filter((c) => c.length > 0);

type Found = 'remove' | 'stop' | null;

function clauseAsks(w: readonly string[]): Found {
  const negated = (i: number): boolean => NEGATIONS.has(w[i - 1] ?? '') && w[i - 2] !== 'למה';
  const digits = w.some(isNumber);
  let found: Found = null;
  for (let i = 0; i < w.length; i++) {
    const v = verb(w[i]!);
    if (ALL.has(v) && !negated(i)) { if (REMOVE.includes(v)) return 'remove'; found = 'stop'; }
    if (ENOUGH.has(w[i]!) && !negated(i) && w.every((x) => ENOUGH.has(x) || BESIDE_ENOUGH.has(x) || isNumber(x))) found = 'stop';
    if (TAKE_OUT.has(v) && w.includes('אותי') && !negated(i)) found = 'stop';
    // "לא לשלוח לי יותר", but not "אל תשלחו 3".
    if (SEND.has(w[i]!) && negated(i) && (!digits || w.some((x) => MAIL_WORDS.has(x) || x === 'עוד'))) found = 'stop';
    // "לא מעוניין", "לא רוצה לקבל יותר", but not "לא רוצה 3".
    if (WANT.has(w[i]!) && negated(i) && !digits) {
      const rest = w.slice(i + (w[i + 1] === 'לקבל' ? 2 : 1));
      if (rest.length === 0 || MAIL_WORDS.has(rest[0]!)) found = 'stop';
    }
  }
  return found;
}

/** A reply subject is our own words, not the reader's: only a whole "הסר" there counts. */
const REPLY = /^(\s*(re|fwd?|תשובה|השב)\s*:)+/i;

/**
 * A request to leave anywhere in the person's own words or the subject, for the preference conversation. `sent` are the
 * texts the owner wrote into our mails (topic names and descriptions): a copy of them is not the reader speaking.
 */
export function mentionsLeaving(subject: string | null | undefined, body: string, sent: readonly string[] = []): boolean {
  let own = ownWords(body, fixedSentences());
  for (const t of sent) if (t.trim().length >= 4) own = own.split(t.trim()).join(' ');
  if (readReply((subject ?? '').replace(REPLY, '')) === 'unsubscribe') return true;
  const title = REPLY.test(subject ?? '') ? '' : subject ?? '';
  return [...clauses(own), ...clauses(title)].some((c) => clauseAsks(c) !== null);
}

/** Whether a text the owner is about to put in our mails holds a word that means leaving. */
export const holdsLeaveWord = (text: string): boolean => clauses(text).some((c) => c.some((w) => ALL.has(verb(w))));

/**
 * Outside the preference conversation: a SHORT letter that holds nothing but a request to leave and the courtesy around
 * it. An ordinary letter that mentions the word has other words in it, and is not one. "ביטול" alone keeps the narrow
 * closed set (`lib/hebrew.ts`): with other words it is usually an order being cancelled.
 */
export function isPlainLeaveRequest(body: string): boolean {
  const all = clauses(ownWords(body, fixedSentences()));
  const flat = all.flat();
  if (flat.length === 0 || flat.length > 10) return false;
  const cancel = /^(ביטול|לבטל|בטל|בטלו|תבטל|תבטלו|תבטלי)$/;
  if (flat.some((w) => cancel.test(verb(w)))) return false;
  const found = all.map(clauseAsks);
  if (found.every((f) => f === null)) return false;
  if (flat.some((w) => ENGLISH_FILLER.has(w)) && !flat.some((w) => ENGLISH_ABOUT_MAIL.has(w))) return false;
  return flat.every((w) => FILLER.has(w) || ENGLISH_FILLER.has(w) || ALL.has(verb(w)) || TAKE_OUT.has(verb(w)) || (isNumber(w) && found.includes('remove')));
}
