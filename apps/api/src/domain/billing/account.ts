/**
 * apps/api/src/domain/billing/account.ts — reading and writing one tenant's billing account.
 *
 * `lifecycle.ts` decides; this file loads the snapshot it decides on and writes the patch it
 * returns. Every write goes through `applyPatch`, which also writes the audit row (AC-A1), so a
 * state change without its evidence is not expressible.
 *
 * USAGE (§4, §5.3) is computed, never stored as a counter. A stored counter has to be decremented
 * on every path that un-sends a message (cancel, unsubscribe mid-flight, suppression, permanent
 * provider refusal) and one forgotten path is a customer billed for mail that never left. Instead
 * each broadcast carries one reservation row, and what it COUNTS depends on whether it is done:
 *
 *   still in flight (scheduled / sending / paused)  → GREATEST(reserved, recipients materialized)
 *                                                      minus recipients already refused at
 *                                                      submission (`failed`) or never addressed
 *                                                      (`skipped`) — released as they happen
 *   finished (sent / cancelled / failed)            → recipients the provider actually ACCEPTED
 *
 * "Accepted" is recipient status sent / delivered / bounced / complained — a message the provider
 * took and that later bounced still counts, because it was sent (§5.3, AC-Q8); `failed` (refused
 * at submission) and `skipped` (never addressed) do not.
 */
import type { Tx } from '../../db/pool.ts';
import { HANDED_OVER_SQL } from '../broadcast/received.ts';
import { audit, type AuditAction } from '../audit/log.ts';
import type { AccountPatch, AccountSnapshot, BillingState } from './lifecycle.ts';

export type BillingPlan = {
  id: string;
  code: string;
  version: number;
  nameHe: string;
  priceAgorot: number;
  maxActiveSubscribers: number;
  periodBroadcastSends: number;
  dailyBroadcastSends: number | null;
  storageBytes: number;
  isTrial: boolean;
  trialDays: number | null;
};

export type BillingAccount = AccountSnapshot & {
  tenantId: string;
  plan: BillingPlan;
  nextActionAt: Date | null;
  canceledAt: Date | null;
  sendsApprovedAt: Date | null;
  paymentProvider: string | null;
  providerCustomerRef: string | null;
  paymentMethodRef: string | null;
  paymentMethodLabel: string | null;
};

const PLAN_COLUMNS = `p.id AS plan_id, p.code, p.version, p.name_he, p.price_agorot,
  p.max_active_subscribers, p.period_broadcast_sends, p.daily_broadcast_sends,
  p.storage_bytes::text AS storage_bytes, p.is_trial, p.trial_days`;

type RawPlan = {
  plan_id: string; code: string; version: number; name_he: string; price_agorot: number;
  max_active_subscribers: number; period_broadcast_sends: number; daily_broadcast_sends: number | null;
  storage_bytes: string; is_trial: boolean; trial_days: number | null;
};

function toPlan(r: RawPlan): BillingPlan {
  return {
    id: r.plan_id, code: r.code, version: r.version, nameHe: r.name_he, priceAgorot: r.price_agorot,
    maxActiveSubscribers: r.max_active_subscribers, periodBroadcastSends: r.period_broadcast_sends,
    dailyBroadcastSends: r.daily_broadcast_sends, storageBytes: Number(r.storage_bytes),
    isTrial: r.is_trial, trialDays: r.trial_days,
  };
}

type RawAccount = RawPlan & {
  tenant_id: string; state: BillingState; current_period_start: Date; current_period_end: Date;
  anchor_day: number | null; cancel_at_period_end: boolean; next_action_at: Date | null;
  failed_attempts: number; past_due_since: Date | null; suspended_at: Date | null;
  trial_expired_at: Date | null; canceled_at: Date | null; sends_approved_at: Date | null;
  payment_provider: string | null; provider_customer_ref: string | null;
  payment_method_ref: string | null; payment_method_label: string | null;
};

