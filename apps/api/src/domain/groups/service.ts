/**
 * apps/api/src/domain/groups/service.ts — groups and manual membership (FT-2 Phase 2, doc 20 section 3).
 *
 * Membership HERE is a fixed set the owner chose by hand (decision O6). A group whose members follow a rule is
 * `rules.ts`, which refuses manual edits and freezes the list for a scheduled send. Every membership change is an owner commit,
 * review-bound: the owner previews the effect (counts), the preview returns a digest of the request
 * AND what it resolved to, and the commit recomputes it under the group's row lock and refuses a
 * mismatch (`409 review_changed`). A group never carries an address or a name out of this module:
 * member listings return what the owner's own subscribers screen already shows.
 *
 * ONE CLOCK: every timestamp is a parameter (`at`), none is `now()`.
 */
import type { Tx } from '../../db/pool.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import { AppError } from '../../lib/errors.ts';
import { digestMatches, groupMembershipDigest, groupSaveDigest, type GroupMembershipDigestFields } from '../../lib/reviewDigest.ts';
import { audit, auditRefusalThrottled } from '../audit/log.ts';
import { countSendable } from '../broadcast/materialize.ts';
import type { GroupRule } from './rules.ts';
import { groupUses, unconfirmed } from './uses.ts';
import { MAX_GROUPS_PER_TENANT, MAX_MEMBERSHIP_IDS, checkGroupName } from './groupsPure.ts';

