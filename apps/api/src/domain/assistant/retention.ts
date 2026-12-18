/**
 * apps/api/src/domain/assistant/retention.ts — the assistant conversation retention sweep (doc 20 section 6.8, O9/M11).
 *
 * "Expired" is defined by the SQL function in `db/migrations/0343_assistant_conversation_retention.sql` (read its header: what
 * cascades, what is kept, and why a live turn is never deleted). This module schedules it, like `domain/subscribe/purge.ts`, and
 * must not grow a `DELETE` of its own. TENANT-scoped, so it runs inside `withTenant()` (swenlly_app), once per tenant.
 *
 * ONE CLOCK: `at` is the injected clock's now, the same clock that stamped `last_active_at`.
 */
import type { Db, Tx } from '../../db/pool.ts';

export async function purgeExpiredAssistantConversations(tx: Tx, retentionDays: number, at: Date): Promise<number> {
  const r = await tx.query<{ n: number }>(
    `SELECT purge_expired_assistant_conversations(make_interval(days => $1), $2) AS n`, [retentionDays, at]);
  return r.rows[0]?.n ?? 0;
}

/**
 * Every tenant, whatever its status: a suspended or cancelled tenant's chat text must not outlive the period the disclosure states.
 * Each tenant has its own transaction, so one failure is one tenant.
 */
export async function purgeAssistantConversationsAllTenants(
  db: Db, retentionDays: number, at: Date,
): Promise<{ tenantId: string; purged: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows.map((r) => r.id));
  const out: { tenantId: string; purged: number }[] = [];
  for (const tenantId of tenants) {
    out.push({ tenantId, purged: await db.withTenant(tenantId, (tx) => purgeExpiredAssistantConversations(tx, retentionDays, at)) });
  }
  return out;
}
