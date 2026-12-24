/**
 * apps/api/src/domain/publicapi/invites.ts — how many people a program may write to, and when it has to stop.
 *
 * A key writes to whoever its holder names, as a public form does, so both spend one daily allowance of the account
 * (`forms/limits.ts`): it starts low and grows with people who really answered "yes". And both are judged by one rule
 * (`forms/health.ts`): people who asked for something answer; a list from somewhere else stays silent, objects, bounces or
 * complains. Looked at before every invitation, so the next one is already not sent. Only the owner can switch it on again.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { raiseOperatorAlert } from '../alerts/alerts.ts';
import { audit } from '../audit/log.ts';
import { FORM_HEALTH, judge, type FormHealth, type PauseReason } from '../forms/health.ts';
import { accountPlace, takeAccountPlace, type AccountPlace } from '../forms/limits.ts';
import type { SendDashboardMailPayload } from '../mail/dashboardMail.ts';

/** The owner and the operator hear about it when this much of the day is used, once a day. */
const NEAR = 0.8;
const DAY_S = 86_400;

async function tell(tx: Tx, queue: Queue, tenantId: string, reason: string, at: Date, onceKey: string): Promise<void> {
  const owner = (await tx.query<{ to: string }>(`SELECT owner_email::text AS to FROM tenants WHERE id = $1`, [tenantId])).rows[0]!;
  const mail: SendDashboardMailPayload = { templateId: 'api_invites_notice', to: owner.to, at: at.toISOString(), reason, tenantId };
  await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId, payload: mail as unknown as Record<string, unknown>, idempotencyKey: onceKey, maxAttempts: 3 });
}

/** System transaction of its own: the attempt counts whatever becomes of it. */
export async function takeInvitePlace(tx: Tx, queue: Queue, tenantId: string, at: Date): Promise<AccountPlace> {
  const place = await takeAccountPlace(tx, tenantId, at);
  if (place.used >= place.room * NEAR) {
    await tell(tx, queue, tenantId, 'near_limit', at, `window-invites-near:${tenantId}:${at.toISOString().slice(0, 10)}`);
    await raiseOperatorAlert(tx, queue, { class: 'api.invites_near_limit', tenantId, subject: `tenant ${tenantId} is near its daily confirmation mails`, detail: { used: place.used, room: place.room } }, at, DAY_S);
  }
  return place;
}

async function measure(tx: Tx, tenantId: string, at: Date, since: Date | null): Promise<FormHealth> {
  const r = (await tx.query<Record<keyof FormHealth, string>>(
    `SELECT coalesce(sum(invites_sent), 0)::text AS mailed,
            coalesce(sum(invites_sent) FILTER (WHERE committed_at <= $3 OR confirmed + declined + not_requested + bounces + complaints > 0), 0)::text AS settled,
            coalesce(sum(confirmed), 0)::text AS confirmed, coalesce(sum(declined + not_requested), 0)::text AS declined,
            coalesce(sum(bounces), 0)::text AS bounced, coalesce(sum(complaints), 0)::text AS complained
       FROM import_batches WHERE tenant_id = $1 AND via_api AND committed_at > greatest($2::timestamptz, $4::timestamptz)`,
    [tenantId, new Date(at.getTime() - FORM_HEALTH.overDays * 86_400_000), new Date(at.getTime() - FORM_HEALTH.silentAfterMs), since])).rows[0]!;
  return { mailed: +r.mailed, settled: +r.settled, confirmed: +r.confirmed, declined: +r.declined, bounced: +r.bounced, complained: +r.complained };
}

/** Whether the account's keys may invite now. Stops them when they must not, in the caller's transaction, which has to commit. */
export async function invitesOpen(tx: Tx, queue: Queue, tenantId: string, at: Date): Promise<boolean> {
  const now = (await tx.query<{ paused: boolean; health_since: Date | null }>(`SELECT paused_at IS NOT NULL AS paused, health_since FROM api_invites WHERE tenant_id = $1`, [tenantId])).rows[0];
  if (now?.paused) return false;
  const health = await measure(tx, tenantId, at, now?.health_since ?? null), reason = judge(health);
  if (!reason) return true;
  const mine = await tx.query(
    `INSERT INTO api_invites (tenant_id, paused_at, paused_reason) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO UPDATE SET paused_at = $2, paused_reason = $3 WHERE api_invites.paused_at IS NULL`, [tenantId, at, reason]);
  // Two requests at once: one of them pauses and tells.
  if (mine.rowCount === 0) return false;
  await audit(tx, { tenantId, action: 'api_invites.paused', decision: 'accepted', actorType: 'system', at, detail: { reason, ...health } });
  await tell(tx, queue, tenantId, reason, at, `window-invites-paused:${tenantId}:${at.toISOString()}`);
  await raiseOperatorAlert(tx, queue, { class: 'api.invites_paused', tenantId, subject: `invitations by API stopped for tenant ${tenantId}: ${reason}`, detail: { reason, ...health } }, at, 3_600);
  return false;
}

export type InvitesView = { pausedAt: string | null; pausedReason: PauseReason | null; usedToday: number; roomToday: number };
/** `system` reads the counters, `own` the account's row. */
export async function readInvites(own: Tx, system: Tx, tenantId: string, at: Date): Promise<InvitesView> {
  const p = (await own.query<{ paused_at: Date | null; paused_reason: PauseReason | null }>(`SELECT paused_at, paused_reason FROM api_invites WHERE tenant_id = $1`, [tenantId])).rows[0];
  const place = await accountPlace(system, tenantId, at);
  return { pausedAt: p?.paused_at?.toISOString() ?? null, pausedReason: p?.paused_reason ?? null, usedToday: Math.min(place.used, place.room), roomToday: place.room };
}

export async function resumeInvites(tx: Tx, input: { tenantId: string; userId: string; at: Date }): Promise<boolean> {
  const r = await tx.query(`UPDATE api_invites SET paused_at = NULL, paused_reason = NULL, health_since = $2 WHERE tenant_id = $1 AND paused_at IS NOT NULL`, [input.tenantId, input.at]);
  if (r.rowCount === 0) return false;
  await audit(tx, { tenantId: input.tenantId, action: 'api_invites.resumed', decision: 'granted', actorType: 'user', actorUserId: input.userId, at: input.at, detail: {} });
  return true;
}
