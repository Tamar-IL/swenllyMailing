/**
 * apps/api/src/domain/audit/anomalies.ts — the dashboard's "something is wrong" surface
 * (AC-I2, AC-I4, AC-D1).
 *
 * The `anomalies_open_key` partial unique index — `(tenant_id, kind, scope_key) NULLS NOT
 * DISTINCT WHERE acknowledged_at IS NULL` — is what turns a 200-message request bomb into ONE
 * dashboard row with `occurrences = 200` instead of 200 rows nobody will read. This module's job
 * is to route every raise through that index rather than around it.
 *
 * Anomalies are written on the SYSTEM pool: `swenlly_app` holds SELECT and UPDATE (so the owner
 * can acknowledge one) but no INSERT, so a raise cannot come from a tenant request path.
 */
import type { Tx } from '../../db/pool.ts';

export type AnomalyKind =
  | 'inbound.quarantined'       // AC-I2
  | 'inbound.rate_limited'      // AC-I4
  | 'inbound.unresolvable'      // AC-I1
  | 'webhook.bad_signature'     // AC-I3
  | 'webhook.replay'            // AC-I3
  | 'mail.send_failed'
  // Phase 4 — a delivery event we could not attribute to the tenant that caused it (AC-B5).
  | 'delivery.unattributable'
  | 'broadcast.send_failed';

export type AnomalySeverity = 'info' | 'warn' | 'critical';

export type AnomalySpec = {
  tenantId: string | null;
  kind: AnomalyKind;
  /** What collapses together. `sender:<hash>`, `file:<id>`, `path:<...>` — never a raw address. */
  scopeKey: string | null;
  severity?: AnomalySeverity;
  detail?: Record<string, unknown>;
};

/**
 * Raise an anomaly, or fold it into the open one. `detail` is merged rather than replaced so the
 * first occurrence's context is not lost by the two-hundredth.
 */
export async function raiseAnomaly(tx: Tx, spec: AnomalySpec, at: Date): Promise<void> {
  await tx.query(
    `INSERT INTO anomalies (tenant_id, kind, severity, scope_key, detail, first_seen_at, last_seen_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$6)
     ON CONFLICT (tenant_id, kind, scope_key) WHERE acknowledged_at IS NULL
     DO UPDATE SET occurrences  = anomalies.occurrences + 1,
                   last_seen_at = excluded.last_seen_at,
                   -- anomaly_severity is declared ('info','warn','critical'), and PostgreSQL
                   -- compares enums by declaration order, so GREATEST keeps the worse of the two.
                   severity     = GREATEST(anomalies.severity, excluded.severity),
                   detail       = anomalies.detail || excluded.detail`,
    [spec.tenantId, spec.kind, spec.severity ?? 'warn', spec.scopeKey, JSON.stringify(spec.detail ?? {}), at],
  );
}
