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
import { fakeLeaveHits } from '../templates/templatesPure.ts';
import { readAs } from './piiTokens.ts';

export type LockedCode = 'template_has_label' | 'template_has_optout' | 'template_has_sender_identity';
export type LockedFind = { code: LockedCode; words: string };

const POINTS = /[\u0591-\u05C7]/g;
/** Something to do about it: an address, a link, or an instruction. */
const ACT = '(?:https?:\\/\\/|[^\\s@]+@[^\\s@]|לחצ|לחיצה|השיב|להשיב|שלח|כתב|היכנס|פנו|פנה|כאן)';
/** The mailing itself. `רשימת ההמתנה`, `הרישום לסדנה` and `רשימת מבצעים` are other things. */
const LIST = '(?:מה?רשימ|(?:רשימ|הודע|עדכונ)\\S* ה?(?:תפוצה|דיוור)|דיוור|תפוצה|ה?מיילים|קבלת ה?(?:מייל|הודעות|עדכונים))';
const LEAVE = '(?:להסרה|להסיר|הסרה|הסר(?![\\u05D0-\\u05EA])|להפסק\\S*|להפסיק|הפסקת|לביטול|לבטל|ביטול|לרדת|לצאת|לעזוב|הסירו אות)';
const OPTOUT: readonly RegExp[] = [
  // Leaving, the mailing, and what to do about it, in any of the usual orders.
  new RegExp(`${LEAVE}[^.!?]{0,40}?${LIST}[^!?]{0,60}?${ACT}`, 'g'),
  new RegExp(`${ACT}[^.!?]{0,40}?${LEAVE}[^.!?]{0,40}?${LIST}`, 'g'),
  // The bare forms every unsubscribe line uses.
  new RegExp(`(?<![\\u05D0-\\u05EA])(?:להסרה|הסרה|הסר)\\s*[,:;.\\-–|]*\\s*(?:(?:מיידית|קלה|מהירה|נא)\\s*,?\\s*)?${ACT}`, 'g'),
  new RegExp(`(?:לא|אינכם|אינך) מעוניינ\\S*(?: עוד| יותר)?(?: (?:לקבל|להמשיך לקבל|בקבלת|במיילים|בדיוור)[^.!?]{0,40})?\\s*[?,:.\\-–]*\\s*(?:נא\\s*)?${ACT}`, 'g'),
  new RegExp(`(?:לביטול|לבטל)(?: את)? (?:המנוי|הרישום|ההרשמה)\\s*[,:\\-–]*\\s*(?:לחצו\\s*)?(?:כאן)?\\s*[,:\\-–]*\\s*https?:\\/\\/`, 'g'),
  /\b(?:unsubscribe|opt[\s-]?out|remove me|stop mailing)\b/gi,
  /\+unsub-[a-z2-7]{26}@/gi,
];
/** A link or address this close to the words is part of them: the owner's own sentence with somebody else's link is a new sentence. */
const NEAR = 90;
const TARGET = /https?:\/\/\S+|[^\s@]+@[^\s@]+/g;

export function lockedWords(text: string, tenant: { displayName: string; senderIdentification: string }): LockedFind[] {
  const t = text.replace(POINTS, '');
  const found: LockedFind[] = [];
  if (t.includes(ADVERTISING_LABEL)) found.push({ code: 'template_has_label', words: ADVERTISING_LABEL });
  const name = tenant.displayName.trim(), identity = tenant.senderIdentification.trim();
  if (name.length >= 3 && t.includes(`${name} ·`)) found.push({ code: 'template_has_sender_identity', words: `${name} ·` });
  // An identity line that is only the business name is a word the owner uses in every message; one with an address is the footer's.
  if (identity.length >= 3 && identity !== name && /[\d@·|]/.test(identity) && t.includes(identity)) found.push({ code: 'template_has_sender_identity', words: identity });
  for (const re of OPTOUT) for (const m of t.matchAll(re)) {
    const around = t.slice(Math.max(0, m.index! - NEAR), m.index! + m[0].length + NEAR);
    found.push({ code: 'template_has_optout', words: [m[0].trim(), ...(around.match(TARGET) ?? [])].join(' ') });
  }
  for (const words of fakeLeaveHits(t)) found.push({ code: 'template_has_optout', words });
  return found;
}

type Tenant = { displayName: string; senderIdentification: string };
function firstNew(next: string, before: string, tenant: Tenant): LockedCode | null {
  const had = lockedWords(before, tenant).map((f) => `${f.code}\n${f.words}`);
  for (const f of lockedWords(next, tenant)) {
    const i = had.indexOf(`${f.code}\n${f.words}`);
    if (i < 0) return f.code;
    had.splice(i, 1);   // written twice where it stood once is new too
  }
  return null;
}

/** The first locked words that are new to some reader (as typed, without a name, with one), or `null`. Lines are read on into each other. */
export function newLockedWords(next: string, before: string, tenant: Tenant): LockedCode | null {
  const n = readAs(next), b = readAs(before);
  return firstNew(n.typed, b.typed, tenant) ?? firstNew(n.nameless, b.nameless, tenant) ?? firstNew(n.named, b.named, tenant);
}
