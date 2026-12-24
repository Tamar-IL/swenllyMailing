/**
 * apps/api/src/domain/assistant/tools/designBlocks.ts — the blocks as the assistant sees and writes them.
 *
 * ONE table (`SHAPES`) makes the JSON schema the model is constrained by, the zod schema that is the real control, and
 * the walk that tokenises or restores contact details, so none of the three can know a field the others do not.
 *
 * Left out on purpose: `showTo` (which people see a block is the owner's choice, and a draft that has it is not the
 * assistant's to rewrite), theme details beyond the palette, and any fact about a file: the model gets `file_id` for a
 * block that is already there, may move it, and can neither add nor drop one.
 *
 * PICTURES are an opaque `picture_id` and the words that describe it (`picture_alt`, tokenised like every other string).
 * The model never sees a byte, a file name or an address. It may place a picture of the owner's library by id, and move one
 * that is there; it cannot drop one, and the words of a newly placed one are the library's, not the model's. Pure.
 */
import { z } from 'zod';
import { designBodyText } from '../../design/content.ts';
import type { Block, EmailDesign, PictureFacts, PictureRef } from '../../design/model.ts';
import { pictureOf } from '../../design/model.ts';
import { detectPii } from '../piiDetect.ts';
import { readAs } from '../piiTokens.ts';
import { PALETTE_IDS } from '../../design/theme.ts';

/** `{ rows }`: a list of small objects whose fields are all strings. */
type Field = 's' | readonly string[] | 'items' | { readonly rows: readonly string[]; readonly max: number } | 'picture';
const PICTURE = { picture_id: 'picture', picture_alt: 's' } as const;
/** Fields a stored design may leave out: the value the model sees in their place, and writes to mean "the ordinary look". */
const ORDINARY: Readonly<Record<string, string>> = { band: 'none', shape: 'rounded', look: 'plain' };
const ownOrdinary = (type: string, k: string): string | undefined => (type === 'hero' && k === 'look' ? 'accent' : ORDINARY[k]);
const OWN_SHAPES: Readonly<Record<Exclude<Block['type'], 'file'>, Readonly<Record<string, Field>>>> = {
  hero: { ...PICTURE, kicker: 's', title: 's', subtitle: 's', look: ['accent', 'dark', 'light', 'frame', 'side'] },
  heading: { text: 's', level: ['1', '2'], align: ['start', 'center'], look: ['plain', 'rule'] },
  text: { text: 's', align: ['start', 'center'], size: ['small', 'normal', 'large'] },
  list: { style: ['bullet', 'check', 'number'], items: 'items' },
  button: { label: 's', action: ['link', 'reply'], url: 's', replySubject: 's', style: ['solid', 'outline'], shape: ['rounded', 'pill', 'wide'] },
  callout: { title: 's', text: 's', tone: ['accent', 'success', 'warning', 'neutral'] },
  product: { ...PICTURE, title: 's', description: 's', price: 's', oldPrice: 's', note: 's' },
  picture: { ...PICTURE, size: ['full', 'medium', 'small'], caption: 's', url: 's' },
  pictureText: { ...PICTURE, side: ['start', 'end'], title: 's', text: 's', url: 's' },
  coupon: { title: 's', code: 's', note: 's' },
  event: { title: 's', date: 's', time: 's', place: 's', note: 's' },
  columns: { columns: { rows: ['title', 'text'], max: 3 } },
  quote: { text: 's', author: 's' },
  divider: { look: ['plain', 'short', 'dots'] },
  spacer: { size: ['small', 'medium', 'large'] },
  prices: { title: 's', rows: { rows: ['name', 'note', 'price'], max: 30 } },
  details: { title: 's', rows: { rows: ['label', 'value'], max: 30 } },
  steps: { title: 's', rows: { rows: ['title', 'text'], max: 12 } },
  stats: { rows: { rows: ['value', 'label'], max: 4 } },
};
/** Every block can sit in a tinted section; without this a draft would lose its sections when the assistant rewrites it. */
const SHAPES = Object.fromEntries(Object.entries(OWN_SHAPES).map(([t, f]) => [t, { ...f, band: ['none', 'tint'] }])) as unknown as typeof OWN_SHAPES;
const TYPES = Object.keys(SHAPES) as (keyof typeof SHAPES)[];

