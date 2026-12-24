/**
 * apps/api/src/domain/groups/rules.ts — smart groups: a rule decides who is in the group.
 *
 * HOW THIS KEEPS DECISION O6 ("membership is a fixed set the owner chose"). A rule is not evaluated while a
 * message is being sent. `refreshSmartGroup` turns it into ordinary `group_members` rows at the moments the owner
 * looks (the group page, the send review), and is a no-op while a scheduled send points at the group. So the owner
 * reviews a fixed list with a count, the review digest binds that list's version, and what was reviewed is what is
 * mailed. Between sends the list follows the rule, which is the point of having one.
 *
 * A rule only ever SELECTS among confirmed subscribers. It cannot add a person to the list, and every condition of a
 * lawful send is checked again when the recipients are materialised.
 *
 * Conditions are compiled from a closed set to SQL with bound parameters. No owner text reaches the statement.
 */
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { GroupError } from './service.ts';

export type Condition =
  | { kind: 'joined'; op: 'within' | 'before'; days: number }
  | { kind: 'group'; op: 'in' | 'not_in'; groupId: string }
  | { kind: 'broadcast'; op: 'received' | 'not_received'; broadcastId: string }
  | { kind: 'mailed'; op: 'within' | 'not_within'; days: number }
  | { kind: 'source'; op: 'is'; value: 'import' | 'inbound_email' }
  | { kind: 'file'; op: 'requested' | 'not_requested'; fileId: string | null };
export type GroupRule = { match: 'all' | 'any'; conditions: Condition[] };

export const MAX_CONDITIONS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRule(raw: unknown): GroupRule {
  const bad = (field: string): never => { throw new GroupError(400, 'rule_invalid', { field }); };
  if (raw === null || typeof raw !== 'object') return bad('rule');
  const o = raw as Record<string, unknown>;
  const list = o['conditions'];
  if (!Array.isArray(list) || list.length === 0) return bad('conditions');
  if (list.length > MAX_CONDITIONS) throw new GroupError(400, 'rule_too_long', { max: MAX_CONDITIONS });
  const pick = <T extends string>(v: unknown, allowed: readonly T[], f: string): T => (allowed.includes(v as T) ? v as T : bad(f));
  const days = (v: unknown, f: string): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650 ? v : bad(f));
  const id = (v: unknown, f: string): string => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad(f));
  return {
    match: pick(o['match'], ['all', 'any'] as const, 'match'),
    conditions: list.map((c: unknown, i): Condition => {
      const x = (c ?? {}) as Record<string, unknown>;
      const f = `conditions.${i}`;
      switch (x['kind']) {
        case 'joined': return { kind: 'joined', op: pick(x['op'], ['within', 'before'] as const, f), days: days(x['days'], f) };
        case 'group': return { kind: 'group', op: pick(x['op'], ['in', 'not_in'] as const, f), groupId: id(x['groupId'], f) };
        case 'broadcast': return { kind: 'broadcast', op: pick(x['op'], ['received', 'not_received'] as const, f), broadcastId: id(x['broadcastId'], f) };
        case 'mailed': return { kind: 'mailed', op: pick(x['op'], ['within', 'not_within'] as const, f), days: days(x['days'], f) };
        case 'source': return { kind: 'source', op: 'is', value: pick(x['value'], ['import', 'inbound_email'] as const, f) };
        case 'file': return { kind: 'file', op: pick(x['op'], ['requested', 'not_requested'] as const, f), fileId: x['fileId'] === null || x['fileId'] === undefined ? null : id(x['fileId'], f) };
        default: return bad(f);
      }
    }),
  };
}

/**
 * Every id a rule names must be this tenant's, and a group condition the OWNER writes must name a plain group: rules on
 * rules can cycle. `smartOk` lists the smart groups a rule may lean on all the same: "resend to whoever missed it" of a
 * message to a smart group. That cannot cycle, because the group holding such a rule is always newer than the one it names.
 */
