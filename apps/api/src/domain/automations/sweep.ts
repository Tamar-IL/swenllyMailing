/**
 * apps/api/src/domain/automations/sweep.ts — moving people through flows, once a minute (docs/design/26 section 4.3).
 *
 * WHO MAY RUN IT. One worker at a time per automation: the row lock on `automations` is taken with SKIP LOCKED, so a second
 * worker passes on to the next one. Pausing waits for the sweep in flight, and nothing happens after it returns.
 *
 * WHAT CANNOT GO WRONG TWICE. A person's place is `next_step_id`; a step they passed is a row in `automation_run_steps`
 * (one per run and step), written in the same transaction as its effect. A message is also held by
 * UNIQUE (broadcast_id, subscriber_id, occurrence), whatever this file does.
 *
 * WHO IS LEFT ALONE WHEN IN DOUBT. A message to somebody it is not for cannot be taken back, a missed one can be made up for.
 * So an event whose time is not known, or that is from before the automation was on, starts nothing.
 *
 * ONE AT A TIME. Each automation is moved in a transaction of its own (`sweepAutomations`): what one cannot do is undone for
 * it alone, tried again after a while, and told to the operator. The others go on.
 *
 * ONE CLOCK: `at` is the caller's. No statement here reads the database clock.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { restUntil } from '../../lib/restTimes.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { audit } from '../audit/log.ts';
import { automationAllowance } from '../billing/entitlements.ts';
import { automationWritesSql } from '../broadcast/sendable.ts';
import { lastSignsSql } from '../groups/conditions.ts';
import { groupHeld, readRules, refreshSmartGroups, ruleMoves } from '../groups/rules.ts';
import { findTenantById } from '../tenant/resolveAddress.ts';
import { VALUE_SQL, fieldDefs, writeValues } from '../people/fields.ts';
import { LATE_DAYS, MAX_ROUNDS, STEP_ORDER_SQL, STEP_PARENTS_SQL, orderSteps, type FlowStep, type LeftReason, type TriggerKind } from './flow.ts';

/** People moved per step, and let in per automation, in one sweep. The rest wait a minute; the transaction stays short. */
export const SWEEP_BATCH = 5_000;
const DAY_MS = 86_400_000;
const NOTICE_EVERY_MS = 3_600_000;
const NOTICE_NAMES = 20;
/** Why a row in the send queue was dropped when its person left. It never went out, so it does not count as received. */
const LEFT = 'automation_left';
export const neverWent = (br: string): string => `(${br}.status = 'skipped' AND ${br}.skip_reason IS NOT DISTINCT FROM '${LEFT}')`;

// ---- reading a flow -----------------------------------------------------------------------------

type StepRow = {
  id: string; automation_id: string; kind: FlowStep['kind']; position: number; delay_minutes: number; since: Date; parent_id: string | null; path: FlowStep['path'];
  check_kind: FlowStep['checkKind']; group_id: string | null; file_id: string | null; message_id: string | null; note: string | null;
  from_group_id: string | null; field_id: string | null; field_value: string | null;
};
/** The steps of some automations, in order, by automation. */
export async function readSteps(tx: Tx, tenantId: string, automationIds: readonly string[]): Promise<Map<string, FlowStep[]>> {
  const r = await tx.query<StepRow>(
    `SELECT id, automation_id, kind, position, delay_minutes, since, parent_id, path, check_kind, group_id, file_id, message_id, note, from_group_id, field_id, field_value
       FROM automation_steps WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[])`, [tenantId, automationIds]);
  const out = new Map<string, FlowStep[]>(automationIds.map((id) => [id, []]));
  for (const x of r.rows) {
    out.get(x.automation_id)!.push({
      id: x.id, kind: x.kind, position: x.position, delayMinutes: x.delay_minutes, since: x.since, parentId: x.parent_id, path: x.path,
      checkKind: x.check_kind, groupId: x.group_id, fileId: x.file_id, messageId: x.message_id, note: x.note, fromGroupId: x.from_group_id, fieldId: x.field_id, fieldValue: x.field_value,
    });
  }
  for (const [id, steps] of out) out.set(id, orderSteps(steps));
  return out;
}

// ---- conditions, in one place -------------------------------------------------------------------

/**
 * Does the condition hold for the subscriber row `s`? Used by the sweep and by the trial, so the two cannot disagree.
 * `ref` is the parameter that holds `checkRef(step)`. A message still in the send queue counts as received: it is on its way.
 * `thisGo` narrows a message of the flow itself to the person's present go: last year's greeting is not this year's.
 */
export function checkSql(step: Pick<FlowStep, 'checkKind' | 'fileId'>, ref: string, thisGo = 'true'): string {
  switch (step.checkKind) {
    case 'group': return `EXISTS (SELECT 1 FROM group_members gm WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = ${ref}::uuid)`;
    case 'message': return `EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.tenant_id = s.tenant_id AND br.subscriber_id = s.id AND br.broadcast_id = ${ref}::uuid AND br.status NOT IN ('failed', 'skipped') AND ${thisGo})`;
    case 'file': return `EXISTS (SELECT 1 FROM file_requests fr WHERE fr.tenant_id = s.tenant_id AND fr.requester_email = s.email AND fr.state = 'granted' AND (${ref}::uuid IS NULL OR fr.file_id = ${ref}::uuid))`;
    default: throw new Error('checkSql: not a condition');
  }
}
export const checkRef = (s: Pick<FlowStep, 'checkKind' | 'groupId' | 'messageId' | 'fileId'>): string | null =>
  (s.checkKind === 'group' ? s.groupId : s.checkKind === 'message' ? s.messageId : s.fileId);

// ---- entering -----------------------------------------------------------------------------------

/** The day a run by date belongs to is kept as a number, the same way in every year (0441). */
const DAY_ZERO = `DATE '2000-01-01'`;
/** Does the value row `v` say what the automation `a` waits for? A text is compared as in a smart group: without regard to capitals. */
const SAYS = `(a.trigger_value IS NULL OR lower(${VALUE_SQL}) = lower(a.trigger_value))`;
/** Whole days of 24 hours: a change of the clock in between moves nobody. */
const QUIET_FOR = `make_interval(hours => 24 * a.trigger_days)`;

/** Has this person been on the list before the stay they are in now? */
const CAME_BACK = `EXISTS (SELECT 1 FROM subscriber_moves m WHERE m.tenant_id = s.tenant_id AND m.subscriber_id = s.id AND m.kind = 'joined' AND m.at < s.activated_at)`;
/** This automation already went to its end for them since `then`: coming back to the list does not make the same event a new one.
 *  A value and not an EXISTS: as a join, one person's runs were compared with everybody's (24 s for 50,000). */
const HAD_IT = (who: string, then: string): string => `coalesce((SELECT max(q.started_at) FROM automation_runs q WHERE q.automation_id = $5 AND q.subscriber_id = ${who} AND q.status = 'finished') >= ${then}, false)`;
/** A correction of a date is not another event: closer than this to a day they already got something for, nothing starts again.
 *  It is N days, but at least a week and at most three: a date that comes round every week or month, or once a year, is a new one. */
