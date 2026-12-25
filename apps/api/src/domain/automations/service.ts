/**
 * apps/api/src/domain/automations/service.ts — the owner's side of automations: build a flow, read it, turn it on and off
 * (docs/design/26 section 4). Moving people through it is `sweep.ts`; the order of steps and the loop check are `flow.ts`.
 *
 * A MESSAGE STEP IS A BROADCAST ROW (migration 0353) and has the same id. It is written in the same composer, linted by the
 * same lint, sent by the same job through the same consent, suppression, breaker, pacing and Shabbat gates, and reported by
 * the same report.
 *
 *   - Turning on is an owner commit of a review: the digest covers the trigger, the exits, every step with its place,
 *     condition and action, and every message's text. The send gate's own checks run on every message first.
 *   - Only events AFTER the activation let anyone in. A fixed date is the one trigger that reaches people already on the
 *     list at once, and it must still be ahead when the owner approves it. Dates of their own (every year, or N days from one)
 *     and "quiet for N days" reach people already on the list too, when their day comes; the screen says so.
 *   - Everything is edited while the flow is OFF. People halfway through are placed again, by the edited flow, when it goes on.
 */
import { randomUUID } from 'node:crypto';
import { approveFiles, filesInMessage } from '../files/approve.ts';
import type { Tx } from '../../db/pool.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import { AppError } from '../../lib/errors.ts';
import { digestMatches, reviewDigest } from '../../lib/reviewDigest.ts';
import { audit } from '../audit/log.ts';
import { copyContent } from '../broadcast/copy.ts';
import { createDraft, findBroadcast, runLint, type BroadcastRow, type ComposeConfig } from '../broadcast/compose.ts';
import { countSendable } from '../broadcast/materialize.ts';
import type { LintFinding } from '../broadcast/filterLint.ts';
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import { conditionsOf, heldBy, movedBy, readRules, refreshSmartGroups, ruleMoves, ruleNamesSql, type GroupRule } from '../groups/rules.ts';
import { fieldDefs } from '../people/fields.ts';
import { parseFieldValue, type FieldKind } from '../people/values.ts';
import { holdField } from './dateFields.ts';
import {
  LATE_DAYS, MAX_DEPTH, MAX_EXITS, MAX_FLOW_STEPS, MAX_STEPS, STEP_KINDS, findLoop, insideOf, parentsOf,
  type Act, type CheckKind, type FlowExit, type FlowStep, type LeftReason, type LoopNode, type Signal, type StepKind, type StepPath, type TriggerKind,
} from './flow.ts';
import { cleanLabel } from './name.ts';
import { LIVE_IDENTITY_SQL } from '../tenant/approvedIdentity.ts';
import { advance, applyExits, readSteps, useClock } from './sweep.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export { sweepAutomations } from './sweep.ts';
export { listDateFields } from './dateFields.ts';

export class AutomationError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) { super(code, code, detail); this.status = status; }
}

/** One step as the screen shows it. The list is flat and in the order things happen; a step inside a path names its condition. */
export type AutomationStep = {
  id: string; kind: StepKind; position: number; delayMinutes: number; parentId: string | null; path: StepPath | null;
  /** Its number among the messages, in order; `null` when it is not a message. */
  number: number | null;
  /** Message steps. The id is the step's own. */
  broadcastId: string | null; subject: string | null; designed: boolean; lintStatus: BroadcastRow['lintStatus'] | null; heldUntil: string | null;
  condition: { kind: CheckKind; groupId: string | null; groupName: string | null; fileId: string | null; fileName: string | null; messageId: string | null; messageSubject: string | null } | null;
  /** Actions on a group. A move goes from the second to the first. */
  groupId: string | null; groupName: string | null; fromGroupId: string | null; fromGroupName: string | null;
  /** Actions on one of the owner's own fields. The value is canonical. */
  fieldId: string | null; fieldName: string | null; fieldKind: FieldKind | null; fieldValue: string | null;
  note: string | null;
  /** `sent`: it reached them (or the action ran). `waiting`: in the send queue. `upcoming`: this is what they get next. */
  sent: number; waiting: number; upcoming: number;
  /** Too late, or the group or field could no longer be changed. */
  skipped: number;
  /** What it points at is gone, archived, or can no longer be changed by an automation: it cannot be turned on like this. */
  broken: 'group' | 'file' | 'field' | 'message' | null;
  /** Stopped just before this step, and why. */
  left: Partial<Record<LeftReason, number>>;
  answers: { yes: number; no: number } | null;
};
export type AutomationTrigger = {
  kind: TriggerKind; groupId: string | null; groupName: string | null; fileId: string | null; fileName: string | null;
  at: string | null; fieldId: string | null; fieldName: string | null; fieldKind: FieldKind | null;
  formId: string | null; formName: string | null;
  /** A field that was set: to this value, or to any (`null`). */
  value: string | null;
  /** From a date: how many days after it, or before it when negative. Quiet: how many days. */
  days: number | null;
  /** A fixed date only, and only on the automation's own page: how many people are on the list for it now. */
  people: number | null;
  /** The group's rule follows a date ("birthday this week"), so the same people come back to it every year. */
  byDate: boolean;
  /** Our own mail, or time alone, moves people across the edge of this smart group. So crossing it back does not end their way. */
  movesByItself: boolean;
  /** The longest "again" that cannot lose a year here (`maxRepeatMonths`). */
  maxRepeatMonths: number;
  /** The group, file, form or field it starts from is archived or gone. */
  broken: boolean;
};
export type AutomationExit = FlowExit & { fileName: string | null; groupName: string | null; broken: boolean };
export type AutomationView = {
  id: string; name: string; status: 'draft' | 'active' | 'paused'; trigger: AutomationTrigger; exits: AutomationExit[];
  /** `null`: each person goes through once. N: again when they come back, at most once in N months. */
  repeatMonths: number | null;
  activatedAt: string | null; createdAt: string; steps: AutomationStep[];
  /** People going through now, those who reached the end, and those who stopped on the way. */
  people: { active: number; finished: number; left: number };
  /** The plan stopped somebody at the last check. */
  planLimitedAt: string | null;
  /** What the owner's screen echoes to turn it on. */
  reviewDigest: string;
};

export const MAX_AUTOMATIONS = 20;
export const MAX_REPEAT_MONTHS = 24;
const conditionsIn = (rule: GroupRule | undefined) => (rule ? conditionsOf(rule) : []);
/**
 * A group by date opens to a person once a year, and stays open for the days in its rule. Somebody can begin on its last day,
 * and next year it opens that many days earlier: the choice must be over by then, or the year is lost. N months are never
 * more than 30.6 N days, rounded up, and one day is left for 29 February. A week and a month allow 11; 90 days allow 8.
 */
export function maxRepeatMonths(rule: GroupRule | undefined): number {
  const open = conditionsIn(rule).flatMap((c) => (c.kind !== 'field' ? [] : c.op === 'month' ? [28] : c.op === 'day_within' ? [Number(c.value)] : c.op === 'day_on' ? [1] : []));
  return open.length === 0 ? MAX_REPEAT_MONTHS : Math.min(...open.map((days) => Math.max(1, Math.min(11, Math.floor((365 - days) / 30.6)))));
}
const isByDate = (rule: GroupRule | undefined): boolean => conditionsIn(rule).some((c) => c.kind === 'field' && (c.op === 'day_within' || c.op === 'day_on' || c.op === 'month'));
const MAX_DELAY = 525_600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

type Raw = {
  id: string; name: string; status: AutomationView['status']; trigger_kind: TriggerKind; trigger_group_id: string | null; group_name: string | null;
  trigger_file_id: string | null; file_name: string | null; trigger_at: Date | null; trigger_field: string | null;
  trigger_form_id: string | null; form_name: string | null; trigger_value: string | null; trigger_days: number | null;
  repeat_months: number | null; plan_limited_at: Date | null; activated_at: Date | null; created_at: Date;
};
const SELECT = `SELECT a.id, a.name::text AS name, a.status::text AS status, a.trigger_kind::text AS trigger_kind, a.trigger_group_id, a.trigger_file_id,
    a.trigger_at, a.trigger_field, a.trigger_form_id, a.trigger_value, a.trigger_days, a.repeat_months, a.plan_limited_at, a.activated_at, a.created_at,
    (SELECT g.name::text FROM groups g WHERE g.tenant_id = a.tenant_id AND g.id = a.trigger_group_id) AS group_name,
    (SELECT f.name FROM files f WHERE f.tenant_id = a.tenant_id AND f.id = a.trigger_file_id) AS file_name,
    (SELECT f.name::text FROM signup_forms f WHERE f.tenant_id = a.tenant_id AND f.id = a.trigger_form_id AND f.status <> 'deleted') AS form_name
  FROM automations a`;

