/**
 * apps/api/src/domain/broadcast/campaigns.ts — the owner's filing of mailings: a private name, folders, archive, delete.
 *
 * Nothing here touches CONTENT, so none of it needs a review digest and none of it can change what goes out.
 *
 * DELETE. Only a draft can be deleted. Everything else is evidence of what was sent to whom and is archived instead; the
 * database refuses it too (`broadcasts_guard_delete`, 0356). Every decision is made AFTER the row lock that `scheduleSend`,
 * `updateDraft` and the assistant's tools also take, so there are only two outcomes of a race: the draft was deleted first
 * and the other side finds nothing, or it left draft first and is refused here. A test mail that was asked for before the
 * delete finds its source gone and settles as `source_gone` (`jobs/handlers/sendOwnerTest.ts`).
 *
 * A message of an automation is not a mailing: every statement here excludes it.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import { audit } from '../audit/log.ts';

export const CAMPAIGN_NAME_MAX = 100;
export const FOLDER_NAME_MAX = 40;
export const MAX_FOLDERS = 50;
export const BULK_MAX = 200;

export class CampaignError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) {
    super(code, code, detail);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One visible line: control, invisible and direction characters out, spaces collapsed. */
const oneLine = (v: string): string => v.normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();

/** `null` or blank clears the name: the mailing is then shown by its subject. */
export function checkCampaignName(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || raw.length > 1000) throw new CampaignError(400, 'name_invalid');
  const name = oneLine(raw);
  if ([...name].length > CAMPAIGN_NAME_MAX) throw new CampaignError(400, 'name_too_long', { max: CAMPAIGN_NAME_MAX });
  return name === '' ? null : name;
}

function checkFolderName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 1000) throw new CampaignError(400, 'name_invalid');
  const name = oneLine(raw);
  if (name === '') throw new CampaignError(400, 'name_required');
  if ([...name].length > FOLDER_NAME_MAX) throw new CampaignError(400, 'name_too_long', { max: FOLDER_NAME_MAX });
  return name;
}

type Actor = { tenantId: string; userId: string; at: Date };

async function lockFolder(tx: Tx, tenantId: string, folderId: unknown): Promise<string | null> {
  if (folderId === null) return null;
  // FOR KEY SHARE: a folder deleted at the same moment either is gone here, or waits and then releases this mailing.
  const r = typeof folderId === 'string' && UUID.test(folderId)
    ? await tx.query<{ id: string }>(`SELECT id FROM campaign_folders WHERE tenant_id = $1 AND id = $2 FOR KEY SHARE`, [tenantId, folderId]) : null;
  if (!r?.rows[0]) throw new CampaignError(404, 'folder_not_found');
  return r.rows[0].id;
}

