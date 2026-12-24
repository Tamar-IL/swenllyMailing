/**
 * apps/api/src/domain/preferences/parse.ts: reading what a person wrote about what they want to get. Pure.
 *
 * Strict on purpose: an answer is a closed shape (numbers, or one word), and anything else changes nothing. A request to
 * leave is looked for first, more widely than elsewhere: in this conversation a mail that mentions "הסר" next to numbers
 * is a person leaving, not choosing.
 */
import { readReply, stripQuotedAndSignature } from '../../lib/hebrew.ts';

const INVISIBLE = /\p{Cf}/gu;
const NIQQUD = /[\u0591-\u05c7]/g;
const FORWARD_LINE = /^\s*[-_=*\s]{0,12}(forwarded message|begin forwarded message|הודעה שהועברה|הודעה מועברת|הודעה שנשלחה הלאה)/i;
const clean = (s: string): string => s.replace(INVISIBLE, '').replace(NIQQUD, '');

const key = (l: string): string => l.toLowerCase().replace(/[^\u05d0-\u05eaa-z0-9]/g, '').replace(/מקבלים$/, '');
/** The first line of the two mails that carry a numbered list, and the line the list's instructions end with. */
const LIST_OPENS = ['כאןבוחריםאילוהודעותלקבל', 'לאהבנתיאתהתשובה'];
const LIST_CLOSES = 'הסרלהפסיקלקבל';

/**
 * A copy of our list without a quote mark: its numbered lines, and the indented description under each, are ours whatever
 * the topics say. Only between our own opening and closing lines, so a numbered line the reader typed elsewhere stays.
 */
function withoutOurList(lines: readonly string[]): string[] {
  const out: string[] = [];
  let inside = false, item = false;
  for (const l of lines) {
    if (LIST_OPENS.some((x) => key(l).startsWith(x))) inside = true;
    else if (key(l).startsWith(LIST_CLOSES)) inside = false;
    const numbered = inside && /^\s*\d{1,2}\.\s/.test(l);
    if (!numbered && !(item && /^\s{2,}\S/.test(l))) out.push(l);
    item = numbered;
  }
  return out;
}

/**
 * The sender's own words: without the quoted original, the signature, anything under a "forwarded" line, and any line
 * that is one of OUR sentences (`ours`), for a mail program that quotes with no mark at all.
 */
export function ownWords(body: string, ours: readonly string[] = []): string {
  // "(מקבלים)" moves between one list and the next, so it is not part of what makes a line ours.
  const known = new Set(ours.flatMap((t) => t.split('\n')).map(key).filter((l) => l.length >= 4 && /[\u05d0-\u05eaa-z]/.test(l)));
  const lines = clean(stripQuotedAndSignature(body)).split('\n');
  const stop = lines.findIndex((l) => FORWARD_LINE.test(l));
  return withoutOurList(stop === -1 ? lines : lines.slice(0, stop))
    .filter((l) => !known.has(key(l)))
    .map((l) => l.trim()).filter((l) => l !== '').join('\n');
}

export const isForwarded = (subject: string | null | undefined, body: string): boolean =>
  /^\s*(fwd?|הועבר|מועבר)\s*:/i.test(clean(subject ?? '')) || clean(body).split('\n').some((l) => FORWARD_LINE.test(l));

const BASES = ['העדפות', 'העדפה', 'ההעדפות', 'העדפותשלי', 'ההעדפותשלי', 'preferences'];
const ASK_WORDS = new Set(BASES.flatMap((b) => ['', 'תודה', 'בבקשה', 'שלי'].map((t) => `${b}${t}`)));
const bare = (line: string): string => line.toLowerCase().replace(/[^\u05d0-\u05eaa-z0-9]/g, '');

/** "העדפות" in the first line of their own words, or as the subject. */
export function asksPreferences(subject: string | null | undefined, body: string): boolean {
  const first = ownWords(body).split('\n')[0] ?? '';
  const title = clean(subject ?? '').replace(/^(\s*(re|תשובה|השב)\s*:)+/i, '');
  return ASK_WORDS.has(bare(first)) || ASK_WORDS.has(bare(title));
}

export type Answer =
  | { kind: 'numbers'; numbers: number[] }
  | { kind: 'all' } | { kind: 'none' } | { kind: 'pause' } | { kind: 'resume' }
  | { kind: 'ask' } | { kind: 'unclear' };

/** A number of one or two digits, then more of them after a comma, a space or "ו". Nothing that could be a date, a range or a phone. */
const NUMBERS = /^\d{1,2}(?:(?:\s*[,;+]\s*|\s+)(?:ו-?\s?)?\d{1,2}|\s*ו-?\s?\d{1,2})*$/;

/** `own` is what `ownWords` returned; `count` is how many numbered lines the list that was sent had. */
export function parseAnswer(own: string, count: number): Answer {
  let t = own.replace(/\s+/g, ' ').trim().toLowerCase();
  t = t.replace(/[\s,]*(תודה רבה|תודה|בבקשה)[\s.!]*$/, '').replace(/[\s.!,]+$/, '').trim();
  if (t === '') return { kind: 'unclear' };
  if (/^(הכול|הכל|כולם|all)$/.test(t)) return { kind: 'all' };
  if (/^(0|כלום|אף אחד|אף נושא)$/.test(t)) return { kind: 'none' };
  if (/^(הפסקה|הפסקה של חודש)$/.test(t)) return { kind: 'pause' };
  if (/^(חזרה|לחזור)$/.test(t)) return { kind: 'resume' };
  if (ASK_WORDS.has(bare(t))) return { kind: 'ask' };
  if (!NUMBERS.test(t)) return { kind: 'unclear' };
  const numbers = [...new Set((t.match(/\d+/g) ?? []).map(Number))].sort((a, b) => a - b);
  return numbers.every((n) => n >= 1 && n <= count) ? { kind: 'numbers', numbers } : { kind: 'unclear' };
}

export type MailHeader = { name: string; value: string };

/** A program wrote it: an auto-reply, a mailing list, a bounce. Never answered, so two programs cannot talk to each other. */
export function isAutomated(headers: readonly MailHeader[], from: string, subject: string | null | undefined): boolean {
  for (const h of headers) {
    const name = h.name.toLowerCase();
    const value = h.value.trim().toLowerCase();
    if (name === 'auto-submitted' && value !== 'no') return true;
    if (name === 'precedence' && /^(bulk|list|junk|auto_reply)/.test(value)) return true;
    if (['x-autoreply', 'x-autorespond', 'x-auto-response-suppress', 'list-id', 'list-unsubscribe', 'list-post'].includes(name)) return true;
    if (name === 'return-path' && value === '<>') return true;
  }
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)([+@.-]|$)/i.test(from)) return true;
  return /^\s*((automatic reply|auto[- ]?reply|out of (the )?office|undeliverable|delivery status)|(מענה|תשובה) (אוטומטית|אוטומטי)|מחוץ למשרד)/i.test(clean(subject ?? ''));
}