async function toViews(tx: Tx, tenantId: string, rows: readonly Raw[]): Promise<AutomationView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const flows = await readSteps(tx, tenantId, ids);
  const all = [...flows.values()].flat();
  const stepIds = all.map((s) => s.id);
  const exits = (await tx.query<{ automation_id: string; kind: FlowExit['kind']; file_id: string | null; group_id: string | null }>(
    `SELECT automation_id, kind, file_id, group_id FROM automation_exits WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[]) ORDER BY kind, file_id, group_id`, [tenantId, ids])).rows;
  const names = async (sql: string, of: readonly (string | null)[]): Promise<Map<string, string>> => {
    const wanted = [...new Set(of.filter((x): x is string => x !== null))];
    return new Map(wanted.length === 0 ? [] : (await tx.query<{ id: string; name: string }>(sql, [tenantId, wanted])).rows.map((x) => [x.id, x.name]));
  };
  // Groups a block of a message is shown to. Their rule decides who reads it, so it is approved with the rest.
  const shown = (await tx.query<{ automation_id: string; group_id: string }>(
    `SELECT DISTINCT b.automation_id, x -> 'showTo' ->> 'groupId' AS group_id FROM broadcasts b, jsonb_array_elements(b.design -> 'blocks') x
      WHERE b.tenant_id = $1 AND b.automation_id = ANY($2::uuid[]) AND b.design IS NOT NULL AND jsonb_typeof(x -> 'showTo') = 'object'`, [tenantId, ids])).rows;
  const groupIds = [...rows.map((r) => r.trigger_group_id), ...all.flatMap((s) => [s.groupId, s.fromGroupId]), ...exits.map((x) => x.group_id), ...shown.map((x) => x.group_id)];
  const groups = await names(`SELECT id, name::text AS name FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, groupIds);
  const fileIds = [...rows.map((r) => r.trigger_file_id), ...all.map((s) => s.fileId), ...exits.map((x) => x.file_id)];
  const files = await names(`SELECT id, name FROM files WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, fileIds);
  // The same questions `groupOk` and `fileOk` ask when it is turned on, so the drawing marks what turning on would refuse.
  const goodGroups = await names(`SELECT id, CASE WHEN rule IS NULL THEN 'plain' ELSE 'smart' END AS name FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND owner_saved_at IS NOT NULL AND archived_at IS NULL`, groupIds);
  const goodFiles = await names(`SELECT id, name FROM files WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status = 'active'`, fileIds);
  const mailings = await names(`SELECT id, subject AS name FROM broadcasts WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, all.map((s) => s.messageId));
  const rules = new Map((await tx.query<{ id: string; rule: GroupRule }>(
    `SELECT id, rule FROM groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND rule IS NOT NULL ORDER BY id`, [tenantId, groupIds.filter((x) => x !== null)])).rows.map((x) => [x.id, x.rule]));
  const under = await readRules(tx, tenantId, rows.flatMap((r) => (r.trigger_group_id !== null && rules.has(r.trigger_group_id) ? [r.trigger_group_id] : [])));
  const movesByItself = (r: Raw): boolean => {
    const rule = under.get(r.trigger_group_id ?? ''); if (!rule) return false;
    const m = ruleMoves(rule, under); return r.trigger_kind === 'left_group' ? m.in : m.out;
  };
  const fields = new Map(rows.some((r) => r.trigger_field !== null) || all.some((s) => s.fieldId !== null) ? (await fieldDefs(tx, tenantId)).map((f) => [f.id, f]) : []);

  const mail = new Map((await tx.query<{ id: string; sent: string; waiting: string }>(
    `SELECT br.broadcast_id AS id, count(*) FILTER (WHERE br.status IN ${HANDED_OVER_SQL})::text AS sent,
            count(*) FILTER (WHERE br.status IN ('queued', 'sending') AND br.subscriber_is_active)::text AS waiting
       FROM broadcast_recipients br WHERE br.tenant_id = $1 AND br.broadcast_id = ANY($2::uuid[]) GROUP BY 1`, [tenantId, stepIds])).rows.map((x) => [x.id, x]));
  const runs = (await tx.query<{ automation_id: string; step: string | null; status: 'active' | 'finished' | 'left'; why: LeftReason | null; n: string }>(
    `SELECT automation_id, next_step_id AS step, status, left_reason AS why, count(*)::text AS n FROM automation_runs
      WHERE tenant_id = $1 AND automation_id = ANY($2::uuid[]) GROUP BY 1, 2, 3, 4`, [tenantId, ids])).rows;
  const passed = (await tx.query<{ step: string; outcome: string; n: string }>(
    `SELECT step_id AS step, outcome, count(*)::text AS n FROM automation_run_steps WHERE tenant_id = $1 AND step_id = ANY($2::uuid[]) GROUP BY 1, 2`, [tenantId, stepIds])).rows;
  const outcome = (step: string, ...of: string[]): number => passed.reduce((n, x) => (x.step === step && of.includes(x.outcome) ? n + Number(x.n) : n), 0);
  const sum = (f: (x: (typeof runs)[number]) => boolean): number => runs.reduce((n, x) => (f(x) ? n + Number(x.n) : n), 0);

  const out: AutomationView[] = [];
  for (const r of rows) {
    const flow = flows.get(r.id)!;
    const mine = exits.filter((x) => x.automation_id === r.id).map((x): AutomationExit => ({
      kind: x.kind, fileId: x.file_id, groupId: x.group_id, fileName: x.file_id && (files.get(x.file_id) ?? null), groupName: x.group_id && (groups.get(x.group_id) ?? null),
      broken: (x.group_id !== null && !goodGroups.has(x.group_id)) || (x.file_id !== null && !goodFiles.has(x.file_id)) }));
    const steps: AutomationStep[] = [];
    const content = new Map<string, string>();
    let number = 0;
    for (const s of flow) {
      const b = s.kind === 'message' ? (await findBroadcast(tx, tenantId, s.id))! : null;
      if (b) content.set(s.id, b.contentDigest);
      const left: AutomationStep['left'] = {};
      for (const x of runs) if (x.status === 'left' && x.step === s.id && x.why) left[x.why] = Number(x.n);
      steps.push({
        id: s.id, kind: s.kind, position: s.position, delayMinutes: s.delayMinutes, parentId: s.parentId, path: s.path, number: b ? ++number : null,
        broadcastId: b?.id ?? null, subject: b?.subject ?? null, designed: b !== null && b.design !== null, lintStatus: b?.lintStatus ?? null, heldUntil: b?.heldUntil?.toISOString() ?? null,
        condition: s.checkKind === null ? null : { kind: s.checkKind, groupId: s.groupId, groupName: s.groupId && (groups.get(s.groupId) ?? null), fileId: s.fileId, fileName: s.fileId && (files.get(s.fileId) ?? null),
          messageId: s.messageId, messageSubject: s.messageId && (mailings.get(s.messageId) ?? null) },
        groupId: s.checkKind === null ? s.groupId : null, groupName: s.checkKind === null && s.groupId ? groups.get(s.groupId) ?? null : null,
        fromGroupId: s.fromGroupId, fromGroupName: s.fromGroupId && (groups.get(s.fromGroupId) ?? null), note: s.note,
        fieldId: s.fieldId, fieldName: s.fieldId && (fields.get(s.fieldId)?.name ?? null), fieldKind: fields.get(s.fieldId ?? '')?.kind ?? null, fieldValue: s.fieldValue,
        sent: b ? Number(mail.get(s.id)?.sent ?? 0) : s.kind === 'check' ? 0 : outcome(s.id, 'done'),
        waiting: b ? Number(mail.get(s.id)?.waiting ?? 0) : outcome(s.id, 'held'),
        broken: [s.groupId, s.fromGroupId].some((g) => g !== null && (s.checkKind === null ? goodGroups.get(g) !== 'plain' : !goodGroups.has(g))) ? 'group'
          : s.fileId !== null && !goodFiles.has(s.fileId) ? 'file' : s.fieldId !== null && !fields.has(s.fieldId) ? 'field' : s.messageId !== null && !mailings.has(s.messageId) ? 'message' : null,
        upcoming: sum((x) => x.status === 'active' && x.step === s.id), skipped: outcome(s.id, 'late', 'unusable'), left,
        answers: s.kind === 'check' ? { yes: outcome(s.id, 'yes'), no: outcome(s.id, 'no') } : null,
      });
    }
    out.push({
      id: r.id, name: r.name, status: r.status,
      trigger: { kind: r.trigger_kind, groupId: r.trigger_group_id, groupName: r.group_name, fileId: r.trigger_file_id, fileName: r.file_name,
        at: r.trigger_at?.toISOString() ?? null, fieldId: r.trigger_field, fieldName: r.trigger_field && (fields.get(r.trigger_field)?.name ?? null), fieldKind: fields.get(r.trigger_field ?? '')?.kind ?? null,
        formId: r.trigger_form_id, formName: r.form_name, value: r.trigger_value, days: r.trigger_days, people: null,
        byDate: isByDate(rules.get(r.trigger_group_id ?? '')), maxRepeatMonths: maxRepeatMonths(rules.get(r.trigger_group_id ?? '')), movesByItself: movesByItself(r),
        broken: (r.trigger_group_id !== null && !goodGroups.has(r.trigger_group_id)) || (r.trigger_file_id !== null && !goodFiles.has(r.trigger_file_id))
          || (r.trigger_form_id !== null && r.form_name === null) || (r.trigger_field !== null && !fields.has(r.trigger_field)) },
      exits: mine, repeatMonths: r.repeat_months, activatedAt: r.activated_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(), steps,
      people: { active: sum((x) => x.automation_id === r.id && x.status === 'active'), finished: sum((x) => x.automation_id === r.id && x.status === 'finished'), left: sum((x) => x.automation_id === r.id && x.status === 'left') },
      planLimitedAt: r.status === 'active' ? r.plan_limited_at?.toISOString() ?? null : null,
      reviewDigest: reviewDigest('automation_activate', {
        id: r.id, name: r.name, trigger: r.trigger_kind, groupId: r.trigger_group_id, fileId: r.trigger_file_id, at: r.trigger_at?.toISOString() ?? null, field: r.trigger_field, form: r.trigger_form_id, value: r.trigger_value, days: r.trigger_days, repeatMonths: r.repeat_months,
        exits: mine.map((x) => ({ kind: x.kind, fileId: x.fileId, groupId: x.groupId })),
        steps: flow.map((s) => ({ id: s.id, kind: s.kind, position: s.position, delay: s.delayMinutes, parentId: s.parentId, path: s.path,
          check: s.checkKind, groupId: s.groupId, fromGroupId: s.fromGroupId, fieldId: s.fieldId, fieldValue: s.fieldValue, fileId: s.fileId, messageId: s.messageId, note: s.note, content: content.get(s.id) ?? null })),
        // Which people a smart group holds is decided by its rule, so the rule is part of what is approved.
        rules: [r.trigger_group_id, ...flow.map((s) => s.groupId), ...mine.map((x) => x.groupId), ...shown.filter((x) => x.automation_id === r.id).map((x) => x.group_id)].filter((g, i, l): g is string => g !== null && rules.has(g) && l.indexOf(g) === i).sort().map((g) => ({ id: g, rule: rules.get(g) })),
      }),
    });
  }
  return out;
}

export async function listAutomations(tx: Tx, tenantId: string): Promise<AutomationView[]> {
  const r = await tx.query<Raw>(`${SELECT} WHERE a.tenant_id = $1 ORDER BY a.created_at DESC, a.id`, [tenantId]);
  return toViews(tx, tenantId, r.rows);
}

export async function getAutomation(tx: Tx, tenantId: string, id: string, opts: { forUpdate?: boolean; countAt?: Date } = {}): Promise<AutomationView | null> {
  if (!UUID.test(id)) return null;
  if (opts.forUpdate) await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
  const r = await tx.query<Raw>(`${SELECT} WHERE a.tenant_id = $1 AND a.id = $2`, [tenantId, id]);
  const v = (await toViews(tx, tenantId, r.rows))[0] ?? null;
  if (v && v.trigger.kind === 'fixed_date' && opts.countAt) v.trigger.people = await countSendable(tx, tenantId, opts.countAt);
  return v;
}

/** What stands beside it now: the mailing that holds the list it starts from, and the others that are on and start in the same way. */
export async function besides(tx: Tx, tenantId: string, a: AutomationView): Promise<{ heldBy: { id: string; subject: string | null } | null; alsoOn: string[] }> {
  const t = a.trigger;
  const smart = t.groupId !== null && (await readRules(tx, tenantId, [t.groupId])).has(t.groupId);
  const same = await tx.query<{ name: string }>(
    `SELECT o.name::text AS name FROM automations a JOIN automations o ON o.tenant_id = a.tenant_id AND o.id <> a.id AND o.status = 'active' AND o.trigger_kind = a.trigger_kind
        AND (o.trigger_group_id, o.trigger_file_id, o.trigger_form_id, o.trigger_field, o.trigger_at, o.trigger_days, lower(o.trigger_value))
            IS NOT DISTINCT FROM (a.trigger_group_id, a.trigger_file_id, a.trigger_form_id, a.trigger_field, a.trigger_at, a.trigger_days, lower(a.trigger_value))
      WHERE a.tenant_id = $1 AND a.id = $2 ORDER BY o.created_at, o.id`, [tenantId, a.id]);
  return { heldBy: smart ? await heldBy(tx, tenantId, t.groupId!) : null, alsoOn: same.rows.map((x) => x.name) };
}

// ---- what a flow may point at -------------------------------------------------------------------

/** `plain`: an automation can only change a group whose members are chosen by hand. */
async function groupOk(tx: Tx, tenantId: string, id: unknown, plain = false): Promise<boolean> {
  return isId(id) && ((await tx.query(
    `SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 AND owner_saved_at IS NOT NULL AND archived_at IS NULL AND ($3 = false OR rule IS NULL)`, [tenantId, id, plain])).rowCount ?? 0) > 0;
}
const fileOk = async (tx: Tx, tenantId: string, id: unknown): Promise<boolean> =>
  isId(id) && ((await tx.query(`SELECT 1 FROM files WHERE tenant_id = $1 AND id = $2 AND status = 'active'`, [tenantId, id])).rowCount ?? 0) > 0;
/** A mailing that went out, or a message of this same flow. */
const messageOk = async (tx: Tx, tenantId: string, automationId: string, id: unknown): Promise<boolean> =>
  isId(id) && ((await tx.query(
    `SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND NOT is_self_test AND (automation_id = $3 OR (automation_id IS NULL AND status IN ('sending', 'sent', 'paused', 'cancelled')))`, [tenantId, id, automationId])).rowCount ?? 0) > 0;

/** Held, so a form being deleted at this moment is seen here, or sees this automation. */
const formOk = async (tx: Tx, tenantId: string, id: unknown): Promise<boolean> =>
  isId(id) && ((await tx.query(`SELECT 1 FROM signup_forms WHERE tenant_id = $1 AND id = $2 AND status <> 'deleted' FOR SHARE`, [tenantId, id])).rowCount ?? 0) > 0;

type TriggerInput = { kind: unknown; groupId?: unknown; fileId?: unknown; at?: unknown; fieldId?: unknown; formId?: unknown; value?: unknown; days?: unknown };
type Trigger = { kind: TriggerKind; groupId: string | null; fileId: string | null; at: string | null; fieldId: string | null; formId: string | null; value: string | null; days: number | null };
export const MAX_OFFSET_DAYS = 365;
export const QUIET_DAYS = { min: 7, max: 730 } as const;
const wholeDays = (v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new AutomationError(400, 'automation_days_invalid', { min, max });
  return v;
};
/** What the owner typed, as the field keeps it. */
function valueFor(kind: FieldKind, raw: unknown): string {
  const v = parseFieldValue(kind, raw);
  if (!v.ok || v.value === null) throw new AutomationError(400, 'automation_value_invalid');
  return v.value;
}
/** `now`: a fixed date must still be ahead of it. `null` when it already began, and is only being switched on again. */
async function checkTrigger(tx: Tx, tenantId: string, t: TriggerInput, now: Date | null): Promise<Trigger> {
  const empty = { groupId: null, fileId: null, at: null, fieldId: null, formId: null, value: null, days: null };
  const field = async (): Promise<{ id: string; kind: FieldKind }> => {
    const kind = isId(t.fieldId) ? await holdField(tx, tenantId, t.fieldId) : null;
    if (kind === null) throw new AutomationError(400, 'automation_field_not_found');
    return { id: (t.fieldId as string).toLowerCase(), kind };
  };
  const dateField = async (): Promise<string> => { const f = await field(); if (f.kind !== 'date') throw new AutomationError(400, 'automation_field_not_found'); return f.id; };
  switch (t.kind) {
    case 'subscribed': case 'any_file_requested': return { ...empty, kind: t.kind };
    case 'joined_group': case 'left_group':
      if (!(await groupOk(tx, tenantId, t.groupId))) throw new AutomationError(400, 'automation_group_not_found');
      return { ...empty, kind: t.kind, groupId: (t.groupId as string).toLowerCase() };
    case 'file_requested':
      if (!(await fileOk(tx, tenantId, t.fileId))) throw new AutomationError(400, 'automation_file_not_found');
      return { ...empty, kind: t.kind, fileId: (t.fileId as string).toLowerCase() };
    case 'fixed_date': {
      const at = typeof t.at === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(t.at) ? new Date(t.at) : new Date(NaN);
      if (Number.isNaN(at.getTime())) throw new AutomationError(400, 'automation_date_invalid');
      if (now !== null && at <= now) throw new AutomationError(400, 'automation_date_past');
      if (now !== null && at.getTime() > now.getTime() + MAX_DELAY * 60_000) throw new AutomationError(400, 'automation_date_invalid');
      return { ...empty, kind: t.kind, at: at.toISOString() };
    }
    case 'yearly_date': return { ...empty, kind: t.kind, fieldId: await dateField() };
    case 'date_offset': return { ...empty, kind: t.kind, fieldId: await dateField(), days: wholeDays(t.days, -MAX_OFFSET_DAYS, MAX_OFFSET_DAYS) };
    case 'quiet': return { ...empty, kind: t.kind, days: wholeDays(t.days, QUIET_DAYS.min, QUIET_DAYS.max) };
    case 'field_set': {
      const f = await field();
      return { ...empty, kind: t.kind, fieldId: f.id, value: t.value === undefined || t.value === null || t.value === '' ? null : valueFor(f.kind, t.value) };
    }
    case 'form_confirmed':
      if (!(await formOk(tx, tenantId, t.formId))) throw new AutomationError(400, 'automation_form_not_found');
      return { ...empty, kind: t.kind, formId: (t.formId as string).toLowerCase() };
    default: throw new AutomationError(400, 'automation_trigger_invalid');
  }
}

async function checkExits(tx: Tx, tenantId: string, raw: unknown, triggerGroupId: string | null): Promise<FlowExit[]> {
  if (!Array.isArray(raw)) throw new AutomationError(400, 'automation_exit_invalid');
  const out: FlowExit[] = [];
  for (const v of raw as unknown[]) {
    const x = (v ?? {}) as Record<string, unknown>;
    if (x['kind'] === 'group') {
      if (!(await groupOk(tx, tenantId, x['groupId']))) throw new AutomationError(400, 'automation_group_not_found');
      const groupId = (x['groupId'] as string).toLowerCase();
      if (groupId === triggerGroupId) throw new AutomationError(400, 'automation_exit_is_start');
      out.push({ kind: 'group', groupId, fileId: null });
    } else if (x['kind'] === 'file') {
      const any = x['fileId'] === null || x['fileId'] === undefined;
      if (!any && !(await fileOk(tx, tenantId, x['fileId']))) throw new AutomationError(400, 'automation_file_not_found');
      out.push({ kind: 'file', groupId: null, fileId: any ? null : (x['fileId'] as string).toLowerCase() });
    } else throw new AutomationError(400, 'automation_exit_invalid');
  }
  const unique = [...new Map(out.map((x) => [`${x.kind}:${x.fileId ?? x.groupId ?? ''}`, x])).values()];
  if (unique.length > MAX_EXITS) throw new AutomationError(409, 'automation_exits_limit', { max: MAX_EXITS });
  return unique;
}

const delayOf = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_DELAY) throw new AutomationError(400, 'automation_delay_invalid', { max: MAX_DELAY });
  return v;
};

async function withUniqueName<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  await tx.query('SAVEPOINT automation_name');
  try { const out = await fn(); await tx.query('RELEASE SAVEPOINT automation_name'); return out; }
  catch (err) {
    if (!isUniqueViolation(err, 'automations_tenant_id_name_key')) throw err;
    await tx.query('ROLLBACK TO SAVEPOINT automation_name');
    throw new AutomationError(409, 'automation_name_taken');
  }
}

type Actor = { tenant: TenantRow; userId: string; at: Date };
async function room(tx: Tx, tenantId: string): Promise<void> {
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM automations WHERE tenant_id = $1`, [tenantId]);
  if (Number(n.rows[0]!.n) >= MAX_AUTOMATIONS) throw new AutomationError(409, 'automation_limit', { max: MAX_AUTOMATIONS });
}