export async function checkRuleRefs(tx: Tx, tenantId: string, rule: GroupRule, smartOk: ReadonlySet<string> = new Set()): Promise<void> {
  for (const c of rule.conditions) {
    if (c.kind === 'group') {
      const r = await tx.query<{ smart: boolean }>(`SELECT rule IS NOT NULL AS smart FROM groups WHERE tenant_id = $1 AND id = $2`, [tenantId, c.groupId]);
      if (!r.rows[0]) throw new GroupError(400, 'rule_group_not_found');
      if (r.rows[0].smart && !smartOk.has(c.groupId)) throw new GroupError(400, 'rule_group_is_smart');
    }
    if (c.kind === 'broadcast') {
      const r = await tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status <> 'draft'`, [tenantId, c.broadcastId]);
      if ((r.rowCount ?? 0) === 0) throw new GroupError(400, 'rule_broadcast_not_found');
    }
    if (c.kind === 'file' && c.fileId !== null) {
      const r = await tx.query(`SELECT 1 FROM files WHERE tenant_id = $1 AND id = $2`, [tenantId, c.fileId]);
      if ((r.rowCount ?? 0) === 0) throw new GroupError(400, 'rule_file_not_found');
    }
  }
}

/** `$1` is the tenant and `$2` the injected clock in every fragment. */
function compile(rule: GroupRule): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const p = (v: unknown): string => { params.push(v); return `$${params.length + 2}`; };
  const parts = rule.conditions.map((c): string => {
    switch (c.kind) {
      case 'joined': return `s.activated_at ${c.op === 'within' ? '>=' : '<'} $2::timestamptz - make_interval(days => ${p(c.days)}::int)`;
      case 'group': return `${c.op === 'in' ? '' : 'NOT '}EXISTS (SELECT 1 FROM group_members gm WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = ${p(c.groupId)}::uuid)`;
      case 'broadcast': return `${c.op === 'received' ? '' : 'NOT '}EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id AND br.broadcast_id = ${p(c.broadcastId)}::uuid AND br.status IN ${HANDED_OVER_SQL})`;
      case 'mailed': return c.op === 'within'
        ? `coalesce(s.last_sent_at >= $2::timestamptz - make_interval(days => ${p(c.days)}::int), false)`
        : `coalesce(s.last_sent_at < $2::timestamptz - make_interval(days => ${p(c.days)}::int), true)`;
      case 'source': return `s.source = ${p(c.value)}::subscriber_source`;
      case 'file': return `${c.op === 'requested' ? '' : 'NOT '}EXISTS (SELECT 1 FROM file_requests fr WHERE fr.tenant_id = s.tenant_id AND fr.requester_email = s.email AND fr.state = 'granted'${c.fileId === null ? '' : ` AND fr.file_id = ${p(c.fileId)}::uuid`})`;
    }
  });
  return { where: parts.map((x) => `(${x})`).join(rule.match === 'all' ? ' AND ' : ' OR '), params };
}

const MATCHING = `SELECT s.id FROM subscribers s WHERE s.tenant_id = $1 AND $2::timestamptz IS NOT NULL AND s.status = 'ACTIVE' AND NOT s.is_test`;

/** How many people match right now. Changes nothing: the number beside the rule while the owner builds it. */
export async function countMatching(tx: Tx, tenantId: string, rule: GroupRule, at: Date): Promise<number> {
  const c = compile(rule);
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM (${MATCHING} AND (${c.where})) m`, [tenantId, at, ...c.params]);
  return Number(r.rows[0]!.n);
}

/** A waiting mailing is aimed at the group, or shows a block to it: the list the owner reviewed must not move under them. */
export async function groupHeld(tx: Tx, tenantId: string, groupId: string): Promise<boolean> {
  const busy = await tx.query(
    `SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND automation_id IS NULL
        AND ((status = 'scheduled' AND materialized_at IS NULL AND audience_group_id = $2)
          OR (status IN ('scheduled', 'sending', 'paused') AND jsonb_path_exists(design, '$.blocks[*].showTo ? (@.groupId == $g)', jsonb_build_object('g', $2::text))))
      LIMIT 1`, [tenantId, groupId]);
  return (busy.rowCount ?? 0) > 0;
}

/**
 * Bring the members in line with the rule. `busy` = left alone because a scheduled send is aimed at the group (or shows a
 * block to it), and the list the owner reviewed must not move under them. `joinedAt` is the date newcomers get: an
 * automation being switched on passes a date in its past, so that whoever already matches is not taken for new.
 */
