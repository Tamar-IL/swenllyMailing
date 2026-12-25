/** apps/web/src/lib/gallery.ts — finding and ordering the ready designs. */
import type { GallerySummary } from './api.ts';
import { currentLang } from '../i18n/lang.ts';
import { fold, forms, SMALL, stem } from '../i18n/spelling.ts';

export type DesignSort = 'suggested' | 'name' | 'short';

/** The words of a search, or of what is searched: quotes and marks aside, so `נדל"ן` and `נדלן` are one word. */
export const searchKey = (s: string): string[] =>
  s.normalize('NFKC').toLowerCase().replace(/["'`´’‘“”\u05F3\u05F4\p{Cf}\p{Mn}]/gu, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** Every word of the search is in the text, from its beginning or inside a word. An empty search finds everything. */
export function matches(search: string, text: string): boolean {
  const words = searchKey(text);
  return searchKey(search).every((w) => words.some((x) => x.includes(w)));
}

/** One letter wrong, missing or too many. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (x: string, n: number): string => x.slice(i + n);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1);
}
/** How well one word of a search says one word of a design: 0 = not at all. */
function likeness(w: string, x: string): number {
  if (x === w) return 5;
  if (w.length >= 2 && x.startsWith(w)) return 4;
  const [a, b] = [fold(w), fold(x)];
  if (a === b && a.length >= 2 && Math.max(w.length, x.length) - a.length <= a.length) return 4;
  const [p, q] = [stem(w), stem(x)];
  if (p === q && p.length >= 2) return 3;
  if (p.length >= 3 && b.startsWith(p)) return 3;
  if (w.length >= 3 && x.includes(w)) return 2;
  return w.length >= 5 && nearly(w, x) ? 1 : 0;
}
type Texts = { /** Its name, which counts most. */ name: string; words: string; topic: string };
export type Found = {
  items: GallerySummary[];
  /** `all`: every word was found. `near`: no design has them all, these have the most. `nothing`: not one word; the whole list. */
  how: 'all' | 'near' | 'nothing';
};
/** The designs for a search, the best first. The words may come in any order. */
export function findDesigns(items: readonly GallerySummary[], search: string, textsOf: (i: GallerySummary) => Texts): Found {
  const said = searchKey(search), telling = said.filter((w) => !SMALL.has(w)), asked = telling.length > 0 ? telling : said;
  if (asked.length === 0) return { items: [...items], how: 'all' };
  const scored = items.map((item, at) => {
    const t = textsOf(item);
    // The name of a topic is a poorer answer than a design's own words.
    const places = [[searchKey(t.name), 3], [searchKey(t.words), 2], [searchKey(t.topic), 1]] as const;
    const each = asked.map((w) => Math.max(...forms(w).flatMap((f, n) => places.map(([words, weight]) => weight * Math.max(0, ...words.map((x) => likeness(f, x))) - (n === 0 ? 0 : 0.5)))));
    return { item, at, hits: each.filter((n) => n > 0).length, score: each.reduce((a, n) => a + Math.max(0, n), 0) };
  });
  const most = Math.max(...scored.map((s) => s.hits), 0);
  if (most === 0) return { items: [...items], how: 'nothing' };
  const best = scored.filter((s) => s.hits === most).sort((a, b) => b.score - a.score || a.at - b.at);
  // Next to a design that says the word itself, one of the same topic, or with a word that only looks like it, is noise.
  const top = best[0]!.score;
  return { items: best.filter((s) => s.score >= top * 0.4).map((s) => s.item), how: most === asked.length ? 'all' : 'near' };
}

/** `suggested` is the order of the server. */
export function sortDesigns(items: readonly GallerySummary[], by: DesignSort, nameOf: (i: GallerySummary) => string): GallerySummary[] {
  if (by === 'suggested') return [...items];
  const byName = (a: GallerySummary, b: GallerySummary): number => nameOf(a).localeCompare(nameOf(b), currentLang());
  return [...items].sort(by === 'name' ? byName : (a, b) => a.blocks - b.blocks || byName(a, b));
}