/** A refusal with the HTTP status the contract names. The route turns it into an `HttpError`. */
export class GroupError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) {
    super(code, code, detail);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GroupView = {
  id: string;
  name: string;
  nameOrigin: 'owner_typed' | 'assistant' | 'import_value';
  /** The chip "נוצרה בעזרת העוזר". */
  createdByAssistant: boolean;
  /** `false` = an assistant proposal the owner has not saved: it cannot be chosen as an audience. */
  ownerSaved: boolean;
  createdAt: string;
  archivedAt: string | null;
  /** Total members, and the two numbers the owner needs so "80 in the group" is never read as "80 will receive". */
  members: number;
  active: number;
  pending: number;
  /** Drafts aimed at this group: deleting the group clears their audience (the delete confirmation shows it). */
  draftsTargeting: number;
  /** Smart group: the rule that decides the members (`rules.ts`). Such a group is never edited by hand. */
  rule: GroupRule | null;
  ruleSyncedAt: string | null;
};

type GroupRow = {
  id: string; name: string; name_origin: string; owner_saved_at: Date | null; created_at: Date;
  archived_at: Date | null; members: string; active: string; pending: string; drafts: string;
  rule: GroupRule | null; rule_synced_at: Date | null;
};

const toView = (r: GroupRow): GroupView => ({
  id: r.id, name: r.name, nameOrigin: r.name_origin as GroupView['nameOrigin'],
  createdByAssistant: r.name_origin === 'assistant', ownerSaved: r.owner_saved_at !== null,
  createdAt: r.created_at.toISOString(), archivedAt: r.archived_at?.toISOString() ?? null,
  members: Number(r.members), active: Number(r.active), pending: Number(r.pending),
  draftsTargeting: Number(r.drafts), rule: r.rule, ruleSyncedAt: r.rule_synced_at?.toISOString() ?? null,
});

const SELECT_VIEW = `
  SELECT g.id, g.name::text AS name, g.name_origin::text AS name_origin, g.owner_saved_at, g.created_at, g.archived_at, g.rule, g.rule_synced_at,
         count(m.subscriber_id)::text AS members,
         count(*) FILTER (WHERE s.status = 'ACTIVE' AND NOT s.is_test)::text AS active,
         count(*) FILTER (WHERE s.status = 'PENDING' AND NOT s.is_test)::text AS pending,
         (SELECT count(*) FROM broadcasts b WHERE b.tenant_id = g.tenant_id AND b.audience_group_id = g.id AND b.status = 'draft')::text AS drafts
    FROM groups g
    LEFT JOIN group_members m ON m.tenant_id = g.tenant_id AND m.group_id = g.id
    LEFT JOIN subscribers s ON s.tenant_id = m.tenant_id AND s.id = m.subscriber_id`;

export async function listGroups(tx: Tx, tenantId: string, opts: { includeArchived?: boolean } = {}): Promise<GroupView[]> {
  const r = await tx.query<GroupRow>(
    `${SELECT_VIEW}
      WHERE g.tenant_id = $1 AND ($2::boolean OR g.archived_at IS NULL)
      GROUP BY g.id ORDER BY g.created_at DESC, g.id`, [tenantId, opts.includeArchived === true]);
  return r.rows.map(toView);
}

export async function getGroup(tx: Tx, tenantId: string, id: string): Promise<GroupView | null> {
  if (!UUID.test(id)) return null;
  const r = await tx.query<GroupRow>(`${SELECT_VIEW} WHERE g.tenant_id = $1 AND g.id = $2 GROUP BY g.id`, [tenantId, id]);
  return r.rows[0] ? toView(r.rows[0]) : null;
}

/** Who would actually receive a mail to this group right now (consent, status and suppression applied). */
export async function sendableCount(tx: Tx, tenantId: string, groupId: string, at: Date): Promise<number> {
  return countSendable(tx, tenantId, at, groupId);
}

/** A name is one name to the owner: a hidden (import-value) group holding it blocks the owner too (the unique indexes are per visibility class, migration 0347). */
async function nameTaken(tx: Tx, tenantId: string, name: string, exceptId: string | null): Promise<boolean> {
  const r = await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = $2 AND ($3::uuid IS NULL OR id <> $3::uuid)`, [tenantId, name, exceptId]);
  return (r.rowCount ?? 0) > 0;
}

function checkName(raw: unknown, reserved: readonly string[]): string {
  const v = checkGroupName(raw, reserved);
  if (!v.ok) throw new GroupError(400, v.code);
  return v.name;
}

export async function createGroup(
  tx: Tx, input: { tenantId: string; userId: string; name: unknown; reserved: readonly string[]; at: Date },
): Promise<GroupView> {
  const name = checkName(input.name, input.reserved);
  const count = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1`, [input.tenantId]);
  if (Number(count.rows[0]!.n) >= MAX_GROUPS_PER_TENANT) throw new GroupError(409, 'group_limit', { max: MAX_GROUPS_PER_TENANT });
  if (await nameTaken(tx, input.tenantId, name, null)) throw new GroupError(409, 'group_name_taken');
  let id: string;
  try {
    await tx.query('SAVEPOINT group_create');
    const r = await tx.query<{ id: string }>(
      `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at)
       VALUES ($1,$2,'owner_typed',$3,$3) RETURNING id`, [input.tenantId, name, input.at]);
    id = r.rows[0]!.id;
    await tx.query('RELEASE SAVEPOINT group_create');
  } catch (err) {
    if (isUniqueViolation(err, 'groups_tenant_id_name_key')) {
      await tx.query('ROLLBACK TO SAVEPOINT group_create');
      throw new GroupError(409, 'group_name_taken');
    }
    throw err;
  }
  await audit(tx, { tenantId: input.tenantId, action: 'group.created', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: id, at: input.at, detail: {} });
  return (await getGroup(tx, input.tenantId, id))!;
}

