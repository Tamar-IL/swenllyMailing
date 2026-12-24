/**
 * apps/api/src/domain/design/model.ts — what a designed email IS: a versioned list of blocks.
 *
 * A design is DATA, never markup. Nobody (the owner's browser, the assistant, a pasted template) can
 * hand this system HTML: they hand it blocks, `parseDesign` rebuilds them from known keys only, and
 * `render.ts` is the one place that turns them into HTML, escaping every string. That is what makes a
 * rich email as safe to build as a plain one, and it is why the text part and the HTML part can never say
 * different things: both are rendered from this value.
 *
 * A PICTURE is named by id, never by address, and travels inside the message (`render.ts`). Filters may still remove it,
 * so every picture carries its own words (`alt`), a title over one is live text, and the lint keeps refusing a message
 * that has little to say without them (L-02).
 */
import { inlineText } from './markup.ts';
import { HEX, PALETTE_IDS, type PaletteId } from './theme.ts';

export type Align = 'start' | 'center';
/** Dynamic content: who sees the block. `null` = everyone. */
export type BlockAudience = { groupId: string; mode: 'in' | 'not_in' } | null;

/** What the SERVER knows about a library picture. `sha256` is in the design so that approving a message approves these bytes. */
export type PictureFacts = { pictureId: string; sha256: string; width: number; height: number; bytes: number; kind: 'jpeg' | 'png' };
/** A picture as a block uses it. `alt` is required: it is what a reader whose pictures were removed gets instead. */
export type PictureRef = PictureFacts & { alt: string };

/**
 * A LOOK THAT IS THE ORDINARY ONE IS ABSENT, here and in every optional field below: a design saved before the field existed
 * parses back byte for byte, so its digest and its approval still hold.
 */
export type HeroLook = 'dark' | 'light' | 'frame' | 'side';
/** `band`: the block sits on a soft background from side to side; neighbours that have it share one. */
type Of<K extends string, F> = { id: string; type: K; showTo: BlockAudience; band?: 'tint' } & F;
export type HeroBlock = Of<'hero', { kicker: string; title: string; subtitle: string; picture?: PictureRef; look?: HeroLook }>;
export type HeadingBlock = Of<'heading', { text: string; level: 1 | 2; align: Align; look?: 'rule' }>;
export type TextBlock = Of<'text', { text: string; align: Align; size: 'small' | 'normal' | 'large' }>;
export type ListBlock = Of<'list', { style: 'bullet' | 'check' | 'number'; items: string[] }>;
export type ButtonBlock = Of<'button', {
  label: string;
  /** `reply` opens a mail to the owner: the call to action that works for a reader who has no browser at all. */
  action: 'link' | 'reply'; url: string; replySubject: string; style: 'solid' | 'outline'; shape?: 'pill' | 'wide';
}>;
export type CalloutBlock = Of<'callout', { title: string; text: string; tone: 'accent' | 'success' | 'warning' | 'neutral' }>;
export type ProductBlock = Of<'product', { title: string; description: string; price: string; oldPrice: string; note: string; picture?: PictureRef }>;
export type CouponBlock = Of<'coupon', { title: string; code: string; note: string }>;
export type EventBlock = Of<'event', { title: string; date: string; time: string; place: string; note: string }>;
export type ColumnsBlock = Of<'columns', { columns: { title: string; text: string }[] }>;
export type QuoteBlock = Of<'quote', { text: string; author: string }>;
export type DividerBlock = Of<'divider', { look?: 'short' | 'dots' }>;
export type SpacerBlock = Of<'spacer', { size: 'small' | 'medium' | 'large' }>;
/** `name`, `sizeText` and `requestAddress` are written by the SERVER (`service.ts`), whatever the client sent. */
export type FileBlock = Of<'file', { fileId: string; name: string; sizeText: string; requestAddress: string }>;
/** `url` is optional; when there is one it is also printed under the picture, like every link. */
export type PictureBlock = Of<'picture', { picture: PictureRef; size: 'full' | 'medium' | 'small'; caption: string; url: string }>;
export type PictureTextBlock = Of<'pictureText', { picture?: PictureRef; side: 'start' | 'end'; title: string; text: string; url: string }>;