export async function createAutomation(tx: Tx, input: Actor & { name: unknown; trigger: TriggerInput }): Promise<AutomationView> {
  const name = cleanLabel(input.name);
  if (name === null) throw new AutomationError(400, 'automation_name_invalid');
  const t = await checkTrigger(tx, input.tenant.id, input.trigger, input.at);
  await room(tx, input.tenant.id);
  const id = await withUniqueName(tx, async () => (await tx.query<{ id: string }>(
    `INSERT INTO automations (tenant_id, name, trigger_kind, trigger_group_id, trigger_file_id, trigger_at, trigger_field, created_by, created_at, updated_at, trigger_form_id, trigger_value, trigger_days)
     VALUES ($1,$2,$3::automation_trigger,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12) RETURNING id`,
    [input.tenant.id, name, t.kind, t.groupId, t.fileId, t.at, t.fieldId, input.userId, input.at, t.formId, t.value, t.days])).rows[0]!.id);
  await log(tx, input, id, 'automation.created', { trigger: t.kind });
  return (await getAutomation(tx, input.tenant.id, id))!;
}

/** Everything about an automation is edited while it is OFF, exactly as a broadcast is edited while it is a draft. */
async function editable(tx: Tx, tenantId: string, id: string): Promise<AutomationView> {
  const a = await getAutomation(tx, tenantId, id, { forUpdate: true });
  if (!a) throw new AutomationError(404, 'not_found');
  if (a.status === 'active') throw new AutomationError(409, 'automation_active');
  return a;
}

