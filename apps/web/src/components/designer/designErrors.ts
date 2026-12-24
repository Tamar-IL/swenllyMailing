/** A `design_*` refusal in plain Hebrew, and which block it belongs beside. */
import { designer as he } from '../../i18n/index.ts';
import { pictures as heP } from '../../i18n/index.ts';
import { pictureOf } from '../../lib/pictures.ts';
import { ApiError, type EmailDesign } from '../../lib/api.ts';
import { parseDesignPath } from '../../lib/design.ts';
import type { BlockError } from './BlockFields.tsx';

export type DesignRefusal = { message: string; blocks: Record<string, BlockError> };

const PROBLEM: Record<string, string> = {
  required: he.issues.required, invalid: he.issues.invalid, too_long: he.issues.too_long,
  too_many: he.issues.too_many, reserved_token: he.issues.reserved_token, unknown_block: he.issues.unknown_block,
};

/** `sent` is the design exactly as it was sent: the server numbers blocks by their place in it. */
export function designRefusal(err: unknown, sent: EmailDesign | null): DesignRefusal | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.detail;
  const ids = sent?.blocks.map((b) => b.id) ?? [];
  const on = (match: (b: EmailDesign['blocks'][number]) => boolean, message: string, field: string): DesignRefusal => ({
    message, blocks: Object.fromEntries((sent?.blocks ?? []).filter(match).map((b) => [b.id, { field, message }])),
  });
  switch (err.code) {
    case 'design_invalid': {
      const { blockId, field } = parseDesignPath(typeof d['path'] === 'string' ? d['path'] : '', ids);
      const problem = typeof d['problem'] === 'string' ? d['problem'] : 'invalid';
      const message = field === 'picture.alt' ? heP.field.altRequired : field === 'picture' ? heP.field.needPicture : field === 'url' && problem === 'invalid' ? he.issues.url
        : field === 'label' && problem === 'invalid' ? he.issues.labelLink : PROBLEM[problem] ?? he.issues.invalid;
      return { message, blocks: blockId ? { [blockId]: { field, message } } : {} };
    }
    case 'design_file_not_found': return on((b) => b.type === 'file' && b.fileId === d['fileId'], he.issues.fileNotFound, 'fileId');
    case 'design_file_unavailable': return on((b) => b.type === 'file' && b.fileId === d['fileId'], he.issues.fileUnavailable, 'fileId');
    case 'design_group_not_found': return on((b) => b.showTo?.groupId === d['groupId'], he.issues.groupNotFound, 'showTo');
    case 'design_picture_not_found': return on((b) => pictureOf(b)?.pictureId === d['pictureId'], heP.field.notFound, 'picture');
    case 'design_pictures_too_heavy': return { message: heP.weight.over, blocks: {} };
    case 'design_too_long': return { message: he.issues.designTooLong, blocks: {} };
    case 'template_has_file_block': return on((b) => b.type === 'file', he.issues.templateFile, '');
    case 'template_has_condition': return on((b) => b.showTo !== null, he.issues.templateCondition, 'showTo');
    default: return null;
  }
}