export async function renameGroup(
  tx: Tx, input: { tenantId: string; userId: string; id: string; name: unknown; reserved: readonly string[]; at: Date },
): Promise<GroupView | null> {
  const name = checkName(input.name, input.reserved);
  const current = await getGroup(tx, input.tenantId, input.id);
  if (!current) return null;
  if (await nameTaken(tx, input.tenantId, name, input.id)) throw new GroupError(409, 'group_name_taken');
  try {
    await tx.query('SAVEPOINT group_rename');
    // The new name was typed by the owner, so it is no longer an import value (which the assistant may not read).
    await tx.query(
      `UPDATE groups SET name = $3, name_origin = CASE WHEN name_origin = 'import_value' THEN 'owner_typed'::group_name_origin ELSE name_origin END
        WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, name]);
    await tx.query('RELEASE SAVEPOINT group_rename');
  } catch (err) {
    if (isUniqueViolation(err, 'groups_tenant_id_name_key')) {
      await tx.query('ROLLBACK TO SAVEPOINT group_rename');
      throw new GroupError(409, 'group_name_taken');
    }
    throw err;
  }
  await audit(tx, { tenantId: input.tenantId, action: 'group.renamed', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.id, at: input.at, detail: {} });
  return getGroup(tx, input.tenantId, input.id);
}

/** Save an assistant proposal (doc 20 section 4.1 `group_save`): the owner commits exactly the name they saw. */
export async function saveGroup(
  tx: Tx, input: { tenantId: string; userId: string; id: string; contentDigest: string; at: Date },
): Promise<GroupView | null> {
  const locked = await tx.query<{ name: string; owner_saved_at: Date | null }>(
    `SELECT name::text AS name, owner_saved_at FROM groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id]);
  const row = locked.rows[0];
  if (!row) return null;
  if (!digestMatches(input.contentDigest, groupSaveDigest({ id: input.id, name: row.name }))) {
    await auditRefusalThrottled(tx, { tenantId: input.tenantId, action: 'group.members_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.userId, subjectType: 'group', subjectId: input.id, at: input.at, detail: { reason: 'content_changed', step: 'save' } });
    throw new GroupError(409, 'content_changed');
  }
  if (row.owner_saved_at === null) {
    // M-4 (critic 93): the assistant's insert cannot see a hidden import-value group (that would be an oracle), so the
    // uniqueness check is HERE, on the owner's screen. Saving would otherwise leave two groups under one name.
    if (await nameTaken(tx, input.tenantId, row.name, input.id)) throw new GroupError(409, 'group_name_taken');
    await tx.query(`UPDATE groups SET owner_saved_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, input.at]);
    await audit(tx, { tenantId: input.tenantId, action: 'group.saved', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'group', subjectId: input.id, at: input.at, detail: {} });
  }
  return getGroup(tx, input.tenantId, input.id);
}

/** The digest the owner's screen needs to save an assistant group (returned with the group). */
export const groupSaveDigestFor = (g: Pick<GroupView, 'id' | 'name'>): string => groupSaveDigest({ id: g.id, name: g.name });

/** What each user of the group does afterwards is in `uses.ts`; the owner has seen the list of them (`usesDigest`). */
export async function archiveGroup(
  tx: Tx, input: { tenantId: string; userId: string; id: string; usesDigest?: unknown; at: Date },
): Promise<GroupView | null> {
  // Held like a send holds it, so nothing starts to use it between the look and the change.
  const held = await tx.query<{ archived: boolean }>(`SELECT archived_at IS NOT NULL AS archived FROM groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id]);
  if (!held.rows[0]) return null;
  if (held.rows[0].archived) return getGroup(tx, input.tenantId, input.id);
  const unseen = unconfirmed(await groupUses(tx, input.tenantId, input.id, input.at), input.usesDigest);
  if (unseen) throw new GroupError(409, 'group_uses_changed', { ...unseen });
  await tx.query(`UPDATE groups SET archived_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, input.at]);
  await audit(tx, { tenantId: input.tenantId, action: 'group.archived', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.id, at: input.at, detail: {} });
  return getGroup(tx, input.tenantId, input.id);
}

/**
 * Delete the group (members stay on the list). A DRAFT that named it loses its audience choice (the
 * database bumps the draft's content version, so an open send modal goes stale); a broadcast that has
 * left draft keeps the group alive: the foreign key refuses, and the owner is told to archive instead.
 */
export async function deleteGroup(
  tx: Tx, input: { tenantId: string; userId: string; id: string; usesDigest?: unknown; at: Date },
): Promise<{ deleted: true; draftsCleared: number } | null> {
  if (!UUID.test(input.id)) return null;
  const exists = await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id]);
  if ((exists.rowCount ?? 0) === 0) return null;
  const found = await groupUses(tx, input.tenantId, input.id, input.at);
  if (!found.canDelete) throw new GroupError(409, 'group_in_use', { remedy: 'archive', ...found });
  if (unconfirmed(found, input.usesDigest)) throw new GroupError(409, 'group_uses_changed', { ...found });
  const cleared = await tx.query(
    `UPDATE broadcasts SET audience_kind = NULL, audience_group_id = NULL, audience_group_gone = true
      WHERE tenant_id = $1 AND audience_group_id = $2 AND status = 'draft'`, [input.tenantId, input.id]);
  await tx.query(`DELETE FROM groups WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id]);
  await audit(tx, { tenantId: input.tenantId, action: 'group.deleted', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.id, at: input.at, detail: { draftsCleared: cleared.rowCount ?? 0 } });
  return { deleted: true, draftsCleared: cleared.rowCount ?? 0 };
}

export type MemberRow = { subscriberId: string; email: string; status: string; addedAt: string; source: 'import' | 'manual' | 'rule' | 'automation' };

export async function listMembers(
  tx: Tx, tenantId: string, groupId: string, page: number, pageSize = 50,
): Promise<{ rows: MemberRow[]; total: number; page: number } | null> {
  if (!(await getGroup(tx, tenantId, groupId))) return null;
  const r = await tx.query<{ id: string; email: string; status: string; added_at: Date; source: string }>(
    `SELECT s.id, s.email::text AS email, s.status::text AS status, m.added_at, m.source::text AS source
       FROM group_members m JOIN subscribers s ON s.tenant_id = m.tenant_id AND s.id = m.subscriber_id
      WHERE m.tenant_id = $1 AND m.group_id = $2
      ORDER BY m.added_at DESC, s.id LIMIT $3 OFFSET $4`, [tenantId, groupId, pageSize, (page - 1) * pageSize]);
  const total = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM group_members WHERE tenant_id = $1 AND group_id = $2`, [tenantId, groupId]);
  return {
    rows: r.rows.map((x) => ({ subscriberId: x.id, email: x.email, status: x.status, addedAt: x.added_at.toISOString(), source: x.source as MemberRow['source'] })),
    total: Number(total.rows[0]!.n), page,
  };
}

function parseIds(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && UUID.test(x))) throw new GroupError(400, 'invalid_ids', { field });
  return [...new Set((v as string[]).map((x) => x.toLowerCase()))];
}

export type MembershipPreview = {
  groupId: string;
  effect: GroupMembershipDigestFields['effect'];
  /** What the owner's screen echoes back with the commit. */
  reviewDigest: string;
};

/** Resolve a request against the database as it is NOW: the facts the digest binds. */
async function resolveMembership(
  tx: Tx, tenantId: string, groupId: string, addRaw: unknown, removeRaw: unknown,
): Promise<{ add: string[]; remove: string[]; effect: GroupMembershipDigestFields['effect']; toAdd: string[]; toRemove: string[] }> {
  const add = parseIds(addRaw, 'add');
  const remove = parseIds(removeRaw, 'remove');
  if (add.length + remove.length === 0) throw new GroupError(400, 'nothing_to_change');
  if (add.length + remove.length > MAX_MEMBERSHIP_IDS) throw new GroupError(400, 'too_many_ids', { max: MAX_MEMBERSHIP_IDS });
  if (add.some((x) => remove.includes(x))) throw new GroupError(400, 'add_remove_overlap');

  // Only this tenant's real subscribers can be named. A cross-tenant id is invisible under RLS and
  // is refused the same way as an unknown one (nothing says it exists). A test address is not a subscriber.
  const known = await tx.query<{ id: string; status: string; is_member: boolean }>(
    `SELECT s.id, s.status::text AS status,
            EXISTS (SELECT 1 FROM group_members m WHERE m.tenant_id = s.tenant_id AND m.group_id = $3 AND m.subscriber_id = s.id) AS is_member
       FROM subscribers s WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND NOT s.is_test`,
    [tenantId, [...add, ...remove], groupId]);
  const byId = new Map(known.rows.map((x) => [x.id, x]));
  if ([...add, ...remove].some((x) => !byId.has(x))) throw new GroupError(400, 'unknown_subscribers');

  const toAdd = add.filter((x) => !byId.get(x)!.is_member);
  const toRemove = remove.filter((x) => byId.get(x)!.is_member);
  const effect = {
    added: toAdd.length, alreadyIn: add.length - toAdd.length,
    removed: toRemove.length, notIn: remove.length - toRemove.length,
    addActive: toAdd.filter((x) => byId.get(x)!.status === 'ACTIVE').length,
    addPending: toAdd.filter((x) => byId.get(x)!.status === 'PENDING').length,
  };
  return { add, remove, effect, toAdd, toRemove };
}

/** Refuses a group people cannot be put into or taken out of by hand, and holds it for the rest of the transaction. */
export async function lockUsableGroup(tx: Tx, tenantId: string, groupId: string): Promise<void> {
  const g = await tx.query<{ archived_at: Date | null; owner_saved_at: Date | null; smart: boolean }>(
    `SELECT archived_at, owner_saved_at, rule IS NOT NULL AS smart FROM groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, groupId]);
  const row = g.rows[0];
  if (!row) throw new GroupError(404, 'not_found');
  if (row.archived_at !== null) throw new GroupError(409, 'group_archived');
  if (row.owner_saved_at === null) throw new GroupError(409, 'group_not_saved');
  if (row.smart) throw new GroupError(409, 'group_is_smart');
}

