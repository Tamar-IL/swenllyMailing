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
 * ONE CLOCK: `at` is the caller's. No statement here reads the database clock.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { restUntil } from '../../lib/restTimes.ts';
import { audit } from '../audit/log.ts';
import { automationAllowance } from '../billing/entitlements.ts';
import { groupHeld, refreshSmartGroup } from '../groups/rules.ts';
import { leftOutSql, pausedSql } from '../preferences/held.ts';
import { findTenantById } from '../tenant/resolveAddress.ts';
import { LATE_DAYS, MAX_ROUNDS, STEP_ORDER_SQL, orderSteps, type FlowStep, type LeftReason, type TriggerKind } from './flow.ts';

/** People moved per step, and let in per automation, in one sweep. The rest wait a minute; the transaction stays short. */
export const SWEEP_BATCH = 5_000;
const NOTICE_EVERY_MS = 3_600_000;
const NOTICE_NAMES = 20;
/** Why a row in the send queue was dropped when its person left. It never went out, so it does not count as received. */
const LEFT = 'automation_left';
export const neverWent = (br: string): string => `(${br}.status = 'skipped' AND ${br}.skip_reason IS NOT DISTINCT FROM '${LEFT}')`;

// ---- reading a flow -----------------------------------------------------------------------------

type StepRow = {
  id: string; automation_id: string; kind: FlowStep['kind']; position: number; delay_minutes: number; since: Date; parent_id: string | null; path: FlowStep['path'];
  check_kind: FlowStep['checkKind']; group_id: string | null; file_id: string | null; message_id: string | null; note: string | null;
};
/** The steps of some automations, in order, by automation. */
export async function readSteps(tx: Tx, tenantId: string, automationIds: readonly string[]): Promise<Map<string, FlowStep[]>> {
  const r = await tx.query<StepRow>(
    `SELECT id, automation_id, kind, position, delay_minutes, since, parent_id, path, check_kind, group_id, file_id, message_id, note
       FROM automation_steps WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[])`, [tenantId, automationIds]);
  const out = new Map<string, FlowStep[]>(automationIds.map((id) => [id, []]));
  for (const x of r.rows) {
    out.get(x.automation_id)!.push({
      id: x.id, kind: x.kind, position: x.position, delayMinutes: x.delay_minutes, since: x.since, parentId: x.parent_id, path: x.path,
      checkKind: x.check_kind, groupId: x.group_id, fileId: x.file_id, messageId: x.message_id, note: x.note,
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

/** The four conditions of a lawful send, stated so that a person who fails one is not selected. The guard trigger on
 *  `broadcast_recipients` states them again, and is the one that makes them true. */
export const sendableSql = (at: string): string => `s.status = 'ACTIVE' AND NOT s.is_test
  AND EXISTS (SELECT 1 FROM consent_records c WHERE c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
                 AND c.state = 'confirmed' AND c.revoked_at IS NULL AND c.trust_basis = 'dmarc_verified')
  AND NOT EXISTS (SELECT 1 FROM suppressions sup WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email AND (sup.permanent OR sup.expires_at > ${at}))
  -- A break they asked for: they wait in front of the step; the lateness limit then drops what is long past.
  AND NOT ${pausedSql(at)}`;

// ---- entering -----------------------------------------------------------------------------------

/** When each person's clock started. `$1` tenant, `$3` the trigger's group, file, date or field, `$4` nobody before this, `$2` now. */
const EVENTS: Record<TriggerKind, () => string> = {
  subscribed: () => `SELECT s.id AS subscriber_id, s.activated_at AS at, 0 AS occurrence FROM subscribers s WHERE s.tenant_id = $1 AND $3::text IS NULL AND s.activated_at > $4`,
  // An imported person is in the group before they have confirmed; their clock starts when they can first be written to.
  joined_group: () => `SELECT gm.subscriber_id, greatest(gm.added_at, s.activated_at) AS at, 0 AS occurrence FROM group_members gm JOIN subscribers s ON s.tenant_id = gm.tenant_id AND s.id = gm.subscriber_id
     WHERE gm.tenant_id = $1 AND gm.group_id = $3::text::uuid AND greatest(gm.added_at, s.activated_at) > $4`,
  // `resolved_at`, not `created_at`: the latter is written by the database's own clock.
  file_requested: () => `SELECT s.id AS subscriber_id, min(fr.resolved_at) AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND fr.file_id = $3::text::uuid AND fr.state = 'granted' AND fr.resolved_at > $4 GROUP BY s.id`,
  any_file_requested: () => `SELECT s.id AS subscriber_id, min(fr.resolved_at) AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND $3::text IS NULL AND fr.state = 'granted' AND fr.resolved_at > $4 GROUP BY s.id`,
  // Everyone who was on the list at that instant, and only them.
  fixed_date: () => `SELECT s.id AS subscriber_id, $3::text::timestamptz AS at, 0 AS occurrence FROM subscribers s
     WHERE s.tenant_id = $1 AND s.status = 'ACTIVE' AND s.activated_at <= $3::text::timestamptz AND $3::text::timestamptz > $4`,
  // 09:00 in Israel on the day, this year's and last year's (a long flow crosses the new year). 29 February falls back to the 28th.
  yearly_date: () => `SELECT v.subscriber_id, d.at, y.y AS occurrence
     FROM (SELECT f.subscriber_id, f.value_date AS value FROM subscriber_field_values f WHERE f.tenant_id = $1 AND f.field_id = $3::text::uuid) v
     CROSS JOIN LATERAL (SELECT extract(year FROM $2::timestamptz AT TIME ZONE 'Asia/Jerusalem')::int - k AS y FROM generate_series(0, 1) k) y
     CROSS JOIN LATERAL (SELECT make_date(y.y, extract(month FROM v.value)::int, 1) AS m) m
     CROSS JOIN LATERAL (SELECT ((m.m + (least(extract(day FROM v.value)::int, extract(day FROM m.m + interval '1 month - 1 day')::int) - 1)) + time '09:00') AT TIME ZONE 'Asia/Jerusalem' AS at) d
     JOIN subscribers s ON s.tenant_id = $1 AND s.id = v.subscriber_id
     WHERE v.value IS NOT NULL AND d.at > $4 AND s.activated_at <= d.at`,
};
/** Every request, not only the first: for somebody who may go through again. */
const EVERY_REQUEST = (ref: string): string => `SELECT s.id AS subscriber_id, fr.resolved_at AS at, 0 AS occurrence FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND ${ref} AND fr.state = 'granted' AND fr.resolved_at > $4`;
const eventsOf = (a: Active): string => (a.repeat_months === null ? EVENTS[a.trigger_kind]()
  : a.trigger_kind === 'file_requested' ? EVERY_REQUEST('fr.file_id = $3::text::uuid')
    : a.trigger_kind === 'any_file_requested' ? EVERY_REQUEST('$3::text IS NULL') : EVENTS[a.trigger_kind]());

type Active = { id: string; trigger_kind: TriggerKind; ref: string | null; activated_at: Date; trigger_group_id: string | null; plan_limited_at: Date | null; repeat_months: number | null; repeat_since: Date | null };

const AGAIN = `$11::int IS NOT NULL AND p.status <> 'active' AND e.at > $12::timestamptz AND e.at > p.started_at
  AND (e.at AT TIME ZONE 'Asia/Jerusalem')::date >= ((p.started_at AT TIME ZONE 'Asia/Jerusalem')::date + make_interval(months => $11::int))::date`;
/**
 * Which go is this, given the last one (`p`)? No row = they do not enter.
 *   - Never before: the first.
 *   - Left the list or the group halfway and came back: the same go, a new round. What they already got is not sent again.
 *   - The owner chose "again" (`$11` months): a new go, when the last one is over and that many months passed since it began.
 *     Counted in whole days in Israel, so an hour's difference between two years does not lose a year.
 */
const NEXT_GO = `SELECT e.occurrence, 1 AS round WHERE p.round IS NULL
  UNION ALL SELECT p.occurrence + 1, 1 WHERE ${AGAIN}
  UNION ALL SELECT p.occurrence, p.round + 1 WHERE p.status = 'left' AND p.left_reason IN ('removed', 'left_group') AND e.at >= p.ended_at AND p.round < $8 AND (${AGAIN}) IS NOT TRUE`;

async function enter(tx: Tx, tenantId: string, a: Active, steps: readonly FlowStep[], at: Date, batch: number): Promise<void> {
  if (steps.length === 0) return;
  const longest = Math.max(...steps.map((s) => s.delayMinutes));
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
    [tenantId, at, a.ref, a.activated_at, a.id, longest, LATE_DAYS, MAX_ROUNDS, batch, a.trigger_kind === 'yearly_date', a.repeat_months, a.repeat_since]);
  await advance(tx, tenantId, r.rows.map((x) => x.id));
}

/**
 * Put each run in front of its next step: the first, in THE order, that it has not passed and that is on its path.
 * Always computed from the flow as it is, so an edit made while paused is picked up by calling this again for everyone.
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
               SELECT x.id, x.delay_minutes FROM automation_steps x LEFT JOIN automation_steps p ON p.id = x.parent_id
                WHERE x.automation_id = q.automation_id AND NOT (x.id = ANY(d.passed))
                  AND (x.parent_id IS NULL OR x.parent_id::text || ':' || x.path = ANY(d.answers))
                ORDER BY ${STEP_ORDER_SQL} LIMIT 1) x ON true
              WHERE q.tenant_id = $1 AND q.status = 'active' AND ${Array.isArray(runs) ? 'q.id = ANY($2::uuid[])' : 'q.automation_id = $2::uuid'}) n
      WHERE r.tenant_id = $1 AND r.id = n.run_id`, [tenantId, Array.isArray(runs) ? runs : (runs as { automationId: string }).automationId]);
}

// ---- leaving ------------------------------------------------------------------------------------

/**
 * Close the runs of whoever should not go on, and drop what of this automation is still waiting to be mailed to them.
 * Called by the sweep, by the send job before every batch and again for each person it is about to write to
 * (`onlySubscriberId`), and when a paused automation is turned on again. The caller holds the automation's row lock.
 */
export async function applyExits(tx: Tx, tenantId: string, automationId: string, at: Date, onlySubscriberId: string | null = null): Promise<number> {
  const exits = (await tx.query<{ kind: 'file' | 'group' }>(`SELECT DISTINCT kind FROM automation_exits WHERE tenant_id = $1 AND automation_id = $2`, [tenantId, automationId])).rows.map((x) => x.kind);
  const r = await tx.query<{ subscriber_id: string; occurrence: number; left_reason: LeftReason }>(
    `UPDATE automation_runs r SET status = 'left', left_reason = g.why, ended_at = $3
       FROM (SELECT q.id, CASE
                WHEN s.status <> 'ACTIVE' THEN 'removed'
                -- Unless the flow itself took them out of the group it starts from.
                WHEN a.trigger_group_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.tenant_id = q.tenant_id AND gm.group_id = a.trigger_group_id AND gm.subscriber_id = q.subscriber_id)
                  AND NOT EXISTS (SELECT 1 FROM automation_run_steps l JOIN automation_steps x ON x.id = l.step_id
                                   WHERE l.run_id = q.id AND l.outcome = 'done' AND x.kind = 'remove_from_group' AND x.group_id = a.trigger_group_id) THEN 'left_group'
                ${exits.includes('file') ? `WHEN EXISTS (SELECT 1 FROM automation_exits x JOIN file_requests fr ON fr.tenant_id = x.tenant_id AND (x.file_id IS NULL OR fr.file_id = x.file_id)
                                   WHERE x.automation_id = a.id AND x.kind = 'file' AND fr.requester_email = s.email AND fr.state = 'granted' AND fr.resolved_at > q.started_at) THEN 'file'` : ''}
                ${exits.includes('group') ? `WHEN EXISTS (SELECT 1 FROM automation_exits x JOIN group_members gm ON gm.tenant_id = x.tenant_id AND gm.group_id = x.group_id
                                   WHERE x.automation_id = a.id AND x.kind = 'group' AND gm.subscriber_id = q.subscriber_id) THEN 'group'` : ''}
              END AS why
               FROM automation_runs q JOIN automations a ON a.tenant_id = q.tenant_id AND a.id = q.automation_id
               JOIN subscribers s ON s.tenant_id = q.tenant_id AND s.id = q.subscriber_id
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

/** Everything due for one tenant. Safe to repeat. Returns how many people got a message put in the queue. */
export async function sweepTenant(tx: Tx, queue: Queue, tenantId: string, at: Date, opts: SweepOptions): Promise<number> {
  const batch = opts.batch ?? SWEEP_BATCH;
  const active = (await tx.query<Active>(
    `SELECT id, trigger_kind::text AS trigger_kind, activated_at, trigger_group_id, plan_limited_at, repeat_months, repeat_since,
            coalesce(trigger_group_id::text, trigger_file_id::text, trigger_at::text, trigger_field) AS ref
       FROM automations WHERE tenant_id = $1 AND status = 'active' ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`, [tenantId])).rows;
  if (active.length === 0) return 0;
  const ids = active.map((a) => a.id);
  const flows = await readSteps(tx, tenantId, ids);
  const groups = await lockGroups(tx, tenantId, active, flows, at);

  let allowance = opts.billingEnabled ? await automationAllowance(tx, tenantId) : 1_000_000;
  let total = 0;
  for (const a of active) {
    const steps = flows.get(a.id)!;
    await applyExits(tx, tenantId, a.id, at);
    await enter(tx, tenantId, a, steps, at, batch);
    let limited = false;
    const ownMessages = new Set(steps.filter((x) => x.kind === 'message').map((x) => x.id));
    for (const step of steps) {
      const run: Turn = { tx, tenantId, automationId: a.id, step, at, batch, ownMessages };
      await passBy(run);
      if (step.kind === 'message') {
        const added = await sendMessage(run, allowance);
        allowance -= added; total += added;
        if (allowance === 0 && !limited) limited = await someoneIsStuck(run);
        await wakeSender(run, queue, added);
      } else if (step.kind === 'check') await answer(run);
      else if (step.kind === 'notify_owner') { await pass(run, 'done'); await tellOwner(run, queue, opts.restPause ?? false); }
      else await changeGroup(run, groups.get(step.groupId!) ?? 'unusable');
    }
    await finish(tx, tenantId, a.id, at);
    if (limited !== (a.plan_limited_at !== null)) {
      await tx.query(`UPDATE automations SET plan_limited_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, a.id, limited ? at : null]);
    }
  }
  return total;
}

