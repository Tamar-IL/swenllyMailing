/**
 * apps/api/src/domain/groups/uses.ts — everything that uses a group, and so what archiving or deleting it changes.
 *
 * WHAT HAPPENS TO EACH WHEN THE GROUP IS ARCHIVED. The members stay as they are: nobody joins and nobody is taken out. So
 *   - a scheduled mailing to it does not go out: at its time it is paused as `audience_group_unusable`, and the owner is told;
 *   - a draft to it cannot be sent until another audience is chosen;
 *   - a part of a mailing shown only to the group is shown to whoever is in it;
 *   - an automation it starts (by joining it or by leaving it) takes nobody new; whoever is inside goes on. A step that adds
 *     to it, takes out of it or moves people between it and another is
 *     passed by (`unusable`). A condition or an exit that asks about it goes by its members as they are;
 *   - a form still puts people on the list, not in the group, and is marked as needing attention;
 *   - a smart group whose rule names it goes by its members as they are;
 *   - an import that names it still brings the people in, not into the group;
 *   - a topic readers choose (`preferences/`) is no longer offered to them; what they already answered still holds;
 *   - the API refuses to put anybody in it (`group_not_editable`).
 * DELETING is refused while a mailing (also one that went out), an automation or a rule needs it. A form, a draft, a topic, an
 * import and the API do not stop it, so for those the owner is shown the same list first.
 *
 * SHOWN IS CONFIRMED. The digest of the list goes back with the action; when something began to use the group in between,
 * the action is refused with the new list (`group_uses_changed`).
 */
import type { Tx } from '../../db/pool.ts';
import { digestMatches, reviewDigest } from '../../lib/reviewDigest.ts';
import { groupsOf, type FormContent } from '../forms/model.ts';
import { readConfig } from '../preferences/config.ts';

export type GroupUseHow =
  | 'mailing' | 'draft' | 'part'
  | 'automation_starts' | 'automation_changes' | 'automation_asks' | 'automation_ends' | 'automation_part'
  | 'form' | 'rule' | 'import' | 'api' | 'topic';
export type GroupUse = {
  how: GroupUseHow; id: string;
  /** What the owner calls it. `null` = it has no name of its own (an import). */
  name: string | null;
  /** The state of a mailing, automation or form. */
  status: string | null;
  /** When a mailing is due, an import was begun, or a key last used the group. */
  at: string | null;
  blocksDelete: boolean;
};
export type GroupUses = {
  uses: GroupUse[];
  /** Mailings that already went to it: they keep the group's name in the history, so it cannot be deleted. */
  sentTo: number;
  canDelete: boolean;
  digest: string;
};

/** How far back "a key uses this group" looks. */
export const API_USE_DAYS = 30;

