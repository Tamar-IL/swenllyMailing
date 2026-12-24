/**
 * apps/api/src/domain/design/unfinished.ts — the parts of a designed draft that are not finished yet.
 *
 * `parseDesign` refuses an incomplete block, rightly: what it accepts can be sent. Until now the composer therefore held
 * such a block back from the save, and leaving the page lost it. It is now stored BESIDE the design, with its place in the
 * message (`at`, an index into the whole list). Nothing here is ever rendered, sent or shown to the assistant: the shape
 * is checked only so that the owner's own editor can read it back, and the send waits until it is empty (lint L-18).
 */
import { AppError } from '../../lib/errors.ts';
import { BLOCK_TYPES, DESIGN_LIMITS, type BlockType, type EmailDesign } from './model.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type UnfinishedBlock = { id: string; type: BlockType } & { [key: string]: Json };
export type Unfinished = {
  /** The look of the message, kept only while there is no complete block and so no design to carry it. */
  frame?: { [key: string]: Json };
  blocks: { at: number; block: UnfinishedBlock }[];
};

export class UnfinishedRefused extends AppError {
  readonly status = 400;
  constructor(problem: string) { super('unfinished_invalid', 'unfinished_invalid', { problem }); }
}

const MAX_CHARS = 120_000;
// The same characters the design itself drops: controls, bidi overrides, halves of a character.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E01EF}]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,30}$/;

function clean(v: unknown, depth: number): Json {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new UnfinishedRefused('number'); return v; }
  if (typeof v === 'string') return v.replace(/\r\n?/g, '\n').replace(UNSAFE, '');
  if (depth === 0) throw new UnfinishedRefused('too_deep');
  if (Array.isArray(v)) { if (v.length > DESIGN_LIMITS.items) throw new UnfinishedRefused('too_many'); return v.map((x) => clean(x, depth - 1)); }
  if (typeof v !== 'object') throw new UnfinishedRefused('value');
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    if (!KEY.test(k) || k === 'constructor' || k === 'prototype') throw new UnfinishedRefused('key');
    // The library finds what a draft uses by these, as ids.
    if (k === 'pictureId' && !(typeof x === 'string' && UUID.test(x))) throw new UnfinishedRefused('picture');
    return [k, clean(x, depth - 1)];
  }));
}

/**
 * `null` = nothing is unfinished. With no design beside it, an empty list WITH a frame is kept: a designed message that
 * has a subject and a look and no words yet.
 */
export function parseUnfinished(raw: unknown, hasDesign: boolean): Unfinished | null {
  if (raw === null || raw === undefined) return null;
  const o = raw as { frame?: unknown; blocks?: unknown };
  if (typeof raw !== 'object' || raw === null || !Array.isArray(o.blocks)) throw new UnfinishedRefused('shape');
  if (o.blocks.length > DESIGN_LIMITS.blocks) throw new UnfinishedRefused('too_many');
  const blocks = o.blocks.map((x: { at?: unknown; block?: unknown } | null) => {
    if (typeof x?.at !== 'number' || !Number.isInteger(x.at) || x.at < 0 || x.at >= DESIGN_LIMITS.blocks) throw new UnfinishedRefused('at');
    const block = clean(x.block, 4) as { [key: string]: Json };
    if (typeof block !== 'object' || block === null || Array.isArray(block) || typeof block['id'] !== 'string' || !/^[a-z0-9-]{1,40}$/i.test(block['id'])
      || !BLOCK_TYPES.includes(block['type'] as BlockType)) throw new UnfinishedRefused('block');
    return { at: x.at, block: block as UnfinishedBlock };
  }).sort((a, b) => a.at - b.at);
  const frame = hasDesign || o.frame === undefined || o.frame === null ? undefined : clean(o.frame, 3);
  if (frame !== undefined && (typeof frame !== 'object' || frame === null || Array.isArray(frame) || 'blocks' in frame)) throw new UnfinishedRefused('frame');
  if (blocks.length === 0 && !frame) return null;
  const out: Unfinished = { ...(frame ? { frame } : {}), blocks };
  if (JSON.stringify(out).length > MAX_CHARS) throw new UnfinishedRefused('too_long');
  return out;
}

/** The rule of migration 0416, in the same words: a look is kept only while the message has nothing else to carry it. */
export function settleUnfinished(unfinished: Unfinished | null, design: EmailDesign | null, bodyText: string): Unfinished | null {
  if (unfinished === null) return null;
  if (unfinished.blocks.length === 0 && (design !== null || /\S/.test(bodyText))) return null;
  return design === null ? unfinished : { blocks: unfinished.blocks };
}

/** Whole message or nothing: together the two halves stay inside the block limit the editor has. */
export function checkTogether(design: EmailDesign | null, unfinished: Unfinished | number | null): void {
  if ((design?.blocks.length ?? 0) + (typeof unfinished === 'number' ? unfinished : unfinished?.blocks.length ?? 0) > DESIGN_LIMITS.blocks) throw new UnfinishedRefused('too_many');
}
