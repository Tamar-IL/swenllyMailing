/**
 * apps/api/src/domain/billing/entitlements.ts — what the plan and the billing state allow
 * (§5.2, §5.3, §5.4). The broadcast send gate and the upload path call this; nothing else decides.
 *
 * THE BROADCAST CHECK IS A RESERVATION, NOT A READ (§5.3, AC-Q1/AC-Q2). Under a per-tenant
 * advisory lock — the same `pg_advisory_xact_lock` shape `domain/files/upload.ts` uses for the
 * upload quota after RT3-05 proved an unlocked check-then-act lets N concurrent requests all pass —
 * it counts what this broadcast would send, re-reads what the period has already used, and either
 * writes the reservation row or refuses. The reservation commits in the SAME transaction that
 * flips the broadcast to `scheduled` (`compose.ts#scheduleSend`), so there is no state in which a
 * scheduled broadcast holds no reservation, or a reservation exists for a broadcast that was
 * refused.
 *
 * ALL-OR-NOTHING (§5.3): a broadcast that does not fit is refused whole — it is never cut to the
 * remaining quota and sent partially.
 *
 * SHORTCUT, NAMED: the count is taken at scheduling time; the recipient set is materialized after
 * the cancel window (60 s). A subscriber who confirms inside that window is still addressed, and
 * the usage formula (`account.ts`) then counts the larger of the two, so the period can exceed its
 * quota by the confirmations of one cancel window. Refusing those people would break the "never
 * refuse a consenting human for the customer's plan" rule (§5.3); the overshoot is bounded and
 * visible in usage.
 *
 * WHAT IS NEVER GATED HERE (§4 "never metered", AC-Q3): confirmations, welcome, unsubscribe
 * confirmations, file-request replies. They do not pass through `scheduleSend` at all, so no
 * code path exists by which billing could block or count them. Self-test broadcasts (D12: the
 * owner's own test addresses only) are exempt too — they are how an owner proves the automation
 * works before paying.
 */
import type { Tx } from '../../db/pool.ts';
import { countSendable } from '../broadcast/materialize.ts';
import {
  activeSubscriberCount, requireAccount, sendsUsedInPeriod, subscriberHardCeiling, type BillingAccount,
} from './account.ts';
import { SENDING_STATES, UPLOAD_STATES } from './lifecycle.ts';

export type BillingRefusal =
  /** §5.2: SUSPENDED, TRIAL_EXPIRED or CANCELED — sending is off until payment. */
  | { reason: 'billing_inactive'; state: string }
  /** §5.4: a trial account's first broadcast waits for operator approval. */
  | { reason: 'trial_review_pending' }
  /** §5.3: more ACTIVE subscribers than the plan's cap + 10% soft overage. */
  | { reason: 'subscriber_limit_exceeded'; active: number; ceiling: number; planLimit: number }
  /** §5.3 / AC-Q1: the broadcast needs more sends than the period has left. */
  | { reason: 'send_quota_exceeded'; needed: number; remaining: number; resetsAt: string };

export type ReserveOutcome =
  | { ok: true; reserved: number; account: BillingAccount }
  | { ok: false; refusal: BillingRefusal };

/**
 * Gate and reserve one real broadcast. Must run on the caller's transaction, inside `withTenant`.
 */