export async function updateAutomation(tx: Tx, input: Actor & { id: string; name?: unknown; trigger?: TriggerInput; exits?: unknown; repeatMonths?: unknown }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const name = input.name === undefined ? a.name : cleanLabel(input.name);
  if (name === null) throw new AutomationError(400, 'automation_name_invalid');
  const was: Trigger = { kind: a.trigger.kind, groupId: a.trigger.groupId, fileId: a.trigger.fileId, at: a.trigger.at, fieldId: a.trigger.fieldId, formId: a.trigger.formId, value: a.trigger.value, days: a.trigger.days };
  const t = input.trigger === undefined ? was : await checkTrigger(tx, input.tenant.id, input.trigger, a.activatedAt === null ? input.at : null);
  // After it has run, a new trigger would re-count everyone by a different event: people would get a sequence twice or never.
  if (a.activatedAt !== null && (Object.keys(was) as (keyof Trigger)[]).some((k) => was[k] !== t[k])) throw new AutomationError(409, 'automation_trigger_fixed');
  if (t.kind === 'joined_group' && a.exits.some((x) => x.groupId !== null && x.groupId === t.groupId) && input.exits === undefined) throw new AutomationError(400, 'automation_exit_is_start');
  const exits = input.exits === undefined ? null : await checkExits(tx, input.tenant.id, input.exits, t.kind === 'joined_group' ? t.groupId : null);
  const dated = t.kind === 'fixed_date' || t.kind === 'yearly_date' || t.kind === 'date_offset';
  // A new start that is a date has its own answer to "again", so the old choice goes with the old start.
  const repeat = input.repeatMonths === undefined ? (dated ? null : a.repeatMonths) : input.repeatMonths;
  const max = maxRepeatMonths(t.groupId === null ? undefined : (await tx.query<{ rule: GroupRule | null }>(`SELECT rule FROM groups WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, t.groupId])).rows[0]?.rule ?? undefined);
  if (repeat !== null && (dated || typeof repeat !== 'number' || !Number.isInteger(repeat) || repeat < 1 || repeat > max)) throw new AutomationError(400, 'automation_repeat_invalid', { max });
  await withUniqueName(tx, () => tx.query(
    `UPDATE automations SET name = $3, trigger_kind = $4::automation_trigger, trigger_group_id = $5, trigger_file_id = $6, trigger_at = $7, trigger_field = $8, trigger_form_id = $11, trigger_value = $12, trigger_days = $13, updated_at = $9, repeat_months = $10, repeat_since = CASE WHEN $10::int IS NULL THEN NULL ELSE repeat_since END WHERE tenant_id = $1 AND id = $2`,
    [input.tenant.id, input.id, name, t.kind, t.groupId, t.fileId, t.at, t.fieldId, input.at, repeat, t.formId, t.value, t.days]));
  if (exits !== null) {
    await tx.query(`DELETE FROM automation_exits WHERE tenant_id = $1 AND automation_id = $2`, [input.tenant.id, input.id]);
    for (const x of exits) await tx.query(`INSERT INTO automation_exits (tenant_id, automation_id, kind, file_id, group_id) VALUES ($1,$2,$3,$4,$5)`, [input.tenant.id, input.id, x.kind, x.fileId, x.groupId]);
  }
  await log(tx, input, input.id, 'automation.changed', { what: exits === null ? 'details' : 'exits', repeatMonths: repeat });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

// ---- steps --------------------------------------------------------------------------------------

type StepInput = { parentId?: unknown; path?: unknown; condition?: unknown; groupId?: unknown; fromGroupId?: unknown; fieldId?: unknown; value?: unknown; note?: unknown;
  /** Which step it stands right after among those of its own time; `null` = before them all. Not named = where it is, or last. */
  afterId?: unknown;
  /** A new step only: the step it comes just before on the same line. When the new one is later, that one and all after it wait for it. */
  beforeId?: unknown };

/**
 * Where a step sits: on the main line, or on one path of a condition, and never before that condition. `self` is the step
 * when it exists: a condition takes what is inside it along, so its own depth counts, and it cannot stand inside itself.
 */
function placeOf(a: AutomationView, kind: StepKind, raw: StepInput, delay: number, self: AutomationStep | null = null): { parentId: string | null; path: StepPath | null } {
  if (raw.parentId === undefined || raw.parentId === null) return { parentId: null, path: null };
  const parent = a.steps.find((s) => s.id === raw.parentId && s.kind === 'check');
  if (!parent || (raw.path !== 'yes' && raw.path !== 'no')) throw new AutomationError(400, 'automation_place_invalid');
  const above = [...parentsOf(a.steps, parent), parent];
  if (self && above.some((s) => s.id === self.id)) throw new AutomationError(400, 'automation_place_invalid');
  if (kind === 'check') {
    const inner = self ? insideOf(a.steps, self.id).filter((s) => s.kind === 'check').map((s) => parentsOf(a.steps, s).filter((p) => insideOf(a.steps, self.id).includes(p) || p.id === self.id).length) : [];
    if (above.length + 1 + Math.max(0, ...inner) > MAX_DEPTH) throw new AutomationError(400, 'automation_check_in_path', { max: MAX_DEPTH });
  }
  if (delay < parent.delayMinutes) throw new AutomationError(400, 'automation_delay_order');
  return { parentId: parent.id, path: raw.path };
}

/** Put a step right after another. Positions only decide between steps of one time, and are numbered from 1 again each time. */
async function standAfter(tx: Tx, tenantId: string, a: AutomationView, stepId: string, afterId: unknown): Promise<void> {
  if (afterId === undefined) return;
  const line = [...a.steps].sort((x, y) => x.position - y.position).map((s) => s.id).filter((id) => id !== stepId);
  const at = afterId === null ? 0 : line.indexOf(typeof afterId === 'string' ? afterId.toLowerCase() : '') + 1;
  if (afterId !== null && at === 0) throw new AutomationError(400, 'automation_place_invalid');
  line.splice(at, 0, stepId);
  // Two passes: the numbers are unique at every moment.
  for (const base of [100_000, 0]) await tx.query(
    `UPDATE automation_steps x SET position = $4::int + o.n FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, n) WHERE x.tenant_id = $1 AND x.automation_id = $2 AND x.id = o.id`, [tenantId, a.id, line, base]);
}

type Target = { checkKind: CheckKind | null; groupId: string | null; fileId: string | null; messageId: string | null; note: string | null; fromGroupId: string | null; fieldId: string | null; fieldValue: string | null };
async function targetOf(tx: Tx, tenantId: string, a: AutomationView, kind: StepKind, raw: StepInput): Promise<Target> {
  const none: Target = { checkKind: null, groupId: null, fileId: null, messageId: null, note: null, fromGroupId: null, fieldId: null, fieldValue: null };
  switch (kind) {
    case 'message': return none;
    case 'notify_owner': {
      const empty = raw.note === undefined || raw.note === null || raw.note === '';
      const note = empty ? null : cleanLabel(raw.note, 200);
      if (!empty && note === null) throw new AutomationError(400, 'automation_note_invalid');
      return { ...none, note };
    }
    case 'add_to_group': case 'remove_from_group':
      if (!(await groupOk(tx, tenantId, raw.groupId, true))) throw new AutomationError(400, 'automation_action_group_invalid');
      return { ...none, groupId: (raw.groupId as string).toLowerCase() };
    case 'move_to_group':
      for (const g of [raw.groupId, raw.fromGroupId]) if (!(await groupOk(tx, tenantId, g, true))) throw new AutomationError(400, 'automation_action_group_invalid');
      if ((raw.groupId as string).toLowerCase() === (raw.fromGroupId as string).toLowerCase()) throw new AutomationError(400, 'automation_move_same_group');
      return { ...none, groupId: (raw.groupId as string).toLowerCase(), fromGroupId: (raw.fromGroupId as string).toLowerCase() };
    case 'set_field': case 'clear_field': {
      const field = isId(raw.fieldId) ? await holdField(tx, tenantId, raw.fieldId) : null;
      if (field === null) throw new AutomationError(400, 'automation_field_not_found');
      return { ...none, fieldId: (raw.fieldId as string).toLowerCase(), fieldValue: kind === 'set_field' ? valueFor(field, raw.value) : null };
    }
    case 'check': {
      const c = (raw.condition ?? {}) as Record<string, unknown>;
      if (c['kind'] === 'group') {
        if (!(await groupOk(tx, tenantId, c['groupId']))) throw new AutomationError(400, 'automation_group_not_found');
        return { ...none, checkKind: 'group', groupId: (c['groupId'] as string).toLowerCase() };
      }
      if (c['kind'] === 'message') {
        if (!(await messageOk(tx, tenantId, a.id, c['messageId']))) throw new AutomationError(400, 'automation_message_not_found');
        return { ...none, checkKind: 'message', messageId: (c['messageId'] as string).toLowerCase() };
      }
      if (c['kind'] === 'file') {
        const any = c['fileId'] === null || c['fileId'] === undefined;
        if (!any && !(await fileOk(tx, tenantId, c['fileId']))) throw new AutomationError(400, 'automation_file_not_found');
        return { ...none, checkKind: 'file', fileId: any ? null : (c['fileId'] as string).toLowerCase() };
      }
      throw new AutomationError(400, 'automation_condition_invalid');
    }
  }
}

/** Add a step. A message's words are then edited in the ordinary composer (`PATCH /api/broadcasts/:id`). */
export async function addStep(
  tx: Tx, input: Actor & StepInput & { id: string; kind?: unknown; delayMinutes: unknown; subject: string; bodyText: string; design?: unknown; platformMailDomain: string },
): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const kind = input.kind === undefined ? 'message' : STEP_KINDS.find((k) => k === input.kind);
  if (!kind) throw new AutomationError(400, 'automation_step_invalid');
  if (kind === 'message' && a.steps.filter((s) => s.kind === 'message').length >= MAX_STEPS) throw new AutomationError(409, 'automation_steps_limit', { max: MAX_STEPS });
  if (a.steps.length >= MAX_FLOW_STEPS) throw new AutomationError(409, 'automation_flow_limit', { max: MAX_FLOW_STEPS });
  const delay = delayOf(input.delayMinutes);
  const place = placeOf(a, kind, input, delay);
  const target = await targetOf(tx, input.tenant.id, a, kind, input);
  const next = input.beforeId === undefined || input.beforeId === null ? null : a.steps.find((s) => s.id === input.beforeId && s.parentId === place.parentId && s.path === place.path);
  if (next === undefined) throw new AutomationError(400, 'automation_place_invalid');
  let id: string = randomUUID();
  if (kind === 'message') {
    id = (await createDraft(tx, {
      tenant: input.tenant, subject: input.subject, bodyText: input.bodyText, createdBy: input.userId,
      platformMailDomain: input.platformMailDomain, ...(input.design === undefined ? {} : { design: input.design }),
    })).id;
    await tx.query(`UPDATE broadcasts SET automation_id = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, id, input.id]);
  }
  await tx.query(
    `INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, parent_id, path, broadcast_id, check_kind, group_id, file_id, message_id, note, from_group_id, field_id, field_value)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $4 = 'message' THEN $1::uuid END, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [id, input.tenant.id, input.id, kind, Math.max(0, ...a.steps.map((s) => s.position)) + 1, delay, input.at, place.parentId, place.path,
      target.checkKind, target.groupId, target.fileId, target.messageId, target.note, target.fromGroupId, target.fieldId, target.fieldValue]);
  const by = next === null ? 0 : delay - next.delayMinutes;
  if (next !== null && by > 0) await shiftSteps(tx, input.tenant.id, [next, ...together(a, next, 'following')], by);
  // At one time the place decides: right before `next`, which is right after whatever stands before it.
  await standAfter(tx, input.tenant.id, a, id, next !== null && by >= 0
    ? [...a.steps].sort((x, y) => y.position - x.position).find((s) => s.position < next.position)?.id ?? null : input.afterId);
  await log(tx, input, input.id, 'automation.changed', { what: 'step_added', kind });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

type Copied = { automation: AutomationView; droppedFiles: number; droppedConditions: number };
/**
 * Put copies of `steps` into automation `to`. Messages first, so a condition that asks about one of them asks about its copy.
 * A step whose own condition is not copied along stays in that condition. Only what the steps ARE is read, never who passed them.
 */
async function copySteps(tx: Tx, input: Actor & { platformMailDomain: string }, to: string, steps: readonly AutomationStep[], firstPosition: number): Promise<{ ids: Map<string, string>; droppedFiles: number; droppedConditions: number }> {
  const tenantId = input.tenant.id;
  const ids = new Map<string, string>(); let droppedFiles = 0, droppedConditions = 0;
  for (const s of steps) {
    if (s.kind !== 'message') { ids.set(s.id, randomUUID()); continue; }
    const out = await copyContent(tx, input, (await findBroadcast(tx, tenantId, s.id))!, null);
    ids.set(s.id, out.broadcast.id); droppedFiles += out.droppedFiles; droppedConditions += out.droppedConditions;
    await tx.query(`UPDATE broadcasts SET automation_id = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, out.broadcast.id, to]);
  }
  const order = [...steps].sort((x, y) => x.position - y.position);
  // `steps` is in the order things happen, so a condition is written before what stands in it.
  for (const s of steps) {
    await tx.query(
      `INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, parent_id, path, broadcast_id, check_kind, group_id, file_id, message_id, note, from_group_id, field_id, field_value)
       SELECT $3, tenant_id, $4, kind, $5, delay_minutes, $6, $7, path, CASE WHEN kind = 'message' THEN $3::uuid END, check_kind, group_id, file_id, $8, note, from_group_id, field_id, field_value
         FROM automation_steps WHERE tenant_id = $1 AND id = $2`,
      [tenantId, s.id, ids.get(s.id), to, firstPosition + order.indexOf(s), input.at, s.parentId === null ? null : ids.get(s.parentId) ?? s.parentId,
        s.condition?.messageId ? ids.get(s.condition.messageId) ?? s.condition.messageId : null]);
  }
  return { ids, droppedFiles, droppedConditions };
}

