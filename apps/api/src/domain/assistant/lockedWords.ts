/**
 * apps/api/src/domain/assistant/lockedWords.ts — words the assistant may not write into a message, because the app owns them: the
 * advertising label, the footer's identity line, and any way to leave the list. A fake one above the real footer is how a
 * recipient is sent to a stranger's page while believing they unsubscribed.
 *
 * Returns the matched WORDS, not a yes or no: the caller refuses only what was not in the message before, so the owner's own
 * sentence stays editable and does not open the door to a second one. Narrower than the template check on purpose: "לביטול
 * ההזמנה השיבו" and a business naming itself are ordinary writing. Pure.
 */
import { ADVERTISING_LABEL } from '../broadcast/filterLint.ts';
import { normaliseForLint } from '../templates/templatesPure.ts';

export type LockedCode = 'template_has_label' | 'template_has_optout' | 'template_has_sender_identity';
export type LockedFind = { code: LockedCode; words: string };

const POINTS = /[\u0591-\u05C7]/g;
const LIST = '(?:רשימ|דיוור|תפוצ|מיילים|הדואר|המנוי|הרישום)';
const OPTOUT: readonly RegExp[] = [
  // Leaving, and what is being left, in one sentence.
  new RegExp(`(?:להסרה|להסיר|הסרה|להפסק\\S*|להפסיק|הפסקת|לביטול|לבטל|לרדת|לצאת|לעזוב|הסירו)[^\\n.!?]{0,40}?${LIST}`, 'g'),
  // The bare forms every unsubscribe line uses, when they come with something to do.
  /(?:להסרה|(?:לא|אינכם) מעוניינ\S*(?: עוד| יותר)?)[^\n]{0,60}?(?:https?:\/\/\S+|\S+@\S+|שלחו|השיבו|לחצו|היכנסו|כתבו)/g,
  /\b(?:unsubscribe|opt[\s-]?out|remove me|stop mailing)\b/gi,
  /\+unsub-[a-z2-7]{26}@/gi,
];

export function lockedWords(text: string, tenant: { displayName: string; senderIdentification: string }): LockedFind[] {
  const t = normaliseForLint(text).replace(POINTS, '');
  const found: LockedFind[] = [];
  if (t.includes(ADVERTISING_LABEL)) found.push({ code: 'template_has_label', words: ADVERTISING_LABEL });
  const name = tenant.displayName.trim(), identity = tenant.senderIdentification.trim();
  if (name.length >= 3 && t.includes(`${name} ·`)) found.push({ code: 'template_has_sender_identity', words: `${name} ·` });
  // An identity line that is only the business name is a word the owner uses in every message; one with an address is the footer's.
  if (identity.length >= 3 && identity !== name && /[\d@·|]/.test(identity) && t.includes(identity)) found.push({ code: 'template_has_sender_identity', words: identity });
  for (const re of OPTOUT) for (const m of t.matchAll(re)) found.push({ code: 'template_has_optout', words: m[0].trim() });
  return found;
}

/** The first locked words that are new, or `null`. */
export function newLockedWords(next: string, before: string, tenant: { displayName: string; senderIdentification: string }): LockedCode | null {
  const had = lockedWords(before, tenant).map((f) => `${f.code}\n${f.words}`);
  for (const f of lockedWords(next, tenant)) {
    const i = had.indexOf(`${f.code}\n${f.words}`);
    if (i < 0) return f.code;
    had.splice(i, 1);   // written twice where it stood once is new too
  }
  return null;
}