/** A price list. `price` is words, not a number: "לפי הזמנה" is a price too. */
export type PricesBlock = Of<'prices', { title: string; rows: { name: string; note: string; price: string }[] }>;
/** Pairs: opening hours, ways to reach us, the facts of a flat. */
export type DetailsBlock = Of<'details', { title: string; rows: { label: string; value: string }[] }>;
export type StepsBlock = Of<'steps', { title: string; rows: { title: string; text: string }[] }>;
/** Big numbers. The label goes on from the number ("12 סניפים"), because that is how the text part reads. */
export type StatsBlock = Of<'stats', { rows: { value: string; label: string }[] }>;

export type Block = HeroBlock | HeadingBlock | TextBlock | ListBlock | ButtonBlock | CalloutBlock | ProductBlock
  | CouponBlock | EventBlock | ColumnsBlock | QuoteBlock | DividerBlock | SpacerBlock | FileBlock
  | PictureBlock | PictureTextBlock | PricesBlock | DetailsBlock | StepsBlock | StatsBlock;
export type BlockType = Block['type'];
export const BLOCK_TYPES: readonly BlockType[] = ['hero', 'heading', 'text', 'list', 'button', 'callout', 'product', 'coupon', 'event', 'columns', 'quote', 'divider', 'spacer', 'file', 'picture', 'pictureText', 'prices', 'details', 'steps', 'stats'];

export type EmailDesign = {
  version: 1;
  palette: PaletteId;
  /** A custom brand colour. Darkened at render time until it is readable. */
  accent: string | null;
  font: 'modern' | 'classic';
  /** Print the business name above the content: the brand line for mail that cannot carry a logo. */
  masthead: boolean;
  /** Shown in place of the business name, which becomes its alternative text. */
  logo?: PictureFacts;
  /** The line mail clients show beside the subject. */
  preheader: string;
  blocks: Block[];
};

export const DESIGN_LIMITS = { blocks: 60, items: 30, text: 5000, short: 200, label: 60, url: 2000, columns: 3, steps: 12, stats: 4 } as const;

export type DesignError = { path: string; code: 'required' | 'too_long' | 'invalid' | 'unknown_block' | 'too_many' | 'reserved_token' };
export type DesignParse = { ok: true; design: EmailDesign } | { ok: false; error: DesignError };

class Bad extends Error {
  readonly error: DesignError;
  constructor(path: string, code: DesignError['code']) { super(`${path}: ${code}`); this.error = { path, code }; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Controls (tab and newline survive), bidi overrides, invisible tag characters, and halves of a character. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E01EF}]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;
/** A lane token typed as text would bypass the file block (and its email path). Zero-width-tolerant, like the template check. */
const RESERVED = /\{\{\s*swenlly\s*:/i;
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060-\u206F]/g;
/** Also as it will be READ, with the bold and highlight marks gone: `{{swen**lly**:` is the same token. */
export const hasLaneToken = (s: string): boolean => [s, inlineText(s)].some((v) => RESERVED.test(v.replace(INVISIBLE, '').normalize('NFKC')));

type Rec = Record<string, unknown>;
const rec = (v: unknown, path: string): Rec => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Bad(path, 'invalid');
  return v as Rec;
};
function text(o: Rec, key: string, path: string, max: number, opts: { required?: boolean; multiline?: boolean } = {}): string {
  const v = o[key];
  if (v === undefined || v === null) { if (opts.required) throw new Bad(`${path}.${key}`, 'required'); return ''; }
  if (typeof v !== 'string') throw new Bad(`${path}.${key}`, 'invalid');
  // Before any pattern runs: the patterns are not all linear, and a field this long is refused anyway.
  if (v.length > max * 4 + 200) throw new Bad(`${path}.${key}`, 'too_long');
  let s = v.replace(/\r\n?/g, '\n').replace(UNSAFE, '');
  if (!opts.multiline) s = s.replace(/\s+/g, ' ');
  s = opts.multiline ? s.trimEnd() : s.trim();
  if (opts.required && s.trim() === '') throw new Bad(`${path}.${key}`, 'required');
  if ([...s].length > max) throw new Bad(`${path}.${key}`, 'too_long');
  if (hasLaneToken(s)) throw new Bad(`${path}.${key}`, 'reserved_token');
  return s;
}
const oneOf = <T extends string | number>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? v as T : dflt);

