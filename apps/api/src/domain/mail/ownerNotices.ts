/**
 * apps/api/src/domain/mail/ownerNotices.ts — which mails about their own business an owner gets, and the enqueueing of them.
 *
 * Two kinds. A MUST-KNOW is sent whatever the settings say: something the owner started has stopped or did not arrive, or
 * somebody else can now act in their name. Its functions take no setting. A NOTICE can be switched off, and its function reads
 * the switch itself, so no caller can forget to.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { parseTenantSettings, type TenantSettingsFields } from '../tenant/settings.ts';
import type { DashboardTemplateId, SendDashboardMailPayload } from './dashboardMail.ts';

const HOUR = 3_600_000;
/** More than a stray dead address: this many, and this share of the last day's sends. The breaker that stops sending sits above. */
export const TROUBLE = { minBounces: 5, bounceRate: 0.02, minComplaints: 2, quietMs: 7 * 24 * HOUR } as const;

type Owner = Pick<TenantRow, 'id' | 'ownerEmail' | 'displayName' | 'settings'>;

async function send(
  tx: Tx, queue: Queue, tenant: Owner, templateId: DashboardTemplateId, at: Date, key: string,
  detail: Partial<SendDashboardMailPayload>, delayMs = 0,
): Promise<void> {
  const payload: SendDashboardMailPayload = { templateId, to: tenant.ownerEmail, at: at.toISOString(), tenantId: tenant.id, tenantName: tenant.displayName, ...detail };
  await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId: tenant.id, payload, idempotencyKey: `${templateId}:${key}`, maxAttempts: 3, ...(delayMs ? { delayMs } : {}) });
}

const wants = (tenant: Owner, key: 'notifyDone' | 'notifyNewSubscribers' | 'notifyImport' | 'notifyTrouble'): boolean =>
  (parseTenantSettings(tenant.settings) as TenantSettingsFields)[key];

/** A send is over. Nobody reached, or messages the mail service refused, is a must-know; anything else is a notice. */
export async function noticeBroadcastOver(
  tx: Tx, queue: Queue, tenant: Owner, b: { id: string; subject: string }, n: { sent: number; failed: number; skipped: number }, at: Date,
): Promise<void> {
  if (n.sent === 0) return send(tx, queue, tenant, 'broadcast_failed_notice', at, b.id, { broadcastSubject: b.subject, sentCount: 0, count: n.failed, reason: n.failed > 0 ? 'refused' : 'nobody' });
  if (n.failed > 0) return send(tx, queue, tenant, 'broadcast_failed_notice', at, b.id, { broadcastSubject: b.subject, sentCount: n.sent, count: n.failed, reason: 'partly' });
  if (wants(tenant, 'notifyDone')) await send(tx, queue, tenant, 'broadcast_done_notice', at, b.id, { broadcastSubject: b.subject, sentCount: n.sent, count: n.skipped });
}

/** The mail provider kept refusing until the retries ran out, in the middle of a send. */
export const noticeBroadcastStuck = (tx: Tx, queue: Queue, tenant: Owner, b: { id: string; subject: string }, sent: number, at: Date): Promise<void> =>
  send(tx, queue, tenant, 'broadcast_failed_notice', at, b.id, { broadcastSubject: b.subject, sentCount: sent, reason: 'stuck' });

export const noticeAutomationPaused = (tx: Tx, queue: Queue, tenant: Owner, automationId: string, name: string, reason: string, at: Date): Promise<void> =>
  send(tx, queue, tenant, 'broadcast_paused_notice', at, `automation:${automationId}`, { broadcastSubject: name, automation: true, reason });

/** All sending of the business was stopped by the bounce and complaint limits. */
export const noticeSendingStopped = (
  tx: Tx, queue: Queue, tenant: Owner, v: { metric: string; mail: 'mailings' | 'other'; count: number; sends: number }, at: Date,
): Promise<void> =>
  send(tx, queue, tenant, 'trouble_notice', at, `stopped:${tenant.id}`, {
    reason: v.metric === 'complaint_rate' ? 'stopped_complaints' : 'stopped_bounces', count: v.count, sentCount: v.sends, automation: v.mail === 'other',
  });

