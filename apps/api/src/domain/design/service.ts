/**
 * apps/api/src/domain/design/service.ts — the one door a design passes through on its way into a draft or a template.
 *
 * `prepareDesign` parses untrusted JSON, then replaces every fact a client could lie about with the server's own:
 * a file block's name, size and request address are read from THIS tenant's file, and a group condition must name a
 * group of this tenant. What is stored is what was checked.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { readFileDetail } from '../dashboard/files.ts';
import { formatFileSize } from '../files/buttons.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { broadcastSender } from '../tenant/senderIdentity.ts';
import type { DesignSurroundings } from './content.ts';
import { designBodyText } from './content.ts';
import { groupsOf, parseDesign, type Block, type EmailDesign } from './model.ts';

export const DESIGN_TEXT_MAX = 50_000;

export class DesignRefused extends AppError {
  readonly status = 400;
  constructor(code: 'design_invalid' | 'design_file_not_found' | 'design_file_unavailable' | 'design_group_not_found' | 'design_too_long' | 'template_has_file_block' | 'template_has_condition', detail: Record<string, unknown> = {}) {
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

  const blocks: Block[] = [];
  for (const b of parsed.design.blocks) {
    if (b.type !== 'file') { blocks.push(b); continue; }
    const file = await readFileDetail(tx, b.fileId, tenant.slug, platformMailDomain);
    if (!file || file.status !== 'active') throw new DesignRefused('design_file_not_found', { fileId: b.fileId });
    const address = file.paths.requestAddress?.address;
    if (!address) throw new DesignRefused('design_file_unavailable', { fileId: b.fileId });
    blocks.push({ ...b, name: file.name, sizeText: formatFileSize(file.sizeBytes), requestAddress: address });
  }
  const design = { ...parsed.design, blocks };
  const bodyText = designBodyText(design, surroundingsOf(tenant, platformMailDomain));
  if ([...bodyText].length > DESIGN_TEXT_MAX) throw new DesignRefused('design_too_long', { max: DESIGN_TEXT_MAX });
  return { design, bodyText };
}
