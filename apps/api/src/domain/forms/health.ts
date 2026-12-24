/**
 * apps/api/src/domain/forms/health.ts: a form whose mails are not wanted closes itself.
 *
 * People who asked for something answer. A list somebody else typed in does not: it stays silent, says "I did not ask",
 * bounces or complains. Looked at before every mail, so the next one is already not sent. The owner is told and may open the
 * form again; what came before that is not held against it twice. A form that closed still says how to join by mail.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { audit } from '../audit/log.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export type PauseReason = 'few_answers' | 'declines' | 'bounces' | 'complaints';
export const FORM_HEALTH = {
  /** Silence is judged only after a day: mail-only readers may open their mailbox in the evening. */
  silentAfterMs: 24 * 3_600_000, overDays: 30,
  fewAnswers: { atLeast: 50, below: 0.10 }, declines: { atLeast: 5, from: 0.10 }, bounces: { atLeast: 5, from: 0.10 }, complaints: { atLeast: 2, from: 0.005 },
} as const;
export type FormHealth = { mailed: number; settled: number; confirmed: number; declined: number; bounced: number; complained: number };

export function judge(h: FormHealth): PauseReason | null {
  const over = (n: number, rule: { atLeast: number; from: number }): boolean => n >= rule.atLeast && n >= rule.from * h.mailed;
  if (over(h.complained, FORM_HEALTH.complaints)) return 'complaints';
  if (over(h.bounced, FORM_HEALTH.bounces)) return 'bounces';
  if (over(h.declined, FORM_HEALTH.declines)) return 'declines';
  if (h.settled >= FORM_HEALTH.fewAnswers.atLeast && h.confirmed < FORM_HEALTH.fewAnswers.below * h.settled) return 'few_answers';
  return null;
}

export async function measureForm(tx: Tx, tenantId: string, formId: string, at: Date): Promise<FormHealth> {
  // An address that already bounced or complained was never mailed by a form, so a mark found on one here came afterwards.
  const r = (await tx.query<Record<keyof FormHealth, string>>(
    `SELECT count(*)::text AS mailed, count(*) FILTER (WHERE s.state <> 'mailed' OR s.mailed_at <= $4)::text AS settled,
            count(*) FILTER (WHERE s.state = 'confirmed')::text AS confirmed, count(*) FILTER (WHERE s.state = 'declined')::text AS declined,
            count(*) FILTER (WHERE s.state <> 'confirmed' AND x.reason = 'hard_bounce')::text AS bounced, count(*) FILTER (WHERE s.state <> 'confirmed' AND x.reason = 'complaint')::text AS complained
       FROM signup_form_submissions s JOIN signup_forms f ON f.tenant_id = s.tenant_id AND f.id = s.form_id
       LEFT JOIN suppressions x ON x.tenant_id = s.tenant_id AND x.email = s.email
      WHERE s.tenant_id = $1 AND s.form_id = $2 AND NOT s.is_test AND NOT s.already_member AND s.mailed_at > greatest($3::timestamptz, f.health_since)`,
    [tenantId, formId, new Date(at.getTime() - FORM_HEALTH.overDays * 86_400_000), new Date(at.getTime() - FORM_HEALTH.silentAfterMs)])).rows[0]!;
  return { mailed: +r.mailed, settled: +r.settled, confirmed: +r.confirmed, declined: +r.declined, bounced: +r.bounced, complained: +r.complained };
}

/** Closes the form when it has to, tells the owner and the operator, and says so to the caller. */
export async function closeIfUnwanted(tx: Tx, queue: Queue, tenant: TenantRow, formId: string, at: Date): Promise<boolean> {
  const health = await measureForm(tx, tenant.id, formId, at);
  const reason = judge(health);
  if (!reason) return false;
  const f = (await tx.query<{ name: string }>(
    `UPDATE signup_forms SET status = 'paused', paused_reason = $3, updated_at = $4 WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING name::text AS name`, [tenant.id, formId, reason, at])).rows[0];
  if (!f) return true;
  await audit(tx, { tenantId: tenant.id, action: 'signup_form.status_changed', decision: 'accepted', actorType: 'system', subjectType: 'signup_form', subjectId: formId, at, detail: { from: 'active', to: 'paused', reason, ...health } });
  await queue.enqueue(tx, {
    kind: 'send_dashboard_mail', tenantId: tenant.id, idempotencyKey: `form_paused:${formId}:${at.toISOString()}`, maxAttempts: 3,
    payload: { templateId: 'form_paused_notice', to: tenant.ownerEmail, at: at.toISOString(), tenantId: tenant.id, tenantName: tenant.displayName, formName: f.name, reason },
  });
  await raiseOperatorAlert(tx, queue, { class: 'forms.auto_paused', tenantId: tenant.id, subject: `a sign-up form of tenant ${tenant.slug} closed itself: ${reason}`, detail: { formId, reason, ...health }, dedupeScope: `form:${formId}` }, at, 3_600);
  return true;
}
