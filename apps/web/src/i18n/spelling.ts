/**
 * apps/web/src/i18n/spelling.ts — how words of either language are brought together for a search. Rules of spelling, not
 * words of the screen: both languages are searched in both.
 */
const FINAL: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
/** Full and short spelling in one: `קייטרינג`, `קיטרינג` and `קטרינג`. The first letter stays, or `יום` would be `מ`. */
export const fold = (w: string): string => {
  const plain = w.replace(/[ךםןףץ]/g, (c) => FINAL[c]!);
  return plain[0]! + plain.slice(1).replace(/[יו]/g, '');
};
/** So little is left of a long word that it would be any word. */
const thin = (w: string, f: string): boolean => f.length < 3 && w.length - f.length > 3;
/** Without the ending of a plural or a feminine: `הזמנות` is `הזמנה`, and `prices` is `price`. A short word is left alone: `שבת`. */
export const stem = (w: string): string => {
  if (/^[a-z]/.test(w)) return w.replace(/(?<=.{3})(?:es|s)$/, '').replace(/(?<=.{3})e$/, '');
  const s = fold(w.replace(/(?<=.{3})(?:ים|ות|ה|ת)$/, ''));
  return thin(w, s) ? w : s;
};
/** Said around a search and says nothing about a design. */
export const SMALL = new Set(['של', 'עם', 'על', 'את', 'או', 'מייל', 'במייל', 'מיילים', 'הודעה', 'עיצוב', 'עיצובים', 'תבנית', 'תבניות', 'לקוחות', 'ללקוחות', 'for', 'to', 'a', 'an', 'the', 'of', 'and', 'my', 'our', 'with', 'email', 'emails', 'mail', 'template', 'templates', 'design', 'designs']);
/** The word, and the word without a `ל`, `ה` and the like in front of it: `לחג`, `הפסח`, `ובחנוכה`. */
export const forms = (w: string): string[] => [w, ...(/^[\u05D0-\u05EA]/.test(w) ? [w.slice(1), w.slice(2)].filter((x, i) => x.length >= 2 && /^[ובלהמשכ]+$/.test(w.slice(0, i + 1))) : [])];
