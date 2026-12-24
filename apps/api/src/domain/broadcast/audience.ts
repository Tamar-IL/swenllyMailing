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
  // CR-7: FOR SHARE, so a concurrent delete either finishes first (not found) or waits for this transaction.
  const g = await tx.query<{ archived_at: Date | null; owner_saved_at: Date | null }>(
    `SELECT archived_at, owner_saved_at FROM groups WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [tenantId, groupId]);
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

/**
 * Every pause carries one of these codes (migrations 0328, 0334); a test asserts the list equals the database
 * CHECK. They fall in four groups, and this file is the one definition of them:
 *   - AUDIENCE reasons: the owner can re-review AND change who receives it (the content guard allows an audience edit).
 *   - `owner_inactive` (M-A): the owner can re-review and resume once active again. Nothing about the broadcast can be
 *     edited, and what resumes is only the remaining materialised recipients (see `scheduleSend`).
 *   - `picture_missing`: not resumable. The content is frozen, and a picture of it is gone or is not the approved one.
 *   - `operator` and `unrecorded`: not resumable. `operator` is a hold an operator places (nothing in the product
 *     writes it today); `unrecorded` labels a legacy pause whose cause was never stored. Neither claims a cause we
 *     do not know.
 */
export const AUDIENCE_PAUSE_REASONS = ['audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit'] as const;
export const RESUMABLE_PAUSE_REASONS = [...AUDIENCE_PAUSE_REASONS, 'owner_inactive'] as const;
export const PAUSE_REASONS = [...RESUMABLE_PAUSE_REASONS, 'picture_missing', 'operator', 'unrecorded'] as const;
export type PauseReason = typeof PAUSE_REASONS[number];
export const isResumablePause = (r: string | null): boolean => r !== null && (RESUMABLE_PAUSE_REASONS as readonly string[]).includes(r);
/** A pause whose audience (never its text) the owner may change while re-reviewing. */
export const isAudiencePause = (r: string | null): boolean => r !== null && (AUDIENCE_PAUSE_REASONS as readonly string[]).includes(r);
/** A SQL `IN` operand built from a reason list, so no query types the list again. */
export const sqlReasonList = (reasons: readonly string[]): string => `(${reasons.map((x) => `'${x}'`).join(',')})`;

export type SendTimeRefusal = 'owner_inactive' | 'audience_changed' | 'audience_unchosen' | 'audience_group_unusable' | 'audience_empty' | 'plan_limit' | 'picture_missing';

/**
 * P2-4a, the trust rule at every entrance: what the schedule gate checked is checked AGAIN when the
 * send job runs, because the world moves between the click and the send (a group archived, the owner
 * disabled, a group created after a legacy "everyone" broadcast was scheduled). `null` = go.
 *
 * The owner's status is read through the one-column grant on `users.status` (still behind the
 * current-tenant membership policy). The group checks apply until the list is materialised: after
 * that the recipients are fixed rows, and a later archive does not rewrite who was already chosen.
 */
export async function sendTimeRefusal(
  tx: Tx, input: { tenantId: string; broadcastId: string; audienceKind: AudienceKind | null; audienceGroupId: string | null; isSelfTest: boolean; materialized: boolean; at: Date },
  countSendable: (tx: Tx, tenantId: string, at: Date, groupId: string | null) => Promise<number>,
): Promise<SendTimeRefusal | null> {
  const owner = await tx.query(
    `SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.role = 'owner' AND u.status = 'active'
        AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = m.tenant_id AND t.status = 'active') LIMIT 1`, [input.tenantId]);
  if ((owner.rowCount ?? 0) === 0) return 'owner_inactive';
  if (input.isSelfTest) return null;
  // F-1 / CR-1: every audience check applies only BEFORE the first materialisation. Once the recipients are
  // materialised the send continues to that fixed list, whatever groups are created or changed later.
  if (input.materialized) return null;
  if (input.audienceKind === null && await hasChoosableGroups(tx, input.tenantId)) return 'audience_unchosen';
  if (input.audienceKind === 'group') {
    try { await resolveAudience(tx, input.tenantId, 'group', input.audienceGroupId); }
    catch { return 'audience_group_unusable'; }
    // M-1: the group changed after the owner scheduled this send. Group edits stay allowed; the send stops.
    const v = await tx.query<{ changed: boolean }>(
      `SELECT (b.scheduled_membership_version IS NOT NULL AND b.scheduled_membership_version <> g.membership_version) AS changed
         FROM broadcasts b JOIN groups g ON g.tenant_id = b.tenant_id AND g.id = b.audience_group_id
        WHERE b.tenant_id = $1 AND b.id = $2`, [input.tenantId, input.broadcastId]);
    if (v.rows[0]?.changed) return 'audience_changed';
    if (await countSendable(tx, input.tenantId, input.at, input.audienceGroupId) === 0) return 'audience_empty';
  }
  return null;
}