/** Held by the approval of a trial, and by whoever keeps something to be done once it is approved: one of them sees the other. */
export const lockTrialReview = (tx: Tx, tenantId: string) =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.trial_review:' || $1::text, 0))`, [tenantId]);

/**
 * Load the account. `forUpdate` takes the row lock — every read-decide-write path (the renewal
 * job, a plan start, a cancel) must, so two of them can never decide on the same stale snapshot.
 */
export async function loadAccount(tx: Tx, tenantId: string, opts: { forUpdate?: boolean } = {}): Promise<BillingAccount | null> {
  const r = await tx.query<RawAccount>(
    `SELECT a.tenant_id, a.state::text AS state, a.current_period_start, a.current_period_end,
            a.anchor_day, a.cancel_at_period_end, a.next_action_at, a.failed_attempts,
            a.past_due_since, a.suspended_at, a.trial_expired_at, a.canceled_at, a.sends_approved_at,
            a.payment_provider, a.provider_customer_ref, a.payment_method_ref, a.payment_method_label,
            ${PLAN_COLUMNS}
       FROM billing_accounts a JOIN billing_plans p ON p.id = a.plan_id
      WHERE a.tenant_id = $1
      ${opts.forUpdate ? 'FOR UPDATE OF a' : ''}`,
    [tenantId]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    tenantId: row.tenant_id, state: row.state,
    currentPeriodStart: row.current_period_start, currentPeriodEnd: row.current_period_end,
    anchorDay: row.anchor_day, cancelAtPeriodEnd: row.cancel_at_period_end,
    nextActionAt: row.next_action_at, failedAttempts: row.failed_attempts,
    pastDueSince: row.past_due_since, suspendedAt: row.suspended_at,
    trialExpiredAt: row.trial_expired_at, canceledAt: row.canceled_at,
    sendsApprovedAt: row.sends_approved_at,
    paymentProvider: row.payment_provider, providerCustomerRef: row.provider_customer_ref,
    paymentMethodRef: row.payment_method_ref, paymentMethodLabel: row.payment_method_label,
    hasPaymentMethod: row.payment_method_ref !== null,
    plan: toPlan(row),
  };
}

export async function requireAccount(tx: Tx, tenantId: string, opts: { forUpdate?: boolean } = {}): Promise<BillingAccount> {
  const a = await loadAccount(tx, tenantId, opts);
  // Migration 0300's trigger opens one for every tenant, so absence is a broken invariant (AC-P1).
  if (!a) throw new Error(`tenant ${tenantId} has no billing account (AC-P1 broken)`);
  return a;
}

/** The newest offered version of a plan code, or null. */
export async function findOfferedPlan(tx: Tx, code: string): Promise<BillingPlan | null> {
  const r = await tx.query<RawPlan>(
    `SELECT ${PLAN_COLUMNS} FROM billing_plans p
      WHERE p.code = $1 AND p.is_offered ORDER BY p.version DESC LIMIT 1`, [code]);
  return r.rows[0] ? toPlan(r.rows[0]) : null;
}

const PATCH_COLUMNS: Record<keyof AccountPatch, string> = {
  state: 'state', currentPeriodStart: 'current_period_start', currentPeriodEnd: 'current_period_end',
  anchorDay: 'anchor_day', cancelAtPeriodEnd: 'cancel_at_period_end', failedAttempts: 'failed_attempts',
  pastDueSince: 'past_due_since', suspendedAt: 'suspended_at', trialExpiredAt: 'trial_expired_at',
  canceledAt: 'canceled_at', nextActionAt: 'next_action_at',
};

export type AuditFor = {
  action: AuditAction;
  actor: { type: 'system' } | { type: 'user'; userId: string | null } | { type: 'operator'; name: string };
  detail?: Record<string, unknown>;
};

