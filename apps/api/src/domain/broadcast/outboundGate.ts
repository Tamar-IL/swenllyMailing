/**
 * apps/api/src/domain/broadcast/outboundGate.ts — the two stop switches in front of every broadcast
 * send (R20-5, R20-6; `docs/design/19-advisor-ses.md`).
 *
 *   PROVIDER HALT  — the provider paused sending for the WHOLE ACCOUNT (SES `SendingPausedException`).
 *                    Every later send will be refused identically, so the dispatcher stops, records
 *                    the halt, pages the operator once, and waits. It must NOT fail the claimed
 *                    recipient and move on to the next: a 10,000-recipient broadcast would be burnt
 *                    into `failed` one address at a time while the real problem is not an address.
 *   TENANT BREAKER — ONE tenant's own rolling 24 h hard-bounce rate crossed 3%, or its complaint
 *                    rate crossed 0.08%. Both sit under AWS's published review lines (5% / 0.1%) so
 *                    one tenant's stale list is stopped before it can put every tenant's sending
 *                    on the account-wide pause above.
 *
 * Both are DURABLE (a table row / a tenant column), cleared only by an operator through
 * `scripts/tenant-settings.ts`, and written only by the platform role. ONE CLOCK: every instant
 * here comes from the injected clock the caller passes as `at` — the window cutoff, the pause
 * stamp and the resume stamp are compared against `outbound_sends.sent_at` and
 * `delivery_events.received_at`, which the same clock wrote. SQL `now()` appears nowhere.
 */
import type { Tx } from '../../db/pool.ts';

// ---------------------------------------------------------------------------------------------
// Provider halt (R20-5)
// ---------------------------------------------------------------------------------------------

export type ProviderHalt = { provider: string; haltedAt: Date; reason: string };

export async function readProviderHalt(tx: Tx, provider: string): Promise<ProviderHalt | null> {
  const r = await tx.query<{ provider: string; halted_at: Date; reason: string }>(
    `SELECT provider, halted_at, reason FROM outbound_provider_halts WHERE provider = $1`, [provider]);
  const row = r.rows[0];
  return row ? { provider: row.provider, haltedAt: row.halted_at, reason: row.reason } : null;
}

