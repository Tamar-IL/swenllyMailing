/**
 * apps/api/src/domain/design/service.ts — the one door a design passes through on its way into a draft or a template.
 *
 * `prepareDesign` parses untrusted JSON, then replaces every fact a client could lie about with the server's own:
 * a file block's name, size and request address are read from THIS tenant's file, and a group condition must name a
 * group of this tenant. A picture must be in this tenant's library, and its digest and size are read from there: what is
 * stored is what was checked, and approving the design approves those bytes.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { readFileDetail } from '../dashboard/files.ts';
import { formatFileSize } from '../files/buttons.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { broadcastSender } from '../tenant/senderIdentity.ts';
import type { DesignSurroundings } from './content.ts';
import { designBodyText, DESIGN_TEXT_MAX } from './content.ts';
import { groupsOf, hasLaneToken, isContentBlock, parseDesign, pictureOf, picturesOf, type Block, type EmailDesign } from './model.ts';
import { PICTURE_LIMITS } from '../pictures/inspect.ts';
import { findPictures, pictureFacts, type PictureRow } from '../pictures/service.ts';

export class DesignRefused extends AppError {
  readonly status = 400;
  constructor(code: 'design_invalid' | 'design_file_not_found' | 'design_file_unavailable' | 'design_group_not_found' | 'design_too_long' | 'template_has_file_block' | 'template_has_condition' | 'design_picture_not_found' | 'design_pictures_too_heavy', detail: Record<string, unknown> = {}) {
    super(code, code, detail);
  }
}

export const surroundingsOf = (tenant: TenantRow, platformMailDomain: string): DesignSurroundings =>
  ({ brandName: tenant.displayName, replyAddress: broadcastSender(tenant, platformMailDomain).replyTo });

export async function knownGroups(tx: Tx, tenantId: string, d: EmailDesign): Promise<Set<string>> {
  const ids = groupsOf(d);
  if (ids.length === 0) return new Set();
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND owner_saved_at IS NOT NULL`, [tenantId, ids]);
  return new Set(r.rows.map((x) => x.id));
}

/** The design with the library's own facts about every picture. A block whose picture is not in `rows` loses it. */
function withLibraryFacts(d: EmailDesign, rows: ReadonlyMap<string, PictureRow>): EmailDesign {
  const { logo, ...rest } = d;
  const row = logo ? rows.get(logo.pictureId) : undefined;
  return {
    ...rest, ...(row ? { logo: pictureFacts(row) } : {}),
    blocks: d.blocks.flatMap((b): Block[] => {
      const ref = pictureOf(b);
      if (!ref) return [b];
      const found = rows.get(ref.pictureId);
      if (found) return [{ ...b, picture: { ...pictureFacts(found), alt: ref.alt } } as Block];
      if (b.type === 'picture') return [];
      const { picture: _gone, ...left } = b as Extract<Block, { type: 'hero' }>;
      return [left as Block];
    }),
  };
}
const libraryRows = (tx: Tx, tenantId: string, d: EmailDesign): Promise<Map<string, PictureRow>> =>
  findPictures(tx, tenantId, [...new Set([...(d.logo ? [d.logo.pictureId] : []), ...d.blocks.flatMap((b) => pictureOf(b)?.pictureId ?? [])])], true);

/**
 * The design without the parts that lost what they depend on: a deleted file, or a deleted group. The PART goes, never
 * just its condition: words meant for one group must not reach everyone because that group is gone.
 */
export async function withoutGone(
  tx: Tx, tenant: TenantRow, platformMailDomain: string, d: EmailDesign,
): Promise<{ design: EmailDesign | null; droppedFiles: number; droppedConditions: number }> {
  const groups = await knownGroups(tx, tenant.id, d);
  const blocks: Block[] = [];
  let droppedFiles = 0, droppedConditions = 0;
  for (const b of d.blocks) {
    if (b.showTo !== null && !groups.has(b.showTo.groupId)) { droppedConditions++; continue; }
    if (b.type === 'file') {
      const file = await readFileDetail(tx, b.fileId, tenant.slug, platformMailDomain);
      if (!file || file.status !== 'active' || !file.paths.requestAddress?.address) { droppedFiles++; continue; }
    }
    blocks.push(b);
  }
  const kept = withLibraryFacts({ ...d, blocks }, await libraryRows(tx, tenant.id, { ...d, blocks }));
  return { design: kept.blocks.some(isContentBlock) ? kept : null, droppedFiles, droppedConditions };
}

export async function prepareDesign(
  tx: Tx, tenant: TenantRow, platformMailDomain: string, raw: unknown, purpose: 'broadcast' | 'template',
): Promise<{ design: EmailDesign; bodyText: string }> {
  const parsed = parseDesign(raw);
  if (!parsed.ok) throw new DesignRefused('design_invalid', { path: parsed.error.path, problem: parsed.error.code });
  if (purpose === 'template') {
    if (parsed.design.blocks.some((b) => b.type === 'file')) throw new DesignRefused('template_has_file_block', { blocks: parsed.design.blocks.filter((b) => b.type === 'file').length });
    if (parsed.design.blocks.some((b) => b.showTo !== null)) throw new DesignRefused('template_has_condition');
  }
  const groups = await knownGroups(tx, tenant.id, parsed.design);
  const missing = groupsOf(parsed.design).find((g) => !groups.has(g));
  if (missing) throw new DesignRefused('design_group_not_found', { groupId: missing });

  const pictures = await libraryRows(tx, tenant.id, parsed.design);
  const lost = [...(parsed.design.logo ? [parsed.design.logo] : []), ...parsed.design.blocks.flatMap((b) => pictureOf(b) ?? [])].find((p) => !pictures.has(p.pictureId));
  if (lost) throw new DesignRefused('design_picture_not_found', { pictureId: lost.pictureId });
  const pictured = withLibraryFacts(parsed.design, pictures);
  const weight = picturesOf(pictured).reduce((n, p) => n + p.bytes, 0);
  if (weight > PICTURE_LIMITS.messageBytes) throw new DesignRefused('design_pictures_too_heavy', { bytes: weight, max: PICTURE_LIMITS.messageBytes });

  const blocks: Block[] = [];
  for (const b of pictured.blocks) {
    if (b.type !== 'file') { blocks.push(b); continue; }
    const file = await readFileDetail(tx, b.fileId, tenant.slug, platformMailDomain);
    if (!file || file.status !== 'active') throw new DesignRefused('design_file_not_found', { fileId: b.fileId });
    const address = file.paths.requestAddress?.address;
    if (!address) throw new DesignRefused('design_file_unavailable', { fileId: b.fileId });
    blocks.push({ ...b, name: file.name, sizeText: formatFileSize(file.sizeBytes), requestAddress: address });
  }
  const design = { ...pictured, blocks };
  const bodyText = designBodyText(design, surroundingsOf(tenant, platformMailDomain));
  // Pieces that are innocent one by one can still meet in the finished text.
  if (hasLaneToken(designBodyText({ ...design, blocks: blocks.filter((b) => b.type !== 'file') }, surroundingsOf(tenant, platformMailDomain)))) {
    throw new DesignRefused('design_invalid', { path: 'blocks', problem: 'reserved_token' });
  }
  if ([...bodyText].length > DESIGN_TEXT_MAX) throw new DesignRefused('design_too_long', { max: DESIGN_TEXT_MAX });
  return { design, bodyText };
}