// ---- for the model -------------------------------------------------------------------------------
type Json = { readonly [k: string]: unknown };
const strict = (properties: Record<string, Json>): Json => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const str: Json = { type: 'string' };
const jsonField = (f: Field): Json => (f === 'picture' ? { type: 'string', description: 'A picture_id from list_pictures or from this draft, or empty for no picture.' } : f === 's' ? str : f === 'items' ? { type: 'array', items: str }
  : 'rows' in f ? { type: 'array', items: strict(Object.fromEntries(f.rows.map((k) => [k, str]))) } : { type: 'string', enum: [...f] });
export const BLOCKS_JSON_SCHEMA: Json = {
  type: 'array', description: 'The message, top to bottom. An empty string means "leave this part out".',
  items: { anyOf: [
    ...TYPES.map((t) => strict({ type: { type: 'string', enum: [t] }, ...Object.fromEntries(Object.entries(SHAPES[t]).map(([k, f]) => [k, jsonField(f)])) })),
    strict({ type: { type: 'string', enum: ['file'] }, file_id: { type: 'string', format: 'uuid' } }),
  ] },
};
export const PALETTE_JSON_SCHEMA: Json = { type: 'string', enum: [...PALETTE_IDS] };

// ---- the control ---------------------------------------------------------------------------------
const s = z.string().max(5_000).refine((v) => !v.includes('\u0000'));
const zodField = (f: Field): z.ZodTypeAny => (f === 'picture' ? z.union([z.string().uuid(), z.literal('')]).default('') : f === 's' ? s : f === 'items' ? z.array(s).max(30)
  : 'rows' in f ? z.array(z.object(Object.fromEntries(f.rows.map((k) => [k, s]))).strict()).max(f.max) : z.enum(f as [string, ...string[]]));
const blockSchema = z.union([
  ...TYPES.map((t) => z.object({ type: z.literal(t), ...Object.fromEntries(Object.entries(SHAPES[t]).map(([k, f]) => [k, k === 'picture_alt' ? s.default('') : k in ORDINARY ? zodField(f).default(ownOrdinary(t, k)!) : zodField(f)])) }).strict()),
  z.object({ type: z.literal('file'), file_id: z.string().uuid() }).strict(),
] as unknown as [z.ZodTypeAny, z.ZodTypeAny]);
export const modelDesignSchema = z.object({ palette: z.enum(PALETTE_IDS as unknown as [string, ...string[]]), preheader: s, blocks: z.array(blockSchema).min(1).max(60) }).strict();
export type ModelBlock = { type: string } & Record<string, unknown>;
export type ModelDesign = { palette: string; preheader: string; blocks: ModelBlock[] };

/** Can the assistant hold this design whole? Not when a block is shown to only some of the people. */
export const isPlainDesign = (d: EmailDesign): boolean => d.blocks.every((b) => b.showTo === null);

export const toModelDesign = (d: EmailDesign): ModelDesign => ({
  palette: d.palette, preheader: d.preheader,
  blocks: d.blocks.map((b): ModelBlock => (b.type === 'file' ? { type: 'file', file_id: b.fileId }
    : { type: b.type, ...Object.fromEntries(Object.keys(SHAPES[b.type]).map((k) => [k, modelValue(b, k)])) })),
});
function modelValue(b: Block, k: string): unknown {
  if (k === 'picture_id') return pictureOf(b)?.pictureId ?? '';
  if (k === 'picture_alt') return pictureOf(b)?.alt ?? '';
  const v = (b as unknown as Record<string, unknown>)[k];
  return k === 'level' ? String(v) : k in ORDINARY ? v ?? ownOrdinary(b.type, k) : structuredClone(v);
}

