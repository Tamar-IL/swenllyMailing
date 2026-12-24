/**
 * apps/api/src/domain/templates/templatesPure.ts — what a template may and may not contain (doc 20 section 4).
 *
 * A template is TEXT ONLY: a subject and a plain-text body. It carries none of the things the
 * system adds around every message (the advertising label, the sender identity, the opt-out
 * instruction, the unsubscribe address) and no file block, because those are appended at render
 * time from tenant settings and a template must never be able to override or imitate them
 * (FT2-AC-7). Pure, so each refusal is testable without a database.
 */
import { ADVERTISING_LABEL, containsOptOutInstruction } from '../broadcast/filterLint.ts';

export const TEMPLATE_NAME_MAX = 60;
export const TEMPLATE_SUBJECT_MAX = 200;
export const TEMPLATE_BODY_MAX = 50_000;

export type TemplateRefusal =
  | 'template_has_file_block' | 'template_has_optout' | 'template_has_label' | 'template_has_sender_identity';

/** Any `{{swenlly: ...}}` token, whitespace-tolerant, in the subject or the body. Mirrors the DB CHECK. */
const FILE_BLOCK = /\{\{\s*swenlly\s*:/i;
const UNSUB_ADDRESS = /\+unsub-[a-z2-7]{26}@/i;
/** "להסרה / להסיר / הסרה מהרשימה" style instructions, beyond the exact footer grammar. */
const OPTOUT_PHRASES: readonly RegExp[] = [
  /(?:להסרה|להסיר|הסרה)\s+מ(?:ה)?(?:רשימ|דיוור|תפוצ)/,
  // "להסרה שלחו מייל ריק", "לביטול הרישום לחצו כאן": a removal word, up to four words, then an instruction verb.
  /(?:להסרה|להסיר|הסרה|לביטול)(?:[\s,.:\-\u2013]+\S+){0,4}?[\s,.:\-\u2013]+(?:שלחו|שלח|השיבו|השב|כתבו|כתוב|הגיבו|לחצו|הקלידו|reply|send|write|click)/i,
  /\b(?:unsubscribe|opt[\s-]?out|remove me|stop mailing)\b/i,
];
const hasOptOutPhrase = (text: string): boolean => { const t = foldText(text); return OPTOUT_PHRASES.some((re) => re.test(t)) || fakeLeaveHits(t).length > 0; };

export function templateSurroundsConflict(
  /** `hidden`: the words of a design that are not in its text (preview line, prepared reply subjects). */
  input: { subject: string; bodyText: string; hidden?: string },
  tenant: { displayName: string; senderIdentification: string },
): TemplateRefusal | null {
  const all = `${input.subject}\n${input.bodyText}\n${input.hidden ?? ''}`;
  if (FILE_BLOCK.test(all)) return 'template_has_file_block';
  if (containsOptOutInstruction(input.bodyText) || UNSUB_ADDRESS.test(all) || [input.subject, input.bodyText, input.hidden ?? ''].some(hasOptOutPhrase)) {
    return 'template_has_optout';
  }
  if (foldText(input.bodyText).includes(ADVERTISING_LABEL)) return 'template_has_label';
  const identity = tenant.senderIdentification.trim();
  // The footer's own identity line is `<ownerName> · <contact>`; a body that reproduces either the
  // configured identification or that line would imitate (or double) the locked one.
  if ((identity.length >= 3 && input.bodyText.includes(identity))
      || (tenant.displayName.trim().length >= 3 && input.bodyText.includes(`${tenant.displayName.trim()} ·`))) {
    return 'template_has_sender_identity';
  }
  return null;
}

/** The label is applied by the composer on a new draft; a template stores the subject without it. */
export const stripAdvertisingLabel = (subject: string): string => {
  const s = subject.trim();
  return s.startsWith(ADVERTISING_LABEL) ? s.slice(ADVERTISING_LABEL.length).trim() : s;
};

export function countFileBlocks(text: string): number {
  return (text.match(/\{\{\s*swenlly\s*:/gi) ?? []).length;
}

/**
 * L-5: what the template checks (file block, opt-out, identity, lint) actually READ. Invisible and bidi
 * format characters are removed and the text is NFKC-normalised, so `{{sw\u200Benlly:` or a full-width
 * `{{swenlly:` cannot slip past a check that matches the plain spelling. The stored text is the owner's
 * own; only the checks see this form.
 */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;
export const normaliseForLint = (s: string): string => s.replace(INVISIBLE, '').normalize('NFKC');

/** Letters of other alphabets that look like Latin ones. Used only to JUDGE text, never to change what is stored. */
const LOOK_ALIKE: Record<string, string> = {
  а: 'a', с: 'c', е: 'e', о: 'o', р: 'p', х: 'x', у: 'y', і: 'i', ѕ: 's', ј: 'j', ԁ: 'd', һ: 'h', к: 'k', ո: 'n', ѵ: 'v', ɡ: 'g',
  А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', І: 'I', К: 'K', М: 'M', О: 'O', Р: 'P', Ѕ: 'S', Т: 'T', Х: 'X',
  α: 'a', ο: 'o', ν: 'v', ι: 'i', Α: 'A', Ε: 'E', Ι: 'I', Ο: 'O',
};
/** Text as a reader sees it: no invisible characters, full-width folded, points off, look-alike letters and curly apostrophes plain. */
export const foldText = (s: string): string => normaliseForLint(s.replace(/[\p{Cf}\u{E0000}-\u{E01EF}]/gu, ''))
  .replace(/[\u0591-\u05BD\u05BF-\u05C7]/g, '').replace(/[\u2018\u2019\u02BC\u2032\u00B4]/g, "'")
  .replace(/[^\u0000-\u007F\u0590-\u05FF]/g, (c) => LOOK_ALIKE[c] ?? c);

/** Words for leaving a list, both languages. Alone they are ordinary writing; beside a link or "click" they are a way out. */
const LEAVE_PHRASES: readonly RegExp[] = [
  /\bun[\s\-_.]?subscri(?:be|bing|ption)\b/gi, /\bopt(?:ing)?[\s-]?out\b/gi,
  /\bstop(?:ping)?\s+(?:receiving|getting)\b/gi, /\bstop\s+(?:these|our|the|all)\s+(?:e-?mails?|messages|mail(?:ings)?)\b/gi,
  /\b(?:no\s+longer|don't|do\s+not)\s+(?:wish|want|like)\s+to\s+(?:receive|get|hear)\b/gi,
  /\bleave\s+(?:this|the|our)\s+(?:mailing\s+)?list\b/gi, /\bremov(?:e|ed|al)\s+(?:me\s+|yourself\s+)?from\s+(?:this|the|our)\s+(?:mailing\s+)?list\b/gi,
  /\b(?:take|get)\s+(?:me\s+|yourself\s+)?off\s+(?:this|the|our)\s+(?:mailing\s+)?list\b/gi,
  /\bcancel\s+(?:your\s+|my\s+|this\s+|the\s+)?subscription\b/gi, /\b(?:manage|update|change)\s+(?:your\s+)?(?:subscription|e-?mail|mailing)\s+preferences\b/gi,
  /\b(?:le)?hasara\b/gi,
  // "להסרה של כתמים" removes stains; "להסרה של כתובתכם" removes a reader, and so does the word alone.
  /(?<![\u05D0-\u05EA])(?:להסרה|הסרה)(?![\u05D0-\u05EA])(?!\s+של\s+(?!\S*(?:כתובת|מייל|דוא|רשימ|תפוצה|דיוור|הודע|מנוי|פרטי|שמ|עצמ)))/g,
  /(?:להפסיק|להפסקת|הפסקת)\s+(?:את\s+)?(?:ה)?(?:קבלת|לקבל)/g,
  /(?:לצאת|לרדת|לעזוב|להימחק)\s+(?:מה?|את\s+ה?)(?:רשימת\s+ה?(?:תפוצה|דיוור)|רשימה|תפוצה|דיוור)/g,
  /(?:לביטול|לבטל|ביטול)(?:\s+את)?\s+(?:ה)?(?:מנוי|דיוור|הרשמה\s+לדיוור)/g,
];
const BESIDE = /https?:\/\/\S+|\bwww\.\S+|[^\s@]+@[^\s@]+\.[a-z]{2,}|\b(?:click|tap|visit|go\s+to)\b|לחצו|לחץ|היכנסו/i;
/** Each leave phrase that stands beside a link, an address or "click", with what it stands beside. */
export function fakeLeaveHits(text: string): string[] {
  const t = foldText(text), out: string[] = [];
  for (const re of LEAVE_PHRASES) for (const m of t.matchAll(re)) {
    const around = t.slice(Math.max(0, m.index! - 90), m.index! + m[0].length + 90);
    const way = BESIDE.exec(around);
    if (way) out.push(`${m[0]} ${around.match(/https?:\/\/\S+|[^\s@]+@[^\s@]+/g)?.join(' ') ?? ''}`.trim());
  }
  return out;
}