/** Write a lifecycle patch (plus optional extra columns) and its audit row, on one transaction. */
export async function applyPatch(
  tx: Tx, account: BillingAccount, patch: AccountPatch, why: AuditFor,
  extra: { planId?: string } = {},
): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [account.tenantId];
  for (const [key, column] of Object.entries(PATCH_COLUMNS) as [keyof AccountPatch, string][]) {
    if (patch[key] === undefined) continue;
    values.push(patch[key]);
    sets.push(key === 'state' ? `state = $${values.length}::billing_state` : `${column} = $${values.length}`);
  }
  if (extra.planId) { values.push(extra.planId); sets.push(`plan_id = $${values.length}`); }
  await tx.query(`UPDATE billing_accounts SET ${sets.join(', ')} WHERE tenant_id = $1`, values);

  await audit(tx, {
    tenantId: account.tenantId, action: why.action, decision: 'accepted',
    actorType: why.actor.type === 'user' ? 'user' : 'system',
    actorUserId: why.actor.type === 'user' ? why.actor.userId : null,
    subjectType: 'billing_account', subjectId: account.tenantId,
    detail: {
      from: account.state, to: patch.state ?? account.state, plan: account.plan.code,
      ...(why.actor.type === 'operator' ? { operator: why.actor.name } : {}),
      ...why.detail,
    },
  });
}

/** Broadcast sends counted against the period starting at `periodStart` (see the file header). */
export async function sendsUsedInPeriod(tx: Tx, tenantId: string, periodStart: Date, excludeBroadcastId: string | null = null): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT coalesce(sum(
              CASE WHEN b.status IN ('sent','cancelled','failed') THEN (
                     SELECT count(*) FROM broadcast_recipients br
                      WHERE br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
                        AND br.status IN ${HANDED_OVER_SQL})
                   ELSE GREATEST(r.reserved, coalesce(b.recipient_count, 0)) - (
                     SELECT count(*) FROM broadcast_recipients br
                      WHERE br.tenant_id = b.tenant_id AND br.broadcast_id = b.id
                        AND br.status IN ('failed','skipped'))
              END), 0)::text AS n
       FROM billing_send_reservations r
       JOIN broadcasts b ON b.tenant_id = r.tenant_id AND b.id = r.broadcast_id
      WHERE r.tenant_id = $1 AND r.period_start = $2 AND ($3::uuid IS NULL OR r.broadcast_id <> $3)`,
    [tenantId, periodStart, excludeBroadcastId]);
  // An automation step has no reservation (its audience is not known in advance): each person it enrols counts in the
  // period they were enrolled in.
  const automated = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients br
       JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
      WHERE br.tenant_id = $1 AND b.automation_id IS NOT NULL AND br.queued_at >= $2 AND br.status NOT IN ('failed', 'skipped')`,
    [tenantId, periodStart]);
  return Number(r.rows[0]?.n ?? '0') + Number(automated.rows[0]?.n ?? '0');
}

/** §4: only ACTIVE, non-test subscribers count — never PENDING (forged sign-ups must cost nothing). */
export async function activeSubscriberCount(tx: Tx, tenantId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'ACTIVE' AND NOT is_test`,
    [tenantId]);
  return Number(r.rows[0]?.n ?? '0');
}

/** §5.3: subscribers beyond the cap are admitted up to this soft overage; past it, sends stop. */
export const SUBSCRIBER_SOFT_OVERAGE = 0.10;

export function subscriberHardCeiling(plan: BillingPlan): number {
  return Math.floor(plan.maxActiveSubscribers * (1 + SUBSCRIBER_SOFT_OVERAGE));
}

/** Of the sends counted above, those already handed over. The rest are held for messages that are still going out. */
export async function sendsHandedOverInPeriod(tx: Tx, tenantId: string, periodStart: Date): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients br JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
      WHERE br.tenant_id = $1 AND br.status IN ${HANDED_OVER_SQL}
        AND CASE WHEN b.automation_id IS NOT NULL THEN br.queued_at >= $2
                 ELSE EXISTS (SELECT 1 FROM billing_send_reservations r WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id AND r.period_start = $2) END`,
    [tenantId, periodStart]);
  return Number(r.rows[0]?.n ?? '0');
}