const SAME_DAY_NEARLY = 7, SAME_DAY_AT_MOST = 21;

/** How many messages of this automation went, or are going, to them, by go. A count of one person's own rows: as an EXISTS it was compared with everybody's. */
const MAILED_FOR = (who: string): string => `SELECT count(*) FROM automation_runs q JOIN automation_steps x ON x.automation_id = q.automation_id AND x.kind = 'message'
                         JOIN broadcast_recipients br ON br.broadcast_id = x.id AND br.subscriber_id = q.subscriber_id AND br.occurrence = q.occurrence AND br.status NOT IN ('failed', 'skipped')
                        WHERE q.automation_id = $5 AND q.subscriber_id = ${who}`;

/** When each person's clock started. `$1` tenant, `$3` the trigger's group, file, date, field or form, `$4` nobody before this, `$2` now, `$5` the automation. */
const EVENTS: Record<TriggerKind, () => string> = {
  subscribed: () => `SELECT s.id AS subscriber_id, s.activated_at AS at, 0 AS occurrence FROM subscribers s WHERE s.tenant_id = $1 AND $3::text IS NULL AND s.activated_at > $4`,
  // An imported person is in the group before they have confirmed; their clock starts when they can first be written to.
  // Whoever was in the group before it was on, left the list and came back is not new in it.
  joined_group: () => `SELECT gm.subscriber_id, greatest(gm.added_at, s.activated_at) AS at, 0 AS occurrence FROM group_members gm JOIN subscribers s ON s.tenant_id = gm.tenant_id AND s.id = gm.subscriber_id
     WHERE gm.tenant_id = $1 AND gm.group_id = $3::text::uuid AND greatest(gm.added_at, s.activated_at) > $4 AND NOT ${HAD_IT('gm.subscriber_id', 'gm.added_at')}
       AND (gm.added_at > $4 OR NOT ${CAME_BACK} OR EXISTS (SELECT 1 FROM automation_runs q WHERE q.automation_id = $5 AND q.subscriber_id = gm.subscriber_id))`,
  // `resolved_at`, not `created_at`: the latter is written by the database's own clock.
  file_requested: () => `SELECT s.id AS subscriber_id, min(fr.resolved_at) AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND fr.file_id = $3::text::uuid AND fr.state = 'granted' AND fr.resolved_at > $4 GROUP BY s.id`,
  any_file_requested: () => `SELECT s.id AS subscriber_id, min(fr.resolved_at) AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND $3::text IS NULL AND fr.state = 'granted' AND fr.resolved_at > $4 GROUP BY s.id`,
  // Everyone who was on the list at that instant, and only them.
  fixed_date: () => `SELECT s.id AS subscriber_id, $3::text::timestamptz AS at, 0 AS occurrence FROM subscribers s
     WHERE s.tenant_id = $1 AND s.status = 'ACTIVE' AND s.activated_at <= $3::text::timestamptz AND $3::text::timestamptz > $4`,
  // 09:00 in Israel on the day, this year's and last year's (a long flow crosses the new year). 29 February falls back to the 28th.
  // Within one year a corrected date is the same go; across the new year it is not, so a day this close to one they were mailed for is left out.
  yearly_date: () => `SELECT v.subscriber_id, d.at, y.y AS occurrence
     FROM (SELECT f.subscriber_id, f.value_date AS value FROM subscriber_field_values f WHERE f.tenant_id = $1 AND f.field_id = $3::text::uuid) v
     CROSS JOIN LATERAL (SELECT extract(year FROM $2::timestamptz AT TIME ZONE 'Asia/Jerusalem')::int - k AS y FROM generate_series(0, 1) k) y
     CROSS JOIN LATERAL (SELECT make_date(y.y, extract(month FROM v.value)::int, 1) AS m) m
     CROSS JOIN LATERAL (SELECT ((m.m + (least(extract(day FROM v.value)::int, extract(day FROM m.m + interval '1 month - 1 day')::int) - 1)) + time '09:00') AT TIME ZONE 'Asia/Jerusalem' AS at) d
     JOIN subscribers s ON s.tenant_id = $1 AND s.id = v.subscriber_id
     WHERE v.value IS NOT NULL AND d.at > $4 AND s.activated_at <= d.at
       AND 0 = (${MAILED_FOR('v.subscriber_id')} AND q.occurrence <> y.y AND abs(extract(epoch FROM q.started_at - d.at)) < ${SAME_DAY_AT_MOST} * 86400)`,
  // Only while they are still out: whoever is back has nothing to be told. And only as a reader: not somebody who was off the
  // list at the time, whose present stay began later.
  left_group: () => `SELECT d.subscriber_id, d.left_at AS at, 0 AS occurrence FROM group_departures d JOIN subscribers s ON s.tenant_id = d.tenant_id AND s.id = d.subscriber_id AND s.activated_at <= d.left_at WHERE d.tenant_id = $1 AND d.group_id = $3::text::uuid AND d.left_at > $4
     AND NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.tenant_id = d.tenant_id AND gm.group_id = d.group_id AND gm.subscriber_id = d.subscriber_id)`,
  // `updated_at` moves only when the value does (`writeValues`). A value that came with an import counts from when they can
  // first be written to. One from before the automation was on never counts, whatever happens to the person later.
  field_set: () => `SELECT v.subscriber_id, greatest(v.updated_at, s.activated_at) AS at, 0 AS occurrence FROM automations a
     JOIN subscriber_field_values v ON v.tenant_id = a.tenant_id AND v.field_id = $3::text::uuid JOIN subscribers s ON s.tenant_id = v.tenant_id AND s.id = v.subscriber_id
     WHERE a.tenant_id = $1 AND a.id = $5 AND ${SAYS} AND v.updated_at > $4 AND NOT ${HAD_IT('v.subscriber_id', 'v.updated_at')}`,
  // Every "yes", in order: the first lets them in, a later one only after they had left.
  form_confirmed: () => `SELECT f.subscriber_id, f.decided_at AS at, 0 AS occurrence FROM signup_form_submissions f
     WHERE f.tenant_id = $1 AND f.form_id = $3::text::uuid AND f.state = 'confirmed' AND NOT f.is_test AND f.subscriber_id IS NOT NULL AND f.decided_at > $4`,
  // 09:00 in Israel, that many days from each person's own date. "Before" is over once the day itself is. A date close to one
  // they already got a message for is that same event, corrected.
  date_offset: () => `SELECT v.subscriber_id, d.at, v.value_date - ${DAY_ZERO} AS occurrence FROM automations a
     JOIN subscriber_field_values v ON v.tenant_id = a.tenant_id AND v.field_id = $3::text::uuid AND v.value_date >= ${DAY_ZERO} AND v.value_date BETWEEN $2::timestamptz::date - 800 AND $2::timestamptz::date + 400
     CROSS JOIN LATERAL (SELECT ((v.value_date + a.trigger_days) + time '09:00') AT TIME ZONE 'Asia/Jerusalem' AS at) d
     JOIN subscribers s ON s.tenant_id = v.tenant_id AND s.id = v.subscriber_id
     WHERE a.tenant_id = $1 AND a.id = $5 AND d.at > $4 AND s.activated_at <= d.at AND (a.trigger_days >= 0 OR ($2::timestamptz AT TIME ZONE 'Asia/Jerusalem')::date <= v.value_date)
       AND 0 = (${MAILED_FOR('v.subscriber_id')} AND q.occurrence <> v.value_date - ${DAY_ZERO}
                          AND abs(q.occurrence - (v.value_date - ${DAY_ZERO})) < least(greatest(abs(a.trigger_days), ${SAME_DAY_NEARLY}), ${SAME_DAY_AT_MOST}))`,
  // Whoever became quiet since it was switched on, by the same signs as "no sign of life" in a smart group: their last one is in the days that count, `$13` to `$14`.
  quiet: () => `SELECT s.id AS subscriber_id, q.at, 0 AS occurrence FROM automations a
     JOIN subscribers s ON s.tenant_id = a.tenant_id AND s.status = 'ACTIVE' LEFT JOIN ${lastSignsSql('$13::timestamptz')} w ON w.who = s.email
     CROSS JOIN LATERAL (SELECT greatest(s.activated_at, w.at) + ${QUIET_FOR} AS at) q
     WHERE a.tenant_id = $1 AND a.id = $5 AND $3::text IS NULL AND q.at > $4 AND greatest(s.activated_at, w.at) > $13 AND greatest(s.activated_at, w.at) < $14::timestamptz`,
};
/** Triggers whose events are told apart by a date, and not by "the first time". */
const BY_DATE: readonly TriggerKind[] = ['yearly_date', 'date_offset'];
/** Every request, not only the first: for somebody who may go through again. */
const EVERY_REQUEST = (ref: string): string => `SELECT s.id AS subscriber_id, fr.resolved_at AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND ${ref} AND fr.state = 'granted' AND fr.resolved_at > $4`;
const eventsOf = (a: Active): string => (a.repeat_months === null ? EVENTS[a.trigger_kind]()
  : a.trigger_kind === 'file_requested' ? EVERY_REQUEST('fr.file_id = $3::text::uuid')
    : a.trigger_kind === 'any_file_requested' ? EVERY_REQUEST('$3::text IS NULL') : EVENTS[a.trigger_kind]());

