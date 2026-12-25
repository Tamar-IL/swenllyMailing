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
 * What can be asked, and the SQL it becomes, is `conditions.ts`. No owner text reaches a statement.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { LATE_DAYS } from '../automations/flow.ts';
import type { FieldKind } from '../people/values.ts';
import { FIELD_OPS, conditionSql, groupsOf, movesByItself, parseCondition, type Condition, type Moves } from './conditions.ts';
import { GroupError } from './service.ts';

/**
 * Conditions joined by "and" (`all`) or by "or" (`any`), or not one of them (`none`, of the conditions of a set; sets
 * themselves are joined by the first two). A rule with one set is written as that set alone, which is how
 * every rule was written before there could be several; with more, each is a condition of kind `set`:
 *   (A and B) or (C and D)  =  { match: 'any', conditions: [{ kind: 'set', match: 'all', conditions: [A, B] }, ...] }
 * A set holds no sets, and a rule is either all conditions or all sets.
 */
export type Match = 'all' | 'any' | 'none';
export type RuleSet = { match: Match; conditions: Condition[] };
export type GroupRule = { match: Match; conditions: (Condition | ({ kind: 'set' } & RuleSet))[] };

export const MAX_SETS = 5;
/** In one set. */
export const MAX_CONDITIONS = 8;

export function setsOf(rule: GroupRule): RuleSet[] {
  const sets = rule.conditions.filter((c) => c.kind === 'set');
  return sets.length > 0 ? sets : [rule as RuleSet];
}
/** Every condition of the rule, whatever set it stands in. */
export const conditionsOf = (rule: GroupRule): Condition[] => setsOf(rule).flatMap((x) => x.conditions);
/**
 * What a STEP of an automation can change so that people move in or out: groups, fields, and who went through an automation. This is
 * for the search for circles. Our own mail moves people too (`mailed`, `mail_count`, `broadcast`), and the calendar does, but
 * that makes no circle: a person goes through once, and with "again" at most once in the owner's N months, whoever moved them. What our
 * mail does to a run that is under way is `ruleMoves`. A kind this list does not know counts with every id in it, so that a circle is never missed.
 */
export function movedBy(rule: GroupRule): string[] {
  const own: Record<Condition['kind'], (c: never) => string[]> = {
    group: groupsOf, groups: groupsOf, field: (c: { fieldId: string }) => [c.fieldId], automation: (c: { automationId: string }) => [c.automationId],
    joined: none, broadcast: none, mailed: none, mail_count: none, source: none, import: none, file: none, file_count: none, form: none,
    address: none, name: none, wrote: none, activity: none, topic: none, choice: none, bounce_count: none,
  };
  return [...new Set(conditionsOf(rule).flatMap((c) => (Object.hasOwn(own, c.kind) ? own[c.kind](c as never)
    : JSON.stringify(c).match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? [])).map((id) => id.toLowerCase()))];
}
const none = (): string[] => [];
/** Can people come in, or go out, by our own sending or by time alone? `rules` holds the rules of the smart groups this one reads (`readRules`). */
export function ruleMoves(rule: GroupRule, rules: ReadonlyMap<string, GroupRule>, seen: readonly string[] = []): Moves {
  const ofGroup = (g: string): Moves => (rules.has(g) && !seen.includes(g) ? ruleMoves(rules.get(g)!, rules, [...seen, g]) : { in: false, out: false });
  const all = setsOf(rule).flatMap((x) => x.conditions.map((c) => { const m = movesByItself(c, ofGroup); return x.match === 'none' ? { in: m.out, out: m.in } : m; }));
  return { in: all.some((m) => m.in), out: all.some((m) => m.out) };
}
/** The rules of these groups and of every smart group they read, however far down. Plain groups are not in it. */
export async function readRules(tx: Tx, tenantId: string, groupIds: readonly string[]): Promise<Map<string, GroupRule>> {
  const out = new Map<string, GroupRule>();
  for (let next = [...new Set(groupIds)]; next.length > 0;) {
    const r = await tx.query<{ id: string; rule: GroupRule }>(`SELECT id, rule FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND rule IS NOT NULL ORDER BY id`, [tenantId, next]);
    for (const g of r.rows) out.set(g.id, g.rule);
    next = [...new Set(r.rows.flatMap((g) => groupsRead(g.rule)))].filter((g) => !out.has(g));
  }
  return out;
}
/** The groups whose members the rule reads. */
export const groupsRead = (rule: GroupRule): string[] => [...new Set(conditionsOf(rule).flatMap(groupsOf))];

