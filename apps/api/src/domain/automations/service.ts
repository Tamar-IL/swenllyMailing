/**
 * apps/api/src/domain/automations/service.ts — automatic sequences: something happens, and a person gets message 1,
 * then message 2 three days later.
 *
 * A STEP IS A BROADCAST ROW (migration 0353). It is written in the same composer, linted by the same lint, sent by the
 * same job through the same consent, suppression, breaker, pacing and Shabbat gates, and reported by the same report.
 * This file only decides WHO is due and WHEN, and turns a whole automation on or off.
 *
 *   - Turning on is an owner commit of a review: the digest covers every step's text and delay, and the send gate's own
 *     checks run on every step first. One bad step refuses the whole activation.
 *   - Only events AFTER the activation enrol anyone. Turning an automation on never mails the existing list.
 *   - UNIQUE (broadcast_id, subscriber_id) is what makes a step reach a person at most once, however often the sweep runs.
 *   - A step due while the automation was paused is still sent if it is less than `LATE_DAYS` old; older ones are dropped,
 *     so a sequence resumed after a month does not greet people who joined a month ago.
 */
import type { Db, Tx } from '../../db/pool.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import type { Queue } from '../../jobs/queue.ts';
import { AppError } from '../../lib/errors.ts';
import { digestMatches, reviewDigest } from '../../lib/reviewDigest.ts';
import { audit } from '../audit/log.ts';
import { automationAllowance } from '../billing/entitlements.ts';
import { createDraft, findBroadcast, runLint, type BroadcastRow, type ComposeConfig } from '../broadcast/compose.ts';
import type { LintFinding } from '../broadcast/filterLint.ts';
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import { refreshSmartGroup } from '../groups/rules.ts';
import { cleanLabel } from './name.ts';
import { LIVE_IDENTITY_SQL } from '../tenant/approvedIdentity.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export class AutomationError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) { super(code, code, detail); this.status = status; }
}

export type TriggerKind = 'subscribed' | 'joined_group' | 'file_requested';
export type AutomationStep = {
  broadcastId: string; position: number; delayMinutes: number; subject: string; designed: boolean;
  lintStatus: BroadcastRow['lintStatus']; sent: number; waiting: number; heldUntil: string | null;
};
export type AutomationView = {
  id: string; name: string; status: 'draft' | 'active' | 'paused';
  trigger: { kind: TriggerKind; groupId: string | null; groupName: string | null; fileId: string | null; fileName: string | null };
  activatedAt: string | null; createdAt: string; steps: AutomationStep[];
  /** What the owner's screen echoes to turn it on: every step's content and delay, and the trigger. */
  reviewDigest: string;
};

export const MAX_STEPS = 10;
export const MAX_AUTOMATIONS = 20;
export const LATE_DAYS = 7;
const MAX_DELAY = 525_600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Raw = {
  id: string; name: string; status: AutomationView['status']; trigger_kind: TriggerKind; trigger_group_id: string | null; group_name: string | null;
  trigger_file_id: string | null; file_name: string | null; activated_at: Date | null; created_at: Date;
};
const SELECT = `SELECT a.id, a.name::text AS name, a.status::text AS status, a.trigger_kind::text AS trigger_kind, a.trigger_group_id, a.trigger_file_id,
    a.activated_at, a.created_at,
    (SELECT g.name::text FROM groups g WHERE g.tenant_id = a.tenant_id AND g.id = a.trigger_group_id) AS group_name,
    (SELECT f.name FROM files f WHERE f.tenant_id = a.tenant_id AND f.id = a.trigger_file_id) AS file_name
  FROM automations a`;