type Active = { id: string; trigger_kind: TriggerKind; trigger_days: number | null; ref: string | null; activated_at: Date; trigger_group_id: string | null; plan_limited_at: Date | null; repeat_months: number | null; repeat_since: Date | null };

const AGAIN = `$11::int IS NOT NULL AND p.status <> 'active' AND e.at > $12::timestamptz AND e.at > p.started_at
  AND (e.at AT TIME ZONE 'Asia/Jerusalem')::date >= ((p.started_at AT TIME ZONE 'Asia/Jerusalem')::date + make_interval(months => $11::int))::date`;
/**
 * Which go is this, given the last one (`p`)? No row = they do not enter.
 *   - Never before: the first.
 *   - Left halfway because what started it was no longer so (off the list, out of the group, back in it, another value, a
 *     sign of life), and now it is again: the same go, a new round. What they already got is not sent again. A date that was
 *     changed and changed back needs no later event: it is the same day it always was.
 *   - The owner chose "again" (`$11` months): a new go, when the last one is over and that many months passed since it began.
 *     Counted in whole days in Israel, so an hour's difference between two years does not lose a year.
 */
const NEXT_GO = `SELECT e.occurrence, 1 AS round WHERE p.round IS NULL
  UNION ALL SELECT p.occurrence + 1, 1 WHERE ${AGAIN}
  UNION ALL SELECT p.occurrence, p.round + 1 WHERE p.status = 'left' AND p.left_reason IN ('removed', 'left_group', 'came_back', 'field_changed', 'date_changed', 'active_again') AND (p.left_reason = 'date_changed' OR e.at >= p.ended_at) AND p.round < $8 AND (${AGAIN}) IS NOT TRUE`;