/** SQL: does the rule in `column` name this thing? One key per kind of thing; `ref` is the parameter that holds its id. */
export const ruleNamesSql = (column: string, key: 'groupId' | 'fieldId' | 'automationId', ref: string): string => {
  const at = (path: string): string => `jsonb_path_exists(${column}, '${path}', jsonb_build_object('g', ${ref}::uuid::text))`;
  return key === 'groupId' ? `(${at('$.**.groupId ? (@ == $g)')} OR ${at('$.**.groupIds[*] ? (@ == $g)')})` : at(`$.**.${key} ? (@ == $g)`);
};

/** Where a condition stands, as a refusal names it: `conditions.1`, or `conditions.0.conditions.1` inside a set. */
const placeOf = (rule: GroupRule, set: number, i: number): string => (setsOf(rule).length > 1 ? `conditions.${set}.conditions.${i}` : `conditions.${i}`);

export function parseRule(raw: unknown): GroupRule {
  const bad = (field: string): never => { throw new GroupError(400, 'rule_invalid', { field }); };
  const readSet = (v: unknown, at: string): { match: Match; list: unknown[] } => {
    if (v === null || typeof v !== 'object') return bad(at || 'rule');
    const o = v as Record<string, unknown>;
    const dot = at === '' ? '' : `${at}.`;
    if (o['match'] !== 'all' && o['match'] !== 'any' && o['match'] !== 'none') return bad(`${dot}match`);
    if (!Array.isArray(o['conditions']) || o['conditions'].length === 0) return bad(`${dot}conditions`);
    return { match: o['match'], list: o['conditions'] };
  };
  const conditions = (list: unknown[], at: string): Condition[] => {
    if (list.length > MAX_CONDITIONS) throw new GroupError(400, 'rule_too_long', { max: MAX_CONDITIONS });
    return list.map((c, i) => parseCondition(c, `${at}conditions.${i}`));
  };
  const top = readSet(raw, '');
  if (!top.list.some((c) => (c as { kind?: unknown } | null)?.kind === 'set')) return { match: top.match, conditions: conditions(top.list, '') };
  if (top.match === 'none') return bad('match');
  if (top.list.length > MAX_SETS) throw new GroupError(400, 'rule_too_many_sets', { max: MAX_SETS });
  const sets = top.list.map((c, i) => {
    if ((c as { kind?: unknown } | null)?.kind !== 'set') return bad(`conditions.${i}`);
    const one = readSet(c, `conditions.${i}`);
    return { kind: 'set' as const, match: one.match, conditions: conditions(one.list, `conditions.${i}.`) };
  });
  return sets.length === 1 ? { match: sets[0]!.match, conditions: sets[0]!.conditions } : { match: top.match, conditions: sets };
}

/**
 * Every id a rule names must be this tenant's, and a group condition the OWNER writes must name a plain group: rules on
 * rules can cycle. `smartOk` lists the smart groups a rule may lean on all the same: "resend to whoever missed it" of a
 * message to a smart group. That cannot cycle, because the group holding such a rule is always newer than the one it names.
 */
export async function checkRuleRefs(tx: Tx, tenantId: string, rule: GroupRule, smartOk: ReadonlySet<string> = new Set()): Promise<void> {
  for (const [s, set] of setsOf(rule).entries()) for (const [i, c] of set.conditions.entries()) await checkRef(tx, tenantId, c, placeOf(rule, s, i), smartOk);
}