/** Rename or file one mailing. Allowed in every state and under a send lock: it is not content. */
export async function updateCampaign(
  tx: Tx, input: Actor & { id: string; name?: unknown; folderId?: unknown },
): Promise<{ id: string; internalName: string | null; folderId: string | null } | null> {
  const name = input.name === undefined ? undefined : checkCampaignName(input.name);
  const cur = await tx.query<{ internal_name: string | null; folder_id: string | null }>(
    `SELECT internal_name, folder_id FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND automation_id IS NULL FOR UPDATE`, [input.tenantId, input.id]);
  const row = cur.rows[0];
  if (!row) return null;
  const next = {
    name: name === undefined ? row.internal_name : name,
    folderId: input.folderId === undefined ? row.folder_id : await lockFolder(tx, input.tenantId, input.folderId),
  };
  if (next.name !== row.internal_name || next.folderId !== row.folder_id) {
    await tx.query(`UPDATE broadcasts SET internal_name = $3, folder_id = $4 WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, input.id, next.name, next.folderId]);
    for (const action of [
      ...(next.name !== row.internal_name ? ['broadcast.renamed' as const] : []),
      ...(next.folderId !== row.folder_id ? ['broadcast.moved' as const] : []),
    ]) {
      await audit(tx, { tenantId: input.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: input.userId,
        broadcastId: input.id, at: input.at, detail: action === 'broadcast.moved' ? { folderId: next.folderId } : { named: next.name !== null } });
    }
  }
  return { id: input.id, internalName: next.name, folderId: next.folderId };
}

export type BulkAction = 'delete' | 'archive' | 'unarchive' | 'move';
export type BulkRefusal =
  | 'not_found'       // never says whether another account has it
  | 'automation_step'
  | 'not_a_draft'     // delete: it was scheduled or sent; it can be archived once it is finished
  | 'under_review'    // delete: the send confirmation is open on it (maybe in another tab)
  | 'not_finished';   // archive: a draft or a send that is still going
export type BulkResult = { done: string[]; refused: { id: string; reason: BulkRefusal }[] };

const FINISHED = ['sent', 'cancelled', 'failed'];

/**
 * One action on the mailings the owner ticked. Each is decided on its own, under its own row lock, and what was refused
 * comes back with a reason, so the screen can say exactly what did not happen. Rows are locked in id order.
 */
export async function bulkCampaigns(
  tx: Tx, input: Actor & { action: unknown; ids: unknown; folderId?: unknown; evenUnderReview?: boolean },
): Promise<BulkResult> {
  const { action } = input;
  if (action !== 'delete' && action !== 'archive' && action !== 'unarchive' && action !== 'move') throw new CampaignError(400, 'action_invalid');
  if (!Array.isArray(input.ids) || input.ids.length === 0 || input.ids.length > BULK_MAX
    || !input.ids.every((x): x is string => typeof x === 'string' && UUID.test(x))) throw new CampaignError(400, 'invalid_ids', { max: BULK_MAX });
  const folderId = action === 'move' ? await lockFolder(tx, input.tenantId, input.folderId ?? null) : null;

  const out: BulkResult = { done: [], refused: [] };
  for (const id of [...new Set(input.ids.map((x) => x.toLowerCase()))].sort()) {
    const r = await tx.query<{ status: string; automation_id: string | null; send_locked_at: Date | null; content_version: number; ai_assisted: boolean; archived_at: Date | null; folder_id: string | null }>(
      `SELECT status::text AS status, automation_id, send_locked_at, content_version, ai_assisted, archived_at, folder_id
         FROM broadcasts WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, id]);
    const b = r.rows[0];
    const refusal: BulkRefusal | null = !b ? 'not_found'
      : b.automation_id !== null ? 'automation_step'
        : action === 'delete' && b.status !== 'draft' ? 'not_a_draft'
          : action === 'delete' && b.send_locked_at !== null && input.evenUnderReview !== true ? 'under_review'
            : action === 'archive' && !FINISHED.includes(b.status) ? 'not_finished' : null;
    if (refusal !== null || !b) { out.refused.push({ id, reason: refusal ?? 'not_found' }); continue; }
    out.done.push(id);
    const log = (what: 'deleted' | 'archived' | 'unarchived' | 'moved', detail: Record<string, unknown>) => audit(tx, {
      tenantId: input.tenantId, action: `broadcast.${what}`, decision: 'accepted', actorType: 'user', actorUserId: input.userId, broadcastId: id, at: input.at, detail });

    if (action === 'delete') {
      await tx.query(`DELETE FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND automation_id IS NULL`, [input.tenantId, id]);
      await log('deleted', { contentVersion: b.content_version, aiAssisted: b.ai_assisted, underReview: b.send_locked_at !== null });
    } else if (action === 'move') {
      if (b.folder_id === folderId) continue;
      await tx.query(`UPDATE broadcasts SET folder_id = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, id, folderId]);
      await log('moved', { folderId });
    } else if ((b.archived_at !== null) !== (action === 'archive')) {
      await tx.query(`UPDATE broadcasts SET archived_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, id, action === 'archive' ? input.at : null]);
      await log(action === 'archive' ? 'archived' : 'unarchived', { status: b.status });
    }
  }
  return out;
}