async function enter(tx: Tx, tenantId: string, a: Active, steps: readonly FlowStep[], at: Date, batch: number): Promise<void> {
  if (steps.length === 0) return;
  const longest = Math.max(...steps.map((s) => s.delayMinutes));
  const quiet = (a.trigger_days ?? 0) * DAY_MS;
  const window = a.trigger_kind !== 'quiet' ? [] : [new Date(Math.max(a.activated_at.getTime(), at.getTime() - longest * 60_000 - LATE_DAYS * DAY_MS) - quiet), new Date(at.getTime() - quiet)];
  const r = await tx.query<{ id: string }>(
    `INSERT INTO automation_runs (tenant_id, automation_id, subscriber_id, occurrence, round, started_at, created_at)
     SELECT DISTINCT ON (e.at, e.subscriber_id) $1::uuid, $5::uuid, e.subscriber_id, g.occurrence, g.round, e.at, $2::timestamptz
       FROM (${eventsOf(a)}) e
       JOIN subscribers s ON s.tenant_id = $1 AND s.id = e.subscriber_id
       LEFT JOIN LATERAL (SELECT r.occurrence, r.round, r.status, r.left_reason, r.started_at, r.ended_at FROM automation_runs r
                           WHERE r.automation_id = $5 AND r.subscriber_id = e.subscriber_id AND (r.occurrence = e.occurrence OR NOT $10) ORDER BY r.occurrence DESC, r.round DESC LIMIT 1) p ON true
       CROSS JOIN LATERAL (${NEXT_GO}) g
      WHERE e.at <= $2 AND e.at + make_interval(mins => $6::int) > $2::timestamptz - make_interval(days => $7::int)
        AND s.status = 'ACTIVE' AND NOT s.is_test
      ORDER BY e.at, e.subscriber_id LIMIT $9
     ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId, at, a.ref, a.activated_at, a.id, longest, LATE_DAYS, MAX_ROUNDS, batch, BY_DATE.includes(a.trigger_kind), a.repeat_months, a.repeat_since, ...window]);
  await advance(tx, tenantId, r.rows.map((x) => x.id));
}

/**
 * Put each run in front of its next step: the first, in THE order, that it has not passed and that is on its path.
 * Always computed from the flow as it is, so an edit made while paused is picked up by calling this again for everyone. "On its
 * path" is asked of every condition the step stands in, not of the nearest alone: a condition that was answered on the main line
 * and then moved into another one keeps its answer, and the person may have gone the other way there.
 */
export async function advance(tx: Tx, tenantId: string, runs: readonly string[] | { automationId: string }): Promise<void> {
  if (Array.isArray(runs) && runs.length === 0) return;
  await tx.query(
    `UPDATE automation_runs r SET next_step_id = n.id, next_due_at = r.started_at + make_interval(mins => n.delay_minutes)
       FROM (SELECT q.id AS run_id, x.* FROM automation_runs q
              -- What this run has behind it, read once by its own key. Asking per step let the planner walk everybody who passed that step.
              CROSS JOIN LATERAL (SELECT coalesce(array_agg(l.step_id), '{}') AS passed, coalesce(array_agg(l.step_id::text || ':' || l.outcome), '{}') AS answers
                                    FROM automation_run_steps l WHERE l.run_id = q.id) d
              LEFT JOIN LATERAL (
               SELECT x.id, x.delay_minutes FROM automation_steps x ${STEP_PARENTS_SQL}
                WHERE x.automation_id = q.automation_id AND NOT (x.id = ANY(d.passed))
                  AND (x.parent_id IS NULL OR x.parent_id::text || ':' || x.path = ANY(d.answers))
                  AND (p.parent_id IS NULL OR p.parent_id::text || ':' || p.path = ANY(d.answers))
                ORDER BY ${STEP_ORDER_SQL} LIMIT 1) x ON true
              WHERE q.tenant_id = $1 AND q.status = 'active' AND ${Array.isArray(runs) ? 'q.id = ANY($2::uuid[])' : 'q.automation_id = $2::uuid'}) n
      WHERE r.tenant_id = $1 AND r.id = n.run_id`, [tenantId, Array.isArray(runs) ? runs : (runs as { automationId: string }).automationId]);
}

// ---- leaving ------------------------------------------------------------------------------------

const IN_TRIGGER_GROUP = `EXISTS (SELECT 1 FROM group_members gm WHERE gm.tenant_id = q.tenant_id AND gm.group_id = a.trigger_group_id AND gm.subscriber_id = q.subscriber_id)`;
/** This run has passed a step that did it. */
const didItself = (what: string): string => `EXISTS (SELECT 1 FROM automation_run_steps l JOIN automation_steps x ON x.id = l.step_id WHERE l.run_id = q.id AND l.outcome = 'done' AND (${what}))`;
/** The field is as this run left it. Once anybody writes it again, what started the run is over like for everybody else. */
const VALUE_NOW = `EXISTS (SELECT 1 FROM subscriber_field_values v WHERE v.tenant_id = q.tenant_id AND v.subscriber_id = q.subscriber_id AND v.field_id = x.field_id`;
const WROTE_FIELD = didItself(`x.field_id = a.trigger_field::uuid AND CASE WHEN x.kind = 'clear_field' THEN NOT ${VALUE_NOW}) ELSE ${VALUE_NOW} AND ${VALUE_SQL} = x.field_value) END`);

const startMoves = async (tx: Tx, tenantId: string, group: string | null): Promise<{ in: boolean; out: boolean }> => {
  const rules = group === null ? new Map<string, never>() : await readRules(tx, tenantId, [group]);
  return group !== null && rules.has(group) ? ruleMoves(rules.get(group)!, rules) : { in: false, out: false };
};

/**
 * Close the runs of whoever should not go on, and drop what of this automation is still waiting to be mailed to them.
 * Called by the sweep, by the send job before every batch and again for each person it is about to write to
 * (`onlySubscriberId`), and when a paused automation is turned on again. The caller holds the automation's row lock.
 */
export async function applyExits(tx: Tx, tenantId: string, automationId: string, at: Date, onlySubscriberId: string | null = null): Promise<number> {
  const { exits, quiet, start } = (await tx.query<{ exits: ('file' | 'group')[]; quiet: boolean; start: string | null }>(
    `SELECT ARRAY(SELECT DISTINCT x.kind FROM automation_exits x WHERE x.tenant_id = $1 AND x.automation_id = $2) AS exits,
            EXISTS (SELECT 1 FROM automations a WHERE a.tenant_id = $1 AND a.id = $2 AND a.trigger_kind = 'quiet') AS quiet,
            (SELECT a.trigger_group_id FROM automations a WHERE a.tenant_id = $1 AND a.id = $2) AS start`, [tenantId, automationId])).rows[0]!;
  // A person our own mail, or the calendar, takes out of the group did not leave it, and one it brings back did not come back.
  const moves = await startMoves(tx, tenantId, start);
  const r = await tx.query<{ subscriber_id: string; occurrence: number; left_reason: LeftReason }>(
    `UPDATE automation_runs r SET status = 'left', left_reason = g.why, ended_at = $3
       FROM (SELECT q.id, CASE
                WHEN s.status <> 'ACTIVE' THEN 'removed'
                -- What started it is no longer so. Unless the flow itself did that: moved them, or wrote the field.
                WHEN ${!moves.out} AND a.trigger_kind = 'joined_group' AND NOT ${IN_TRIGGER_GROUP}
                  AND NOT ${didItself(`(x.kind = 'remove_from_group' AND x.group_id = a.trigger_group_id) OR (x.kind = 'move_to_group' AND x.from_group_id = a.trigger_group_id)`)} THEN 'left_group'
                WHEN ${!moves.in} AND a.trigger_kind = 'left_group' AND ${IN_TRIGGER_GROUP}
                  AND NOT ${didItself(`x.kind IN ('add_to_group', 'move_to_group') AND x.group_id = a.trigger_group_id`)} THEN 'came_back'
                WHEN a.trigger_kind = 'field_set' AND a.trigger_value IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM subscriber_field_values v WHERE v.tenant_id = q.tenant_id AND v.subscriber_id = q.subscriber_id AND v.field_id = a.trigger_field::uuid AND ${SAYS})
                  AND NOT ${WROTE_FIELD} THEN 'field_changed'
                WHEN a.trigger_kind = 'date_offset'
                  AND NOT EXISTS (SELECT 1 FROM subscriber_field_values v WHERE v.tenant_id = q.tenant_id AND v.subscriber_id = q.subscriber_id AND v.field_id = a.trigger_field::uuid AND v.value_date = ${DAY_ZERO} + q.occurrence)
                  AND NOT ${WROTE_FIELD} THEN 'date_changed'
                ${quiet ? `WHEN greatest(s.activated_at, w.at) > q.started_at - ${QUIET_FOR} THEN 'active_again'` : ''}
                ${exits.includes('file') ? `WHEN f.at > q.started_at THEN 'file'` : ''}
                ${exits.includes('group') ? `WHEN EXISTS (SELECT 1 FROM automation_exits x JOIN group_members gm ON gm.tenant_id = x.tenant_id AND gm.group_id = x.group_id
                                   WHERE x.automation_id = a.id AND x.kind = 'group' AND gm.subscriber_id = q.subscriber_id) THEN 'group'` : ''}
              END AS why
               FROM automation_runs q JOIN automations a ON a.tenant_id = q.tenant_id AND a.id = q.automation_id
               JOIN subscribers s ON s.tenant_id = q.tenant_id AND s.id = q.subscriber_id
               ${quiet ? `LEFT JOIN ${lastSignsSql(`(SELECT min(m.started_at) - (SELECT ${QUIET_FOR} FROM automations a WHERE a.id = $2) FROM automation_runs m WHERE m.tenant_id = $1 AND m.automation_id = $2 AND m.status = 'active')`, onlySubscriberId === null ? null : '$4::uuid')} w ON w.who = s.email` : ''}
               ${exits.includes('file') ? `LEFT JOIN (SELECT fr.requester_email AS who, max(fr.resolved_at) AS at FROM file_requests fr WHERE fr.tenant_id = $1 AND fr.state = 'granted'
                      AND EXISTS (SELECT 1 FROM automation_exits x WHERE x.automation_id = $2 AND x.kind = 'file' AND (x.file_id IS NULL OR x.file_id = fr.file_id))
                      ${onlySubscriberId === null ? '' : 'AND fr.requester_email = (SELECT o.email FROM subscribers o WHERE o.tenant_id = $1 AND o.id = $4::uuid)'} GROUP BY 1) f ON f.who = s.email` : ''}
              WHERE q.tenant_id = $1 AND q.automation_id = $2 AND q.status = 'active'${onlySubscriberId === null ? '' : ' AND q.subscriber_id = $4::uuid'}) g
      WHERE r.tenant_id = $1 AND r.id = g.id AND g.why IS NOT NULL
      RETURNING r.subscriber_id, r.occurrence, r.left_reason`, onlySubscriberId === null ? [tenantId, automationId, at] : [tenantId, automationId, at, onlySubscriberId]);
  if (r.rows.length === 0) return 0;
  await tx.query(
    `UPDATE broadcast_recipients br SET status = 'skipped', skip_reason = '${LEFT}'
       FROM unnest($3::uuid[], $4::int[]) AS g(subscriber_id, occurrence), automation_steps x
      WHERE x.tenant_id = $1 AND x.automation_id = $2 AND x.kind = 'message' AND br.tenant_id = $1 AND br.broadcast_id = x.id
        AND br.subscriber_id = g.subscriber_id AND br.occurrence = g.occurrence AND br.status = 'queued'`,
    [tenantId, automationId, r.rows.map((x) => x.subscriber_id), r.rows.map((x) => x.occurrence)]);
  const why: Partial<Record<LeftReason, number>> = {};
  for (const x of r.rows) why[x.left_reason] = (why[x.left_reason] ?? 0) + 1;
  await audit(tx, { tenantId, action: 'automation.left', decision: 'accepted', actorType: 'system', subjectType: 'automation', subjectId: automationId, at, detail: { ...why } });
  return r.rows.length;
}

/**
 * The send job has just claimed this row. Between the start of its batch and this person's turn, minutes may have passed: the
 * exits are asked again for this one person, and a row whose go has ended is dropped instead of sent. True = write to nobody.
 */
export async function droppedAtClaim(tx: Tx, tenantId: string, automationId: string, recipientId: string, subscriberId: string, at: Date): Promise<boolean> {
  await applyExits(tx, tenantId, automationId, at, subscriberId);
  const r = await tx.query(
    `UPDATE broadcast_recipients br SET status = 'skipped', skip_reason = '${LEFT}', sending_at = NULL
      WHERE br.tenant_id = $1 AND br.id = $2 AND br.status = 'sending'
        AND 'left' = (SELECT q.status::text FROM automation_runs q WHERE q.automation_id = $3 AND q.subscriber_id = br.subscriber_id AND q.occurrence = br.occurrence
                       ORDER BY q.round DESC LIMIT 1)`, [tenantId, recipientId, automationId]);
  return (r.rowCount ?? 0) > 0;
}

// ---- one sweep ----------------------------------------------------------------------------------

export type SweepOptions = { billingEnabled: boolean; restPause?: boolean; batch?: number };
/** `only`: one automation. `fresh`: smart groups another transaction of this same tick already brought up to date. */
type Within = { only?: string; fresh?: ReadonlySet<string>; refreshed?: Set<string> };

/** Everything due for one tenant, or for one of its automations. Safe to repeat. Returns how many people got a message put in the queue. */
export async function sweepTenant(tx: Tx, queue: Queue, tenantId: string, at: Date, opts: SweepOptions & Within): Promise<number> {
  const batch = opts.batch ?? SWEEP_BATCH;
  await useClock(tx, at);
  const active = (await tx.query<Active>(
    `SELECT id, trigger_kind::text AS trigger_kind, trigger_days, activated_at, trigger_group_id, plan_limited_at, repeat_months, repeat_since,
            coalesce(trigger_group_id::text, trigger_file_id::text, trigger_at::text, trigger_field, trigger_form_id::text) AS ref
       FROM automations WHERE tenant_id = $1 AND status = 'active' AND ($2::uuid IS NULL OR id = $2) ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`, [tenantId, opts.only ?? null])).rows;
  if (active.length === 0) return 0;
  const ids = active.map((a) => a.id);
  const flows = await readSteps(tx, tenantId, ids);
  const groups = await holdGroups(tx, tenantId, active, flows, at, opts);

  let allowance = opts.billingEnabled ? await automationAllowance(tx, tenantId) : 1_000_000;
  let total = 0;
  for (const a of active) {
    const steps = flows.get(a.id)!;
    await applyExits(tx, tenantId, a.id, at);
    await enter(tx, tenantId, a, steps, at, batch);
    let limited = false;
    const messages = steps.filter((x) => x.kind === 'message'); const ownMessages = new Set(messages.map((x) => x.id));
    for (const step of steps) {
      const run: Turn = { tx, tenantId, automationId: a.id, step, at, batch, messages, ownMessages };
      await passBy(run);
      if (step.kind === 'message') {
        const added = await sendMessage(run, allowance);
        allowance -= added; total += added;
        if (allowance === 0 && !limited) limited = await someoneIsStuck(run);
        await wakeSender(run, queue, added);
      } else if (step.kind === 'check') await answer(run);
      else if (step.kind === 'notify_owner') { await pass(run, 'done'); await tellOwner(run, queue, opts.restPause ?? false); }
      else if (step.kind === 'set_field' || step.kind === 'clear_field') await changeField(run);
      else await changeGroup(run, worst([step.groupId!, ...(step.fromGroupId === null ? [] : [step.fromGroupId])].map((g) => groups.get(g) ?? 'unusable')));
    }
    await finish(tx, tenantId, a.id, at);
    if (limited !== (a.plan_limited_at !== null)) {
      await tx.query(`UPDATE automations SET plan_limited_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, a.id, limited ? at : null]);
    }
  }
  return total;
}