async function checkRef(tx: Tx, tenantId: string, c: Condition, field: string, smartOk: ReadonlySet<string>): Promise<void> {
  const refuse = (code: string): never => { throw new GroupError(400, code, { field }); };
  const must = async (code: string, sql: string, id: string): Promise<void> => {
    if (((await tx.query(sql, [tenantId, id])).rowCount ?? 0) === 0) refuse(code);
  };
  for (const g of groupsOf(c)) {
    const r = await tx.query<{ smart: boolean }>(`SELECT rule IS NOT NULL AS smart FROM groups WHERE tenant_id = $1 AND id = $2`, [tenantId, g]);
    if (!r.rows[0]) refuse('rule_group_not_found');
    if (r.rows[0]!.smart && !smartOk.has(g)) refuse('rule_group_is_smart');
  }
  if (c.kind === 'topic') await must('rule_group_not_found', `SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2`, c.groupId);
  // A mailing. Messages of an automation are asked about as the automation, and a trial send reached nobody on the list.
  if (c.kind === 'broadcast') await must('rule_broadcast_not_found', `SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status <> 'draft' AND automation_id IS NULL AND NOT is_self_test`, c.broadcastId);
  if (c.kind === 'field') {
    // Held to the end of the transaction, so a field being deleted at this moment cannot leave a rule pointing at nothing.
    const r = await tx.query<{ kind: FieldKind }>(`SELECT kind::text AS kind FROM subscriber_fields WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [tenantId, c.fieldId]);
    if (!r.rows[0]) refuse('rule_field_not_found');
    if (!FIELD_OPS[r.rows[0]!.kind].includes(c.op)) refuse('rule_invalid');
  }
  if (c.kind === 'form' && c.formId !== null) await must('rule_form_not_found', `SELECT 1 FROM signup_forms WHERE tenant_id = $1 AND id = $2 AND status <> 'deleted'`, c.formId);
  if (c.kind === 'file' && c.fileId !== null) await must('rule_file_not_found', `SELECT 1 FROM files WHERE tenant_id = $1 AND id = $2`, c.fileId);
  // One that brought people in: it is kept for good. The rest are swept away.
  if (c.kind === 'import') await must('rule_import_not_found', `SELECT 1 FROM import_batches WHERE tenant_id = $1 AND id = $2 AND status IN ('committing', 'committed', 'halted')`, c.batchId);
  if (c.kind === 'automation') await must('rule_automation_not_found', `SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR SHARE`, c.automationId);
}

function joinRule(rule: GroupRule, sqlOf: (c: Condition) => string): string {
  // A question without an answer is not a "yes", so for "none of these" it counts as the "no" it is.
  const joined = (match: Match, parts: string[]): string => (match === 'none' ? `NOT (${parts.map((x) => `coalesce((${x}), false)`).join(' OR ')})`
    : parts.map((x) => `(${x})`).join(match === 'all' ? ' AND ' : ' OR '));
  const sets = setsOf(rule).map((x) => joined(x.match, x.conditions.map(sqlOf)));
  // One set is the whole rule: its own word has been said, and "none" said twice would be "any".
  return sets.length === 1 ? `(${sets[0]})` : joined(rule.match, sets);
}

/** `$1` is the tenant and `$2` the injected clock in every fragment. */
export function compileRule(rule: GroupRule, at: Date): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const p = (v: unknown): string => { params.push(v); return `$${params.length + 2}`; };
  return { where: joinRule(rule, (c) => conditionSql(c, at, p)), params };
}

/**
 * Will this person be in the smart group at `at`, when messages reach them at `mailed` on top of what they had until now? The rule as
 * it is asked, with the day moved and those messages counted in; everything else about them is taken as it is now. For the trial.
 */
export async function wouldFit(tx: Tx, tenantId: string, groupId: string, subscriberId: string, at: Date, mailed: readonly Date[]): Promise<boolean> {
  const rules = await readRules(tx, tenantId, [groupId]);
  const rule = rules.get(groupId);
  if (!rule) return false;
  const params: unknown[] = [tenantId, at, subscriberId];
  const p = (v: unknown): string => { params.push(v); return `$${params.length}`; };
  const within = (days: number | null): number => mailed.filter((m) => m <= at && (days === null || at.getTime() - m.getTime() <= days * 86_400_000)).length;
  const sqlOf = (c: Condition, seen: readonly string[]): string => {
    if (c.kind === 'mailed' && within(c.days) > 0) return c.op === 'within' ? 'true' : 'false';
    if (c.kind === 'mail_count') {
      const more = c.count - within(c.days);
      return more < 0 ? (c.op === 'at_least' ? 'true' : 'false') : conditionSql({ ...c, count: more }, at, p);
    }
    if ((c.kind === 'group' || c.kind === 'groups') && groupsOf(c).some((g) => rules.has(g) && !seen.includes(g))) {
      const each = groupsOf(c).map((g) => (rules.has(g) && !seen.includes(g) ? ofRule(rules.get(g)!, [...seen, g]) : conditionSql({ kind: 'group', op: 'in', groupId: g }, at, p)));
      return `${c.op === 'not_in' || c.op === 'none' ? 'NOT ' : ''}(${each.map((x) => `(${x})`).join(c.op === 'all' ? ' AND ' : ' OR ')})`;
    }
    return conditionSql(c, at, p);
  };
  const ofRule = (of: GroupRule, seen: readonly string[]): string => joinRule(of, (c) => sqlOf(c, seen));
  const where = ofRule(rule, [groupId]);
  return (await tx.query(`SELECT 1 FROM subscribers s WHERE s.tenant_id = $1 AND $2::timestamptz IS NOT NULL AND s.id = $3 AND s.status = 'ACTIVE' AND (${where})`, params)).rows.length > 0;
}

/**
 * A set of addresses a rule asks about is looked up in memory, and past what the server allows by default (about 170,000 of
 * them) it would be read through again for every person instead. For the rest of this transaction only.
 */
export async function roomForSets(tx: Tx): Promise<void> {
  await tx.query(`SELECT set_config('hash_mem_multiplier', '32', true)`);
}

const MATCHING = `SELECT s.id FROM subscribers s WHERE s.tenant_id = $1 AND $2::timestamptz IS NOT NULL AND s.status = 'ACTIVE' AND NOT s.is_test`;

/** How many people match right now. Changes nothing: the number beside the rule while the owner builds it. */
export async function countMatching(tx: Tx, tenantId: string, rule: GroupRule, at: Date): Promise<number> {
  const c = compileRule(rule, at);
  await roomForSets(tx);
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM (${MATCHING} AND (${c.where})) m`, [tenantId, at, ...c.params]);
  return Number(r.rows[0]!.n);
}

export type Found = { id: string; email: string; name: string | null };
/** The same number, with the few who joined last: an owner sees at once that a rule means somebody else. */
export async function previewMatching(tx: Tx, tenantId: string, rule: GroupRule, at: Date, limit = 6): Promise<{ matching: number; sample: Found[] }> {
  const c = compileRule(rule, at);
  await roomForSets(tx);
  const r = await tx.query<{ n: string; sample: Found[] }>(
    `WITH m AS MATERIALIZED (${MATCHING} AND (${c.where}))
     SELECT (SELECT count(*) FROM m)::text AS n, coalesce((SELECT jsonb_agg(x) FROM (
        SELECT s.id, s.email::text AS email, s.display_name AS name FROM m JOIN subscribers s ON s.id = m.id AND s.tenant_id = $1
         ORDER BY s.activated_at DESC, s.id LIMIT ${limit}) x), '[]'::jsonb) AS sample`, [tenantId, at, ...c.params]);
  return { matching: Number(r.rows[0]!.n), sample: r.rows[0]!.sample };
}

/** A waiting mailing is aimed at the group, or shows a block to it: the list the owner reviewed must not move under them. */
export async function heldBy(tx: Tx, tenantId: string, groupId: string): Promise<{ id: string; subject: string | null } | null> {
  const busy = await tx.query<{ id: string; subject: string | null }>(
    `SELECT id, subject FROM broadcasts WHERE tenant_id = $1 AND automation_id IS NULL
        AND ((status = 'scheduled' AND materialized_at IS NULL AND audience_group_id = $2)
          OR (status IN ('scheduled', 'sending', 'paused') AND jsonb_path_exists(design, '$.blocks[*].showTo ? (@.groupId == $g)', jsonb_build_object('g', $2::text))))
      ORDER BY scheduled_at NULLS LAST, id LIMIT 1`, [tenantId, groupId]);
  return busy.rows[0] ?? null;
}
export const groupHeld = async (tx: Tx, tenantId: string, groupId: string): Promise<boolean> => (await heldBy(tx, tenantId, groupId)) !== null;

/**
 * Bring the members in line with the rule. `busy` = left alone because a scheduled send is aimed at the group (or shows a
 * block to it), and the list the owner reviewed must not move under them. `joinedAt` is the date newcomers get: an
 * automation being switched on passes a date in its past, so that whoever already matches is not taken for new.
 *
 * WHEN DID IT HAPPEN? All that is known is "since the last time we looked". While an automation runs that is a minute ago. After
 * it was off for months it is anybody's guess, and an automation that starts from this group would write to everyone who moved
 * in or out in the meantime as if it were today. So after more than `LATE_DAYS` (what an automation itself calls too late) the
 * move is dated where it starts nothing: a newcomer before the automation was on, a leaving in the distant past.
 *
 * WHILE A MAILING HOLDS THE LIST the rule is still asked, and whoever it would move is written down with that day
 * (`smart_group_waits`, 0443). When the mailing has gone they are moved with the date they were seen at, not with today's, and not as "nobody looked".
 */
export async function refreshSmartGroup(tx: Tx, tenantId: string, groupId: string, at: Date, joinedAt: Date = at): Promise<Refreshed> {
  return refresh(tx, tenantId, groupId, at, joinedAt, await lockGroups(tx, tenantId, [groupId]));
}
type Refreshed = 'refreshed' | 'busy' | 'not_smart';

/**
 * Several in one transaction. One call for each would take their locks in an order of its own. `also` are plain groups to hold
 * with them; `joinedAt` is `refreshSmartGroup`'s, for the group it belongs to, which goes first so that no other group's rule
 * brings it up to date without that date. Returns the asked ones a waiting mailing holds still.
 */
export async function refreshSmartGroups(
  tx: Tx, tenantId: string, groupIds: readonly string[], at: Date, opts: { also?: readonly string[]; joinedAt?: { groupId: string; at: Date } } = {},
): Promise<Set<string>> {
  const left = await lockGroups(tx, tenantId, groupIds, opts.also);
  const first = opts.joinedAt?.groupId, busy = new Set<string>();
  for (const g of [...new Set(groupIds)].sort((a, b) => Number(b === first) - Number(a === first) || (a < b ? -1 : 1))) {
    if (left.has(g) && await refresh(tx, tenantId, g, at, g === first ? opts.joinedAt!.at : at, left) === 'busy') busy.add(g);
  }
  return busy;
}

/**
 * ONE ORDER OF LOCKS: automations, then groups by id. Whoever changes a group or brings one up to date takes that group, and
 * every smart group its rule reads however far down, in one statement; taken one inside another, a refresh from above and a
 * rule being saved below would each hold what the other waits for, and the database would throw one of them out. `also` are
 * plain groups to hold with them. Returns the smart ones: they are the ones a refresh may touch.
 */
export async function lockGroups(tx: Tx, tenantId: string, groupIds: readonly string[], also: readonly string[] = []): Promise<Set<string>> {
  const smart = new Set((await readRules(tx, tenantId, groupIds)).keys());
  await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [tenantId, [...new Set([...smart, ...also])]]);
  return smart;
}