async function toView(tx: Tx, tenantId: string, r: Raw): Promise<AutomationView> {
  const ids = await tx.query<{ id: string; sent: string; waiting: string }>(
    `SELECT b.id,
            (SELECT count(*) FROM broadcast_recipients br WHERE br.tenant_id = b.tenant_id AND br.broadcast_id = b.id AND br.status IN ${HANDED_OVER_SQL})::text AS sent,
            (SELECT count(*) FROM broadcast_recipients br WHERE br.tenant_id = b.tenant_id AND br.broadcast_id = b.id AND br.status IN ('queued', 'sending') AND br.subscriber_is_active)::text AS waiting
       FROM broadcasts b WHERE b.tenant_id = $1 AND b.automation_id = $2 ORDER BY b.step_position`, [tenantId, r.id]);
  const rows: { b: BroadcastRow; sent: number; waiting: number }[] = [];
  for (const x of ids.rows) rows.push({ b: (await findBroadcast(tx, tenantId, x.id))!, sent: Number(x.sent), waiting: Number(x.waiting) });
  return {
    id: r.id, name: r.name, status: r.status,
    trigger: { kind: r.trigger_kind, groupId: r.trigger_group_id, groupName: r.group_name, fileId: r.trigger_file_id, fileName: r.file_name },
    activatedAt: r.activated_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(),
    steps: rows.map(({ b, sent, waiting }) => ({
      broadcastId: b.id, position: b.stepPosition!, delayMinutes: b.delayMinutes!, subject: b.subject, designed: b.design !== null,
      lintStatus: b.lintStatus, sent, waiting, heldUntil: b.heldUntil?.toISOString() ?? null,
    })),
    reviewDigest: reviewDigest('automation_activate', {
      id: r.id, name: r.name, trigger: r.trigger_kind, groupId: r.trigger_group_id, fileId: r.trigger_file_id,
      steps: rows.map(({ b }) => ({ id: b.id, position: b.stepPosition, delay: b.delayMinutes, content: b.contentDigest })),
    }),
  };
}

export async function listAutomations(tx: Tx, tenantId: string): Promise<AutomationView[]> {
  const r = await tx.query<Raw>(`${SELECT} WHERE a.tenant_id = $1 ORDER BY a.created_at DESC, a.id`, [tenantId]);
  const out: AutomationView[] = [];
  for (const row of r.rows) out.push(await toView(tx, tenantId, row));
  return out;
}

export async function getAutomation(tx: Tx, tenantId: string, id: string, opts: { forUpdate?: boolean } = {}): Promise<AutomationView | null> {
  if (!UUID.test(id)) return null;
  if (opts.forUpdate) await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
  const r = await tx.query<Raw>(`${SELECT} WHERE a.tenant_id = $1 AND a.id = $2`, [tenantId, id]);
  return r.rows[0] ? toView(tx, tenantId, r.rows[0]) : null;
}

