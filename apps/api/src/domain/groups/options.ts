/**
 * apps/api/src/domain/groups/options.ts — what a condition can point at, by name: one answer for the builder and for the page
 * that says a saved rule in words.
 *
 * A THING THAT IS GONE IS STILL NAMED. A rule goes on by what a deleted form or an archived file brought in, so whatever a
 * rule of this account names is listed too, with `gone`: the page can say its name, and the builder does not offer it.
 */
import type { Tx } from '../../db/pool.ts';
import { stripAdvertisingLabel } from '../templates/templatesPure.ts';
import { readConfig } from '../preferences/config.ts';

export type Option = { id: string; name: string; gone: boolean };
export type RuleOptions = {
  groups: (Option & { smart: boolean })[];
  broadcasts: Option[]; files: Option[]; forms: Option[]; automations: Option[];
  /** `name` is the file's; `null` when names were pasted. Left out for an editor: a file's name can say who is in it. */
  imports: { id: string; name?: string | null; at: string; people: number; gone: boolean }[];
  /** The topics readers choose from now, and whether they may take a break. */
  topics: Option[]; pause: boolean;
};

/** The newest are enough to choose from; a rule that names an older one still finds it. */
const NEWEST = 300;

export async function ruleOptions(tx: Tx, tenantId: string, forOwner: boolean): Promise<RuleOptions> {
  // Read once: every id any rule of this account holds.
  const named = (await tx.query<{ ids: string[] }>(
    `SELECT coalesce(array_agg(DISTINCT x #>> '{}'), '{}') AS ids FROM groups g,
            jsonb_path_query(g.rule, '$.**.*[*] ? (@.type() == "string" && @ like_regex "^[0-9a-f]{8}-[0-9a-f-]{27}$")') x
      WHERE g.tenant_id = $1 AND g.rule IS NOT NULL`, [tenantId])).rows[0]!.ids;
  const read = async <T extends Option>(sql: string): Promise<T[]> => (await tx.query<T>(sql, [tenantId, named])).rows;
  const groups = await read<Option & { smart: boolean }>(
    `SELECT id, name::text AS name, archived_at IS NOT NULL AS gone, rule IS NOT NULL AS smart FROM groups
      WHERE tenant_id = $1 AND owner_saved_at IS NOT NULL AND (archived_at IS NULL OR id = ANY($2::uuid[])) ORDER BY name, id`);
  const broadcasts = await read<Option>(
    `SELECT id, coalesce(internal_name, subject) AS name, false AS gone FROM (
        SELECT b.*, row_number() OVER (ORDER BY b.created_at DESC, b.id) AS n FROM broadcasts b
         WHERE b.tenant_id = $1 AND b.automation_id IS NULL AND NOT b.is_self_test AND b.status <> 'draft') b
      WHERE n <= ${NEWEST} OR id = ANY($2::uuid[]) ORDER BY n`);
  const files = await read<Option>(
    `SELECT id, name, (status <> 'active' OR archived_at IS NOT NULL) AS gone FROM files
      WHERE tenant_id = $1 AND ((status = 'active' AND archived_at IS NULL) OR id = ANY($2::uuid[])) ORDER BY created_at DESC, id`);
  const forms = await read<Option>(
    `SELECT id, name::text AS name, status = 'deleted' AS gone FROM signup_forms
      WHERE tenant_id = $1 AND (status NOT IN ('draft', 'deleted') OR id = ANY($2::uuid[])) ORDER BY name, id`);
  const automations = await read<Option>(`SELECT id, name::text AS name, false AS gone FROM automations WHERE tenant_id = $1 AND $2::uuid[] IS NOT NULL ORDER BY name, id`);
  const imports = (await tx.query<{ id: string; name: string | null; at: Date; people: number }>(
    `SELECT id, original_filename AS name, committed_at AS at, invites_scheduled AS people FROM (
        SELECT b.*, row_number() OVER (ORDER BY b.committed_at DESC, b.id) AS n FROM import_batches b
         WHERE b.tenant_id = $1 AND NOT b.via_api AND b.source <> 'manual_one' AND b.status IN ('committing', 'committed', 'halted')) b
      WHERE n <= ${NEWEST} OR id = ANY($2::uuid[]) ORDER BY n`, [tenantId, named])).rows;
  const tenant = await tx.query<{ settings: Record<string, unknown> }>(`SELECT settings FROM tenants WHERE id = $1`, [tenantId]);
  const config = readConfig({ settings: tenant.rows[0]?.settings ?? {} });
  return {
    groups, broadcasts: broadcasts.map((b) => ({ ...b, name: stripAdvertisingLabel(b.name) })), files, forms, automations,
    imports: imports.map((b) => ({ id: b.id, ...(forOwner ? { name: b.name } : {}), at: b.at.toISOString(), people: b.people, gone: false })),
    topics: config.topics.map((x) => ({ id: x.groupId, name: x.name, gone: false })), pause: config.pause,
  };
}