/** `left` are the groups held and not yet done. One a rule came to name while we waited is not held: saving that rule refreshed it. */
async function refresh(tx: Tx, tenantId: string, groupId: string, at: Date, joinedAt: Date, left: Set<string>): Promise<Refreshed> {
  left.delete(groupId);
  const g = await tx.query<{ rule: GroupRule | null; looked: Date | null; waits: boolean }>(
    `SELECT rule, greatest(rule_synced_at, rule_looked_at) AS looked, EXISTS (SELECT 1 FROM smart_group_waits w WHERE w.tenant_id = groups.tenant_id AND w.group_id = groups.id) AS waits FROM groups WHERE tenant_id = $1 AND id = $2 AND rule IS NOT NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL`, [tenantId, groupId]);
  const rule = g.rows[0]?.rule;
  if (!rule) return 'not_smart';
  const held = await groupHeld(tx, tenantId, groupId);
  // `setRule` lets no circle be saved. If one ever is, each group is brought up to date once and the work ends.
  for (const g of groupsRead(rule).sort()) if (left.has(g)) await refresh(tx, tenantId, g, at, at, left);

  const c = compileRule(rule, at);
  const matching = `${MATCHING} AND (${c.where})`;
  const n = c.params.length + 3;
  await roomForSets(tx);
  const known = g.rows[0]!.looked !== null && at.getTime() - g.rows[0]!.looked.getTime() <= LATE_DAYS * 86_400_000;
  const out = known ? at : new Date(0);
  const since = known ? joinedAt : (await tx.query<{ at: Date }>(
    `SELECT least($3::timestamptz, min(activated_at)) AS at FROM automations WHERE tenant_id = $1 AND trigger_group_id = $2 AND trigger_kind::text = 'joined_group'`, [tenantId, groupId, joinedAt])).rows[0]!.at;
  if (held) {
    // Whoever the list and the rule disagree about: a member who no longer fits, or somebody who fits and is not in it.
    await tx.query(
      `WITH fits AS MATERIALIZED (${matching}), differ AS MATERIALIZED (
         SELECT coalesce(f.id, m.id) AS id, m.id IS NOT NULL AS leaving FROM fits f
           FULL JOIN (SELECT gm.subscriber_id AS id FROM group_members gm WHERE gm.tenant_id = $1 AND gm.group_id = $${n}) m ON m.id = f.id WHERE f.id IS NULL OR m.id IS NULL),
       over AS (DELETE FROM smart_group_waits w WHERE w.tenant_id = $1 AND w.group_id = $${n} AND w.subscriber_id NOT IN (SELECT id FROM differ))
       INSERT INTO smart_group_waits (tenant_id, group_id, subscriber_id, since)
       SELECT $1, $${n}, d.id, CASE WHEN d.leaving THEN $${n + 2}::timestamptz ELSE $${n + 1}::timestamptz END FROM differ d ON CONFLICT DO NOTHING`, [tenantId, at, ...c.params, groupId, since, out]);
    await tx.query(`UPDATE groups SET rule_looked_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, groupId, at]);
    return 'busy';
  }
  const waited = g.rows[0]!.waits;
  // `app.now` is what the database dates a leaving with (0441).
  if (!known) await tx.query(`SELECT set_config('app.now', $1, true)`, [out.toISOString()]);
  await tx.query(
    `DELETE FROM group_members gm WHERE gm.tenant_id = $1 AND gm.group_id = $${n} AND gm.subscriber_id NOT IN (${matching})`,
    [tenantId, at, ...c.params, groupId]);
  if (!known) await tx.query(`SELECT set_config('app.now', $1, true)`, [at.toISOString()]);
  await tx.query(
    `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at)
     SELECT $1, $${n}, m.id, 'rule', ${waited ? `coalesce(w.since, $${n + 1}::timestamptz)` : `$${n + 1}::timestamptz`} FROM (${matching}) m
       ${waited ? `LEFT JOIN smart_group_waits w ON w.tenant_id = $1 AND w.group_id = $${n} AND w.subscriber_id = m.id` : ''} ON CONFLICT DO NOTHING`,
    [tenantId, at, ...c.params, groupId, since]);
  if (waited) {
    await tx.query(
      `UPDATE group_departures d SET left_at = w.since FROM smart_group_waits w
        WHERE d.tenant_id = $1 AND d.group_id = $2 AND d.left_at = $3 AND w.tenant_id = d.tenant_id AND w.group_id = d.group_id AND w.subscriber_id = d.subscriber_id`, [tenantId, groupId, out]);
    await tx.query(`DELETE FROM smart_group_waits WHERE tenant_id = $1 AND group_id = $2`, [tenantId, groupId]);
  }
  await tx.query(`UPDATE groups SET rule_synced_at = $3, rule_looked_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, groupId, at]);
  return 'refreshed';
}