type GroupState = 'free' | 'held' | 'unusable';
/** A move needs both groups: one that is gone makes it impossible, one that is held makes it wait. */
const worst = (of: readonly GroupState[]): GroupState => (of.includes('unusable') ? 'unusable' : of.includes('held') ? 'held' : 'free');
/** What the database notes by itself in this transaction (`record_group_departures`) carries the time of this sweep. */
export const useClock = (tx: Tx, at: Date): Promise<unknown> => tx.query(`SELECT set_config('app.now', $1, true)`, [at.toISOString()]);

/**
 * Every group the flows read or change, taken in one statement (`lockGroups` in groups/rules.ts) and before the quota lock: the
 * order a broadcast being scheduled takes them in. Smart ones are brought up to date (one held still by a waiting mailing stays as it was reviewed).
 */
async function holdGroups(tx: Tx, tenantId: string, active: readonly Active[], flows: Map<string, FlowStep[]>, at: Date, within: Within): Promise<Map<string, GroupState>> {
  const ids = active.map((a) => a.id);
  const shown = await tx.query<{ id: string }>(
    `SELECT DISTINCT b2 -> 'showTo' ->> 'groupId' AS id FROM broadcasts b, jsonb_array_elements(b.design -> 'blocks') b2
      WHERE b.tenant_id = $1 AND b.automation_id = ANY($2::uuid[]) AND b.design IS NOT NULL AND jsonb_typeof(b2 -> 'showTo') = 'object'
     UNION SELECT group_id::text FROM automation_exits WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[]) AND group_id IS NOT NULL`, [tenantId, ids]);
  const all = [...flows.values()].flat();
  const changed = new Set(all.flatMap((s) => (s.kind === 'add_to_group' || s.kind === 'remove_from_group' ? [s.groupId!] : s.kind === 'move_to_group' ? [s.groupId!, s.fromGroupId!] : [])));
  const read = [...active.map((a) => a.trigger_group_id), ...all.flatMap((s) => [s.groupId, s.fromGroupId]), ...shown.rows.map((x) => x.id)].filter((x): x is string => x !== null);
  const out = new Map<string, GroupState>();
  const stale = [...new Set(read)].filter((g) => !changed.has(g) && !within.fresh?.has(g));
  await refreshSmartGroups(tx, tenantId, stale, at, { also: [...changed] });
  for (const g of stale) within.refreshed?.add(g);
  const usable = new Set((await tx.query<{ id: string }>(
    `SELECT id FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND rule IS NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL`, [tenantId, [...changed]])).rows.map((x) => x.id));
  for (const g of changed) {
    out.set(g, !usable.has(g) ? 'unusable' : await groupHeld(tx, tenantId, g) ? 'held' : 'free');
  }
  return out;
}