export async function groupUses(tx: Tx, tenantId: string, groupId: string, now: Date): Promise<GroupUses> {
  const shown = (col: string): string => `jsonb_path_exists(${col}, '$.blocks[*].showTo ? (@.groupId == $g)', jsonb_build_object('g', $2::uuid::text))`;
  const uses: GroupUse[] = [];
  const add = (rows: readonly { how: GroupUseHow; id: string; name: string | null; status: string | null; at: Date | null }[], blocks: (r: { how: GroupUseHow; status: string | null }) => boolean): void => {
    for (const r of rows) uses.push({ how: r.how, id: r.id, name: r.name, status: r.status, at: r.at?.toISOString() ?? null, blocksDelete: blocks(r) });
  };
  type Row = { how: GroupUseHow; id: string; name: string | null; status: string | null; at: Date | null };

  // Once its list is fixed, a mailing no longer looks at the group.
  add((await tx.query<Row>(
    `SELECT CASE WHEN b.audience_group_id = $2::uuid AND b.materialized_at IS NULL THEN CASE WHEN b.status = 'draft' THEN 'draft' ELSE 'mailing' END ELSE 'part' END AS how,
            b.id, coalesce(b.internal_name, btrim(replace(b.subject, '[פרסומת]', ''))) AS name, b.status::text AS status, CASE WHEN b.status = 'draft' THEN NULL ELSE b.scheduled_at END AS at
       FROM broadcasts b
      WHERE b.tenant_id = $1 AND b.automation_id IS NULL AND NOT b.is_self_test AND b.status IN ('draft', 'scheduled', 'sending', 'paused')
        AND ((b.audience_group_id = $2::uuid AND b.materialized_at IS NULL) OR ${shown('b.design')})
      ORDER BY b.status = 'draft', b.scheduled_at NULLS LAST, b.created_at, b.id`, [tenantId, groupId])).rows, (r) => r.status !== 'draft');
  add((await tx.query<Row>(
    `SELECT x.how, a.id, a.name::text AS name, a.status::text AS status, NULL::timestamptz AS at FROM automations a JOIN (
         SELECT id, 'automation_starts' AS how, 0 AS k FROM automations WHERE tenant_id = $1 AND trigger_group_id = $2::uuid
         UNION SELECT automation_id, CASE WHEN kind IN ('add_to_group', 'remove_from_group', 'move_to_group') THEN 'automation_changes' ELSE 'automation_asks' END, 1 FROM automation_steps WHERE tenant_id = $1 AND (group_id = $2::uuid OR from_group_id = $2::uuid)
         UNION SELECT automation_id, 'automation_ends', 2 FROM automation_exits WHERE tenant_id = $1 AND group_id = $2::uuid
         UNION SELECT automation_id, 'automation_part', 3 FROM broadcasts WHERE tenant_id = $1 AND automation_id IS NOT NULL AND ${shown('design')}) x ON x.id = a.id
      WHERE a.tenant_id = $1 ORDER BY a.name, a.id, x.k, x.how`, [tenantId, groupId])).rows, () => true);
  add((await tx.query<Row>(
    `SELECT 'rule' AS how, id, name::text AS name, NULL AS status, NULL::timestamptz AS at FROM groups
      WHERE tenant_id = $1 AND archived_at IS NULL AND jsonb_path_exists(rule, '$.conditions[*] ? (@.groupId == $g)', jsonb_build_object('g', $2::uuid::text)) ORDER BY name, id`, [tenantId, groupId])).rows, () => true);

  // What a form asks lives in its draft and in the version people see; the rule for reading it is the form's own.
  const forms = await tx.query<{ id: string; name: string; status: string; draft: FormContent; content: FormContent | null }>(
    `SELECT f.id, f.name::text AS name, f.status::text AS status, f.draft, v.content FROM signup_forms f
       LEFT JOIN signup_form_versions v ON v.tenant_id = f.tenant_id AND v.form_id = f.id AND v.version = f.version
      WHERE f.tenant_id = $1 AND f.status <> 'deleted' ORDER BY f.name, f.id`, [tenantId]);
  add(forms.rows.filter((f) => [f.draft, f.content].some((c) => c !== null && groupsOf(c).includes(groupId))).map((f) => ({ how: 'form', id: f.id, name: f.name, status: f.status, at: null })), () => false);

  const tenant = await tx.query<{ settings: Record<string, unknown> }>(`SELECT settings FROM tenants WHERE id = $1`, [tenantId]);
  add(readConfig({ settings: tenant.rows[0]?.settings ?? {} }).topics.filter((x) => x.groupId === groupId).map((x) => ({ how: 'topic', id: groupId, name: x.name, status: null, at: null })), () => false);

  // An import names its groups by their names, not by id.
  add((await tx.query<Row>(
    `SELECT 'import' AS how, b.id, NULL AS name, NULL AS status, b.created_at AS at FROM import_batches b JOIN groups g ON g.tenant_id = b.tenant_id AND g.id = $2::uuid
      WHERE b.tenant_id = $1 AND NOT b.via_api AND b.status IN ('mapped', 'ready', 'committing')
        AND ((b.mapping ->> 'groupName')::citext = g.name OR EXISTS (SELECT 1 FROM import_rows r WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.group_value::citext = g.name))
      ORDER BY b.created_at, b.id`, [tenantId, groupId])).rows, () => false);
  add((await tx.query<Row>(
    `SELECT 'api' AS how, k.id, k.name::text AS name, NULL AS status, max(l.occurred_at) AS at FROM audit_log l JOIN api_keys k ON k.tenant_id = l.tenant_id AND k.id::text = l.detail ->> 'keyId'
      WHERE l.tenant_id = $1 AND l.occurred_at > $3::timestamptz - make_interval(days => ${API_USE_DAYS}) AND l.action = 'api.write'
        AND (l.subject_id = $2::uuid OR l.detail ->> 'groupId' = $2::text) AND k.revoked_at IS NULL
      GROUP BY k.id, k.name ORDER BY k.name, k.id`, [tenantId, groupId, now])).rows, () => false);

  const sent = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM broadcasts WHERE tenant_id = $1 AND audience_group_id = $2 AND status <> 'draft'`, [tenantId, groupId]);
  const sentTo = Number(sent.rows[0]!.n);
  return {
    uses, sentTo, canDelete: sentTo === 0 && !uses.some((u) => u.blocksDelete),
    digest: reviewDigest('group_uses', { groupId, uses: uses.map((u) => [u.how, u.id, u.status]).sort() }),
  };
}

/** `null` = go on: nothing uses it, or the owner confirmed exactly this list. Otherwise the list to look at. */
export const unconfirmed = (u: GroupUses, echoed: unknown): GroupUses | null => (u.uses.length === 0 || digestMatches(echoed, u.digest) ? null : u);

/** A flow moves people into this group or out of it by hand-picked membership, which a rule would take over (`setRule` asks the same about "add" and "take out"). */
export const movedByAutomation = async (tx: Tx, tenantId: string, groupId: string): Promise<boolean> =>
  ((await tx.query(`SELECT 1 FROM automation_steps WHERE tenant_id = $1 AND kind = 'move_to_group' AND (group_id = $2 OR from_group_id = $2) LIMIT 1`, [tenantId, groupId])).rowCount ?? 0) > 0;
