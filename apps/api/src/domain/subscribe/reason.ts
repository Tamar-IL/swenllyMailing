/**
 * apps/api/src/domain/subscribe/reason.ts — why somebody left, when they chose to say.
 *
 * The question is asked only in the mail that says the removal is already done, and the answer is read only for a person who
 * is already removed. So nothing here can delay, condition or undo a removal: there is no path from this file to a
 * subscriber's status, a consent record or an outgoing mail. A reply that is also a command ("הסר", "הצטרפות") was already
 * handled as that command and never gets here.
 */
import type { Tx } from '../../db/pool.ts';
import { normalizeReply } from '../../lib/hebrew.ts';
import { audit } from '../audit/log.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { parseTenantSettings } from '../tenant/settings.ts';

export const REASONS = ['too_many', 'not_relevant', 'did_not_ask', 'other'] as const;
export type UnsubscribeReason = (typeof REASONS)[number];
export const REASON_WINDOW_DAYS = 30;

/** The whole reply, reduced to letters and digits: the number from the mail, or its words. A closed set, like every reply here. */
const ANSWERS: ReadonlyMap<string, UnsubscribeReason> = new Map([
  ['1', 'too_many'], ['יותרמדיהודעות', 'too_many'], ['יותרמדי', 'too_many'], ['הרבה', 'too_many'], ['הרבהמדי', 'too_many'],
  ['2', 'not_relevant'], ['התוכןלאמתאיםלי', 'not_relevant'], ['לאמתאים', 'not_relevant'], ['לאמתאיםלי', 'not_relevant'], ['לאמעניין', 'not_relevant'], ['לארלוונטי', 'not_relevant'],
  ['3', 'did_not_ask'], ['לאביקשתילהצטרף', 'did_not_ask'], ['לאביקשתי', 'did_not_ask'], ['לאנרשמתי', 'did_not_ask'],
  ['4', 'other'], ['סיבהאחרת', 'other'], ['אחר', 'other'],
]);

export const readReason = (body: string): UnsubscribeReason | null => ANSWERS.get(normalizeReply(body)) ?? null;

/** `true` when the message was an answer and was counted. The latest answer wins; one person counts once. */
export async function recordReason(
  tx: Tx, input: { tenant: TenantRow; verifiedFrom: string; body: string; inboundMessageId: string; at: Date },
): Promise<boolean> {
  if (!parseTenantSettings(input.tenant.settings).askReason) return false;
  const reason = readReason(input.body);
  if (reason === null) return false;
  const since = new Date(input.at.getTime() - REASON_WINDOW_DAYS * 86_400_000);
  const s = await tx.query<{ id: string }>(
    `SELECT id FROM subscribers WHERE tenant_id = $1 AND email = $2::citext AND status = 'UNSUBSCRIBED' AND unsubscribed_at >= $3 AND NOT is_test`,
    [input.tenant.id, input.verifiedFrom, since]);
  const id = s.rows[0]?.id;
  if (!id) return false;
  await tx.query(
    `INSERT INTO unsubscribe_reasons (tenant_id, subscriber_id, reason, at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, subscriber_id) DO UPDATE SET reason = excluded.reason, at = excluded.at`, [input.tenant.id, id, reason, input.at]);
  await audit(tx, { tenantId: input.tenant.id, action: 'unsubscribe.reason_recorded', decision: 'accepted', actorType: 'inbound',
    subscriberId: id, inboundMessageId: input.inboundMessageId, at: input.at, detail: { reason } });
  return true;
}

/** Both days included, as the other numbers of a report (`domain/reports/service.ts`). */
export async function countReasons(tx: Tx, tenantId: string, period: { from: string; to: string }): Promise<{ reason: UnsubscribeReason; count: number }[]> {
  const r = await tx.query<{ reason: UnsubscribeReason; n: string }>(
    `SELECT reason, count(*)::text AS n FROM unsubscribe_reasons WHERE tenant_id = $1
        AND at >= (($2::date)::timestamp AT TIME ZONE 'Asia/Jerusalem') AND at < ((($3::date) + 1)::timestamp AT TIME ZONE 'Asia/Jerusalem') GROUP BY reason`, [tenantId, period.from, period.to]);
  const of = new Map(r.rows.map((x) => [x.reason, Number(x.n)]));
  return REASONS.map((reason) => ({ reason, count: of.get(reason) ?? 0 }));
}