type Turn = { tx: Tx; tenantId: string; automationId: string; step: FlowStep; at: Date; batch: number; messages: readonly FlowStep[]; ownMessages: ReadonlySet<string> };
/** The runs standing in front of this step whose time has come. `$1` tenant, `$2` automation, `$3` step, `$4` now, `$5` since when the step exists. */
const DUE = `automation_runs r JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
  WHERE r.tenant_id = $1 AND r.automation_id = $2 AND r.next_step_id = $3 AND r.status = 'active' AND r.next_due_at <= $4`;
const base = (t: Turn): unknown[] => [t.tenantId, t.automationId, t.step.id, t.at, t.step.since];
const HAS_MESSAGE = `EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.broadcast_id = $3 AND br.subscriber_id = r.subscriber_id AND br.occurrence = r.occurrence AND NOT ${neverWent('br')})`;
const ADDED_LATER = 'r.started_at <= $5::timestamptz';
const lateSql = (t: Turn): string => (t.step.kind === 'check' ? 'false' : `r.next_due_at <= $4::timestamptz - make_interval(days => ${LATE_DAYS})`);
/** The due runs this step IS for. Everything that sends, moves, answers or reports selects from here, never from `DUE`:
 *  `passBy` marks one batch at a time, and whoever it did not get to yet must not be taken for somebody on time. */
const readyFor = (t: Turn): string => `${DUE} AND NOT (${ADDED_LATER}) AND NOT (${lateSql(t)})`;

/** Record an outcome for some of the due runs and move them on. `outcome` and `where` are SQL written in this file. */
async function record(t: Turn, from: string, outcome: string, where: string, params: readonly unknown[] = []): Promise<number> {
  const r = await t.tx.query<{ run_id: string }>(
    `INSERT INTO automation_run_steps (tenant_id, run_id, step_id, outcome, at)
     SELECT $1, r.id, $3, ${outcome}, $4 FROM ${from} AND (${where}) ORDER BY r.next_due_at, r.id LIMIT ${t.batch}
     ON CONFLICT DO NOTHING RETURNING run_id`, [...base(t), ...params]);
  await advance(t.tx, t.tenantId, r.rows.map((x) => x.run_id));
  return r.rows.length;
}
const pass = (t: Turn, outcome: 'done' | 'held'): Promise<number> => record(t, readyFor(t), `'${outcome}'`, 'true');

/** People this step is not for: they had it already, they entered before it was added, or it is long past its time. */
async function passBy(t: Turn): Promise<void> {
  const had = t.step.kind === 'message' ? HAS_MESSAGE : 'false';
  await record(t, DUE, `CASE WHEN ${had} THEN 'already' WHEN ${ADDED_LATER} THEN 'added_later' ELSE 'late' END`, `${had} OR ${ADDED_LATER} OR ${lateSql(t)}`);
}

async function answer(t: Turn): Promise<void> {
  // Ordinary mailings are always 0. Either way the whole unique key is given: with anything looser the planner walks everyone who got the message.
  const thisGo = t.ownMessages.has(t.step.messageId ?? '') ? 'br.occurrence = r.occurrence' : 'br.occurrence = 0';
  await record(t, readyFor(t), `CASE WHEN ${checkSql(t.step, '$6', thisGo)} THEN 'yes' ELSE 'no' END`, 'true', [checkRef(t.step)]);
}

/** Put the message in the ordinary send queue, for as many as the plan allows. Whoever cannot be written to yet stays, up to the lateness limit. */
async function sendMessage(t: Turn, allowance: number): Promise<number> {
  const { tx, tenantId, step, at } = t;
  if (allowance === 0) return 0;
  const r = await tx.query(
    `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, occurrence, queued_at)
     SELECT $1, $3, r.subscriber_id, r.occurrence, $4 FROM ${readyFor(t)} AND ${NOT_ON_THE_HEELS} AND ${automationWritesSql('$4', 'r.automation_id')}
      ORDER BY r.next_due_at, r.id LIMIT $6
     -- Dropped when they left, and they came back into the same go: it never went out, so it goes back in the queue.
     ON CONFLICT (broadcast_id, subscriber_id, occurrence) DO UPDATE SET status = 'queued', skip_reason = NULL, queued_at = $4, sending_at = NULL, send_attempts = 0
       WHERE ${neverWent('broadcast_recipients')}`, [...base(t), Math.min(allowance, t.batch), JSON.stringify(spacing(t))]);
  const added = r.rowCount ?? 0;
  if (added === 0) return 0;
  await record(t, readyFor(t), `'done'`, HAS_MESSAGE);
  await tx.query(`UPDATE broadcasts SET recipient_count = (SELECT count(*) FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2) WHERE tenant_id = $1 AND id = $2`, [tenantId, step.id]);
  await audit(tx, { tenantId, action: 'automation.enrolled', decision: 'accepted', actorType: 'system', broadcastId: step.id,
    subjectType: 'automation', subjectId: t.automationId, at, detail: { people: added } });
  return added;
}