// ---- folders -------------------------------------------------------------------------------------------------------

export type Folder = { id: string; name: string; campaigns: number };

export async function listFolders(tx: Tx, tenantId: string): Promise<Folder[]> {
  const r = await tx.query<{ id: string; name: string; n: string }>(
    `SELECT f.id, f.name::text AS name,
            (SELECT count(*) FROM broadcasts b WHERE b.tenant_id = f.tenant_id AND b.folder_id = f.id AND b.automation_id IS NULL)::text AS n
       FROM campaign_folders f WHERE f.tenant_id = $1 ORDER BY f.name, f.id`, [tenantId]);
  return r.rows.map((f) => ({ id: f.id, name: f.name, campaigns: Number(f.n) }));
}

const folderAudit = (tx: Tx, a: Actor, action: 'campaign_folder.created' | 'campaign_folder.renamed' | 'campaign_folder.deleted', id: string, detail = {}) =>
  audit(tx, { tenantId: a.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: a.userId, subjectType: 'campaign_folder', subjectId: id, at: a.at, detail });

/** A taken name is an answer, not a failed transaction: the write runs under a savepoint. */
async function nameOnce<T>(tx: Tx, write: () => Promise<T>): Promise<T> {
  await tx.query('SAVEPOINT folder_name');
  try { const out = await write(); await tx.query('RELEASE SAVEPOINT folder_name'); return out; } catch (err) {
    await tx.query('ROLLBACK TO SAVEPOINT folder_name');
    if (isUniqueViolation(err, 'campaign_folders_tenant_id_name_key')) throw new CampaignError(409, 'folder_name_taken');
    throw err;
  }
}

export async function createFolder(tx: Tx, input: Actor & { name: unknown }): Promise<Folder> {
  const name = checkFolderName(input.name);
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM campaign_folders WHERE tenant_id = $1`, [input.tenantId]);
  if (Number(n.rows[0]!.n) >= MAX_FOLDERS) throw new CampaignError(409, 'folder_limit', { max: MAX_FOLDERS });
  const r = await nameOnce(tx, () => tx.query<{ id: string }>(
    `INSERT INTO campaign_folders (tenant_id, name, created_at) VALUES ($1,$2,$3) RETURNING id`, [input.tenantId, name, input.at]));
  await folderAudit(tx, input, 'campaign_folder.created', r.rows[0]!.id);
  return { id: r.rows[0]!.id, name, campaigns: 0 };
}

export async function renameFolder(tx: Tx, input: Actor & { id: string; name: unknown }): Promise<{ id: string; name: string } | null> {
  // Existence first, so another account's folder is "not found" whatever was sent.
  if (!(await tx.query(`SELECT 1 FROM campaign_folders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id])).rowCount) return null;
  const name = checkFolderName(input.name);
  await nameOnce(tx, () => tx.query(`UPDATE campaign_folders SET name = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, name]));
  await folderAudit(tx, input, 'campaign_folder.renamed', input.id);
  return { id: input.id, name };
}

/** The folder goes; its mailings stay, outside any folder (the foreign key does it). */
export async function deleteFolder(tx: Tx, input: Actor & { id: string }): Promise<{ deleted: true; released: number } | null> {
  if (!(await tx.query(`SELECT 1 FROM campaign_folders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id])).rowCount) return null;
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM broadcasts WHERE tenant_id = $1 AND folder_id = $2`, [input.tenantId, input.id]);
  await tx.query(`DELETE FROM campaign_folders WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id]);
  await folderAudit(tx, input, 'campaign_folder.deleted', input.id, { released: Number(n.rows[0]!.n) });
  return { deleted: true, released: Number(n.rows[0]!.n) };
}