/** The same step once more, right after it and at the same time; a condition with everything on its paths. */
export async function duplicateStep(tx: Tx, input: Actor & { id: string; stepId: string; platformMailDomain: string }): Promise<Copied & { stepId: string }> {
  const a = await editable(tx, input.tenant.id, input.id);
  const step = a.steps.find((s) => s.id === input.stepId.toLowerCase());
  if (!step) throw new AutomationError(404, 'not_found');
  const inside = insideOf(a.steps, step.id), steps = a.steps.filter((s) => s === step || inside.includes(s));
  if (a.steps.length + steps.length > MAX_FLOW_STEPS) throw new AutomationError(409, 'automation_flow_limit', { max: MAX_FLOW_STEPS });
  if ([...a.steps, ...steps].filter((s) => s.kind === 'message').length > MAX_STEPS) throw new AutomationError(409, 'automation_steps_limit', { max: MAX_STEPS });
  const { ids, ...dropped } = await copySteps(tx, input, a.id, steps, Math.max(...a.steps.map((s) => s.position)) + 1);
  const stepId = ids.get(step.id)!;
  const next = (await getAutomation(tx, input.tenant.id, a.id))!;
  await standAfter(tx, input.tenant.id, next, stepId, step.id);
  await log(tx, input, a.id, 'automation.changed', { what: 'step_duplicated', kind: step.kind, steps: steps.length });
  return { automation: (await getAutomation(tx, input.tenant.id, a.id))!, stepId, ...dropped };
}