/** http(s), no credentials, and none of the characters that would break out of an attribute or a sentence. */
export function safeUrl(raw: string): string | null {
  const s = raw.trim();
  if (/\p{Cf}/u.test(s)) return null;   // an invisible character makes one address look like another
  if (s.length > DESIGN_LIMITS.url || !/^https?:\/\/[^\s<>"'`\\{}|^[\]()]+$/i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.username !== '' || u.password !== '' || !u.hostname.includes('.')) return null;
    // A host in other letters is written the way it is really looked up: `раypal.com` in Cyrillic must not pass for the original.
    // Hebrew is this audience's own alphabet and has no look-alikes of Latin, so a Hebrew address stays readable.
    const host = /^https?:\/\/([^/?#:]+)/i.exec(s)![1]!;
    // eslint-disable-next-line no-control-regex
    return /[^\u0000-\u007F\u05D0-\u05EA]/.test(host) ? s.replace(host, u.hostname) : s;
  } catch { return null; }
}

function audience(v: unknown, path: string): BlockAudience {
  if (v === undefined || v === null) return null;
  const o = rec(v, path);
  if (typeof o['groupId'] !== 'string' || !UUID.test(o['groupId'])) throw new Bad(`${path}.groupId`, 'invalid');
  return { groupId: o['groupId'].toLowerCase(), mode: oneOf(o['mode'], ['in', 'not_in'] as const, 'in') };
}

function pictureFacts(v: unknown, path: string): PictureFacts {
  const o = rec(v, path);
  if (typeof o['pictureId'] !== 'string' || !UUID.test(o['pictureId'])) throw new Bad(`${path}.pictureId`, 'invalid');
  // Carried so a STORED design parses back whole; `prepareDesign` overwrites all of it from the library on every save.
  const n = (key: string): number => { const x = o[key]; return typeof x === 'number' && Number.isInteger(x) && x > 0 && x < 1e8 ? x : 1; };
  return {
    pictureId: o['pictureId'].toLowerCase(), sha256: typeof o['sha256'] === 'string' && /^[0-9a-f]{64}$/.test(o['sha256']) ? o['sha256'] : '',
    width: n('width'), height: n('height'), bytes: n('bytes'), kind: oneOf(o['kind'], ['jpeg', 'png'] as const, 'jpeg'),
  };
}
function pictureRef(v: unknown, path: string): PictureRef {
  const alt = text(rec(v, path), 'alt', path, DESIGN_LIMITS.short, { required: true });
  if (!says(alt)) throw new Bad(`${path}.alt`, 'required');   // where pictures are blocked, these words are all there is
  return { ...pictureFacts(v, path), alt };
}
/** An absent picture stays absent (no `picture: null`), so a design saved before pictures existed parses back byte for byte. */
const optionalPicture = (o: Rec, path: string): { picture?: PictureRef } =>
  (o['picture'] === undefined || o['picture'] === null ? {} : { picture: pictureRef(o['picture'], `${path}.picture`) });

function block(raw: unknown, index: number, ids: Set<string>): Block {
  const path = `blocks.${index}`;
  const o = rec(raw, path);
  const wanted = typeof o['id'] === 'string' && /^[a-z0-9-]{1,40}$/i.test(o['id']) ? o['id'] : `b${index + 1}`;
  let id = wanted;
  for (let n = 2; ids.has(id); n++) id = `${wanted.slice(0, 34)}-${n}`;
  ids.add(id);
  const base = { id, showTo: audience(o['showTo'], `${path}.showTo`), ...(o['band'] === 'tint' ? { band: 'tint' as const } : {}) };
  const L = DESIGN_LIMITS;
  const t = (key: string, max: number, opts?: { required?: boolean; multiline?: boolean }): string => text(o, key, path, max, opts);
  const align = oneOf(o['align'], ['start', 'center'] as const, 'start');
  /** A link that may be left out, and must be a real one when it is not. */
  const optionalUrl = (): string => {
    const raw = t('url', L.url), url = raw === '' ? '' : safeUrl(raw);
    if (url === null) throw new Bad(`${path}.url`, 'invalid');
    return url;
  };
  /** One of the named looks, or nothing at all. */
  const optional = <K extends string, V extends string>(key: K, allowed: readonly V[]): { [k in K]?: V } =>
    (allowed.includes(o[key] as V) ? { [key]: o[key] } as { [k in K]: V } : {});
  /** Rows of short fields. An empty row is a line nobody filled in, and goes; one with words must have the `required` ones. */
  const rows = <K extends string>(fields: Record<K, { max: number; required?: boolean; multiline?: boolean }>, max: number): Record<K, string>[] => {
    const given = o['rows'];
    if (!Array.isArray(given)) throw new Bad(`${path}.rows`, 'required');
    if (given.length > max) throw new Bad(`${path}.rows`, 'too_many');
    const keys = Object.keys(fields) as K[];
    const out = given.flatMap((raw, i): Record<K, string>[] => {
      const p = `${path}.rows.${i}`, r = rec(raw, p);
      const row = Object.fromEntries(keys.map((k) => [k, text(r, k, p, fields[k].max, { multiline: fields[k].multiline ?? false })])) as Record<K, string>;
      if (keys.every((k) => row[k].trim() === '')) return [];
      for (const k of keys) if (fields[k].required && row[k] === '') throw new Bad(`${p}.${k}`, 'required');
      return [row];
    });
    if (out.length === 0) throw new Bad(`${path}.rows`, 'required');
    return out;
  };
  switch (o['type']) {
    case 'hero': return { ...base, type: 'hero', kicker: t('kicker', L.label), title: t('title', L.short, { required: true }), subtitle: t('subtitle', 400, { multiline: true }), ...optionalPicture(o, path), ...optional('look', ['dark', 'light', 'frame', 'side'] as const) };
    case 'heading': return { ...base, type: 'heading', text: t('text', L.short, { required: true }), level: oneOf(o['level'], [1, 2] as const, 2), align, ...optional('look', ['rule'] as const) };
    case 'text': return { ...base, type: 'text', text: t('text', L.text, { required: true, multiline: true }), align, size: oneOf(o['size'], ['small', 'normal', 'large'] as const, 'normal') };
    case 'list': {
      if (!Array.isArray(o['items'])) throw new Bad(`${path}.items`, 'required');
      if (o['items'].length > L.items) throw new Bad(`${path}.items`, 'too_many');
      const items = o['items'].map((v, i) => text({ v }, 'v', `${path}.items.${i}`, 500)).filter((s) => s !== '');
      if (items.length === 0) throw new Bad(`${path}.items`, 'required');
      return { ...base, type: 'list', style: oneOf(o['style'], ['bullet', 'check', 'number'] as const, 'bullet'), items };
    }
    case 'button': {
      const action = oneOf(o['action'], ['link', 'reply'] as const, 'link');
      const rawUrl = t('url', L.url);
      const url = action === 'link' ? safeUrl(rawUrl) : '';
      if (url === null) throw new Bad(`${path}.url`, rawUrl === '' ? 'required' : 'invalid');
      const label = t('label', L.label, { required: true });
      // The label would become a link of its own, inside the button's link, to somewhere else.
      if (/https?:\/\//i.test(label)) throw new Bad(`${path}.label`, 'invalid');
      return { ...base, type: 'button', label, action, url, replySubject: action === 'reply' ? t('replySubject', 120) : '', style: oneOf(o['style'], ['solid', 'outline'] as const, 'solid'), ...optional('shape', ['pill', 'wide'] as const) };
    }
    case 'callout': return { ...base, type: 'callout', title: t('title', L.short), text: t('text', 2000, { required: true, multiline: true }), tone: oneOf(o['tone'], ['accent', 'success', 'warning', 'neutral'] as const, 'accent') };
    case 'product': return { ...base, type: 'product', title: t('title', L.short, { required: true }), description: t('description', 1000, { multiline: true }), price: t('price', 40), oldPrice: t('oldPrice', 40), note: t('note', L.short), ...optionalPicture(o, path) };
    case 'coupon': return { ...base, type: 'coupon', title: t('title', L.short), code: t('code', 40, { required: true }), note: t('note', L.short) };
    case 'event': return { ...base, type: 'event', title: t('title', L.short, { required: true }), date: t('date', 80, { required: true }), time: t('time', 80), place: t('place', L.short), note: t('note', 500, { multiline: true }) };
    case 'columns': {
      const cols = o['columns'];
      if (!Array.isArray(cols) || cols.length < 2) throw new Bad(`${path}.columns`, 'required');
      if (cols.length > L.columns) throw new Bad(`${path}.columns`, 'too_many');
      return { ...base, type: 'columns', columns: cols.map((c, i) => {
        const p = `${path}.columns.${i}`, r = rec(c, p);
        return { title: text(r, 'title', p, 120), text: text(r, 'text', p, 1000, { required: true, multiline: true }) };
      }) };
    }
    case 'quote': return { ...base, type: 'quote', text: t('text', 1000, { required: true, multiline: true }), author: t('author', 120) };
    case 'divider': return { ...base, type: 'divider', ...optional('look', ['short', 'dots'] as const) };
    case 'spacer': return { ...base, type: 'spacer', size: oneOf(o['size'], ['small', 'medium', 'large'] as const, 'medium') };
    case 'file': {
      const fileId = o['fileId'];
      if (typeof fileId !== 'string' || !UUID.test(fileId)) throw new Bad(`${path}.fileId`, 'invalid');
      // Carried so a STORED design parses back whole; `hydrateFiles` overwrites them on every save.
      return { ...base, type: 'file', fileId: fileId.toLowerCase(), name: t('name', 300), sizeText: t('sizeText', 40), requestAddress: t('requestAddress', 320) };
    }
    case 'picture': {
      if (o['picture'] === undefined || o['picture'] === null) throw new Bad(`${path}.picture`, 'required');
      return { ...base, type: 'picture', picture: pictureRef(o['picture'], `${path}.picture`), size: oneOf(o['size'], ['full', 'medium', 'small'] as const, 'full'), caption: t('caption', 300, { multiline: true }), url: optionalUrl() };
    }
    case 'pictureText': return { ...base, type: 'pictureText', ...optionalPicture(o, path), side: oneOf(o['side'], ['start', 'end'] as const, 'start'), title: t('title', L.short), text: t('text', 2000, { required: true, multiline: true }), url: optionalUrl() };
    case 'prices': return { ...base, type: 'prices', title: t('title', L.short), rows: rows({ name: { max: L.short, required: true }, note: { max: L.short }, price: { max: 40 } }, L.items) };
    case 'details': return { ...base, type: 'details', title: t('title', L.short), rows: rows({ label: { max: 80 }, value: { max: 300, required: true } }, L.items) };
    case 'steps': return { ...base, type: 'steps', title: t('title', L.short), rows: rows({ title: { max: L.short, required: true }, text: { max: 1000, multiline: true } }, L.steps) };
    case 'stats': return { ...base, type: 'stats', rows: rows({ value: { max: 40, required: true }, label: { max: 80, required: true } }, L.stats) };
    default: throw new Bad(`${path}.type`, 'unknown_block');
  }
}

/** Rebuild a design from untrusted JSON. Unknown keys are dropped; anything malformed is refused with its path. */
export function parseDesign(input: unknown): DesignParse {
  try {
    const o = rec(input, 'design');
    if (!Array.isArray(o['blocks']) || o['blocks'].length === 0) throw new Bad('blocks', 'required');
    if (o['blocks'].length > DESIGN_LIMITS.blocks) throw new Bad('blocks', 'too_many');
    const accent = typeof o['accent'] === 'string' ? o['accent'].toLowerCase() : null;
    if (accent !== null && !HEX.test(accent)) throw new Bad('accent', 'invalid');
    const ids = new Set<string>();
    return { ok: true, design: {
      version: 1, palette: oneOf(o['palette'], PALETTE_IDS, 'navy'), accent,
      font: oneOf(o['font'], ['modern', 'classic'] as const, 'modern'), masthead: o['masthead'] !== false,
      ...(o['logo'] === undefined || o['logo'] === null ? {} : { logo: pictureFacts(o['logo'], 'logo') }),
      preheader: text(o, 'preheader', 'design', 150),
      blocks: o['blocks'].map((b, i) => block(b, i, ids)),
    } };
  } catch (err) {
    if (err instanceof Bad) return { ok: false, error: err.error };
    throw err;
  }
}

export const fileBlocksOf = (d: EmailDesign): FileBlock[] => d.blocks.filter((b): b is FileBlock => b.type === 'file');
/** The picture of a block, if it has one. */
export const pictureOf = (b: Block): PictureRef | null => ('picture' in b ? b.picture ?? null : null);
/** Every distinct picture a design shows, the logo included: what is attached, each once, and what the budget counts. */
export function picturesOf(d: EmailDesign, blocks: readonly Block[] = d.blocks): PictureFacts[] {
  const all = [...(d.logo && d.masthead ? [d.logo] : []), ...blocks.map(pictureOf).filter((p): p is PictureRef => p !== null)];
  return [...new Map(all.map((p) => [p.pictureId, p])).values()];
}
/** What the pictures of a message weigh together. */
export const pictureWeight = (d: EmailDesign | null): number => (d === null ? 0 : picturesOf(d).reduce((n, p) => n + p.bytes, 0));
/** Every group a block is conditional on, de-duplicated. */
export const groupsOf = (d: EmailDesign): string[] => [...new Set(d.blocks.flatMap((b) => (b.showTo ? [b.showTo.groupId] : [])))];
/** Blocks that say something: a message made only of dividers, spacers and invisible characters is empty. */
export const isContentBlock = (b: Block): boolean => {
  switch (b.type) {
    case 'divider': case 'spacer': return false;
    case 'file': case 'button': return true;
    case 'picture': return says(b.picture.alt) || says(b.caption);
    case 'list': return b.items.some(says);
    case 'columns': return b.columns.some((c) => says(c.title) || says(c.text));
    case 'coupon': return says(b.code) || says(b.title);
    case 'prices': case 'details': case 'steps': case 'stats': return b.rows.some((r) => Object.values(r).some(says));
    case 'hero': case 'heading': case 'text': case 'callout': case 'product': case 'event': case 'quote': case 'pictureText':
      return says('title' in b ? b.title : '') || says('text' in b ? b.text : '');
  }
};
/** Something a reader sees. A few letters are drawn as nothing (Hangul fillers, the empty Braille cell), and they say nothing. */
export const says = (s: string): boolean => /[\p{L}\p{N}\p{P}\p{S}]/u.test(s.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, ''));
