/** apps/web/src/lib/gallery.ts — finding and ordering the ready designs. */
import type { GallerySummary } from './api.ts';
import { currentLang } from '../i18n/lang.ts';

export type DesignSort = 'suggested' | 'name' | 'short';

/** The words of a search, or of what is searched: quotes and marks aside, so `נדל"ן` and `נדלן` are one word. */
export const searchKey = (s: string): string[] =>
  s.normalize('NFKC').toLowerCase().replace(/["'`´’‘“”\u05F3\u05F4\p{Cf}\p{Mn}]/gu, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** Every word of the search is in the text, from its beginning or inside a word. An empty search finds everything. */
export function matches(search: string, text: string): boolean {
  const words = searchKey(text);
  return searchKey(search).every((w) => words.some((x) => x.includes(w)));
}

/** `suggested` is the order of the server. */
export function sortDesigns(items: readonly GallerySummary[], by: DesignSort, nameOf: (i: GallerySummary) => string): GallerySummary[] {
  if (by === 'suggested') return [...items];
  const byName = (a: GallerySummary, b: GallerySummary): number => nameOf(a).localeCompare(nameOf(b), currentLang());
  return [...items].sort(by === 'name' ? byName : (a, b) => a.blocks - b.blocks || byName(a, b));
}