/** Bounces or complaints above the ordinary, before anything is stopped. At most once a week. */
export async function noticeTrouble(
  tx: Tx, queue: Queue, tenant: Owner, m: { sends: number; hardBounces: number; complaints: number }, at: Date,
): Promise<void> {
  const reason = m.complaints >= TROUBLE.minComplaints ? 'complaints'
    : m.hardBounces >= TROUBLE.minBounces && m.hardBounces > m.sends * TROUBLE.bounceRate ? 'bounces' : null;
  if (reason === null || !wants(tenant, 'notifyTrouble')) return;
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`trouble_notice:${tenant.id}`]);
  const recent = await tx.query(
    `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'owner.notice_sent' AND detail ->> 'notice' = 'trouble' AND occurred_at > $2 LIMIT 1`,
    [tenant.id, new Date(at.getTime() - TROUBLE.quietMs)]);
  if (recent.rows.length > 0) return;
  await audit(tx, { tenantId: tenant.id, action: 'owner.notice_sent', decision: 'accepted', actorType: 'system', at, detail: { notice: 'trouble', reason } });
  await send(tx, queue, tenant, 'trouble_notice', at, `trouble:${tenant.id}`, { reason, count: reason === 'complaints' ? m.complaints : m.hardBounces, sentCount: m.sends });
}

export async function noticeImportDone(tx: Tx, queue: Queue, tenant: Owner, batchId: string, invited: number, at: Date): Promise<void> {
  if (wants(tenant, 'notifyImport')) await send(tx, queue, tenant, 'import_done_notice', at, batchId, { count: invited });
}

/** We approved the account, or it took a plan, while something waited for that. Once for the approval itself, whatever is run again. */
export async function noticeApproved(tx: Tx, queue: Queue, tenant: Owner, n: { approved: boolean; people: number; again: number }, at: Date): Promise<void> {
  if (n.people === 0 && n.again === 0) {
    if (!n.approved) return;
    const told = await tx.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'owner.notice_sent' AND detail ->> 'notice' = 'approved' LIMIT 1`, [tenant.id]);
    if (told.rows.length > 0) return;
  }
  await audit(tx, { tenantId: tenant.id, action: 'owner.notice_sent', decision: 'accepted', actorType: 'system', at, detail: { notice: 'approved', people: n.people, again: n.again } });
  await send(tx, queue, tenant, 'account_approved_notice', at, tenant.id, { peopleCount: n.people, count: n.again, reason: n.approved ? 'approved' : 'plan' });
}

/**
 * Somebody joined. One mail for each hour in which people joined, never one for each person: the job is keyed by the hour, runs
 * when the hour is over, and only then counts who joined in it.
 */
export async function noticeNewSubscriber(tx: Tx, queue: Queue, tenant: Owner, at: Date): Promise<void> {
  if (!wants(tenant, 'notifyNewSubscribers')) return;
  const from = Math.floor(at.getTime() / HOUR) * HOUR;
  await queue.enqueue(tx, {
    kind: 'new_subscribers_notice', tenantId: tenant.id, payload: { from: new Date(from).toISOString(), to: new Date(from + HOUR).toISOString() },
    idempotencyKey: `new_subscribers:${tenant.id}:${from}`, delayMs: from + HOUR - at.getTime() + 1000, maxAttempts: 3,
  });
}

/** The job above, when its hour is over. The switch is read again: it may have been turned off since. */
export async function sendNewSubscribers(tx: Tx, queue: Queue, tenant: Owner, from: Date, to: Date, at: Date): Promise<number> {
  if (!wants(tenant, 'notifyNewSubscribers')) return 0;
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND NOT is_test AND activated_at >= $2 AND activated_at < $3`, [tenant.id, from, to]);
  const n = Number(r.rows[0]?.n ?? '0');
  if (n > 0) await send(tx, queue, tenant, 'new_subscribers_notice', at, `${tenant.id}:${from.toISOString()}`, { count: n });
  return n;
}