/** `Name (2)`: the next free number. */
async function nextName(tx: Tx, tenantId: string, name: string): Promise<string> {
  const stem = [...name.replace(/ \(\d{1,3}\)$/, '')].slice(0, 54).join('');
  const taken = new Set((await tx.query<{ n: string }>(`SELECT lower(name::text) AS n FROM automations WHERE tenant_id = $1`, [tenantId])).rows.map((r) => r.n));
  let i = 2; while (taken.has(`${stem} (${i})`.toLowerCase())) i++;
  return `${stem} (${i})`;
}

/**
 * The whole flow in a new automation: off, never on before, with nobody in it and no numbers. It can be made from one that is
 * running, which is not touched. What no longer exists is copied as it stands, and turning the copy on is refused for it.
 */
export async function duplicateAutomation(tx: Tx, input: Actor & { id: string; platformMailDomain: string }): Promise<Copied> {
  const tenantId = input.tenant.id;
  const a = await getAutomation(tx, tenantId, input.id);
  if (!a) throw new AutomationError(404, 'not_found');
  await room(tx, tenantId);
  const id = await withUniqueName(tx, async () => (await tx.query<{ id: string }>(
    `INSERT INTO automations (tenant_id, name, trigger_kind, trigger_group_id, trigger_file_id, trigger_at, trigger_field, trigger_form_id, trigger_value, trigger_days, repeat_months, created_by, created_at, updated_at)
     SELECT tenant_id, $3, trigger_kind, trigger_group_id, trigger_file_id, trigger_at, trigger_field, trigger_form_id, trigger_value, trigger_days, repeat_months, $4, $5, $5 FROM automations WHERE tenant_id = $1 AND id = $2 RETURNING id`,
    [tenantId, a.id, await nextName(tx, tenantId, a.name), input.userId, input.at])).rows[0]!.id);
  await tx.query(`INSERT INTO automation_exits (tenant_id, automation_id, kind, file_id, group_id) SELECT tenant_id, $3, kind, file_id, group_id FROM automation_exits WHERE tenant_id = $1 AND automation_id = $2`, [tenantId, a.id, id]);
  const { ids, ...dropped } = await copySteps(tx, input, id, a.steps, 1);
  await log(tx, input, id, 'automation.duplicated', { from: a.id, steps: ids.size });
  return { automation: (await getAutomation(tx, tenantId, id))!, ...dropped };
}

/** The steps that move in time together with this one: what is inside it; and with `following`, everything after it on its own line, with what is inside that. */
function together(a: AutomationView, step: AutomationStep, shift: unknown): AutomationStep[] {
  if (shift === undefined || shift === null) return [];
  if (shift !== 'inside' && shift !== 'following') throw new AutomationError(400, 'automation_place_invalid');
  const from = a.steps.indexOf(step);
  const line = shift === 'inside' ? [] : a.steps.filter((s, i) => i > from && s.parentId === step.parentId && s.path === step.path);
  return [...line, ...[step, ...line].flatMap((s) => insideOf(a.steps, s.id))];
}

async function shiftSteps(tx: Tx, tenantId: string, steps: readonly AutomationStep[], by: number): Promise<void> {
  if (by === 0 || steps.length === 0) return;
  for (const s of steps) delayOf(s.delayMinutes + by);
  await tx.query(`UPDATE automation_steps SET delay_minutes = delay_minutes + $3 WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, steps.map((s) => s.id), by]);
}

/**
 * Change when, where or what. What is not named stays. `shift` moves other steps by the same time: `inside` = the steps of a
 * condition go with it; `following` = so does everything after it, which is what "wait longer here" means to a person.
 */
export async function updateStep(tx: Tx, input: Actor & StepInput & { id: string; stepId: string; delayMinutes?: unknown; shift?: unknown }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const step = a.steps.find((s) => s.id === input.stepId.toLowerCase());
  if (!step) throw new AutomationError(404, 'not_found');
  const delay = input.delayMinutes === undefined ? step.delayMinutes : delayOf(input.delayMinutes);
  const by = delay - step.delayMinutes;
  const along = together(a, step, input.shift);
  for (const s of along) delayOf(s.delayMinutes + by);
  if (a.steps.some((s) => s.parentId === step.id && s.delayMinutes + (along.includes(s) ? by : 0) < delay)) throw new AutomationError(400, 'automation_delay_order');
  const place = placeOf(a, step.kind, input.parentId === undefined ? { parentId: step.parentId, path: step.path } : input, delay, step);
  const changesTarget = (['condition', 'groupId', 'fromGroupId', 'fieldId', 'value', 'note'] as const).some((k) => input[k] !== undefined);
  const target = changesTarget ? await targetOf(tx, input.tenant.id, a, step.kind, input) : null;
  if (target?.messageId === step.id) throw new AutomationError(400, 'automation_message_not_found');
  await tx.query(`UPDATE automation_steps SET delay_minutes = $3, parent_id = $4, path = $5 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, step.id, delay, place.parentId, place.path]);
  await shiftSteps(tx, input.tenant.id, along, by);
  if (target) {
    await tx.query(`UPDATE automation_steps SET check_kind = $3, group_id = $4, file_id = $5, message_id = $6, note = $7, from_group_id = $8, field_id = $9, field_value = $10 WHERE tenant_id = $1 AND id = $2`,
      [input.tenant.id, step.id, target.checkKind, target.groupId, target.fileId, target.messageId, target.note, target.fromGroupId, target.fieldId, target.fieldValue]);
  }
  await standAfter(tx, input.tenant.id, a, step.id, input.afterId);
  await log(tx, input, input.id, 'automation.changed', { what: 'step_changed', kind: step.kind });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