export async function previewMembership(
  tx: Tx, input: { tenantId: string; groupId: string; add: unknown; remove: unknown },
): Promise<MembershipPreview> {
  await lockUsableGroup(tx, input.tenantId, input.groupId);
  const r = await resolveMembership(tx, input.tenantId, input.groupId, input.add, input.remove);
  return {
    groupId: input.groupId, effect: r.effect,
    reviewDigest: groupMembershipDigest({ groupId: input.groupId, add: r.add, remove: r.remove, effect: r.effect }),
  };
}

export async function changeMembership(
  tx: Tx, input: { tenantId: string; userId: string; groupId: string; add: unknown; remove: unknown; reviewDigest: string; at: Date },
): Promise<{ ok: true; effect: MembershipPreview['effect'] } | { ok: false }> {
  await lockUsableGroup(tx, input.tenantId, input.groupId);
  const r = await resolveMembership(tx, input.tenantId, input.groupId, input.add, input.remove);
  const digest = groupMembershipDigest({ groupId: input.groupId, add: r.add, remove: r.remove, effect: r.effect });
  if (!digestMatches(input.reviewDigest, digest)) {
    await auditRefusalThrottled(tx, { tenantId: input.tenantId, action: 'group.members_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.userId, subjectType: 'group', subjectId: input.groupId, at: input.at, detail: { reason: 'review_changed' } });
    return { ok: false };
  }
  if (r.toAdd.length > 0) {
    await tx.query(
      `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at)
       SELECT $1, $2, x, 'manual', $4 FROM unnest($3::uuid[]) AS x ON CONFLICT DO NOTHING`,
      [input.tenantId, input.groupId, r.toAdd, input.at]);
  }
  if (r.toRemove.length > 0) {
    await tx.query(
      `DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $2 AND subscriber_id = ANY($3::uuid[])`,
      [input.tenantId, input.groupId, r.toRemove]);
  }
  await audit(tx, { tenantId: input.tenantId, action: 'group.members_changed', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.groupId, at: input.at,
    detail: { added: r.effect.added, removed: r.effect.removed } });
  return { ok: true, effect: r.effect };
}
