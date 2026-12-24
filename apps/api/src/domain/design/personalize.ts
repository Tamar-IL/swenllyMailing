/**
 * apps/api/src/domain/design/personalize.ts — merge fields: `{שם}`, `{שם|חברים}`, `{שם פרטי|...}`.
 *
 * THE VALUE IS UNTRUSTED. A subscriber's display name comes from the `From:` header they sent (or from an
 * imported list), so it is an outsider's text landing in the owner's voice. `cleanName` strips everything
 * that could mean something to the layers it passes through: header line breaks, the inline markup, merge
 * and lane braces, bidi overrides, and anything shaped like a link or an address. A "name" that is really a
 * URL is not a name, and is treated as absent.
 */
export type Person = { name: string | null };

const TOKEN = /( ?)\{\s*(שם פרטי|שם)\s*(?:\|([^{}\n]{0,60}))?\}/g;
const tokens = (): RegExp => new RegExp(TOKEN.source, 'g');

export function cleanName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.normalize('NFC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g, ' ')
    .replace(/[{}<>*_^=|[\]\\`"]/g, '')
    .replace(/\s+/g, ' ').trim();
  if (s === '' || /@|https?:|www\.|\/\//i.test(s) || /\.[a-z]{2,}\b/i.test(s) || !/\p{L}/u.test(s) || /\d{4,}/.test(s)) return null;
  const cut = [...s].slice(0, 40).join('').trim();
  return cut === '' ? null : cut;
}

/** Replace every merge field. A missing name uses the owner's fallback, and with no fallback leaves no gap. */
export function personalise(text: string, person: Person | null): string {
  if (person === null || !text.includes('{')) return text;   // null = the stored, not-yet-addressed form
  const name = cleanName(person.name);
  return text.replace(tokens(), (_m, space: string, kind: string, fallback: string | undefined) => {
    const value = name === null ? (fallback ?? '').trim() : kind === 'שם פרטי' ? name.split(' ')[0]! : name;
    return value === '' ? '' : `${space}${value}`;   // an empty field takes its leading space with it
  });
}

export const hasMergeField = (text: string): boolean => tokens().test(text);
/** Fields with no fallback: they read badly for everyone whose name we do not have. */
export const fieldsWithoutFallback = (text: string): string[] =>
  [...text.matchAll(tokens())].filter((m) => (m[3] ?? '').trim() === '').map((m) => m[0].trim());