/** Mail being handed over at this moment, or whose claim is stuck, may have reached somebody: until that is known it is kept as evidence. */
async function notGoingOut(tx: Tx, tenantId: string, messageIds: readonly string[]): Promise<void> {
  const r = await tx.query(`SELECT 1 FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = ANY($2::uuid[]) AND status = 'sending' LIMIT 1`, [tenantId, messageIds]);
  if ((r.rowCount ?? 0) > 0) throw new AutomationError(409, 'automation_still_sending');
}

/** `inside`: a condition goes with everything on its paths. Without it a condition that has steps is refused. */
export async function removeStep(tx: Tx, input: Actor & { id: string; stepId: string; inside?: boolean }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const step = a.steps.find((s) => s.id === input.stepId.toLowerCase());
  if (!step) throw new AutomationError(404, 'not_found');
  const inside = insideOf(a.steps, step.id);
  if (inside.length > 0 && input.inside !== true) throw new AutomationError(409, 'automation_check_has_steps');
  const gone = [step, ...inside], messages = gone.filter((s) => s.kind === 'message');
  // A message that reached people is evidence of what they were sent.
  const kept = messages.find((s) => s.sent > 0);
  if (kept) throw new AutomationError(409, 'automation_step_has_history', { sent: kept.sent });
  await notGoingOut(tx, input.tenant.id, messages.map((s) => s.id));
  if (a.steps.some((s) => !gone.includes(s) && gone.some((g) => g.id === s.condition?.messageId))) throw new AutomationError(409, 'automation_step_in_condition');
  if (messages.length > 0) {
    // A condition that goes too may ask about a message that goes: it lets go of it first.
    await tx.query(`UPDATE automation_steps SET check_kind = 'file', message_id = NULL WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND message_id IS NOT NULL`, [input.tenant.id, gone.map((s) => s.id)]);
    await tx.query(`DELETE FROM broadcasts WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND automation_id = $3 AND status = 'draft'`, [input.tenant.id, messages.map((s) => s.id), input.id]);
  }
  // In one statement, so a condition and what stands in it can go together.
  await tx.query(`DELETE FROM automation_steps WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND automation_id = $3`, [input.tenant.id, gone.filter((s) => s.kind !== 'message').map((s) => s.id), input.id]);
  await log(tx, input, input.id, 'automation.changed', { what: 'step_removed', kind: step.kind, ...(inside.length > 0 ? { inside: inside.length } : {}) });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

// ---- turning on ---------------------------------------------------------------------------------

export type StepProblem = { broadcastId: string; position: number; reason: 'lint_blocking' | 'warnings_not_acknowledged' | 'labelling_incomplete'; findings: LintFinding[] };
/** Something the flow points at is gone, or it could go round for ever. `stepId` null = the exits. */
export type FlowProblem = { stepId: string | null; code: 'group_unusable' | 'file_unusable' | 'message_unusable' | 'loop' | 'repeat_too_long'; through?: string[]; max?: number };
export type ActivateOutcome =
  | { ok: true; automation: AutomationView }
  | { ok: false; reason: 'content_changed' | 'no_steps' | 'trigger_unusable' | 'trigger_busy' | 'date_past' }
  | { ok: false; reason: 'steps_refused'; problems: StepProblem[] }
  | { ok: false; reason: 'flow_refused'; problems: FlowProblem[] };

const ACTS: readonly StepKind[] = ['add_to_group', 'remove_from_group', 'move_to_group', 'set_field', 'clear_field'];
/** What starts it, among the things a flow can itself make happen. A date field that is written is a new date. */
function startOf(kind: TriggerKind, group: string | null, field: string | null, value: string | null): Signal | null {
  return kind === 'joined_group' ? { kind: 'in', group: group! } : kind === 'left_group' ? { kind: 'out', group: group! }
    : kind === 'field_set' || kind === 'yearly_date' || kind === 'date_offset' ? { kind: 'field', field: field!, value } : null;
}

async function flowProblems(tx: Tx, tenantId: string, a: AutomationView): Promise<FlowProblem[]> {
  const out: FlowProblem[] = [];
  // The group's rule can become one by date after the choice was made.
  if (a.repeatMonths !== null && a.repeatMonths > a.trigger.maxRepeatMonths) out.push({ stepId: null, code: 'repeat_too_long', max: a.trigger.maxRepeatMonths });
  for (const s of a.steps) {
    const c = s.condition;
    if (s.kind === 'move_to_group') { if (!(await groupOk(tx, tenantId, s.groupId, true)) || !(await groupOk(tx, tenantId, s.fromGroupId, true))) out.push({ stepId: s.id, code: 'group_unusable' }); }
    else if (s.kind === 'add_to_group' || s.kind === 'remove_from_group') { if (!(await groupOk(tx, tenantId, s.groupId, true))) out.push({ stepId: s.id, code: 'group_unusable' }); }
    else if (c?.kind === 'group') { if (!(await groupOk(tx, tenantId, c.groupId))) out.push({ stepId: s.id, code: 'group_unusable' }); }
    else if (c?.kind === 'file' && c.fileId !== null) { if (!(await fileOk(tx, tenantId, c.fileId))) out.push({ stepId: s.id, code: 'file_unusable' }); }
    else if (c?.kind === 'message') { if (!(await messageOk(tx, tenantId, a.id, c.messageId))) out.push({ stepId: s.id, code: 'message_unusable' }); }
  }
  for (const x of a.exits) {
    if (x.kind === 'group' && !(await groupOk(tx, tenantId, x.groupId))) out.push({ stepId: null, code: 'group_unusable' });
    if (x.kind === 'file' && x.fileId !== null && !(await fileOk(tx, tenantId, x.fileId))) out.push({ stepId: null, code: 'file_unusable' });
  }
  // A rule can also ask who went through an automation, so an automation moves such a group by running at all, with no step that acts.
  if (startOf(a.trigger.kind, a.trigger.groupId, a.trigger.fieldId, a.trigger.value) !== null) {
    type StepOf = { kind: StepKind; group: string | null; from: string | null; field: string | null; value: string | null };
    const nodes = (await tx.query<{ id: string; name: string; kind: TriggerKind; group: string | null; field: string | null; value: string | null; steps: StepOf[] }>(
      `SELECT a.id, a.name::text AS name, a.trigger_kind::text AS kind, a.trigger_group_id AS "group", a.trigger_field AS field, a.trigger_value AS value,
              coalesce((SELECT jsonb_agg(jsonb_build_object('kind', x.kind, 'group', x.group_id, 'from', x.from_group_id, 'field', x.field_id, 'value', x.field_value))
                          FROM automation_steps x WHERE x.automation_id = a.id AND x.kind = ANY($3::text[])), '[]'::jsonb) AS steps
         FROM automations a WHERE a.tenant_id = $1 AND (a.status = 'active' OR a.id = $2) ORDER BY a.id`, [tenantId, a.id, ACTS])).rows
      .map((n): LoopNode => ({ id: n.id, name: n.name, starts: startOf(n.kind, n.group, n.field, n.value), acts: n.steps.flatMap((x): Act[] => [
        ...(x.kind === 'add_to_group' || x.kind === 'move_to_group' ? [{ kind: 'in' as const, group: x.group! }] : []),
        ...(x.kind === 'remove_from_group' ? [{ kind: 'out' as const, group: x.group! }] : x.kind === 'move_to_group' ? [{ kind: 'out' as const, group: x.from! }] : []),
        ...(x.kind === 'set_field' ? [{ kind: 'field' as const, field: x.field!, value: x.value }] : x.kind === 'clear_field' ? [{ kind: 'cleared' as const, field: x.field! }] : []),
      ]) }));
    const smart = new Map((await tx.query<{ id: string; rule: GroupRule }>(`SELECT id, rule FROM groups WHERE tenant_id = $1 AND rule IS NOT NULL`, [tenantId])).rows
      .map((g) => [g.id, movedBy(g.rule)]));
    const through = findLoop(nodes.find((n) => n.id === a.id)!, nodes.filter((n) => n.id !== a.id), smart);
    if (through) out.push({ stepId: a.steps.find((s) => ACTS.includes(s.kind))?.id ?? null, code: 'loop', through });
  }
  return out;
}

/** The send gate, for a flow. A refusal is a RETURN VALUE so its audit row and the stored lint commit with it. */
export async function activateAutomation(
  tx: Tx, input: Actor & { id: string; reviewDigest: string; acknowledgeWarnings: boolean; config: ComposeConfig },
): Promise<ActivateOutcome> {
  const tenantId = input.tenant.id;
  if (UUID.test(input.id)) {
    // Everything the digest covers is locked BEFORE it is computed: an edit in another tab waits, or is seen here. The steps
    // and exits are only ever written under the automation's own lock.
    await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, input.id]);
    await tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND automation_id = $2 ORDER BY id FOR UPDATE`, [tenantId, input.id]);
    // The sender details are part of the digest too (after the messages, the order every other path takes them in).
    await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE`, [tenantId]);
    // One activation at a time: two flows that make a circle only together must not both miss it.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.automation_activate:' || $1::text, 0))`, [tenantId]);
  }
  const a = await getAutomation(tx, tenantId, input.id);
  if (!a) throw new AutomationError(404, 'not_found');
  if (a.status === 'active') return { ok: true, automation: a };
  // Groups brought up to date below may lose people; what the database notes about that carries this same time.
  await useClock(tx, input.at);
  const refuse = async (o: Extract<ActivateOutcome, { ok: false }>): Promise<ActivateOutcome> => { await log(tx, input, input.id, 'automation.refused', { reason: o.reason }); return o; };
  if (!digestMatches(input.reviewDigest, a.reviewDigest)) return refuse({ ok: false, reason: 'content_changed' });
  if (!a.steps.some((s) => s.kind !== 'check')) return refuse({ ok: false, reason: 'no_steps' });
  try { await checkTrigger(tx, tenantId, a.trigger, a.activatedAt === null ? input.at : null); }
  catch (err) { if (err instanceof AutomationError) return refuse({ ok: false, reason: err.code === 'automation_date_past' ? 'date_past' : 'trigger_unusable' }); throw err; }
  const flow = await flowProblems(tx, tenantId, a);
  if (flow.length > 0) return refuse({ ok: false, reason: 'flow_refused', problems: flow });

  const problems: StepProblem[] = [];
  for (const s of a.steps) {
    if (s.kind !== 'message') continue;
    const b = (await findBroadcast(tx, tenantId, s.id, { forUpdate: true }))!;
    const lint = await runLint(tx, input.tenant, b, input.config, input.at);
    const at = { broadcastId: s.id, position: s.number! };
    if (!lint.sendable) problems.push({ ...at, reason: 'lint_blocking', findings: lint.blocking });
    else if (Object.values(lint.labelling).some((ok) => !ok)) problems.push({ ...at, reason: 'labelling_incomplete', findings: [] });
    else if (lint.warnings.length > 0 && !input.acknowledgeWarnings) problems.push({ ...at, reason: 'warnings_not_acknowledged', findings: lint.warnings });
  }
  if (problems.length > 0) return refuse({ ok: false, reason: 'steps_refused', problems });
  // Whoever a smart group's rule already matches is not new: at the first activation they get its own date, and only later dates let
  // anyone in. Afterwards they are dated like at any other look, so whoever came in during a short pause is greeted and, after a long
  // one, nobody is (`refresh`). When a scheduled send holds the group still that cannot be done now, and doing it later would mail them all.
  const from = a.trigger.groupId;
  const busy = await refreshSmartGroups(tx, tenantId, [...(from === null ? [] : [from]), ...a.exits.flatMap((x) => (x.groupId === null ? [] : [x.groupId]))], input.at,
    from === null || a.activatedAt !== null ? {} : { joinedAt: { groupId: from, at: input.at } });
  if (from !== null && busy.has(from)) return refuse({ ok: false, reason: 'trigger_busy' });

  // People halfway through: whoever should have left while it was off leaves now, before any of it can go out again; mail
  // whose moment has passed is dropped; and everybody else is placed by the flow as it was just approved.
  await applyExits(tx, tenantId, input.id, input.at);
  await tx.query(
    `UPDATE broadcast_recipients br SET status = 'skipped', skip_reason = 'automation_too_late'
       FROM broadcasts b WHERE b.tenant_id = br.tenant_id AND b.id = br.broadcast_id AND b.tenant_id = $1 AND b.automation_id = $2
        AND br.status = 'queued' AND br.queued_at < $3::timestamptz - make_interval(days => $4::int)`, [tenantId, input.id, input.at, LATE_DAYS]);
  await advance(tx, tenantId, { automationId: input.id });

  await tx.query(
    `UPDATE broadcasts SET status = 'sending', lint_warnings_acknowledged = true, send_locked_at = NULL, approved_identity = ${LIVE_IDENTITY_SQL},
            materialized_at = coalesce(materialized_at, $3), started_at = coalesce(started_at, $3)
      WHERE tenant_id = $1 AND automation_id = $2 AND status = 'draft'`, [tenantId, input.id, input.at]);
  const carried = await tx.query<{ bodyText: string; bodyHtml: string | null }>(`SELECT body_text AS "bodyText", body_html AS "bodyHtml" FROM broadcasts WHERE tenant_id = $1 AND automation_id = $2`, [tenantId, input.id]);
  await approveFiles(tx, { tenantId, userId: input.userId, ids: carried.rows.flatMap(filesInMessage), at: input.at, by: 'automation' });
  await tx.query(`UPDATE automations SET status = 'active', activated_at = coalesce(activated_at, $3), repeat_since = CASE WHEN repeat_months IS NULL THEN NULL ELSE coalesce(repeat_since, $3) END, sweep_failures = 0, sweep_retry_at = NULL, updated_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, input.id, input.at]);
  await tx.query(`UPDATE tenants SET has_active_automations = true WHERE id = $1`, [tenantId]);
  await log(tx, input, input.id, 'automation.activated', { steps: a.steps.length, exits: a.exits.length, warningsAcknowledged: input.acknowledgeWarnings });
  return { ok: true, automation: (await getAutomation(tx, tenantId, input.id))! };
}

/** Off, at once: nobody else is enrolled, and people already waiting are held until it is turned on again. */
export async function pauseAutomation(
  tx: Tx, input: { tenantId: string; id: string; at: Date; actorUserId: string | null; reason: string },
): Promise<boolean> {
  const r = await tx.query(`UPDATE automations SET status = 'paused', updated_at = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'active'`, [input.tenantId, input.id, input.at]);
  if ((r.rowCount ?? 0) === 0) return false;
  await tx.query(`UPDATE broadcasts SET status = 'draft', held_until = NULL WHERE tenant_id = $1 AND automation_id = $2 AND status = 'sending'`, [input.tenantId, input.id]);
  // Locked first, so the count below is taken after any activation that was in flight.
  await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE`, [input.tenantId]);
  await tx.query(
    `UPDATE tenants SET has_active_automations = EXISTS (SELECT 1 FROM automations WHERE tenant_id = $1 AND status = 'active') WHERE id = $1`, [input.tenantId]);
  await audit(tx, { tenantId: input.tenantId, action: 'automation.paused', decision: 'accepted', actorType: input.actorUserId ? 'user' : 'system',
    actorUserId: input.actorUserId, subjectType: 'automation', subjectId: input.id, at: input.at, detail: { reason: input.reason } });
  return true;
}