type TriggerInput = { kind: unknown; groupId: unknown; fileId: unknown };
async function checkTrigger(tx: Tx, tenantId: string, t: TriggerInput): Promise<{ kind: TriggerKind; groupId: string | null; fileId: string | null }> {
  if (t.kind === 'subscribed') return { kind: 'subscribed', groupId: null, fileId: null };
  if (t.kind === 'joined_group') {
    const ok = typeof t.groupId === 'string' && UUID.test(t.groupId) && ((await tx.query(
      `SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 AND owner_saved_at IS NOT NULL AND archived_at IS NULL`, [tenantId, t.groupId])).rowCount ?? 0) > 0;
    if (!ok) throw new AutomationError(400, 'automation_group_not_found');
    return { kind: 'joined_group', groupId: t.groupId as string, fileId: null };
  }
  if (t.kind === 'file_requested') {
    const ok = typeof t.fileId === 'string' && UUID.test(t.fileId) && ((await tx.query(
      `SELECT 1 FROM files WHERE tenant_id = $1 AND id = $2 AND status = 'active'`, [tenantId, t.fileId])).rowCount ?? 0) > 0;
    if (!ok) throw new AutomationError(400, 'automation_file_not_found');
    return { kind: 'file_requested', groupId: null, fileId: t.fileId as string };
  }
  throw new AutomationError(400, 'automation_trigger_invalid');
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

export async function createAutomation(tx: Tx, input: Actor & { name: unknown; trigger: TriggerInput }): Promise<AutomationView> {
  const name = cleanLabel(input.name);
  if (name === null) throw new AutomationError(400, 'automation_name_invalid');
  const t = await checkTrigger(tx, input.tenant.id, input.trigger);
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM automations WHERE tenant_id = $1`, [input.tenant.id]);
  if (Number(n.rows[0]!.n) >= MAX_AUTOMATIONS) throw new AutomationError(409, 'automation_limit', { max: MAX_AUTOMATIONS });
  const id = await withUniqueName(tx, async () => (await tx.query<{ id: string }>(
    `INSERT INTO automations (tenant_id, name, trigger_kind, trigger_group_id, trigger_file_id, created_by, created_at, updated_at)
     VALUES ($1,$2,$3::automation_trigger,$4,$5,$6,$7,$7) RETURNING id`,
    [input.tenant.id, name, t.kind, t.groupId, t.fileId, input.userId, input.at])).rows[0]!.id);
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

export async function updateAutomation(tx: Tx, input: Actor & { id: string; name?: unknown; trigger?: TriggerInput }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const name = input.name === undefined ? a.name : cleanLabel(input.name);
  if (name === null) throw new AutomationError(400, 'automation_name_invalid');
  const t = input.trigger === undefined ? { kind: a.trigger.kind, groupId: a.trigger.groupId, fileId: a.trigger.fileId } : await checkTrigger(tx, input.tenant.id, input.trigger);
  // After it has run, a new trigger would re-count everyone by a different event: people would get a sequence twice or never.
  if (a.activatedAt !== null && (t.kind !== a.trigger.kind || t.groupId !== a.trigger.groupId || t.fileId !== a.trigger.fileId)) {
    throw new AutomationError(409, 'automation_trigger_fixed');
  }
  await withUniqueName(tx, () => tx.query(
    `UPDATE automations SET name = $3, trigger_kind = $4::automation_trigger, trigger_group_id = $5, trigger_file_id = $6, updated_at = $7 WHERE tenant_id = $1 AND id = $2`,
    [input.tenant.id, input.id, name, t.kind, t.groupId, t.fileId, input.at]));
  await log(tx, input, input.id, 'automation.changed', { what: 'details' });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

/** Add a message at the end. Its words are then edited in the ordinary composer (`PATCH /api/broadcasts/:id`). */
export async function addStep(
  tx: Tx, input: Actor & { id: string; delayMinutes: unknown; subject: string; bodyText: string; design?: unknown; platformMailDomain: string },
): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  if (a.steps.length >= MAX_STEPS) throw new AutomationError(409, 'automation_steps_limit', { max: MAX_STEPS });
  const delay = delayOf(input.delayMinutes);
  const draft = await createDraft(tx, {
    tenant: input.tenant, subject: input.subject, bodyText: input.bodyText, createdBy: input.userId,
    platformMailDomain: input.platformMailDomain, ...(input.design === undefined ? {} : { design: input.design }),
  });
  await tx.query(`UPDATE broadcasts SET automation_id = $3, step_position = $4, delay_minutes = $5, step_since = $6 WHERE tenant_id = $1 AND id = $2`,
    [input.tenant.id, draft.id, input.id, Math.max(0, ...a.steps.map((s) => s.position)) + 1, delay, input.at]);
  await log(tx, input, input.id, 'automation.changed', { what: 'step_added' });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

export async function setStepDelay(tx: Tx, input: Actor & { id: string; broadcastId: string; delayMinutes: unknown }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  if (!a.steps.some((s) => s.broadcastId === input.broadcastId)) throw new AutomationError(404, 'not_found');
  await tx.query(`UPDATE broadcasts SET delay_minutes = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, input.broadcastId, delayOf(input.delayMinutes)]);
  await log(tx, input, input.id, 'automation.changed', { what: 'step_delay' });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