/**
 * Every group the flows read or change, in one order and before the quota lock: the order a broadcast being scheduled takes
 * them in. Smart ones are brought up to date (one held still by a waiting mailing stays as it was reviewed).
 */
async function lockGroups(tx: Tx, tenantId: string, active: readonly Active[], flows: Map<string, FlowStep[]>, at: Date): Promise<Map<string, 'free' | 'held' | 'unusable'>> {
  const ids = active.map((a) => a.id);
  const shown = await tx.query<{ id: string }>(
    `SELECT DISTINCT b2 -> 'showTo' ->> 'groupId' AS id FROM broadcasts b, jsonb_array_elements(b.design -> 'blocks') b2
      WHERE b.tenant_id = $1 AND b.automation_id = ANY($2::uuid[]) AND b.design IS NOT NULL AND jsonb_typeof(b2 -> 'showTo') = 'object'
     UNION SELECT group_id::text FROM automation_exits WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[]) AND group_id IS NOT NULL`, [tenantId, ids]);
  const all = [...flows.values()].flat();
  const changed = new Set(all.filter((s) => s.kind === 'add_to_group' || s.kind === 'remove_from_group').map((s) => s.groupId!));
  const read = [...active.map((a) => a.trigger_group_id), ...all.map((s) => s.groupId), ...shown.rows.map((x) => x.id)].filter((x): x is string => x !== null);
  const out = new Map<string, 'free' | 'held' | 'unusable'>();
  for (const g of [...new Set(read)].sort()) {
    if (!changed.has(g)) { await refreshSmartGroup(tx, tenantId, g, at); continue; }
    const row = await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 AND rule IS NULL AND archived_at IS NULL AND owner_saved_at IS NOT NULL FOR UPDATE`, [tenantId, g]);
    out.set(g, (row.rowCount ?? 0) === 0 ? 'unusable' : await groupHeld(tx, tenantId, g) ? 'held' : 'free');
  }
  return out;
}

type Turn = { tx: Tx; tenantId: string; automationId: string; step: FlowStep; at: Date; batch: number; ownMessages: ReadonlySet<string> };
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

/** Not somebody who left out the topic the automation starts from: they are neither written to nor "waiting for room". */
const TOPIC_KEPT = `NOT EXISTS (SELECT 1 FROM automations au WHERE au.tenant_id = r.tenant_id AND au.id = r.automation_id AND au.trigger_group_id IS NOT NULL AND ${leftOutSql('au.trigger_group_id')})`;

/** Put the message in the ordinary send queue, for as many as the plan allows. Whoever cannot be written to yet stays, up to the lateness limit. */
async function sendMessage(t: Turn, allowance: number): Promise<number> {
  const { tx, tenantId, step, at } = t;
  if (allowance === 0) return 0;
  const r = await tx.query(
    `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, occurrence, queued_at)
     SELECT $1, $3, r.subscriber_id, r.occurrence, $4 FROM ${readyFor(t)} AND ${sendableSql('$4')} AND ${TOPIC_KEPT}
      ORDER BY r.next_due_at, r.id LIMIT $6
     -- Dropped when they left, and they came back into the same go: it never went out, so it goes back in the queue.
     ON CONFLICT (broadcast_id, subscriber_id, occurrence) DO UPDATE SET status = 'queued', skip_reason = NULL, queued_at = $4, sending_at = NULL, send_attempts = 0
       WHERE ${neverWent('broadcast_recipients')}`, [...base(t), Math.min(allowance, t.batch)]);
  const added = r.rowCount ?? 0;
  if (added === 0) return 0;
  await record(t, readyFor(t), `'done'`, HAS_MESSAGE);
  await tx.query(`UPDATE broadcasts SET recipient_count = (SELECT count(*) FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2) WHERE tenant_id = $1 AND id = $2`, [tenantId, step.id]);
  await audit(tx, { tenantId, action: 'automation.enrolled', decision: 'accepted', actorType: 'system', broadcastId: step.id,
    subjectType: 'automation', subjectId: t.automationId, at, detail: { people: added } });
  return added;
}

const someoneIsStuck = async (t: Turn): Promise<boolean> =>
  ((await t.tx.query(`SELECT 1 FROM ${readyFor(t)} AND ${sendableSql('$4')} AND ${TOPIC_KEPT} LIMIT 1`, base(t))).rowCount ?? 0) > 0;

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

/** Everyone due is noted, then all who are noted are applied: at once, or when the mailing that holds the group has gone. Not to whoever left in between. */
async function changeGroup(t: Turn, group: 'free' | 'held' | 'unusable'): Promise<void> {
  const { tx, tenantId, step, at } = t;
  await pass(t, 'held');
  if (group === 'held') return;
  const waiting = `SELECT r.subscriber_id FROM automation_run_steps l JOIN automation_runs r ON r.id = l.run_id JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
                    WHERE l.step_id = $2 AND l.outcome = 'held' AND s.status = 'ACTIVE' AND r.status <> 'left'`;
  let people = 0;
  if (group === 'free') {
    const r = step.kind === 'add_to_group'
      ? await tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, source_ref, added_at)
                        SELECT DISTINCT $1::uuid, $3::uuid, w.subscriber_id, 'automation'::group_member_source, $2::uuid, $4::timestamptz FROM (${waiting}) w ON CONFLICT DO NOTHING`, [tenantId, step.id, step.groupId, at])
      : await tx.query(`DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $3 AND subscriber_id IN (${waiting})`, [tenantId, step.id, step.groupId]);
    people = r.rowCount ?? 0;
  }
  await tx.query(
    `UPDATE automation_run_steps l SET outcome = CASE WHEN $3 AND s.status = 'ACTIVE' AND r.status <> 'left' THEN 'done' ELSE 'unusable' END
       FROM automation_runs r JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
      WHERE l.tenant_id = $1 AND l.step_id = $2 AND l.outcome = 'held' AND r.id = l.run_id`, [tenantId, step.id, group === 'free']);
  if (people > 0) {
    await audit(tx, { tenantId, action: 'automation.acted', decision: 'accepted', actorType: 'system', subjectType: 'automation', subjectId: t.automationId, at,
      detail: { kind: step.kind, groupId: step.groupId, people } });
  }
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

/** One worker tick: every tenant with something switched on. One tenant's failure never stops the next. */
export async function sweepAutomations(
  db: Db, queue: Queue, at: Date, opts: SweepOptions & { onError: (tenantId: string, err: unknown) => void },
): Promise<void> {
  const tenants = await db.withSystem((tx) => tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE has_active_automations AND status = 'active' ORDER BY id`));
  for (const t of tenants.rows) {
    try { await db.withTenant(t.id, (tx) => sweepTenant(tx, queue, t.id, at, opts)); }
    catch (err) { opts.onError(t.id, err); }
  }
}
