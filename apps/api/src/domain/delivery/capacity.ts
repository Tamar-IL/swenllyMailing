/**
 * How much of the daily limit is left, and how long a mailing of N people will take.
 *
 * Used by the send job, the send review, the report and `GET /api/sending-capacity` (the plan screen).
 *
 * A small part of the limit is kept for mail that answers a person (confirmations, welcomes, codes, notices), so a big
 * mailing cannot starve sign-ups. Such mail eats that part first; only beyond it does it eat the mailing's room.
 * The provider counts the whole account, so the tighter of "this business" and "everyone together" decides.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { OutboundMailPort } from '../../ports/types.ts';
import { planDailySendCap } from '../billing/entitlements.ts';
import { currentWindow } from '../broadcast/pace.ts';

export type CapacityConfig = {
  windowStartHour: number;
  configDailyCap: number;
  /** `BROADCAST_TRANSACTIONAL_RESERVE_PERCENT`. */
  reservePercent: number;
};

export type CapacityInput = CapacityConfig & {
  tenantId: string;
  at: Date;
  provider: string;
  providerDailyBudget: number;
  /** The business's own cap (support's or the plan's), `null` = the config default. */
  tenantDailyBudget: number | null;
  /** The mailing being asked about: its own queued people are not "ahead" of it. */
  broadcastId?: string | null;
};

export type Capacity = {
  dailyLimit: number;
  /** Kept for confirmations and notices. */
  reserved: number;
  /** Everything of this business handed to the provider in this window. */
  usedToday: number;
  /** Mailing messages that may still leave in this window. */
  roomToday: number;
  /** Mailing messages a full day can carry. */
  perDay: number;
  /** Confirmations, notices and codes waiting to be sent. */
  waitingMail: number;
  /** People still queued in this business's other mailings. */
  committed: number;
  windowEndsAt: Date;
};

export const reserveOf = (cap: number, percent: number): number =>
  percent <= 0 || cap < 5 ? 0 : Math.min(cap - 1, Math.max(1, Math.floor((cap * percent) / 100)));

export async function readCapacity(db: Db, input: CapacityInput): Promise<Capacity> {
  const window = currentWindow(input.at, input.windowStartHour);
  const cap = Math.max(0, Math.min(input.tenantDailyBudget ?? input.configDailyCap, input.providerDailyBudget));
  const reserved = reserveOf(cap, input.reservePercent);
  const providerReserved = reserveOf(input.providerDailyBudget, input.reservePercent);

  const counts = await db.withSystem(async (tx) => {
    const sent = (await tx.query<Record<'mine_m' | 'mine_t' | 'all_m' | 'all_t', string>>(
      `SELECT count(*) FILTER (WHERE mailing AND tenant_id = $3)::text AS mine_m,
              count(*) FILTER (WHERE NOT mailing AND tenant_id = $3)::text AS mine_t,
              count(*) FILTER (WHERE mailing)::text AS all_m,
              count(*) FILTER (WHERE NOT mailing)::text AS all_t
         FROM outbound_handoffs WHERE provider = $1 AND at >= $2`, [input.provider, window.start, input.tenantId])).rows[0]!;
    // Mail the provider made wait, or that is due before the window closes, is spoken for.
    const waiting = (await tx.query<{ mine: string; everyone: string }>(
      `SELECT count(*) FILTER (WHERE tenant_id = $1)::text AS mine, count(*)::text AS everyone FROM jobs
        WHERE state IN ('queued', 'running') AND kind IN ('send_mail', 'send_dashboard_mail', 'send_owner_test', 'send_operator_alert')
          AND run_after <= $2`, [input.tenantId, window.end])).rows[0]!;
    return { sent, waiting };
  });
  const committed = await db.withTenant(input.tenantId, async (tx) => Number((await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients br JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
      WHERE br.tenant_id = $1 AND br.status IN ('queued', 'sending') AND b.status IN ('sending', 'scheduled')
        AND ($2::uuid IS NULL OR b.id <> $2::uuid)`, [input.tenantId, input.broadcastId ?? null])).rows[0]!.n));

  const { sent, waiting } = counts;
  const mine = cap - Number(sent.mine_m) - Math.max(reserved, Number(sent.mine_t) + Number(waiting.mine));
  const everyone = input.providerDailyBudget - Number(sent.all_m) - Math.max(providerReserved, Number(sent.all_t) + Number(waiting.everyone));
  return {
    dailyLimit: cap,
    reserved,
    usedToday: Number(sent.mine_m) + Number(sent.mine_t),
    roomToday: Math.max(0, Math.min(mine, everyone)),
    perDay: Math.max(0, Math.min(cap - reserved, input.providerDailyBudget - providerReserved)),
    waitingMail: Number(waiting.mine),
    committed,
    windowEndsAt: window.end,
  };
}

export type SendEstimate = {
  /** Calendar windows in which messages leave. 0 = nobody to send to; `null` = the limit is zero. */
  days: number | null;
  today: number;
  perDay: number;
  /** People of other mailings that go first. */
  ahead: number;
  finishAt: Date | null;
};

export function estimateSend(capacity: Capacity, people: number, at: Date, ahead = capacity.committed): SendEstimate {
  const { roomToday, perDay } = capacity;
  const total = ahead + people;
  const today = Math.max(0, Math.min(people, roomToday - ahead));
  const base = { today, perDay, ahead };
  if (people === 0) return { ...base, days: 0, finishAt: at };
  if (total <= roomToday) return { ...base, days: 1, finishAt: at };
  if (perDay === 0) return { ...base, days: null, finishAt: null };
  const later = Math.ceil((total - roomToday) / perDay);
  return { ...base, days: later + (today > 0 ? 1 : 0), finishAt: new Date(capacity.windowEndsAt.getTime() + (later - 1) * 86_400_000) };
}

/**
 * F6 + billing §5.4: the business's own daily cap, `null` = the config default. The plan's cap (the trial's) can only
 * LOWER what support or the config default allows, never raise it.
 */
export async function tenantDailyCap(tx: Tx, tenantId: string, opts: { billingEnabled: boolean; configDailyCap: number }): Promise<number | null> {
  const own = (await tx.query<{ daily_send_budget: number | null }>(`SELECT daily_send_budget FROM tenants WHERE id = $1`, [tenantId])).rows[0]?.daily_send_budget ?? null;
  if (!opts.billingEnabled) return own;
  const planCap = await planDailySendCap(tx, tenantId);
  return planCap === null ? own : Math.min(own ?? opts.configDailyCap, planCap);
}

export type SendingDeps = {
  db: Db;
  outboundMail: OutboundMailPort;
  billingEnabled: boolean;
  windowStartHour: number;
  configDailyCap: number;
  reservePercent: number;
};

/** The one call for a screen: this business's use of today's limit. Opens its own transactions; call it outside one. */
export async function sendingCapacity(deps: SendingDeps, tenantId: string, at: Date, broadcastId: string | null = null): Promise<Capacity> {
  const tenantDailyBudget = await deps.db.withTenant(tenantId, (tx) => tenantDailyCap(tx, tenantId, deps));
  return readCapacity(deps.db, {
    tenantId, at, broadcastId, tenantDailyBudget, provider: deps.outboundMail.provider,
    providerDailyBudget: deps.outboundMail.senderCapabilities().dailyBudget,
    windowStartHour: deps.windowStartHour, configDailyCap: deps.configDailyCap, reservePercent: deps.reservePercent,
  });
}