export async function removeStep(tx: Tx, input: Actor & { id: string; broadcastId: string }): Promise<AutomationView> {
  const a = await editable(tx, input.tenant.id, input.id);
  const step = a.steps.find((s) => s.broadcastId === input.broadcastId);
  if (!step) throw new AutomationError(404, 'not_found');
  // A step that reached people is evidence of what they were sent.
  if (step.sent > 0) throw new AutomationError(409, 'automation_step_has_history', { sent: step.sent });
  await tx.query(`DELETE FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND automation_id = $3 AND status = 'draft'`, [input.tenant.id, input.broadcastId, input.id]);
  // Close the gap, one row at a time in order: the position is unique, and it is capped at the number of messages allowed.
  for (const later of a.steps.filter((s) => s.position > step.position).sort((x, y) => x.position - y.position)) {
    await tx.query(`UPDATE broadcasts SET step_position = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, later.broadcastId, later.position - 1]);
  }
  await log(tx, input, input.id, 'automation.changed', { what: 'step_removed' });
  return (await getAutomation(tx, input.tenant.id, input.id))!;
}

export type StepProblem = { broadcastId: string; position: number; reason: 'lint_blocking' | 'warnings_not_acknowledged' | 'labelling_incomplete'; findings: LintFinding[] };
export type ActivateOutcome =
  | { ok: true; automation: AutomationView }
  | { ok: false; reason: 'content_changed' | 'no_steps' | 'trigger_unusable' | 'trigger_busy' }
  | { ok: false; reason: 'steps_refused'; problems: StepProblem[] };

/** The send gate, for a sequence. A refusal is a RETURN VALUE so its audit row and the stored lint commit with it. */
export async function activateAutomation(
  tx: Tx, input: Actor & { id: string; reviewDigest: string; acknowledgeWarnings: boolean; config: ComposeConfig },
): Promise<ActivateOutcome> {
  const tenantId = input.tenant.id;
  if (UUID.test(input.id)) {
    // Everything the digest covers is locked BEFORE it is computed: an edit in another tab waits, or is seen here.
    await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, input.id]);
    await tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND automation_id = $2 ORDER BY step_position FOR UPDATE`, [tenantId, input.id]);
    // The sender details are part of the digest too (after the messages, the order every other path takes them in).
    await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE`, [tenantId]);
  }
  const a = await getAutomation(tx, tenantId, input.id);
  if (!a) throw new AutomationError(404, 'not_found');
  if (a.status === 'active') return { ok: true, automation: a };
  const refuse = async (o: Extract<ActivateOutcome, { ok: false }>): Promise<ActivateOutcome> => { await log(tx, input, input.id, 'automation.refused', { reason: o.reason }); return o; };
  if (!digestMatches(input.reviewDigest, a.reviewDigest)) return refuse({ ok: false, reason: 'content_changed' });
  if (a.steps.length === 0) return refuse({ ok: false, reason: 'no_steps' });
  try { await checkTrigger(tx, tenantId, { kind: a.trigger.kind, groupId: a.trigger.groupId, fileId: a.trigger.fileId }); }
  catch (err) { if (err instanceof AutomationError) return refuse({ ok: false, reason: 'trigger_unusable' }); throw err; }

  const problems: StepProblem[] = [];
  for (const s of a.steps) {
    const b = (await findBroadcast(tx, tenantId, s.broadcastId, { forUpdate: true }))!;
    const lint = await runLint(tx, input.tenant, b, input.config, input.at);
    const at = { broadcastId: s.broadcastId, position: s.position };
    if (!lint.sendable) problems.push({ ...at, reason: 'lint_blocking', findings: lint.blocking });
    else if (Object.values(lint.labelling).some((ok) => !ok)) problems.push({ ...at, reason: 'labelling_incomplete', findings: [] });
    else if (lint.warnings.length > 0 && !input.acknowledgeWarnings) problems.push({ ...at, reason: 'warnings_not_acknowledged', findings: lint.warnings });
  }
  if (problems.length > 0) return refuse({ ok: false, reason: 'steps_refused', problems });
  // Whoever a smart group's rule already matches is not new: they are dated at the first activation, and only later dates
  // enrol. When a scheduled send holds the group still that cannot be done now, and doing it later would mail them all.
  if (a.trigger.groupId !== null
    && await refreshSmartGroup(tx, tenantId, a.trigger.groupId, input.at, a.activatedAt === null ? input.at : new Date(a.activatedAt)) === 'busy') {
    return refuse({ ok: false, reason: 'trigger_busy' });
  }
  // People who were waiting when it was switched off, and for whom the moment has passed.
  await tx.query(
    `UPDATE broadcast_recipients br SET status = 'skipped', skip_reason = 'automation_too_late'
       FROM broadcasts b WHERE b.tenant_id = br.tenant_id AND b.id = br.broadcast_id AND b.tenant_id = $1 AND b.automation_id = $2
        AND br.status = 'queued' AND br.queued_at < $3::timestamptz - make_interval(days => $4::int)`, [tenantId, input.id, input.at, LATE_DAYS]);

  await tx.query(
    `UPDATE broadcasts SET status = 'sending', lint_warnings_acknowledged = true, send_locked_at = NULL, approved_identity = ${LIVE_IDENTITY_SQL},
            materialized_at = coalesce(materialized_at, $3), started_at = coalesce(started_at, $3)
      WHERE tenant_id = $1 AND automation_id = $2 AND status = 'draft'`, [tenantId, input.id, input.at]);
  await tx.query(`UPDATE automations SET status = 'active', activated_at = coalesce(activated_at, $3), updated_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, input.id, input.at]);
  await tx.query(`UPDATE tenants SET has_active_automations = true WHERE id = $1`, [tenantId]);
  await log(tx, input, input.id, 'automation.activated', { steps: a.steps.length, warningsAcknowledged: input.acknowledgeWarnings });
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
  const sent = a.steps.reduce((n, s) => n + s.sent, 0);
  if (sent > 0) throw new AutomationError(409, 'automation_has_history', { sent });
  await tx.query(`DELETE FROM automations WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, input.id]);
  await log(tx, input, input.id, 'automation.deleted', {});
}

const log = (tx: Tx, a: Actor, id: string, action: 'automation.created' | 'automation.changed' | 'automation.activated' | 'automation.refused' | 'automation.deleted', detail: Record<string, unknown>): Promise<unknown> =>
  audit(tx, { tenantId: a.tenant.id, action, decision: action === 'automation.refused' ? 'denied' : 'accepted', actorType: 'user', actorUserId: a.userId,
    subjectType: 'automation', subjectId: id, at: a.at, detail });

// ---- the sweep ---------------------------------------------------------------------------------

/** When each person's clock started: one row per subscriber. `$3` is the trigger's group or file. */
const EVENTS: Record<TriggerKind, string> = {
  subscribed: `SELECT s.id AS subscriber_id, s.activated_at AS at FROM subscribers s WHERE s.tenant_id = $1 AND $3::uuid IS NULL AND s.activated_at > $4`,
  // An imported person is in the group before they have confirmed; their clock starts when they can first be written to.
  joined_group: `SELECT gm.subscriber_id, greatest(gm.added_at, s.activated_at) AS at FROM group_members gm JOIN subscribers s ON s.tenant_id = gm.tenant_id AND s.id = gm.subscriber_id
     WHERE gm.tenant_id = $1 AND gm.group_id = $3::uuid AND greatest(gm.added_at, s.activated_at) > $4`,
  file_requested: `SELECT s.id AS subscriber_id, min(fr.created_at) AS at FROM file_requests fr JOIN subscribers s ON s.tenant_id = fr.tenant_id AND s.email = fr.requester_email
     WHERE fr.tenant_id = $1 AND fr.file_id = $3::uuid AND fr.state = 'granted' AND fr.created_at > $4 GROUP BY s.id`,
};

/** Enrol everyone due, for one tenant. Idempotent. Returns the steps that now have somebody waiting. */
export async function enrolDue(tx: Tx, queue: Queue, tenantId: string, at: Date, billingEnabled: boolean): Promise<number> {
  const active = await tx.query<{ id: string; trigger_kind: TriggerKind; ref: string | null; activated_at: Date }>(
    `SELECT id, trigger_kind::text AS trigger_kind, coalesce(trigger_group_id, trigger_file_id) AS ref, activated_at
       FROM automations WHERE tenant_id = $1 AND status = 'active' ORDER BY id FOR SHARE`, [tenantId]);
  if (active.rows.length === 0) return 0;
  // The groups a part of a message is shown to, as well: who sees it is decided when each person's turn comes.
  // (A group held still by a waiting or paused mailing stays as that mailing was reviewed.)
  const shown = await tx.query<{ id: string }>(
    `SELECT DISTINCT b2 -> 'showTo' ->> 'groupId' AS id FROM broadcasts b, jsonb_array_elements(b.design -> 'blocks') b2
      WHERE b.tenant_id = $1 AND b.automation_id = ANY($2::uuid[]) AND b.design IS NOT NULL AND jsonb_typeof(b2 -> 'showTo') = 'object'`, [tenantId, active.rows.map((a) => a.id)]);
  // Groups before the quota lock, the order a broadcast being scheduled takes them in.
  for (const g of [...new Set(active.rows.filter((a) => a.trigger_kind === 'joined_group').map((a) => a.ref!).concat(shown.rows.map((x) => x.id)))].sort()) await refreshSmartGroup(tx, tenantId, g, at);
  let allowance = billingEnabled ? await automationAllowance(tx, tenantId) : 1_000_000;
  let total = 0;
  for (const a of active.rows) {
    const steps = await tx.query<{ id: string; delay_minutes: number; step_since: Date }>(
      `SELECT id, delay_minutes, step_since FROM broadcasts WHERE tenant_id = $1 AND automation_id = $2 AND status = 'sending' ORDER BY step_position`, [tenantId, a.id]);
    for (const step of steps.rows) {
      // The four conditions of a lawful send are stated here so a person who fails one is simply not selected; the
      // guard trigger on `broadcast_recipients` states them again, and is the one that makes them true.
      const r = allowance === 0 ? null : await tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, queued_at)
         SELECT $1, $5, s.id, $2
           FROM (${EVENTS[a.trigger_kind]}) e JOIN subscribers s ON s.tenant_id = $1 AND s.id = e.subscriber_id
          WHERE e.at + make_interval(mins => $6::int) <= $2 AND e.at + make_interval(mins => $6::int) > $2::timestamptz - make_interval(days => $7::int)
            AND s.status = 'ACTIVE' AND NOT s.is_test
            AND EXISTS (SELECT 1 FROM consent_records c WHERE c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
                           AND c.state = 'confirmed' AND c.revoked_at IS NULL AND c.trust_basis = 'dmarc_verified')
            AND NOT EXISTS (SELECT 1 FROM suppressions sup WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email AND (sup.permanent OR sup.expires_at > $2))
            AND NOT EXISTS (SELECT 1 FROM broadcast_recipients br WHERE br.broadcast_id = $5 AND br.subscriber_id = s.id)
          ORDER BY e.at, s.id LIMIT $8
         ON CONFLICT (broadcast_id, subscriber_id) DO NOTHING`,
        [tenantId, at, a.ref, new Date(Math.max(a.activated_at.getTime(), step.step_since.getTime())), step.id, step.delay_minutes, LATE_DAYS, allowance]);
      const added = r?.rowCount ?? 0;
      allowance -= added; total += added;
      if (added > 0) {
        await tx.query(
          `UPDATE broadcasts SET recipient_count = (SELECT count(*) FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2) WHERE tenant_id = $1 AND id = $2`, [tenantId, step.id]);
        await audit(tx, { tenantId, action: 'automation.enrolled', decision: 'accepted', actorType: 'system', broadcastId: step.id,
          subjectType: 'automation', subjectId: a.id, at, detail: { people: added } });
      }
      // Somebody new, or somebody who has been waiting since before a pause: one job per step at a time (the key), and the
      // job itself knows about windows, holds and batches.
      const waiting = await tx.query<{ since: Date | null; held: boolean }>(
        `SELECT min(br.queued_at) AS since, coalesce(max(b.held_until) > $3, false) AS held
           FROM broadcast_recipients br JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
          WHERE br.tenant_id = $1 AND br.broadcast_id = $2 AND br.status = 'queued' AND br.subscriber_is_active`, [tenantId, step.id, at]);
      const since = waiting.rows[0]?.since ?? null;
      if (since === null || waiting.rows[0]!.held) continue;
      const late = at.getTime() - since.getTime() > 3_600_000;
      if (added > 0 || late) {
        // `late` re-tries at most once an hour: a job lost to an outage is picked up, and a paced-out step is not hammered.
        await queue.enqueue(tx, { kind: 'send_broadcast', tenantId, payload: { broadcastId: step.id }, maxAttempts: 5,
          idempotencyKey: added > 0 ? `send_broadcast:${step.id}:auto` : `send_broadcast:${step.id}:auto:${Math.floor(at.getTime() / 3_600_000)}` });
      }
    }
  }
  return total;
}

/** One worker tick: every tenant with something switched on. One tenant's failure never stops the next. */
export async function sweepAutomations(
  db: Db, queue: Queue, at: Date, opts: { billingEnabled: boolean; onError: (tenantId: string, err: unknown) => void },
): Promise<void> {
  const tenants = await db.withSystem((tx) => tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE has_active_automations AND status = 'active' ORDER BY id`));
  for (const t of tenants.rows) {
    try { await db.withTenant(t.id, (tx) => enrolDue(tx, queue, t.id, at, opts.billingEnabled)); }
    catch (err) { opts.onError(t.id, err); }
  }
}
