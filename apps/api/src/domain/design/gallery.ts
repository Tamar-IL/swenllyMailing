/**
 * apps/api/src/domain/design/gallery.ts — the ready designs. Each is ordinary design input in the readers' language, with
 * sample words meant to be replaced, and goes through the same `parseDesign` as anything else. `gallery/` holds them by
 * subject; how one is written down is in `gallery/build.ts`.
 *
 * `test/unit/gallery.test.ts` renders and lints every one, and refuses two that are the same design with other words.
 * Shabbat-and-festival wording is left to the owner; nothing here states a halachic fact.
 */
import { markedSamples, type GalleryItem } from './gallery/build.ts';
import { SEARCH_WORDS } from './gallery/search.ts';
import { EVENTS, SEASONS } from './gallery/events.ts';
import { SERVICE, WELCOME, WORK } from './gallery/service.ts';
import { BOOKS, FOOD, SHOP } from './gallery/shop.ts';
import { COMMUNITY, GIVING, LEARNING, NEWS } from './gallery/words.ts';

export { GALLERY_CATEGORIES, type GalleryCategory, type GalleryItem } from './gallery/build.ts';

/** What the list opens with: one of each kind, the ones most businesses need first. */
const FIRST = ['sale-week', 'newsletter', 'invitation', 'price-list', 'welcome', 'campaign', 'menu-week', 'letter-personal', 'course-open', 'holiday-hours', 'new-product', 'appointment'];
const ALL = [...SHOP, ...FOOD, ...BOOKS, ...EVENTS, ...SEASONS, ...NEWS, ...COMMUNITY, ...GIVING, ...LEARNING, ...SERVICE, ...WELCOME, ...WORK];
export const GALLERY: readonly GalleryItem[] = [...FIRST.map((k) => ALL.find((g) => g.key === k)!), ...ALL.filter((g) => !FIRST.includes(g.key))];

export const galleryItem = (key: string): GalleryItem | null => GALLERY.find((g) => g.key === key) ?? null;
/** What the list shows. The design itself is asked for when one is opened: sixty of them are ten times the size of this. */
export const gallerySummary = (g: GalleryItem) => ({ key: g.key, name: g.name, category: g.category, subject: g.subject, find: `${g.find} ${SEARCH_WORDS[g.key] ?? ''}`.trim(), blocks: g.design.blocks.length });

/**
 * Sample words that are never a real message: an owner who picked a starter and forgot one would mail `שם המוצר הראשון` to
 * everybody. The marked words of today's designs, and the phrases of the first fifteen as they were written, which are still
 * in drafts and templates made from them.
 */
const EARLIER = /שם המוצר (?:החדש|הראשון|השני)|משפט (?:קצר|אחד) ש(?:מסביר|אומר)[^\n]*|(?<=^▪ )הנושא (?:הראשון|השני)(?=\s*$)|שתיים או שלוש שורות[^\n]*|כתבו כאן את[^\n]*|כאן אפשר (?:להוסיף|לצטט)[^\n]*|יתרון (?:ראשון|שני|שלישי)|(?<=^• )עדכון (?:ראשון|שני|שלישי)(?=\s*$)|^עדכון קצר (?:אחד|נוסף)\.?$|שם (?:האירוע|הכותב)(?=\s*$)|יום ותאריך|יום בשבוע(?=\s*$)|(?<=: )כתובת מלאה|(?<=: )מקום השיעור|(?<=▪ )נושא השיעור|כמה מילים על האירוע[^\n]*/gmu;
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (s: ReadonlySet<string>): string => `(?:${[...s].sort((a, b) => b.length - a.length).map(escaped).join('|')})`;
/**
 * Whole words only, longest first. `100 ₪`, `1,000 ₪`, `5 000 ₪` and `03 616 00 00` are real; `00 ₪` is a place for a price.
 * A phrase with a colon after it is a label the owner wrote (`מה צריך להביא לאיסוף: תעודה`), unless it names a row of prices or says itself that it is to be written over.
 */
const LOOSE = new RegExp(`(?<![\\p{L}\\p{N}.,:-]|\\d (?=0))${anyOf(markedSamples().loose)}(?![\\p{L}\\p{N}]|[-.,:]\\p{N}|(?<!0\\D{0,3}|^• .*|^כתבו .*):)`, 'gmu');
/** Only as a whole field of a block, between the marks the text part draws around one (`render.ts`). */
const WHOLE = new RegExp(`(?<=^|[•▪✓—] |["(]|(?:\\*\\*\\*|===) |: |^\\d+\\. )${anyOf(markedSamples().whole)}(?=$|[)"]|(?<=^• .*):| \\(| \\*\\*\\*$| ===$)`, 'gmu');

export type SampleSpots = {
  /** What is left, each once, in the order it stands in the message. */
  samples: string[];
  /** How many places that is: a price can wait in six rows. */
  places: number;
  /** One of them is marked in a design of today, and those are written so that nobody would mean them. */
  certain: boolean;
};
export function sampleSpots(text: string): SampleSpots {
  const at = (re: RegExp) => [...text.matchAll(re)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  const marked = [...at(LOOSE), ...at(WHOLE)];
  const spots: { from: number; to: number }[] = [];
  for (const x of [...marked, ...at(EARLIER)].sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = spots.at(-1);
    if (last && x.from < last.to) last.to = Math.max(last.to, x.to); else spots.push({ ...x });
  }
  return { samples: [...new Set(spots.map((x) => text.slice(x.from, x.to).trim()))], places: spots.length, certain: marked.length > 0 };
}
export const sampleWordsIn = (text: string): string[] => sampleSpots(text).samples;
