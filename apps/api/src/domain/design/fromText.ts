/**
 * apps/api/src/domain/design/fromText.ts — "design this for me" without a model: a plain message in, the
 * same words out as blocks. Deterministic, free and private (nothing leaves the server), so an account with
 * the assistant switched off still gets a designed email in one click. It never drops or rewrites a word.
 */
import { findLanePlaceholders } from '../delivery/placeholder.ts';
import { DESIGN_LIMITS, safeUrl } from './model.ts';
import type { PaletteId } from './theme.ts';

const BULLET = /^\s*(?:[•▪*-]|[–—])\s+/;
const NUMBERED = /^\s*\d{1,2}[.)]\s+/;
const RULE_LINE = /^[─═_-]{5,}$/;

/** Returns design INPUT (run it through `parseDesign`, like every other source of blocks). */
export function designFromText(input: { subject: string; bodyText: string; palette?: PaletteId }): unknown {
  const blocks: Record<string, unknown>[] = [];
  const title = input.subject.replace(/^\s*\[פרסומת\]\s*/, '').trim();
  if (title !== '') blocks.push({ type: 'hero', kicker: '', title: [...title].slice(0, DESIGN_LIMITS.short).join(''), subtitle: '' });

  // A file block is a unit between two rules: lift it out first, so its lines are never read as prose.
  const parts = input.bodyText.replace(/\r\n?/g, '\n').split(/(─{10,}\n[\s\S]*?\n─{10,})/);
  for (const part of parts) {
    const file = /^─{10,}\n/.test(part) ? findLanePlaceholders(part)[0] : undefined;
    if (file) { blocks.push({ type: 'file', fileId: file.fileId }); continue; }
    for (const chunk of part.split(/\n\s*\n/)) addChunk(blocks, chunk.replace(/^\n+|\s+$/g, ''));
  }
  return { version: 1, palette: input.palette ?? 'navy', font: 'modern', masthead: true, preheader: '', blocks: merge(blocks) };
}

function addChunk(blocks: Record<string, unknown>[], chunk: string): void {
  if (chunk.trim() === '') return;
  const lines = chunk.split('\n');
  if (lines.length === 1 && RULE_LINE.test(lines[0]!.trim())) { blocks.push({ type: 'divider' }); return; }

  let i = 0;
  let prose: string[] = [];
  const flush = (): void => {
    const text = prose.join('\n').trim();
    prose = [];
    if (text === '') return;
    // A long paragraph is split on the size limit rather than refused: no word is lost.
    const chars = [...text];
    for (let at = 0; at < chars.length; at += DESIGN_LIMITS.text) blocks.push({ type: 'text', text: chars.slice(at, at + DESIGN_LIMITS.text).join('') });
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const kind = BULLET.test(line) ? BULLET : NUMBERED.test(line) ? NUMBERED : null;
    if (kind) {
      const items: string[] = [];
      while (i < lines.length && kind.test(lines[i]!) && items.length < DESIGN_LIMITS.items && [...lines[i]!].length <= 500) items.push(lines[i++]!.replace(kind, '').trim());
      if (items.length > 0) { flush(); blocks.push({ type: 'list', style: kind === NUMBERED ? 'number' : 'bullet', items }); continue; }
    }
    const url = safeUrl(line);
    if (url) {
      // "להזמנות:" above a lone address is a button that already has its label.
      const before = prose.at(-1)?.trim() ?? '';
      const label = /:$/.test(before) && [...before].length <= DESIGN_LIMITS.label ? before.slice(0, -1).trim() : '';
      if (label !== '') prose.pop();
      flush();
      blocks.push({ type: 'button', label: label === '' ? 'לפרטים נוספים' : label, action: 'link', url });
      i++; continue;
    }
    const next = lines[i + 1];
    const words = line.trim();
    if (prose.length === 0 && next !== undefined && next.trim() !== '' && /[^,.!?]:$/.test(words) && [...words].length <= 50 && !safeUrl(next)) {
      blocks.push({ type: 'heading', level: 2, text: words.slice(0, -1).trim() }); i++; continue;
    }
    prose.push(line); i++;
  }
  flush();
}

/** Too many blocks: fold neighbouring text blocks together, then refuse nothing (parseDesign has the last word). */
function merge(blocks: Record<string, unknown>[]): Record<string, unknown>[] {
  if (blocks.length <= DESIGN_LIMITS.blocks) return blocks;
  const out: Record<string, unknown>[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    const joined = prev?.['type'] === 'text' && b['type'] === 'text' ? `${String(prev['text'])}\n\n${String(b['text'])}` : null;
    if (joined !== null && [...joined].length <= DESIGN_LIMITS.text) prev!['text'] = joined; else out.push({ ...b });
  }
  return out;
}
