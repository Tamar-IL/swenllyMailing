/**
 * apps/api/src/domain/broadcast/audience.ts — who a broadcast is addressed to (doc 20 section 3.1, M6).
 *
 * The audience is an explicit server field: `all` | `group`, or NULL meaning "not chosen". NULL is
 * never "everyone": once the tenant has at least one owner-saved, non-archived group, a send with
 * no audience is refused (`audience_unchosen`). With no groups there was no choice to make, so
 * NULL is accepted and materialises the whole list, exactly as before groups existed.
 *
 * A group of another tenant can never be named: the lookup below runs under RLS (it is simply not
 * found), and the composite FK `broadcasts_audience_group_fk` is the second, independent wall.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';

export type AudienceKind = 'all' | 'group';
export type AudienceInput = { kind: AudienceKind | null; groupId: string | null };

export class AudienceError extends AppError {
  constructor(code: 'audience_invalid' | 'audience_group_not_found' | 'audience_group_unusable', message: string) {
    super(code, message, {});
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate a requested audience and return the normalised pair. `group` needs a group id and
 * `all` / unchosen must not carry one; a group must exist in THIS tenant, be owner-saved (an
 * assistant proposal the owner has not saved cannot receive mail) and not be archived.
 */
export async function resolveAudience(
  tx: Tx, tenantId: string, kind: unknown, groupId: unknown,
): Promise<AudienceInput> {
  if (kind === null || kind === undefined) {
    if (groupId !== null && groupId !== undefined) throw new AudienceError('audience_invalid', 'audienceGroupId needs audienceKind "group"');
    return { kind: null, groupId: null };
  }
  if (kind === 'all') {
    if (groupId !== null && groupId !== undefined) throw new AudienceError('audience_invalid', 'audienceKind "all" takes no group');
    return { kind: 'all', groupId: null };
  }
  if (kind !== 'group') throw new AudienceError('audience_invalid', 'audienceKind must be "all" or "group"');
  if (typeof groupId !== 'string' || !UUID.test(groupId)) throw new AudienceError('audience_invalid', 'audienceGroupId must be a group id');
  const g = await tx.query<{ archived_at: Date | null; owner_saved_at: Date | null }>(
    `SELECT archived_at, owner_saved_at FROM groups WHERE tenant_id = $1 AND id = $2`, [tenantId, groupId]);
  const row = g.rows[0];
  if (!row) throw new AudienceError('audience_group_not_found', 'no such group');
  if (row.archived_at !== null || row.owner_saved_at === null) {
    throw new AudienceError('audience_group_unusable', 'the group is archived or not yet saved by the owner');
  }
  return { kind: 'group', groupId };
}

/** Groups that make an explicit choice mandatory: owner-saved and not archived. */
export async function hasChoosableGroups(tx: Tx, tenantId: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM groups WHERE tenant_id = $1 AND owner_saved_at IS NOT NULL AND archived_at IS NULL LIMIT 1`,
    [tenantId]);
  return (r.rowCount ?? 0) > 0;
}
