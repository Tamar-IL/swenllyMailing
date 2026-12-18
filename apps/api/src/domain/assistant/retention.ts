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
 * Each tenant has its own transaction, so one failure is one tenant: it is caught and logged, the sweep goes on to the rest, and an
 * `AggregateError` naming the failed tenants is thrown at the end so the job still reports failure.
 */
export async function purgeAssistantConversationsAllTenants(
  db: Db, retentionDays: number, at: Date, log?: (line: Record<string, string>) => void,
): Promise<{ tenantId: string; purged: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows.map((r) => r.id));
  const out: { tenantId: string; purged: number }[] = [];
  const failed: { tenantId: string; err: unknown }[] = [];
  for (const tenantId of tenants) {
    try { out.push({ tenantId, purged: await db.withTenant(tenantId, (tx) => purgeExpiredAssistantConversations(tx, retentionDays, at)) }); }
    catch (err) { failed.push({ tenantId, err }); log?.({ event: 'assistant.retention_tenant_failed', tenantId, err: err instanceof Error ? err.name : 'error' }); }
  }
  if (failed.length > 0) throw new AggregateError(failed.map((f) => f.err), `assistant retention failed for ${failed.length} tenant(s): ${failed.map((f) => f.tenantId).join(',')}`);
  return out;
}
