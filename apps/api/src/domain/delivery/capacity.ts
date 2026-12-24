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
  quotaWindow?: 'calendar_day' | 'rolling_24h';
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
  /** When there may be room again. */
  windowEndsAt: Date;
  /** Room other batches are using right now; some of it may come back. */
  held: number;
};

export const reserveOf = (cap: number, percent: number): number =>
  percent <= 0 || cap < 5 ? 0 : Math.min(cap - 1, Math.max(1, Math.floor((cap * percent) / 100)));

const DAY_MS = 86_400_000;
/** A rolling quota frees one place at a time: wake when a batch of places has freed, not for each one. */
const ROLLING_BATCH = 50;

/** What is left, from ONE statement (one snapshot): a message moving from a hold to the count is never seen twice or not at all. */
async function countRoom(tx: Tx, input: CapacityInput) {
  const window = currentWindow(input.at, input.windowStartHour);
  const rolling = input.quotaWindow === 'rolling_24h';
  // The business's own cap is per our day; the provider's is per whatever the provider counts.
  const providerSince = rolling ? new Date(input.at.getTime() - DAY_MS + 1) : window.start;
  const cap = Math.max(0, Math.min(input.tenantDailyBudget ?? input.configDailyCap, input.providerDailyBudget));
  const reserved = reserveOf(cap, input.reservePercent);
  const providerReserved = reserveOf(input.providerDailyBudget, input.reservePercent);
  const r = (await tx.query<Record<'mine_m' | 'mine_t' | 'all_m' | 'all_t' | 'mine_h' | 'all_h' | 'mine_w' | 'all_w', string>>(
    `WITH s AS (
       SELECT count(*) FILTER (WHERE mailing AND tenant_id = $3 AND at >= $2) AS mine_m,
              count(*) FILTER (WHERE NOT mailing AND tenant_id = $3 AND at >= $2) AS mine_t,
              count(*) FILTER (WHERE mailing AND at >= $4) AS all_m,
              count(*) FILTER (WHERE NOT mailing AND at >= $4) AS all_t
         FROM outbound_handoffs WHERE provider = $1 AND at >= LEAST($2::timestamptz, $4::timestamptz)),
     h AS (
       SELECT COALESCE(sum(n) FILTER (WHERE tenant_id = $3), 0) AS mine_h, COALESCE(sum(n), 0) AS all_h
         FROM capacity_holds WHERE provider = $1 AND expires_at > $5),
     -- Mail the provider made wait, or that is due before the window closes, is spoken for.
     w AS (
       SELECT count(*) FILTER (WHERE tenant_id = $3) AS mine_w, count(*) AS all_w FROM jobs
        WHERE state IN ('queued', 'running') AND kind IN ('send_mail', 'send_dashboard_mail', 'send_owner_test', 'send_operator_alert')
          AND run_after <= $6)
     SELECT * FROM s, h, w`,
    [input.provider, window.start, input.tenantId, providerSince, input.at, window.end])).rows[0]!;
  const n = (k: keyof typeof r) => Number(r[k]);
  const mine = cap - n('mine_m') - n('mine_h') - Math.max(reserved, n('mine_t') + n('mine_w'));
  const everyone = input.providerDailyBudget - n('all_m') - n('all_h') - Math.max(providerReserved, n('all_t') + n('all_w'));
  let nextAt = window.end;
  if (rolling && everyone <= 0 && mine > 0) {
    const freed = (await tx.query<{ at: Date }>(
      `SELECT max(at) AS at FROM (SELECT at FROM outbound_handoffs WHERE provider = $1 AND at >= $2 ORDER BY at LIMIT ${ROLLING_BATCH}) x`,
      [input.provider, providerSince])).rows[0]?.at;
    if (freed) nextAt = new Date(freed.getTime() + DAY_MS);
  }
  return {
    cap, reserved, providerReserved, nextAt,
    room: Math.max(0, Math.min(mine, everyone)),
    used: n('mine_m') + n('mine_t'),
    waitingMail: n('mine_w'),
    held: everyone <= mine ? n('all_h') : n('mine_h'),
  };
}

export async function readCapacity(db: Db, input: CapacityInput): Promise<Capacity> {
  const c = await db.withSystem((tx) => countRoom(tx, input));
  const committed = await db.withTenant(input.tenantId, async (tx) => Number((await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients br JOIN broadcasts b ON b.tenant_id = br.tenant_id AND b.id = br.broadcast_id
      WHERE br.tenant_id = $1 AND br.status IN ('queued', 'sending') AND b.status IN ('sending', 'scheduled')
        AND ($2::uuid IS NULL OR b.id <> $2::uuid)`, [input.tenantId, input.broadcastId ?? null])).rows[0]!.n));
  return {
    dailyLimit: c.cap,
    reserved: c.reserved,
    usedToday: c.used,
    roomToday: c.room,
    perDay: Math.max(0, Math.min(c.cap - c.reserved, input.providerDailyBudget - c.providerReserved)),
    waitingMail: c.waitingMail,
    committed,
    windowEndsAt: c.nextAt,
    held: c.held,
  };
}

/**
 * Take up to `want` places before sending. One taker at a time per provider, so two workers cannot take the same room.
 * The hold dies after `ttlMs` without a message: a crashed worker loses its room for no longer than that.
 */
export async function reserveRoom(deps: SendingDeps, tenantId: string, at: Date, want: number, ttlMs: number): Promise<{ id: string | null; n: number }> {
  const input = await inputFor(deps, tenantId, at, null);
  return deps.db.withSystem(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('capacity:' || $1))`, [input.provider]);
    await tx.query(`DELETE FROM capacity_holds WHERE provider = $1 AND expires_at <= $2`, [input.provider, at]);
    const n = Math.min(want, (await countRoom(tx, input)).room);
    if (n <= 0) return { id: null, n: 0 };
    const id = (await tx.query<{ id: string }>(
      `INSERT INTO capacity_holds (tenant_id, provider, n, expires_at) VALUES ($1,$2,$3,$4) RETURNING id`,
      [tenantId, input.provider, n, new Date(at.getTime() + ttlMs)])).rows[0]!.id;
    return { id, n };
  });
}

export const releaseRoom = (db: Db, id: string): Promise<unknown> =>
  db.withSystem((tx) => tx.query(`DELETE FROM capacity_holds WHERE id = $1`, [id]));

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

async function inputFor(deps: SendingDeps, tenantId: string, at: Date, broadcastId: string | null): Promise<CapacityInput> {
  const tenantDailyBudget = await deps.db.withTenant(tenantId, (tx) => tenantDailyCap(tx, tenantId, deps));
  const caps = deps.outboundMail.senderCapabilities();
  return {
    tenantId, at, broadcastId, tenantDailyBudget, provider: deps.outboundMail.provider,
    providerDailyBudget: caps.dailyBudget, quotaWindow: caps.quotaWindow ?? 'calendar_day',
    windowStartHour: deps.windowStartHour, configDailyCap: deps.configDailyCap, reservePercent: deps.reservePercent,
  };
}

/** The one call for a screen: this business's use of today's limit. Opens its own transactions; call it outside one. */
export async function sendingCapacity(deps: SendingDeps, tenantId: string, at: Date, broadcastId: string | null = null): Promise<Capacity> {
  return readCapacity(deps.db, await inputFor(deps, tenantId, at, broadcastId));
}