export async function reserveBroadcastSends(
  tx: Tx, input: { tenantId: string; broadcastId: string; at: Date; audienceGroupId?: string | null },
): Promise<ReserveOutcome> {
  // Per-tenant, never global: one tenant's send gate must not queue behind another's (RT3-05's
  // own negative case, applied here).
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('swenlly.billing_quota:' || $1::text, 0))`,
    [input.tenantId]);

  const account = await requireAccount(tx, input.tenantId);

  if (!SENDING_STATES.includes(account.state)) {
    return { ok: false, refusal: { reason: 'billing_inactive', state: account.state } };
  }
  if (account.state === 'trialing' && account.sendsApprovedAt === null) {
    return { ok: false, refusal: { reason: 'trial_review_pending' } };
  }

  const active = await activeSubscriberCount(tx, input.tenantId);
  const ceiling = subscriberHardCeiling(account.plan);
  if (active > ceiling) {
    return {
      ok: false,
      refusal: { reason: 'subscriber_limit_exceeded', active, ceiling, planLimit: account.plan.maxActiveSubscribers },
    };
  }

  // The reservation counts exactly the audience `materializeRecipients` will insert (doc 20 section 3.3).
  const needed = await countSendable(tx, input.tenantId, input.at, input.audienceGroupId ?? null);
  // A re-schedule of the SAME broadcast replaces its reservation: its old one must not count against the new.
  const used = await sendsUsedInPeriod(tx, input.tenantId, account.currentPeriodStart, input.broadcastId);
  const remaining = Math.max(0, account.plan.periodBroadcastSends - used);
  if (needed > remaining) {
    return {
      ok: false,
      refusal: { reason: 'send_quota_exceeded', needed, remaining, resetsAt: account.currentPeriodEnd.toISOString() },
    };
  }

  await tx.query(
    `INSERT INTO billing_send_reservations (tenant_id, broadcast_id, period_start, reserved)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (broadcast_id) DO UPDATE SET period_start = EXCLUDED.period_start, reserved = EXCLUDED.reserved`,
    [input.tenantId, input.broadcastId, account.currentPeriodStart, needed]);
  return { ok: true, reserved: needed, account };
}

/**
 * How many people an automation may still enrol in this period: the same states, trial approval and quota as a
 * broadcast. Takes the quota lock, so a broadcast being scheduled and a sweep cannot both spend the last sends.
 */
export async function automationAllowance(tx: Tx, tenantId: string): Promise<number> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.billing_quota:' || $1::text, 0))`, [tenantId]);
  const s = await automationStanding(tx, tenantId);
  return s.stopped === null ? s.left : 0;
}

/** Why the messages of automations wait, when they do. `quota` is the only one a new period ends by itself. */
export type SendingStop = 'approval' | 'inactive' | 'people' | 'quota';
/** Why nothing of an automation goes out now, for the owner's screen. The same questions, in the same order, as the allowance itself. */
export async function automationStanding(tx: Tx, tenantId: string): Promise<{ stopped: SendingStop | null; left: number }> {
  const account = await requireAccount(tx, tenantId);
  if (!SENDING_STATES.includes(account.state)) return { stopped: 'inactive', left: 0 };
  if (account.state === 'trialing' && account.sendsApprovedAt === null) return { stopped: 'approval', left: 0 };
  if (await activeSubscriberCount(tx, tenantId) > subscriberHardCeiling(account.plan)) return { stopped: 'people', left: 0 };
  const left = Math.max(0, account.plan.periodBroadcastSends - await sendsUsedInPeriod(tx, tenantId, account.currentPeriodStart));
  return { stopped: left === 0 ? 'quota' : null, left };
}

export type UploadEntitlement =
  | { ok: true; storageBytes: number }
  | { ok: false; state: string };

/** §5.2 / AC-Q7: may this tenant upload, and against what storage limit? */
export async function uploadEntitlement(tx: Tx, tenantId: string): Promise<UploadEntitlement> {
  const account = await requireAccount(tx, tenantId);
  if (!UPLOAD_STATES.includes(account.state)) return { ok: false, state: account.state };
  return { ok: true, storageBytes: account.plan.storageBytes };
}

/** The plan's daily limit (`plan_daily_limits`, else the plan row's own, as the trial's), or null for none. */
export async function planDailySendCap(tx: Tx, tenantId: string): Promise<number | null> {
  const account = await requireAccount(tx, tenantId);
  const set = await tx.query<{ n: number }>(`SELECT daily_sends AS n FROM plan_daily_limits WHERE plan_code = $1`, [account.plan.code]);
  return set.rows[0]?.n ?? account.plan.dailyBroadcastSends;
}
