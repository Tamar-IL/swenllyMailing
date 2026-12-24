/**
 * apps/api/src/domain/design/content.ts — a design as the rest of the system sees it: the text stored beside it, the
 * HTML the lint reads, and the facts about its conditional blocks. Pure; shared by drafts, templates, the test send
 * and the assistant, so none of them can render a design its own way.
 */
import { fileBlocksOf, groupsOf, isContentBlock, type EmailDesign } from './model.ts';
import { renderDesignHtml, renderDesignText, type RenderContext } from './render.ts';

/** The longest text a design may render to; the owner's editor and the assistant share it. */
export const DESIGN_TEXT_MAX = 50_000;

export type DesignSurroundings = { brandName: string; replyAddress: string };

/** Every block shown, merge fields and lane placeholders as typed. */
const neutral = (s: DesignSurroundings): RenderContext => ({ ...s, person: null, groupIds: null });

/** What `body_text` holds for a designed message. */
export const designBodyText = (d: EmailDesign, s: DesignSurroundings): string => renderDesignText(d, neutral(s));
/** What the lint reads as the HTML part: the body alone, the locked footer is checked on its own (L-10). */
export const designLintHtml = (d: EmailDesign, s: DesignSurroundings): string => renderDesignHtml({ design: d, ctx: neutral(s), footerText: null });

export const conditionalFacts = (d: EmailDesign, knownGroups: ReadonlySet<string>): { onlyConditional: boolean; missingGroups: string[] } => ({
  onlyConditional: !d.blocks.some((b) => b.showTo === null && isContentBlock(b)),
  missingGroups: groupsOf(d).filter((g) => !knownGroups.has(g)),
});

/** A reusable form: no file (chosen per send) and no group conditions (they name people on this list today). */
export function reusableDesign(d: EmailDesign): { design: EmailDesign | null; droppedFiles: number; droppedConditions: number } {
  const blocks = d.blocks.filter((b) => b.type !== 'file').map((b) => ({ ...b, showTo: null }));
  return {
    design: blocks.some(isContentBlock) ? { ...d, blocks } : null,
    droppedFiles: fileBlocksOf(d).length, droppedConditions: d.blocks.filter((b) => b.type !== 'file' && b.showTo !== null).length,
  };
}
