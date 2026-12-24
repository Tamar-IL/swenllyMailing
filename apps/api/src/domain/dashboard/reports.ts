/**
 * apps/api/src/domain/dashboard/reports.ts — how the list grows, and how messages compare.
 *
 * Facts we have, not estimates: joined, left, handed over, bounced, complained, and file requests. There is no open
 * or click rate, because filtered mail blocks the pixel and any number would be false. `fileRequests` is the honest
 * signal of interest this audience does give: people who asked for a file within a week of getting the message.
 */
import type { Tx } from '../../db/pool.ts';
import { countReasons, type UnsubscribeReason } from '../subscribe/reason.ts';
import { parseTenantSettings } from '../tenant/settings.ts';
import { HANDED_OVER_SQL } from '../broadcast/received.ts';

export type GrowthMonth = { month: string; joined: number; left: number; bounced: number };
export type BroadcastResult = {
  id: string; subject: string; at: string | null; sent: number; bounced: number; complained: number; unsubscribed: number; fileRequests: number;
};
export type Reports = { active: number; months: GrowthMonth[]; broadcasts: BroadcastResult[]; automations: (BroadcastResult & { automation: string; position: number })[];
  /** Why people left, in the last 12 months: only those who chose to answer. `asking` = the question is switched on now. */
  reasons: { asking: boolean; counts: { reason: UnsubscribeReason; count: number }[] } };

const WEEK = `interval '7 days'`;
/** Per recipient set, one row: shared by the comparison and the two halves of an A/B test. */
const RESULT = `
  count(*) FILTER (WHERE br.status IN ${HANDED_OVER_SQL})::text AS sent,
  count(*) FILTER (WHERE br.status = 'bounced')::text AS bounced,
  count(*) FILTER (WHERE br.status = 'complained')::text AS complained,
  count(*) FILTER (WHERE s.status = 'UNSUBSCRIBED' AND s.unsubscribed_at >= br.sent_at AND s.unsubscribed_at < br.sent_at + ${WEEK})::text AS unsubscribed,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM file_requests fr WHERE fr.tenant_id = br.tenant_id AND fr.requester_email = br.email
                      AND fr.state = 'granted' AND fr.created_at >= br.sent_at AND fr.created_at < br.sent_at + ${WEEK}))::text AS file_requests`;
type Row = { id: string; subject: string; at: Date | null; sent: string; bounced: string; complained: string; unsubscribed: string; file_requests: string };
const numbers = (r: Row) => ({ sent: Number(r.sent), bounced: Number(r.bounced), complained: Number(r.complained), unsubscribed: Number(r.unsubscribed), fileRequests: Number(r.file_requests) });
const result = (r: Row): BroadcastResult => ({ id: r.id, subject: r.subject, at: r.at?.toISOString() ?? null, ...numbers(r) });

const monthOf = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' });
/** The last `n` calendar months in Israel, oldest first, the current one included. */
export function monthsBack(now: Date, n: number): string[] {
  const [y, m] = monthOf.format(now).split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)); return d.toISOString().slice(0, 7); });
}