export async function deleteAutomation(tx: Tx, input: Actor & { id: string }): Promise<void> {
  const a = await editable(tx, input.tenant.id, input.id);
  const sent = a.steps.reduce((n, s) => (s.kind === 'message' ? n + s.sent : n), 0);
  if (sent > 0) throw new AutomationError(409, 'automation_has_history', { sent });
  await notGoingOut(tx, input.tenant.id, a.steps.flatMap((s) => (s.kind === 'message' ? [s.id] : [])));
  // Without it a smart group that asks who went through it would quietly empty, or fill with everybody.
  const asked = await tx.query<{ name: string }>(`SELECT name::text AS name FROM groups WHERE tenant_id = $1 AND ${ruleNamesSql('rule', 'automationId', '$2')} ORDER BY name`, [input.tenant.id, input.id]);
  if (asked.rows.length > 0) throw new AutomationError(409, 'automation_in_rule', { groups: asked.rows.map((g) => g.name) });
  await tx.query(`DELETE FROM automations WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, input.id]);
  await log(tx, input, input.id, 'automation.deleted', {});
}

const log = (tx: Tx, a: Actor, id: string, action: 'automation.created' | 'automation.duplicated' | 'automation.changed' | 'automation.activated' | 'automation.refused' | 'automation.deleted', detail: Record<string, unknown>): Promise<unknown> =>
  audit(tx, { tenantId: a.tenant.id, action, decision: action === 'automation.refused' ? 'denied' : 'accepted', actorType: 'user', actorUserId: a.userId,
    subjectType: 'automation', subjectId: id, at: a.at, detail });