/** The pictures a written design names, in order, each once. */
export const picturesNamed = (m: ModelDesign): string[] =>
  [...new Set(m.blocks.flatMap((b) => (typeof b['picture_id'] === 'string' && b['picture_id'] !== '' ? [b['picture_id'].toLowerCase()] : [])))];
/** A picture that was not in the draft takes its words from the library: what the model wrote for it is not used. */
export const withoutNewAlts = (m: ModelDesign, current: EmailDesign | null): ModelDesign => {
  const here = new Set(current ? current.blocks.flatMap((b) => pictureOf(b)?.pictureId ?? []) : []);
  return { ...m, blocks: m.blocks.map((b) => ('picture_id' in b && !here.has(String(b['picture_id']).toLowerCase()) ? { ...b, picture_alt: '' } : b)) };
};
/** Block input again: `picture_id` and `picture_alt` back into one `picture`, or none. */
function toBlockInput(b: ModelBlock, facts: ReadonlyMap<string, PictureRef>): Record<string, unknown> {
  const { picture_id: id, picture_alt: alt, ...rest } = b;
  const found = typeof id === 'string' ? facts.get(id.toLowerCase()) : undefined;
  return { ...rest, ...(rest['level'] === undefined ? {} : { level: Number(rest['level']) }), ...(found ? { picture: { ...found, alt: alt === '' ? found.alt : alt } } : {}) };
}

/** Every free-text string of a design under a stable key, in reading order: the form `piiTokens.ts` works on. */
export function stringsOf(d: ModelDesign): Record<string, string> {
  const out: Record<string, string> = { preheader: d.preheader };
  walk(d, (key, v) => { out[key] = v; return v; });
  return out;
}
/** The same design with its strings replaced by key. */
export function withStrings(d: ModelDesign, fields: Readonly<Record<string, string>>): ModelDesign {
  const copy = structuredClone(d);
  copy.preheader = fields['preheader'] ?? copy.preheader;
  walk(copy, (key, v) => fields[key] ?? v);
  return copy;
}
function walk(d: ModelDesign, visit: (key: string, value: string) => string): void {
  d.blocks.forEach((b, i) => {
    if (b.type === 'file') return;
    for (const [k, f] of Object.entries(SHAPES[b.type as keyof typeof SHAPES])) {
      if (f === 's') b[k] = visit(`${i}.${k}`, b[k] as string);
      else if (f === 'items') b[k] = (b[k] as string[]).map((v, n) => visit(`${i}.${k}.${n}`, v));
      else if (typeof f === 'object' && 'rows' in f) b[k] = (b[k] as Record<string, string>[]).map((r, n) => Object.fromEntries(f.rows.map((c) => [c, visit(`${i}.${k}.${n}.${c}`, r[c]!)])));
    }
  });
}

/**
 * Back to design input. The owner's own theme details stay, and the file blocks must be exactly the ones that were
 * there: `null` when the model added or dropped one. The pictures that were there must all still be there; `library` holds
 * the owner's own ones the model may add (`null` as well when it named one that is in neither).
 */