export async function readReports(tx: Tx, tenantId: string, now: Date, months = 12): Promise<Reports> {
  const keys = monthsBack(now, months);
  const bucket = (col: string): string => `to_char(${col} AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM')`;
  const g = await tx.query<{ kind: 'joined' | 'left' | 'bounced'; month: string; n: string }>(
    ['activated_at:joined', 'unsubscribed_at:left', 'bounced_at:bounced'].map((x) => {
      const [col, kind] = x.split(':') as [string, string];
      return `SELECT '${kind}' AS kind, ${bucket(col)} AS month, count(*)::text AS n FROM subscribers
               WHERE tenant_id = $1 AND NOT is_test AND ${col} IS NOT NULL AND ${bucket(col)} >= $2 GROUP BY 2`;
    }).join(' UNION ALL '), [tenantId, keys[0]]);
  const active = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'ACTIVE' AND NOT is_test`, [tenantId]);
  const at = (kind: string, month: string): number => Number(g.rows.find((r) => r.kind === kind && r.month === month)?.n ?? 0);

  const b = await tx.query<Row>(
    `WITH page AS (SELECT id, tenant_id, subject, started_at FROM broadcasts
                    WHERE tenant_id = $1 AND automation_id IS NULL AND NOT is_self_test AND started_at IS NOT NULL ORDER BY started_at DESC LIMIT 20)
     SELECT p.id, p.subject, p.started_at AS at, ${RESULT}
       FROM page p JOIN broadcast_recipients br ON br.tenant_id = p.tenant_id AND br.broadcast_id = p.id
       JOIN subscribers s ON s.tenant_id = br.tenant_id AND s.id = br.subscriber_id
      GROUP BY p.id, p.subject, p.started_at ORDER BY p.started_at DESC`, [tenantId]);
  const a = await tx.query<Row & { automation: string; position: number }>(
    `SELECT b.id, b.subject, max(br.sent_at) AS at, a.name::text AS automation, b.step_position AS position, ${RESULT}
       FROM broadcasts b JOIN automations a ON a.tenant_id = b.tenant_id AND a.id = b.automation_id
       JOIN broadcast_recipients br ON br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
       JOIN subscribers s ON s.tenant_id = br.tenant_id AND s.id = br.subscriber_id
      WHERE b.tenant_id = $1 GROUP BY b.id, b.subject, a.id, a.name, b.step_position ORDER BY a.name, b.step_position LIMIT 100`, [tenantId]);

  const asking = await tx.query<{ settings: Record<string, unknown> }>(`SELECT settings FROM tenants WHERE id = $1`, [tenantId]);
  const since = new Date(now); since.setUTCFullYear(since.getUTCFullYear() - 1);

  return {
    reasons: { asking: parseTenantSettings(asking.rows[0]?.settings).askReason, counts: await countReasons(tx, tenantId, since) },
    active: Number(active.rows[0]!.n),
    months: keys.map((month) => ({ month, joined: at('joined', month), left: at('left', month), bounced: at('bounced', month) })),
    broadcasts: b.rows.map(result),
    automations: a.rows.map((r) => ({ ...result(r), automation: r.automation, position: r.position })),
  };
}

export type ResultNumbers = ReturnType<typeof numbers>;
/** The same numbers for some mailings, by id. One with no recipients yet is absent. */
export async function resultsOf(tx: Tx, tenantId: string, ids: readonly string[]): Promise<Map<string, ResultNumbers>> {
  if (ids.length === 0) return new Map();
  const r = await tx.query<Row>(
    `SELECT br.broadcast_id AS id, '' AS subject, NULL::timestamptz AS at, ${RESULT}
       FROM broadcast_recipients br JOIN subscribers s ON s.tenant_id = br.tenant_id AND s.id = br.subscriber_id
      WHERE br.tenant_id = $1 AND br.broadcast_id = ANY($2::uuid[]) GROUP BY br.broadcast_id`, [tenantId, ids]);
  return new Map(r.rows.map((x) => [x.id, numbers(x)]));
}

export type VariantResult = { variant: 'a' | 'b'; subject: string } & ReturnType<typeof numbers>;
/** The two subjects side by side. Empty unless the broadcast had a second subject and was materialised. */
export async function readVariants(tx: Tx, broadcastId: string): Promise<VariantResult[]> {
  const r = await tx.query<Row & { variant: 'a' | 'b' }>(
    `SELECT b.id, NULL::timestamptz AS at, br.subject_variant::text AS variant, CASE WHEN br.subject_variant = 'b' THEN b.subject_b ELSE b.subject END AS subject, ${RESULT}
       FROM broadcasts b JOIN broadcast_recipients br ON br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
       JOIN subscribers s ON s.tenant_id = br.tenant_id AND s.id = br.subscriber_id
      WHERE b.id = $1 AND b.subject_b IS NOT NULL GROUP BY b.id, br.subject_variant, b.subject, b.subject_b ORDER BY 3`, [broadcastId]);
  return r.rows.map((x) => ({ variant: x.variant, subject: x.subject, ...numbers(x) }));
}

const STATUS_HE: Record<string, string> = { ACTIVE: 'פעיל', PENDING: 'ממתין לאישור', UNSUBSCRIBED: 'הוסר', BOUNCED: 'כתובת לא תקינה' };
const SOURCE_HE: Record<string, string> = { import: 'ייבוא', inbound_email: 'הצטרפות במייל', dashboard: 'הוספה ידנית', self_test: 'בדיקה' };
export const EXPORT_HEADER = ['אימייל', 'שם', 'סטטוס', 'מקור', 'הצטרפות', 'הסרה', 'קבוצות'] as const;
/** The owner's own list, to keep or take elsewhere. No token and no internal id is in it. */
export async function exportRows(tx: Tx, tenantId: string): Promise<string[][]> {
  const r = await tx.query<{ email: string; name: string | null; status: string; source: string; joined: string | null; left_on: string | null; groups: string | null }>(
    `SELECT s.email::text AS email, s.display_name AS name, s.status::text AS status, s.source::text AS source,
            to_char(s.activated_at AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS joined,
            to_char(s.unsubscribed_at AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS left_on,
            (SELECT string_agg(g.name::text, ' | ' ORDER BY g.name) FROM group_members gm JOIN groups g ON g.tenant_id = gm.tenant_id AND g.id = gm.group_id
              WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND g.owner_saved_at IS NOT NULL) AS groups
       FROM subscribers s WHERE s.tenant_id = $1 AND NOT s.is_test ORDER BY s.email`, [tenantId]);
  return r.rows.map((x) => [x.email, x.name ?? '', STATUS_HE[x.status] ?? x.status, SOURCE_HE[x.source] ?? x.source, x.joined ?? '', x.left_on ?? '', x.groups ?? '']);
}
