/**
 * apps/api/src/domain/files/approve.ts — a file an editor added becomes one that people can receive.
 *
 * An address or a link is what publishes a file: whoever has it gets the file, with no send in between. So an editor's upload
 * has neither, and only an owner's act makes them: approving the file, or sending a message / switching on an automation that
 * carries it. The database refuses an address or a link for a waiting file whatever path asks (migration 0383).
 */
import type { Tx } from '../../db/pool.ts';
import { insertFileToken } from '../../db/repositories/files.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit } from '../audit/log.ts';
import { findLanePlaceholders } from '../delivery/placeholder.ts';

/** Publishes those of `ids` that wait. Called only on an owner's transaction; the ids that changed come back. */
export async function approveFiles(
  tx: Tx, input: { tenantId: string; userId: string | null; ids: readonly string[]; at: Date; by: 'file' | 'broadcast' | 'automation' },
): Promise<string[]> {
  if (input.ids.length === 0) return [];
  const r = await tx.query<{ id: string }>(
    `UPDATE files SET waiting_since = NULL, approved_at = $3, approved_by = $4
      WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND waiting_since IS NOT NULL AND status = 'active' RETURNING id`,
    [input.tenantId, input.ids, input.at, input.userId]);
  for (const { id } of r.rows) {
    await insertFileToken(tx, { tenantId: input.tenantId, fileId: id, token: mintToken(), purpose: 'button_b' });
    await audit(tx, { tenantId: input.tenantId, action: 'file.published', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
      fileId: id, subjectType: 'file', subjectId: id, at: input.at, detail: { by: input.by } });
  }
  return r.rows.map((x) => x.id);
}

/** The files a message carries. A designed message's text holds a placeholder for each of its file blocks too. */
export const filesInMessage = (m: { bodyText: string; bodyHtml: string | null }): string[] =>
  [...new Set([...findLanePlaceholders(m.bodyText), ...findLanePlaceholders(m.bodyHtml ?? '')].map((p) => p.fileId))];