export function toDesignInput(m: ModelDesign, current: EmailDesign | null, library: ReadonlyMap<string, PictureRef> = new Map(), brand: BrandLook | null = null): unknown | null {
  const pictures = new Map<string, PictureRef>([...library, ...(current?.blocks ?? []).flatMap((b) => { const p = pictureOf(b); return p ? [[p.pictureId, p] as const] : []; })]);
  const used = picturesNamed(m);
  if (used.some((id) => !pictures.has(id)) || (current?.blocks ?? []).some((b) => { const p = pictureOf(b); return p !== null && !used.includes(p.pictureId); })) return null;
  const files = new Map((current?.blocks ?? []).flatMap((b) => (b.type === 'file' ? [[b.fileId, b] as const] : [])));
  const named = m.blocks.filter((b) => b.type === 'file').map((b) => String(b['file_id']).toLowerCase());
  if (named.length !== files.size || new Set(named).size !== named.length || named.some((id) => !files.has(id))) return null;
  // A new message starts in the owner's own colours when they chose some; the palette the model named is for everybody else.
  const look = current === null && brand ? brand : {
    font: current?.font ?? 'modern', accent: m.palette === current?.palette ? current?.accent ?? null : null,
    masthead: current?.masthead ?? true, palette: m.palette, ...(current?.logo ? { logo: current.logo } : {}),
  };
  return {
    version: 1, ...look, preheader: m.preheader,
    blocks: m.blocks.map((b) => (b.type === 'file' ? files.get(String(b['file_id']).toLowerCase()) : toBlockInput(b, pictures))),
  };
}
/** The part of a design the brand decides (`domain/brand/service.ts`). */
export type BrandLook = Pick<EmailDesign, 'palette' | 'accent' | 'font' | 'masthead'> & { logo?: PictureFacts };

/**
 * The words of a design as a reader meets them, with whatever placeholders it holds left in place. File blocks are left out:
 * they are the app's own text. For checks only, so a field the parser would refuse still shows up here.
 */
export function renderedText(m: ModelDesign): string {
  const blocks = m.blocks.filter((b) => b.type !== 'file').map((b, i) => ({ ...toBlockInput(b, new Map()), id: `b${i}`, showTo: null,
    // Its words are text like any other here, whether or not the picture exists.
    ...(b['picture_alt'] ? { picture: { alt: b['picture_alt'] } } : b.type === 'picture' ? { picture: { alt: '' } } : {}) }));
  return designBodyText({ version: 1, palette: 'navy', accent: null, font: 'modern', masthead: false, preheader: '', blocks } as unknown as EmailDesign, { brandName: '', replyAddress: '' });
}

/** Complete things that are not part of a phone number: prices, decimals, percentages, dates, hours. */
const UNITS = /(?<![\d\-.:,/])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{1,2}|₪\s*\d+|\d+\s*(?:₪|%|ש["״]ח|שקל)|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}:\d{2})(?![\-.:,/]?\d)/g;
/** A mobile prefix standing alone and seven more digits, whatever symbols stand between: no price list begins with `050`. */
const MOBILE = /(?<![\d.,:/\-])0[57]\n?\d(?:[^\d\p{L}]*\d){7}(?!\d)/u;
/** An Israeli number, starting with a whole prefix in one field: 0 and 8 or 9 more digits, or 972 and as many. */
const PHONE = /(?<!\d)(?:\+?972[\s\-.()]*\d{1,2}|0(?:5\d|7\d|[23489]))(?:[\s\-.()]*\d){6,8}(?!\d)/;

/**
 * A contact detail cut in two: `חייגו 050` in one block and `7654321` in the next is a phone number to a reader, and to the
 * model. Each field is scanned alone elsewhere; here they are read end to end, the subject and preheader included, since an inbox
 * shows those side by side. Only a real phone shape counts: a price list is also digits in neighbouring fields.
 */
export function hasSplitContact(m: ModelDesign, subject: string): boolean {
  const fields = [subject, ...Object.values(stringsOf(m))];
  const typed = fields.map((f) => readAs(f).typed), nameless = fields.map((f) => readAs(f).nameless);
  return [typed, nameless].some((all) => {
    const parts = all.filter((v) => v.trim() !== '');
    return PHONE.test(parts.map((v) => v.replace(UNITS, 'א')).join('\n'))
      || MOBILE.test(parts.join('\n')) || [parts.join('\n'), parts.join('')].some((t) => detectPii(t).some((p) => p.kind === 'email'));
  });
}

/** The hidden words of a message: not in the text part, and not on the page the owner looks at. */
export const hiddenText = (m: ModelDesign): string => [m.preheader, ...m.blocks.flatMap((b) => (b.type === 'button' ? [String(b['replySubject'])] : []))].join('\n');