/**
 * Mail that piled up while nothing could go out (off, waiting for approval, no allowance left, Shabbat) does not reach a person all
 * at once: the next message is not even put in the queue while an earlier one of the same go is still in it, and after that
 * one LEFT it waits half of the time that was planned between them, at most half a day. On an ordinary day the planned time is longer
 * than that, so this moves nothing. `$7`: the minutes to wait after each earlier message. Each is one row, found by its whole key.
 */
const NOT_ON_THE_HEELS = `coalesce((SELECT max(CASE WHEN br.status IN ('queued', 'sending') THEN 'infinity'::timestamptz ELSE coalesce(br.sent_at, br.queued_at) + make_interval(mins => ($7::jsonb ->> br.broadcast_id::text)::int) END)
  FROM broadcast_recipients br WHERE br.broadcast_id = ANY(ARRAY(SELECT jsonb_object_keys($7::jsonb)::uuid)) AND br.subscriber_id = r.subscriber_id AND br.occurrence = r.occurrence AND br.status NOT IN ('failed', 'skipped')) <= $4::timestamptz, true)`;
const spacing = (t: Turn): Record<string, number> => Object.fromEntries(t.messages.filter((m) => m.delayMinutes < t.step.delayMinutes)
  .map((m) => [m.id, Math.floor(Math.min(t.step.delayMinutes - m.delayMinutes, 1440) / 2)]));

const someoneIsStuck = async (t: Turn): Promise<boolean> =>
  ((await t.tx.query(`SELECT 1 FROM ${readyFor(t)} AND ${automationWritesSql('$4', 'r.automation_id')} LIMIT 1`, base(t))).rowCount ?? 0) > 0;

