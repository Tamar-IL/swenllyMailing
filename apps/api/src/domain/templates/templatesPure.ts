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
const hasOptOutPhrase = (text: string): boolean => { const t = normaliseForLint(text).replace(HEBREW_POINTS, ''); return OPTOUT_PHRASES.some((re) => re.test(t)); };

export function templateSurroundsConflict(
  input: { subject: string; bodyText: string },
  tenant: { displayName: string; senderIdentification: string },
): TemplateRefusal | null {
  const all = `${input.subject}\n${input.bodyText}`;
  if (FILE_BLOCK.test(all)) return 'template_has_file_block';
  if (containsOptOutInstruction(input.bodyText) || UNSUB_ADDRESS.test(all) || hasOptOutPhrase(input.bodyText)) {
    return 'template_has_optout';
  }
  if (input.bodyText.includes(ADVERTISING_LABEL)) return 'template_has_label';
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
/**
 * Hebrew points and cantillation (niqqud) are decoration for the opt-out CHECK only: `לְהַסָּרָה` must read as
 * `להסרה`. They are never stripped from stored text (pointed Hebrew is real content for this audience).
 */
const HEBREW_POINTS = /[\u0591-\u05C7]/g;
export const normaliseForLint = (s: string): string => s.replace(INVISIBLE, '').normalize('NFKC');