/** `true` when this call created the halt; an existing halt is left exactly as it was. */
export async function recordProviderHalt(
  tx: Tx, input: { provider: string; reason: string; detail: Record<string, unknown>; at: Date },
): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO outbound_provider_halts (provider, halted_at, reason, detail)
     VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (provider) DO NOTHING`,
    [input.provider, input.at, input.reason.slice(0, 500), JSON.stringify(input.detail)]);
  return (r.rowCount ?? 0) > 0;
}

/** Operator-only (`scripts/tenant-settings.ts --clear-provider-halt`). `true` when a halt existed. */
export async function clearProviderHalt(tx: Tx, provider: string): Promise<boolean> {
  const r = await tx.query(`DELETE FROM outbound_provider_halts WHERE provider = $1`, [provider]);
  return (r.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------------------------
// Tenant breaker (R20-6)
// ---------------------------------------------------------------------------------------------

export const BREAKER = {
  /** Rolling window the rates are measured over. */
  windowMs: 24 * 60 * 60 * 1000,
  /** Hard bounces / sends. AWS reviews at 5%, may pause at 10%. */
  hardBounceRate: 0.03,
  /** Complaints / sends. AWS reviews at 0.1%, may pause at 0.5%. */
  complaintRate: 0.0008,
  /**
   * Below this many broadcast sends in the window a rate means nothing (1 bounce in 20 sends is
   * 5%), so the breaker does not trip on a small sample. 200 keeps the smallest tenant honest
   * without letting three bad addresses stop a tenant mailing its first list. Note what 0.08%
   * means at small volume: one complaint trips the breaker until the window holds 1,250 sends
   * (1/1250 = 0.08%). That is deliberate — a complaint is a consent event, and one complaint in a
   * few hundred sends is already past the 0.1% line at which AWS starts reviewing the account.
   */
  minSample: 200,
} as const;

export type ClassMeasurement = { sends: number; hardBounces: number; complaints: number };

/**
 * Bounces are compared like with like: the top numbers are MAILINGS' sends and bounces, `other` is the bounces of everything
 * else (confirmations, welcomes, invitations) against its own sends. COMPLAINTS are not split: a person marking any mail of
 * this business as spam counts against its mailings, so one complaint still stops a small sender.
 */
export type BreakerMeasurement = ClassMeasurement & {
  other?: ClassMeasurement;
  /** Where the window actually started: `max(at - 24h, last operator resume)`. */
  since: Date;
};

export type BreakerVerdict =
  | { tripped: false }
  | { tripped: true; mail: 'mailings' | 'other'; count: number; sends: number; metric: 'hard_bounce_rate' | 'complaint_rate'; rate: number; threshold: number; reason: string };

/**
 * Measure on a TENANT transaction (`delivery_events` is tenant-class: the system role cannot read
 * it). Sends are counted from the send log by `sent_at`; bounces and complaints are DISTINCT
 * ADDRESSES observed by `received_at` inside the same window. The window never starts before the
 * operator's last resume, so a resume is a real fresh start.
 */
export async function measureTenant(
  tx: Tx, tenantId: string, at: Date, resumedAt: Date | null,
): Promise<BreakerMeasurement> {
  const cutoff = new Date(at.getTime() - BREAKER.windowMs);
  const since = resumedAt && resumedAt > cutoff ? resumedAt : cutoff;
  const sends = await tx.query<{ mailings: string; other: string }>(
    `SELECT count(*) FILTER (WHERE message_class = 'broadcast')::text AS mailings,
            count(*) FILTER (WHERE message_class <> 'broadcast')::text AS other
       FROM outbound_sends WHERE tenant_id = $1 AND sent_at >= $2 AND sent_at <= $3`,
    [tenantId, since, at]);
  // Each bounce is counted beside the kind of mail it is about. One we cannot attribute counts against the mailings.
  const events = await tx.query<{ other: boolean; hard: string }>(
    `SELECT COALESCE(e.broadcast_id IS NULL AND s.message_class <> 'broadcast', false) AS other,
            count(DISTINCT e.email) FILTER (WHERE e.event_type = 'hard_bounce')::text AS hard
       FROM delivery_events e
       LEFT JOIN outbound_sends s ON s.tenant_id = e.tenant_id AND s.provider = e.provider AND s.provider_message_id = e.provider_message_id
      WHERE e.tenant_id = $1 AND e.received_at >= $2 AND e.received_at <= $3
      GROUP BY 1`,
    [tenantId, since, at]);
  const bounces = (other: boolean): number => Number(events.rows.find((r) => r.other === other)?.hard ?? '0');
  return {
    sends: Number(sends.rows[0]?.mailings ?? '0'), hardBounces: bounces(false),
    // One person is one complaint, whichever mail they marked.
    complaints: Number((await tx.query<{ n: string }>(
      `SELECT count(DISTINCT email)::text AS n FROM delivery_events WHERE tenant_id = $1 AND event_type = 'complaint' AND received_at >= $2 AND received_at <= $3`,
      [tenantId, since, at])).rows[0]?.n ?? '0'),
    other: { sends: Number(sends.rows[0]?.other ?? '0'), hardBounces: bounces(true), complaints: 0 },
    since,
  };
}

/** Pure: the thresholds, strictly greater-than, over the minimum sample. */
function judge(m: ClassMeasurement, mail: 'mailings' | 'other'): BreakerVerdict {
  if (m.sends < BREAKER.minSample) return { tripped: false };
  const what = mail === 'mailings' ? '' : ' of other mail (confirmations, invitations)';
  const hard = m.hardBounces / m.sends;
  if (hard > BREAKER.hardBounceRate) {
    return {
      tripped: true, mail, count: m.hardBounces, sends: m.sends, metric: 'hard_bounce_rate', rate: hard, threshold: BREAKER.hardBounceRate,
      reason: `hard-bounce rate${what} ${(hard * 100).toFixed(2)}% (${m.hardBounces}/${m.sends}) over the last 24h exceeds ${BREAKER.hardBounceRate * 100}%`,
    };
  }
  const complaint = m.complaints / m.sends;
  if (complaint > BREAKER.complaintRate) {
    return {
      tripped: true, mail, count: m.complaints, sends: m.sends, metric: 'complaint_rate', rate: complaint, threshold: BREAKER.complaintRate,
      reason: `complaint rate${what} ${(complaint * 100).toFixed(3)}% (${m.complaints}/${m.sends}) over the last 24h exceeds ${BREAKER.complaintRate * 100}%`,
    };
  }
  return { tripped: false };
}

/** Mailings first, then everything else; each against its own sends. */
export function evaluateBreaker(m: BreakerMeasurement): BreakerVerdict {
  const mailings = judge(m, 'mailings');
  return mailings.tripped || !m.other ? mailings : judge(m.other, 'other');
}

/** System pool. `true` when this call set the pause (it was not already set). */
export async function pauseTenantOutbound(
  tx: Tx, tenantId: string, reason: string, at: Date,
): Promise<boolean> {
  const r = await tx.query(
    `UPDATE tenants SET outbound_paused_at = $2, outbound_paused_reason = $3
      WHERE id = $1 AND outbound_paused_at IS NULL`,
    [tenantId, at, reason.slice(0, 500)]);
  return (r.rowCount ?? 0) > 0;
}

/** System pool, operator-only. `true` when the tenant was paused. Stamps the fresh-start instant. */
export async function resumeTenantOutbound(tx: Tx, tenantId: string, at: Date): Promise<boolean> {
  const r = await tx.query(
    `UPDATE tenants SET outbound_paused_at = NULL, outbound_paused_reason = NULL, outbound_resumed_at = $2
      WHERE id = $1 AND outbound_paused_at IS NOT NULL`,
    [tenantId, at]);
  return (r.rowCount ?? 0) > 0;
}

/** Put a claimed-but-unsent recipient back WITHOUT spending an attempt: it was never the recipient's fault. */
export async function releaseRecipient(tx: Tx, tenantId: string, recipientId: string): Promise<void> {
  await tx.query(
    `UPDATE broadcast_recipients
        SET status = 'queued', sending_at = NULL, send_attempts = GREATEST(send_attempts - 1, 0)
      WHERE tenant_id = $1 AND id = $2 AND status = 'sending'`,
    [tenantId, recipientId]);
}