/** Somebody new, somebody waiting since before a pause, or a row a crash left half sent: one job per message at a time (the key). The job itself knows about windows, holds and batches. */
async function wakeSender({ tx, tenantId, step, at }: Turn, queue: Queue, added: number): Promise<void> {
  const w = (await tx.query<{ since: Date | null; held: boolean }>(
    `SELECT min(CASE WHEN br.status = 'queued' THEN br.queued_at ELSE br.sending_at END) AS since, coalesce(max(b.held_until) > $3, false) AS held
       FROM broadcast_recipients br JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
      WHERE br.tenant_id = $1 AND br.broadcast_id = $2 AND br.status IN ('queued', 'sending') AND br.subscriber_is_active`, [tenantId, step.id, at])).rows[0];
  if (!w?.since || w.held) return;
  if (added === 0 && at.getTime() - w.since.getTime() <= 3_600_000) return;
  // Never a second chain: a job that is queued or running covers these people, and so does a wait the job recorded.
  const covered = await tx.query(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM jobs WHERE tenant_id = $1 AND kind = 'send_broadcast' AND state IN ('queued', 'running') AND payload ->> 'broadcastId' = $2::text)
                 OR EXISTS (SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2::uuid AND waiting_until > $3)`, [tenantId, step.id, at]);
  if (covered.rowCount) return;
  // With nobody new, at most once an hour: a job lost to an outage is picked up, and a paced-out message is not hammered.
  await queue.enqueue(tx, { kind: 'send_broadcast', tenantId, payload: { broadcastId: step.id }, maxAttempts: 5,
    idempotencyKey: added > 0 ? `send_broadcast:${step.id}:auto` : `send_broadcast:${step.id}:auto:${Math.floor(at.getTime() / 3_600_000)}` });
}

/** Whoever is noted for this step and has not left since. `$1` tenant, `$2` step. */
const NOTED = `SELECT DISTINCT r.subscriber_id FROM automation_run_steps l JOIN automation_runs r ON r.id = l.run_id JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
                WHERE l.tenant_id = $1 AND l.step_id = $2 AND l.outcome = 'held' AND s.status = 'ACTIVE' AND r.status <> 'left'`;
const settle = ({ tx, tenantId, step }: Turn, worked: boolean): Promise<unknown> => tx.query(
  `UPDATE automation_run_steps l SET outcome = CASE WHEN $3 AND s.status = 'ACTIVE' AND r.status <> 'left' THEN 'done' ELSE 'unusable' END
     FROM automation_runs r JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
    WHERE l.tenant_id = $1 AND l.step_id = $2 AND l.outcome = 'held' AND r.id = l.run_id`, [tenantId, step.id, worked]);
const acted = ({ tx, tenantId, automationId, step, at }: Turn, people: number, detail: Record<string, unknown>): Promise<unknown> =>
  audit(tx, { tenantId, action: 'automation.acted', decision: 'accepted', actorType: 'system', subjectType: 'automation', subjectId: automationId, at, detail: { kind: step.kind, ...detail, people } });

/** Everyone due is noted, then all who are noted are applied: at once, or when the mailing that holds the group has gone. Not to whoever left in between. */
async function changeGroup(t: Turn, group: GroupState): Promise<void> {
  const { tx, tenantId, step, at } = t;
  await pass(t, 'held');
  if (group === 'held') return;
  let people = 0;
  if (group === 'free') {
    const out = step.kind === 'remove_from_group' ? step.groupId : step.fromGroupId;
    if (out !== null) people = (await tx.query(`DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $3 AND subscriber_id IN (${NOTED})`, [tenantId, step.id, out])).rowCount ?? 0;
    if (step.kind !== 'remove_from_group') people = Math.max(people, (await tx.query(
      `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, source_ref, added_at)
       SELECT $1::uuid, $3::uuid, w.subscriber_id, 'automation'::group_member_source, $2::uuid, $4::timestamptz FROM (${NOTED}) w ON CONFLICT DO NOTHING`, [tenantId, step.id, step.groupId, at])).rowCount ?? 0);
  }
  await settle(t, group === 'free');
  if (people > 0) await acted(t, people, { groupId: step.groupId, ...(step.fromGroupId === null ? {} : { fromGroupId: step.fromGroupId }) });
}

/** The owner's own field, through the one place values are written. The log says which field, not what it says. */
async function changeField(t: Turn): Promise<void> {
  const { tx, tenantId, step, at } = t;
  await pass(t, 'held');
  const people = (await tx.query<{ subscriber_id: string }>(NOTED, [tenantId, step.id])).rows;
  const field = people.length === 0 ? undefined : (await fieldDefs(tx, tenantId)).find((f) => f.id === step.fieldId);
  if (field) {
    await writeValues(tx, tenantId, people.map((p) => ({ subscriberId: p.subscriber_id, fieldId: field.id, kind: field.kind, value: step.fieldValue })), at);
    await acted(t, people.length, { fieldId: field.id });
  }
  await settle(t, field !== undefined);
}

/** One mail for everybody who arrived since the last one, at most once an hour, and not on Shabbat or a festival. */
async function tellOwner({ tx, tenantId, automationId, step, at }: Turn, queue: Queue, restPause: boolean): Promise<void> {
  if (restPause && restUntil(at) !== null) return;
  const free = await tx.query(
    `UPDATE automation_steps x SET last_told_at = $3 WHERE x.tenant_id = $1 AND x.id = $2 AND (x.last_told_at IS NULL OR x.last_told_at <= $4)
        AND EXISTS (SELECT 1 FROM automation_run_steps l WHERE l.step_id = x.id AND l.outcome = 'done' AND l.told_at IS NULL)`,
    [tenantId, step.id, at, new Date(at.getTime() - NOTICE_EVERY_MS)]);
  if ((free.rowCount ?? 0) === 0) return;
  const r = await tx.query<{ email: string }>(
    `WITH told AS (UPDATE automation_run_steps SET told_at = $3 WHERE tenant_id = $1 AND step_id = $2 AND outcome = 'done' AND told_at IS NULL RETURNING run_id)
     SELECT s.email::text AS email FROM told JOIN automation_runs r ON r.id = told.run_id JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
      ORDER BY r.started_at, s.email`, [tenantId, step.id, at]);
  const tenant = await findTenantById(tx, tenantId);
  const name = (await tx.query<{ name: string }>(`SELECT name::text AS name FROM automations WHERE tenant_id = $1 AND id = $2`, [tenantId, automationId])).rows[0]!.name;
  if (!tenant) return;
  await queue.enqueue(tx, {
    kind: 'send_dashboard_mail', tenantId, maxAttempts: 3, idempotencyKey: `automation_notice:${step.id}:${at.toISOString()}`,
    payload: { templateId: 'automation_notice', to: tenant.ownerEmail, at: at.toISOString(), tenantId, tenantName: tenant.displayName,
      automationName: name, note: step.note, peopleCount: r.rows.length, people: r.rows.slice(0, NOTICE_NAMES).map((x) => x.email) },
  });
}

/** Nothing next, and no mail of theirs still on its way out (an exit rule may yet stop that one). */
const finish = (tx: Tx, tenantId: string, automationId: string, at: Date): Promise<unknown> => tx.query(
  `UPDATE automation_runs r SET status = 'finished', ended_at = $3
    WHERE r.tenant_id = $1 AND r.automation_id = $2 AND r.status = 'active' AND r.next_step_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM automation_steps x JOIN broadcast_recipients br ON br.broadcast_id = x.id
                       WHERE x.automation_id = $2 AND x.kind = 'message' AND br.subscriber_id = r.subscriber_id AND br.occurrence = r.occurrence AND br.status IN ('queued', 'sending'))`,
  [tenantId, automationId, at]);

/** Deadlock, lock wait, serialization: somebody else was writing the same people. Nothing was kept, so it is simply done again. */
const BUSY = new Set(['40P01', '55P03', '40001']);
const TRIES = 3;
/** What went wrong, for a log line and an alert: the database's code, never its words, which can hold an address. */
const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? (err instanceof Error ? err.name : 'unknown'));
type Due = { tenant: string; id: string; failures: number };

/**
 * One worker tick. Every automation in a transaction of its own, so one that fails takes nothing with it. First those that
 * worked last time, of every business; then the ones in trouble, which wait longer after each failure (a statement that runs
 * into its time limit must not hold up everybody's next minute). `onError` is called for each failure, the operator gets one alert per window.
 */
export async function sweepAutomations(
  db: Db, queue: Queue, at: Date, opts: SweepOptions & { alertWindowSeconds?: number; onError: (tenantId: string, err: unknown, automationId?: string) => void },
): Promise<void> {
  const tenants = await db.withSystem((tx) => tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE has_active_automations AND status = 'active' ORDER BY id`));
  const troubled: Due[] = [];
  const fresh = new Map<string, Set<string>>();
  const one = async ({ tenant, id, failures }: Due): Promise<void> => {
    const done = fresh.get(tenant) ?? fresh.set(tenant, new Set()).get(tenant)!;
    for (let i = 1; ; i++) {
      const refreshed = new Set<string>();
      try {
        await db.withTenant(tenant, (tx) => sweepTenant(tx, queue, tenant, at, { ...opts, only: id, fresh: done, refreshed }));
        for (const g of refreshed) done.add(g);
        if (failures > 0) await db.withTenant(tenant, (tx) => tx.query(`UPDATE automations SET sweep_failures = 0, sweep_retry_at = NULL WHERE tenant_id = $1 AND id = $2`, [tenant, id]));
        return;
      } catch (err) {
        if (i < TRIES && BUSY.has(codeOf(err))) continue;
        try { await db.withTenant(tenant, (tx) => noteFailure(tx, queue, tenant, id, err, at, opts.alertWindowSeconds ?? 3600)); }
        catch (second) { opts.onError(tenant, second, id); }
        opts.onError(tenant, err, id);
        return;
      }
    }
  };
  for (const t of tenants.rows) {
    let rows: { id: string; failures: number }[] = [];
    try {
      rows = (await db.withTenant(t.id, (tx) => tx.query<{ id: string; failures: number }>(
        `SELECT id, sweep_failures AS failures FROM automations WHERE tenant_id = $1 AND status = 'active' AND (sweep_retry_at IS NULL OR sweep_retry_at <= $2) ORDER BY id`, [t.id, at]))).rows;
    } catch (err) { opts.onError(t.id, err); }
    for (const a of rows) { if (a.failures > 0) troubled.push({ tenant: t.id, ...a }); else await one({ tenant: t.id, ...a }); }
  }
  for (const a of troubled) await one(a);
}

/** Tried again at the next tick, then after 5, 10, 20 ... minutes, at most 6 hours. */
async function noteFailure(tx: Tx, queue: Queue, tenantId: string, id: string, err: unknown, at: Date, windowSeconds: number): Promise<void> {
  const r = await tx.query<{ failures: number }>(
    `UPDATE automations SET sweep_failures = least(sweep_failures + 1, 100),
            sweep_retry_at = CASE WHEN sweep_failures = 0 THEN NULL ELSE $3::timestamptz + make_interval(mins => least(5 * 2 ^ least(sweep_failures - 1, 10), 360)::int) END
      WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING sweep_failures AS failures`, [tenantId, id, at]);
  if (r.rows.length === 0) return;
  await raiseOperatorAlert(tx, queue, { class: 'automation.failing', tenantId, subject: 'an automation could not be moved on and is tried again later',
    detail: { automationId: id, code: codeOf(err), times: r.rows[0]!.failures }, dedupeScope: `automation:${id}` }, at, windowSeconds);
}