export async function refreshSmartGroup(tx: Tx, tenantId: string, groupId: string, at: Date, joinedAt: Date = at): Promise<'refreshed' | 'busy' | 'not_smart'> {
  const g = await tx.query<{ rule: GroupRule | null }>(
    `SELECT rule FROM groups WHERE tenant_id = $1 AND id = $2 AND rule IS NOT NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL FOR UPDATE`, [tenantId, groupId]);
  const rule = g.rows[0]?.rule;
  if (!rule) return 'not_smart';
  if (await groupHeld(tx, tenantId, groupId)) return 'busy';
  for (const c of rule.conditions) if (c.kind === 'group') await refreshSmartGroup(tx, tenantId, c.groupId, at);

  const c = compile(rule);
  const matching = `${MATCHING} AND (${c.where})`;
  const n = c.params.length + 3;
  await tx.query(
    `DELETE FROM group_members gm WHERE gm.tenant_id = $1 AND gm.group_id = $${n} AND gm.subscriber_id NOT IN (${matching})`,
    [tenantId, at, ...c.params, groupId]);
  await tx.query(
    `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at)
     SELECT $1, $${n}, m.id, 'rule', $${n + 1}::timestamptz FROM (${matching}) m ON CONFLICT DO NOTHING`,
    [tenantId, at, ...c.params, groupId, joinedAt]);
  await tx.query(`UPDATE groups SET rule_synced_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, groupId, at]);
  return 'refreshed';
}

/** Set, change or (`null`) remove the rule. Removing it leaves the current members as a plain, hand-edited group. */
export async function setRule(
  tx: Tx, raw: { tenantId: string; userId: string; groupId: string; rule: unknown; at: Date; smartOk?: string },
): Promise<void> {
  const input = { ...raw, groupId: raw.groupId.toLowerCase() };   // ids inside a rule are compared as lower-case text
  const g = await tx.query<{ archived_at: Date | null; owner_saved_at: Date | null; members: string; smart: boolean; rule: GroupRule | null }>(
    `SELECT archived_at, owner_saved_at, rule, rule IS NOT NULL AS smart,
            (SELECT count(*) FROM group_members m WHERE m.tenant_id = groups.tenant_id AND m.group_id = groups.id)::text AS members
       FROM groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.groupId]);
  const row = g.rows[0];
  if (!row) throw new GroupError(404, 'not_found');
  if (row.archived_at !== null) throw new GroupError(409, 'group_archived');
  if (row.owner_saved_at === null) throw new GroupError(409, 'group_not_saved');
  // A new rule brings in people who were on the list all along. An automation that greets this group would mail them all,
  // with nobody having reviewed it, so the rule is fixed from the first activation on.
  const greets = await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND trigger_group_id = $2 AND activated_at IS NOT NULL LIMIT 1`, [input.tenantId, input.groupId]);
  if ((greets.rowCount ?? 0) > 0) throw new GroupError(409, 'group_triggers_automation');
  const rule = input.rule === null ? null : parseRule(input.rule);
  if (rule) {
    // An automation that adds people to this group, or takes them out, could no longer do it.
    const changedBy = await tx.query(`SELECT 1 FROM automation_steps WHERE tenant_id = $1 AND group_id = $2 AND kind IN ('add_to_group', 'remove_from_group') LIMIT 1`, [input.tenantId, input.groupId]);
    if ((changedBy.rowCount ?? 0) > 0) throw new GroupError(409, 'group_changed_by_automation');
    // A hand-picked list cannot be rebuilt once a rule has replaced it, so it is never silently replaced.
    if (!row.smart && Number(row.members) > 0) throw new GroupError(409, 'group_has_members', { members: Number(row.members) });
    if (rule.conditions.some((c) => c.kind === 'group' && c.groupId === input.groupId)) throw new GroupError(400, 'rule_group_is_smart');
    // Only a plain group turning smart can close a loop; one that is already smart keeps the shape it had.
    const used = row.smart ? { rowCount: 0 } : await tx.query(
      `SELECT 1 FROM groups WHERE tenant_id = $1 AND rule IS NOT NULL
          AND jsonb_path_exists(rule, '$.conditions[*] ? (@.groupId == $g)', jsonb_build_object('g', $2::text)) LIMIT 1`, [input.tenantId, input.groupId]);
    if ((used.rowCount ?? 0) > 0) throw new GroupError(409, 'group_used_in_rule');
    // What the group already leaned on stays allowed, so its other conditions can still be edited.
    const smartOk = new Set([...(input.smartOk ? [input.smartOk] : []), ...(row.rule?.conditions ?? []).flatMap((c) => (c.kind === 'group' ? [c.groupId] : []))]);
    await checkRuleRefs(tx, input.tenantId, rule, smartOk);
  }
  await tx.query(`UPDATE groups SET rule = $3::jsonb, rule_synced_at = NULL WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.groupId, rule === null ? null : JSON.stringify(rule)]);
  if (rule) await refreshSmartGroup(tx, input.tenantId, input.groupId, input.at);
  await audit(tx, { tenantId: input.tenantId, action: 'group.rule_changed', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.groupId, at: input.at,
    detail: { removed: rule === null, conditions: rule?.conditions.map((c) => `${c.kind}:${c.op}`) ?? [] } });
}

/** Everything that still needs a group: why it cannot be deleted. */
export async function groupDependants(tx: Tx, tenantId: string, groupId: string): Promise<'rule' | 'automation' | 'broadcast' | null> {
  const r = await tx.query<{ rule: boolean; automation: boolean; broadcast: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM groups WHERE tenant_id = $1 AND jsonb_path_exists(rule, '$.conditions[*] ? (@.groupId == $g)', jsonb_build_object('g', $2::uuid::text))) AS rule,
            EXISTS (SELECT 1 FROM automations WHERE tenant_id = $1 AND trigger_group_id = $2::uuid)
              OR EXISTS (SELECT 1 FROM automation_steps WHERE tenant_id = $1 AND group_id = $2::uuid)
              OR EXISTS (SELECT 1 FROM automation_exits WHERE tenant_id = $1 AND group_id = $2::uuid) AS automation,
            EXISTS (SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND status IN ('scheduled', 'sending', 'paused')
                       AND jsonb_path_exists(design, '$.blocks[*].showTo ? (@.groupId == $g)', jsonb_build_object('g', $2::uuid::text))) AS broadcast`,
    [tenantId, groupId]);
  const x = r.rows[0]!;
  return x.broadcast ? 'broadcast' : x.automation ? 'automation' : x.rule ? 'rule' : null;
}

