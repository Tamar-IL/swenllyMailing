/**
 * apps/api/src/domain/design/gallery/build.ts — how a ready design is written down: short names for the blocks, and `make`.
 *
 * SAMPLE WORDS ARE MARKED WHERE THEY ARE WRITTEN: `‹שם המוצר›`. The marks are taken off here and the words between them are
 * remembered, so that the send check (L-15) points at exactly the words an owner forgot to replace, and nobody keeps a second
 * list of them. Everything that states a fact (a price, a date, a place, a number, a name) is between marks: a ready design
 * says nothing about a business by itself.
 */
import { parseDesign, type EmailDesign } from '../model.ts';

export const GALLERY_CATEGORIES = ['sale', 'food', 'books', 'event', 'season', 'news', 'community', 'giving', 'learning', 'service', 'welcome', 'work'] as const;
export type GalleryCategory = typeof GALLERY_CATEGORIES[number];
export type GalleryItem = {
  key: string; name: string; category: GalleryCategory; subject: string; design: EmailDesign;
  /** Other words an owner may look for it by. */
  find: string;
  /** Blocks with an empty place for the owner's picture: drawn as a place in the gallery, simply absent in a message. */
  spots: readonly string[];
};

type B = Record<string, unknown>;
export const hero = (title: string, o: B = {}): B => ({ type: 'hero', title, ...o });
export const heading = (text: string, o: B = {}): B => ({ type: 'heading', text, ...o });
export const text = (words: string, o: B = {}): B => ({ type: 'text', text: words, ...o });
export const list = (style: 'bullet' | 'check' | 'number', ...items: string[]): B => ({ type: 'list', style, items });
/** Every button of a ready design writes back to the owner: it works for a reader with no browser, and needs no address. */
export const button = (label: string, replySubject: string, o: B = {}): B => ({ type: 'button', action: 'reply', label, replySubject, ...o });
export const callout = (tone: 'accent' | 'success' | 'warning' | 'neutral', title: string, words: string): B => ({ type: 'callout', tone, title, text: words });
export const product = (title: string, description: string, price: string, o: B = {}): B => ({ type: 'product', title, description, price, ...o });
export const coupon = (title: string, code: string, note: string): B => ({ type: 'coupon', title, code, note });
export const event = (title: string, date: string, time: string, place: string, note = ''): B => ({ type: 'event', title, date, time, place, note });
export const columns = (...c: [string, string][]): B => ({ type: 'columns', columns: c.map(([title, words]) => ({ title, text: words })) });
export const quote = (words: string, author: string): B => ({ type: 'quote', text: words, author });
export const divider = (look?: 'short' | 'dots'): B => ({ type: 'divider', ...(look ? { look } : {}) });
export const spacer = (size: 'small' | 'medium' | 'large' = 'medium'): B => ({ type: 'spacer', size });
export const pictureText = (title: string, words: string, side: 'start' | 'end' = 'start'): B => ({ type: 'pictureText', spot: true, side, title, text: words });
export const prices = (title: string, ...rows: [string, string, string][]): B => ({ type: 'prices', title, rows: rows.map(([name, note, price]) => ({ name, note, price })) });
export const details = (title: string, ...rows: [string, string][]): B => ({ type: 'details', title, rows: rows.map(([label, value]) => ({ label, value })) });
export const steps = (title: string, ...rows: [string, string][]): B => ({ type: 'steps', title, rows: rows.map(([t, words]) => ({ title: t, text: words })) });
export const stats = (...rows: [string, string][]): B => ({ type: 'stats', rows: rows.map(([value, label]) => ({ value, label })) });
/** These blocks share one soft background. */
export const band = (...blocks: B[]): B[] => blocks.map((b) => ({ ...b, band: 'tint' }));

// The sample words that come back again and again, in one spelling.
export const PRICE = '‹00 ₪›', DATE = '‹יום ותאריך›', TIME = '‹00:00›', PLACE = '‹רחוב ומספר, עיר›', PHONE = '‹מספר הטלפון שלכם›';

/**
 * `loose`: found anywhere in a line. `whole`: short words an owner may write in a sentence, so only where they are all there
 * is. `meant`: a field some design writes unmarked, for the test that no sample is also one of those.
 */
const samples = { loose: new Set<string>(), whole: new Set<string>(), meant: new Set<string>() };
/** What `make` found between marks, in every ready design. */
export const markedSamples = (): { readonly [k in keyof typeof samples]: ReadonlySet<string> } => samples;
const isLoose = (s: string): boolean => s.includes('00') || s.split(' ').length > 3;
function unmark(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(unmark);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unmark(x)]));
  if (typeof v !== 'string') return v;
  if (!v.includes('‹')) samples.meant.add(v);
  for (const line of v.split('\n')) for (const m of line.matchAll(/‹([^‹›]+)›/g)) {
    if (isLoose(m[1]!)) samples.loose.add(m[1]!);
    else if (line.replace(/^\*\*|\*\*$/g, '') === m[0]) samples.whole.add(m[1]!);
    else throw new Error(`gallery: "${m[1]}" is too ordinary to stand inside a sentence`);
  }
  return v.replace(/[‹›]/g, '');
}

type Look = { palette: string; font?: 'modern' | 'classic'; masthead?: boolean; preheader?: string; find?: string };
export function make(key: string, name: string, category: GalleryCategory, subject: string, look: Look, blocks: (B | B[])[]): GalleryItem {
  const { find = '', ...frame } = look;
  const flat = blocks.flat();
  // The check for forgotten words reads the body: a sample in the subject would slip by.
  if (/[‹›]/.test(`${name}${subject}${frame.preheader ?? ''}`)) throw new Error(`gallery ${key}: a sample outside the blocks`);
  const r = parseDesign({ version: 1, masthead: true, font: 'modern', ...frame, blocks: unmark(flat) });
  if (!r.ok) throw new Error(`gallery ${key}: ${r.error.path} ${r.error.code}`);
  const spots = r.design.blocks.filter((_b, i) => flat[i]!['spot'] === true).map((b) => b.id);
  return { key, name, category, subject, design: r.design, find, spots };
}
