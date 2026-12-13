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
  | 'broadcast.send_failed'
  // S-6 (critic) / advisor memo §5: a delivery-lane canary run failed. See `domain/delivery/
  // canary.ts`'s `reportCanaryFailure` — this is the seam the `alerts` engineer wires a real
  // page/notification onto; today it only writes this row.
  | 'delivery.lane_canary_failed'
  // FT-2: a held (ready, never committed) import list reached its retention limit and was deleted.
  | 'import.ready_expired'
  // FT-2: a held import list will be deleted in 7 days (the day-23 reminder).
  | 'import.ready_expiring';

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

/** How many of the most recent distinct claimed senders `raiseQuarantineAnomaly` keeps. */
const QUARANTINE_ANOMALY_SENDER_HISTORY = 5;

/**
 * RT2-07 (AI red team, pass 2, `docs/review/23-red-team-pass2.md`) — the quarantine anomaly's
 * scope key used to be `sender:<sha256 of the CLAIMED From>`: the attacker's OWN choice, so
 * varying the forged `From` bought a fresh dashboard row every time and defeated the collapse
 * `anomalies_open_key` exists to do. Keyed here on `input.scopeKey` instead — callers pass a
 * (tenant, fixed-hour-window) pair, nothing the sender controls — so every quarantine in the
 * tenant's hour collapses into ONE open row. `occurrences` (already a running count via the
 * index) and `senders` (the last N DISTINCT claimed `From` values, read back and re-written here
 * because `raiseAnomaly`'s own merge is a shallow JSONB `||` that cannot itself de-duplicate or
 * cap an array) are what the owner reads in place of one row per forged address.
 */
export async function raiseQuarantineAnomaly(
  tx: Tx,
  input: {
    tenantId: string; scopeKey: string; claimedSender: string | null;
    severity?: AnomalySeverity; extraDetail?: Record<string, unknown>;
  },
  at: Date,
): Promise<void> {
  const existing = await tx.query<{ detail: Record<string, unknown> }>(
    `SELECT detail FROM anomalies
      WHERE tenant_id = $1 AND kind = 'inbound.quarantined' AND scope_key = $2 AND acknowledged_at IS NULL`,
    [input.tenantId, input.scopeKey]);
  const priorSenders = Array.isArray(existing.rows[0]?.detail?.['senders'])
    ? (existing.rows[0]!.detail['senders'] as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  const senders = input.claimedSender
    ? [input.claimedSender, ...priorSenders.filter((s) => s !== input.claimedSender)]
        .slice(0, QUARANTINE_ANOMALY_SENDER_HISTORY)
    : priorSenders;

  await raiseAnomaly(tx, {
    tenantId: input.tenantId, kind: 'inbound.quarantined', scopeKey: input.scopeKey,
    severity: input.severity ?? 'warn',
    detail: { senders, ...(input.extraDetail ?? {}) },
  }, at);
}