/** Set, change or (`null`) remove the rule. Removing it leaves the current members as a plain, hand-edited group. */
export async function setRule(
  tx: Tx, raw: { tenantId: string; userId: string; groupId: string; rule: unknown; at: Date; smartOk?: string },
): Promise<void> {
  const input = { ...raw, groupId: raw.groupId.toLowerCase() };   // ids inside a rule are compared as lower-case text
  const rule = input.rule === null ? null : parseRule(input.rule);
  // An automation being turned on holds itself and then its groups, so the ones a rule asks about are held first here too.
  const automations = rule ? conditionsOf(rule).flatMap((c) => (c.kind === 'automation' ? [c.automationId] : [])) : [];
  if (automations.length > 0) await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR SHARE`, [input.tenantId, automations]);
  // Two groups being pointed at each other at the same moment wait for one another here, and the second one then finds the
  // first one smart.
  const named = [input.groupId, ...(rule ? groupsRead(rule) : [])];
  await lockGroups(tx, input.tenantId, named, named);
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
  if (rule) {
    // An automation that adds people to this group, or takes them out, could no longer do it.
    const changedBy = await tx.query(`SELECT 1 FROM automation_steps WHERE tenant_id = $1 AND ((group_id = $2 AND kind IN ('add_to_group', 'remove_from_group', 'move_to_group')) OR from_group_id = $2) LIMIT 1`, [input.tenantId, input.groupId]);
    if ((changedBy.rowCount ?? 0) > 0) throw new GroupError(409, 'group_changed_by_automation');
    // A hand-picked list cannot be rebuilt once a rule has replaced it, so it is never silently replaced.
    if (!row.smart && Number(row.members) > 0) throw new GroupError(409, 'group_has_members', { members: Number(row.members) });
    if (groupsRead(rule).includes(input.groupId)) throw new GroupError(400, 'rule_group_is_smart');
    // Only a plain group turning smart can close a loop; one that is already smart keeps the shape it had.
    const used = row.smart ? { rowCount: 0 } : await tx.query(
      `SELECT 1 FROM groups WHERE tenant_id = $1 AND rule IS NOT NULL
          AND ${ruleNamesSql('rule', 'groupId', '$2')} LIMIT 1`, [input.tenantId, input.groupId]);
    if ((used.rowCount ?? 0) > 0) throw new GroupError(409, 'group_used_in_rule');
    // What the group already leaned on stays allowed, so its other conditions can still be edited.
    const smartOk = new Set([...(input.smartOk ? [input.smartOk] : []), ...(row.rule ? groupsRead(row.rule) : [])]);
    await checkRuleRefs(tx, input.tenantId, rule, smartOk);
  }
  // What the rule before this one was waiting to do is nothing now.
  await tx.query(`DELETE FROM smart_group_waits WHERE tenant_id = $1 AND group_id = $2`, [input.tenantId, input.groupId]);
  await tx.query(`UPDATE groups SET rule = $3::jsonb, rule_synced_at = NULL, rule_looked_at = NULL WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.groupId, rule === null ? null : JSON.stringify(rule)]);
  if (rule) await refreshSmartGroup(tx, input.tenantId, input.groupId, input.at);
  await audit(tx, { tenantId: input.tenantId, action: 'group.rule_changed', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'group', subjectId: input.groupId, at: input.at,
    detail: { removed: rule === null, conditions: rule ? conditionsOf(rule).map((c) => `${c.kind}:${c.op}`) : [] } });
}
