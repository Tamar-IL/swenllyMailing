/**
 * apps/api/src/domain/assistant/tools/designBlocks.ts — the blocks as the assistant sees and writes them.
 *
 * ONE table (`SHAPES`) makes the JSON schema the model is constrained by, the zod schema that is the real control, and
 * the walk that tokenises or restores contact details, so none of the three can know a field the others do not.
 *
 * Left out on purpose: `showTo` (which people see a block is the owner's choice, and a draft that has it is not the
 * assistant's to rewrite), theme details beyond the palette, and any fact about a file: the model gets `file_id` for a
 * block that is already there, may move it, and can neither add nor drop one. Pure.
 */
import { z } from 'zod';
import { designBodyText } from '../../design/content.ts';
import type { Block, EmailDesign } from '../../design/model.ts';
import { detectPii } from '../piiDetect.ts';
import { readAs } from '../piiTokens.ts';
import { PALETTE_IDS } from '../../design/theme.ts';

type Field = 's' | readonly string[] | 'items' | 'columns';
const SHAPES: Readonly<Record<Exclude<Block['type'], 'file'>, Readonly<Record<string, Field>>>> = {
  hero: { kicker: 's', title: 's', subtitle: 's' },
  heading: { text: 's', level: ['1', '2'], align: ['start', 'center'] },
  text: { text: 's', align: ['start', 'center'], size: ['small', 'normal', 'large'] },
  list: { style: ['bullet', 'check', 'number'], items: 'items' },
  button: { label: 's', action: ['link', 'reply'], url: 's', replySubject: 's', style: ['solid', 'outline'] },
  callout: { title: 's', text: 's', tone: ['accent', 'success', 'warning', 'neutral'] },
  product: { title: 's', description: 's', price: 's', oldPrice: 's', note: 's' },
  coupon: { title: 's', code: 's', note: 's' },
  event: { title: 's', date: 's', time: 's', place: 's', note: 's' },
  columns: { columns: 'columns' },
  quote: { text: 's', author: 's' },
  divider: {},
  spacer: { size: ['small', 'medium', 'large'] },
};
const TYPES = Object.keys(SHAPES) as (keyof typeof SHAPES)[];

// ---- for the model -------------------------------------------------------------------------------
type Json = { readonly [k: string]: unknown };
const strict = (properties: Record<string, Json>): Json => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const str: Json = { type: 'string' };
const jsonField = (f: Field): Json => (f === 's' ? str : f === 'items' ? { type: 'array', items: str }
  : f === 'columns' ? { type: 'array', items: strict({ title: str, text: str }) } : { type: 'string', enum: [...f] });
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
const zodField = (f: Field): z.ZodTypeAny => (f === 's' ? s : f === 'items' ? z.array(s).max(30)
  : f === 'columns' ? z.array(z.object({ title: s, text: s }).strict()).max(3) : z.enum(f as [string, ...string[]]));
const blockSchema = z.union([
  ...TYPES.map((t) => z.object({ type: z.literal(t), ...Object.fromEntries(Object.entries(SHAPES[t]).map(([k, f]) => [k, zodField(f)])) }).strict()),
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
    : { type: b.type, ...Object.fromEntries(Object.keys(SHAPES[b.type]).map((k) => [k, k === 'level' ? String((b as unknown as Record<string, unknown>)[k]) : structuredClone((b as unknown as Record<string, unknown>)[k])])) })),
});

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
      else if (f === 'columns') b[k] = (b[k] as { title: string; text: string }[]).map((c, n) => ({ title: visit(`${i}.${k}.${n}.title`, c.title), text: visit(`${i}.${k}.${n}.text`, c.text) }));
    }
  });
}

/**
 * Back to design input. The owner's own theme details stay, and the file blocks must be exactly the ones that were
 * there: `null` when the model added or dropped one.
 */
export function toDesignInput(m: ModelDesign, current: EmailDesign | null): unknown | null {
  const files = new Map((current?.blocks ?? []).flatMap((b) => (b.type === 'file' ? [[b.fileId, b] as const] : [])));
  const named = m.blocks.filter((b) => b.type === 'file').map((b) => String(b['file_id']).toLowerCase());
  if (named.length !== files.size || new Set(named).size !== named.length || named.some((id) => !files.has(id))) return null;
  return {
    version: 1, font: current?.font ?? 'modern', accent: m.palette === current?.palette ? current?.accent ?? null : null,
    masthead: current?.masthead ?? true, palette: m.palette, preheader: m.preheader,
    blocks: m.blocks.map((b) => (b.type === 'file' ? files.get(String(b['file_id']).toLowerCase()) : b['level'] === undefined ? b : { ...b, level: Number(b['level']) })),
  };
}

/**
 * The words of a design as a reader meets them, with whatever placeholders it holds left in place. File blocks are left out:
 * they are the app's own text. For checks only, so a field the parser would refuse still shows up here.
 */
export function renderedText(m: ModelDesign): string {
  const blocks = m.blocks.filter((b) => b.type !== 'file').map((b, i) => ({ ...b, id: `b${i}`, showTo: null, ...(b['level'] === undefined ? {} : { level: Number(b['level']) }) }));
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
