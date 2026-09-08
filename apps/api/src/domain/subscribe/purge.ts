/**
 * apps/api/src/domain/subscribe/purge.ts — AC-S5 and the A4 retention split.
 *
 * The definitions of "expired" are SQL functions written by the database engineer
 * (`db/migrations/0009_retention.sql`). This module schedules them; it does not get to decide
 * what expired means, and it must not grow a `DELETE` of its own.
 *
 * The split matters: the two tenant-scoped purges run inside `withTenant()` and are therefore
 * bounded by RLS to one tenant, and the system-scoped ones run on the system pool, which has no
 * reach into a tenant table at all.
 */
import type { Db, Tx } from '../../db/pool.ts';

/** AC-S5: forged / never-confirmed sign-ups do not accumulate. */
export async function purgePendingSubscribers(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: number }>(`SELECT purge_expired_pending_subscribers() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** F4: consent evidence is never purged out from under an ACTIVE subscriber — the SQL enforces it. */
export async function purgeConsentRecords(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: number }>(`SELECT purge_expired_consent_records() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** A4: the raw body goes; the row skeleton stays, so a late provider retry still cannot replay. */
export async function purgeRawInbound(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: number }>(`SELECT purge_expired_raw_inbound() AS n`);
  return r.rows[0]?.n ?? 0;
}

export async function purgeWebhookNonces(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: number }>(`SELECT purge_expired_webhook_nonces() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** Sweep every active tenant. Each tenant gets its own transaction, so one failure is one tenant. */
export async function purgeAllTenants(db: Db): Promise<{ tenantId: string; subscribers: number; consent: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE status = 'active' ORDER BY created_at`)).rows.map((r) => r.id));

  const out: { tenantId: string; subscribers: number; consent: number }[] = [];
  for (const tenantId of tenants) {
    const result = await db.withTenant(tenantId, async (tx) => ({
      subscribers: await purgePendingSubscribers(tx),
      consent: await purgeConsentRecords(tx),
    }));
    out.push({ tenantId, ...result });
  }
  return out;
}
