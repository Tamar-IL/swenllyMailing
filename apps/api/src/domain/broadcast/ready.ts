/**
 * apps/api/src/domain/broadcast/ready.ts — "ready for your approval": an editor hands a draft over, an owner sends it or gives
 * it back with a note.
 *
 * It asks and it permits nothing: the send gate never reads `ready_at`, and the owner reviews the same digest as always. Any
 * change of the content or the audience clears it in the database (0432), so what the owner opens is what was called ready.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import type { SendDashboardMailPayload } from '../mail/dashboardMail.ts';
import { stripAdvertisingLabel } from '../templates/templatesPure.ts';
import { WRITES_CAMPAIGNS_SQL } from '../team/roles.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';

export const RETURN_NOTE_MAX = 500;
/** Mails to owners. The bell always shows it; a draft that goes back and forth does not fill a mailbox. */
export const READY_MAIL = { perDraftEveryMs: 3_600_000, perDay: 20 } as const;

type Row = { status: string; subject: string; body_text: string; content_version: number; unfinished_count: number | null; ready_at: Date | null; ready_by: string | null };
export type ReadyOutcome = 'ok' | 'not_found' | 'not_draft' | 'content_changed' | 'draft_unfinished';
export type ReturnOutcome = 'ok' | 'not_found' | 'not_ready';

const lock = async (tx: Tx, tenantId: string, id: string): Promise<Row | undefined> => (await tx.query<Row>(
  `SELECT status::text AS status, subject, body_text, content_version, unfinished_count, ready_at, ready_by FROM broadcasts
    WHERE tenant_id = $1 AND id = $2 AND automation_id IS NULL AND NOT is_self_test FOR UPDATE`, [tenantId, id])).rows[0];

const nameOf = async (tx: Tx, userId: string): Promise<string> =>
  (await tx.query<{ n: string }>(`SELECT coalesce(nullif(btrim(display_name), ''), email::text) AS n FROM users WHERE id = $1`, [userId])).rows[0]?.n ?? '';

type Input = { tenant: Pick<TenantRow, 'id' | 'displayName' | 'ownerEmail'>; broadcastId: string; userId: string; at: Date };

async function mail(tx: Tx, queue: Queue, w: Input, to: string, p: Pick<SendDashboardMailPayload, 'templateId' | 'broadcastSubject' | 'who' | 'note'>): Promise<void> {
  const payload: SendDashboardMailPayload = { ...p, to, at: w.at.toISOString(), tenantId: w.tenant.id, tenantName: w.tenant.displayName };
  await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId: w.tenant.id, payload, maxAttempts: 3 });
}

/** `contentVersion`: what the person had in front of them. Saying it again about the same words changes nothing. */
export async function markReady(tx: Tx, queue: Queue, w: Input & { contentVersion: number }): Promise<ReadyOutcome> {
  const b = await lock(tx, w.tenant.id, w.broadcastId);
  if (!b) return 'not_found';
  if (b.status !== 'draft') return 'not_draft';
  if (b.content_version !== w.contentVersion) return 'content_changed';
  const subject = stripAdvertisingLabel(b.subject);
  if (subject === '' || b.body_text.trim() === '' || b.unfinished_count !== null) return 'draft_unfinished';
  if (b.ready_at !== null) return 'ok';
  await tx.query(
    `UPDATE broadcasts SET ready_at = $3, ready_by = $4, returned_at = NULL, returned_by = NULL, return_note = NULL WHERE tenant_id = $1 AND id = $2`,
    [w.tenant.id, w.broadcastId, w.at, w.userId]);
  const told = (await tx.query<{ here: string; day: string }>(
    `SELECT count(*) FILTER (WHERE broadcast_id = $2 AND occurred_at > $3)::text AS here, count(*)::text AS day
       FROM audit_log WHERE tenant_id = $1 AND action = 'broadcast.ready' AND detail ->> 'mailed' = 'true' AND occurred_at > $4`,
    [w.tenant.id, w.broadcastId, new Date(w.at.getTime() - READY_MAIL.perDraftEveryMs), new Date(w.at.getTime() - 86_400_000)])).rows[0]!;
  const mailed = told.here === '0' && Number(told.day) < READY_MAIL.perDay;
  await audit(tx, { tenantId: w.tenant.id, action: 'broadcast.ready', decision: 'accepted', actorType: 'user', actorUserId: w.userId, broadcastId: w.broadcastId, at: w.at,
    detail: { contentVersion: b.content_version, mailed } });
  if (!mailed) return 'ok';
  const owners = await tx.query<{ email: string }>(
    `SELECT u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.role = 'owner' AND u.status = 'active' AND m.user_id <> $2`, [w.tenant.id, w.userId]);
  const who = await nameOf(tx, w.userId);
  for (const o of owners.rows) await mail(tx, queue, w, o.email, { templateId: 'draft_ready_notice', broadcastSubject: subject, who });
  return 'ok';
}

/** The owner gives it back. Whoever called it ready hears of it with the note, if they are still in the team and still write mailings. */
export async function returnDraft(tx: Tx, queue: Queue, w: Input & { note: string }): Promise<ReturnOutcome> {
  const b = await lock(tx, w.tenant.id, w.broadcastId);
  if (!b) return 'not_found';
  if (b.status !== 'draft' || b.ready_at === null) return 'not_ready';
  await tx.query(
    `UPDATE broadcasts SET ready_at = NULL, ready_by = NULL, returned_at = $3, returned_by = $4, return_note = $5 WHERE tenant_id = $1 AND id = $2`,
    [w.tenant.id, w.broadcastId, w.at, w.userId, w.note === '' ? null : w.note]);
  await audit(tx, { tenantId: w.tenant.id, action: 'broadcast.returned', decision: 'accepted', actorType: 'user', actorUserId: w.userId, broadcastId: w.broadcastId, at: w.at,
    detail: { hasNote: w.note !== '' } });
  const to = b.ready_by === null || b.ready_by === w.userId ? undefined : (await tx.query<{ email: string }>(
    `SELECT u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2 AND u.status = 'active' AND ${WRITES_CAMPAIGNS_SQL}`,
    [w.tenant.id, b.ready_by])).rows[0];
  if (to) await mail(tx, queue, w, to.email, { templateId: 'draft_returned_notice', broadcastSubject: stripAdvertisingLabel(b.subject), who: await nameOf(tx, w.userId), note: w.note });
  return 'ok';
}

export type Handover = { ready: { at: string; by: string | null } | null; returned: { at: string; by: string | null; note: string | null } | null };

/** What the composer shows about it. */
export async function handoverOf(tx: Tx, tenantId: string, id: string): Promise<Handover> {
  const r = (await tx.query<{ ready_at: Date | null; returned_at: Date | null; return_note: string | null; rb: string | null; tb: string | null }>(
    `SELECT b.ready_at, b.returned_at, b.return_note,
            coalesce(nullif(btrim(r.display_name), ''), r.email::text) AS rb, coalesce(nullif(btrim(o.display_name), ''), o.email::text) AS tb
       FROM broadcasts b LEFT JOIN users r ON r.id = b.ready_by LEFT JOIN users o ON o.id = b.returned_by
      WHERE b.tenant_id = $1 AND b.id = $2 AND b.status = 'draft'`, [tenantId, id])).rows[0];
  return {
    ready: r?.ready_at ? { at: r.ready_at.toISOString(), by: r.rb } : null,
    returned: r?.returned_at ? { at: r.returned_at.toISOString(), by: r.tb, note: r.return_note } : null,
  };
}
