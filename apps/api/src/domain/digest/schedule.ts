/**
 * apps/api/src/domain/digest/schedule.ts — D9: decide which tenants are due for today's digest,
 * and enqueue exactly one `send_owner_digest` job each, exactly once, ever, per tenant per local
 * calendar day.
 *
 * MODELLED ON `jobs/worker.ts`'s `schedulePurges` — same shape (a scheduler that is a worker-tick
 * hook, never a job, because "a scheduler that is itself a job cannot recover from a crash",
 * `worker.ts`'s own header), same idempotency-key discipline — but the KEY is per-tenant, not
 * global, because unlike the four purge kinds (one shared interval for the whole platform) D9's
 * "window" is `digest.hourLocal` (owner-configurable, `domain/tenant/settings.ts`), which is a
 * PER-TENANT wall-clock hour, in the tenant's own time zone (Asia/Jerusalem unless changed). `Math.floor(now / interval)` has no meaning here —
 * there is no single interval two tenants' digest jobs could share.
 *
 * THE KEY SHAPE: `digest-<tenantId>-<yyyy-mm-dd>`, the calendar date in the tenant's time zone at
 * enqueue time. `jobs_idempotency_digest_forever` (migration 0130) is what makes this "at most
 * once, ever, per (tenant, local day)" a database property rather than a promise this function
 * keeps by being careful: a tick that runs the check twice, two worker processes racing the same
 * tenant on the same day, or this same tenant still being "due" on every tick for the rest of the
 * day (it is — `localHour >= hourLocal` stays true) all collapse to the identical row via
 * `enqueueStandalone`'s `ON CONFLICT DO NOTHING`, exactly like the purge scheduler's own race
 * (`test/integration/purge-scheduler.test.ts`; `test/integration/digest-scheduler.test.ts` is this
 * file's version of that same proof).
 *
 * WHY A SYSTEM-WIDE TABLE SCAN IS THE RIGHT SHAPE HERE (not a per-tenant job, not a cron entry per
 * tenant): the check is cheap (one query over `tenants`, no join), the cadence is minutes not
 * milliseconds (`config.worker.digestCheckIntervalMs`, default 60s — `app.ts`), and this product's
 * whole scale (a single owner's mailing list per tenant, `docs/00-README.md`) puts the tenant
 * count nowhere near where an index-only per-tenant timer table would earn its complexity. Worth
 * revisiting the day tenant count is large enough that a full scan every minute matters; not
 * today.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { parseTenantSettings } from '../tenant/settings.ts';

/** The local calendar date in the owner's time zone as `yyyy-mm-dd`: `en-CA` formats in that exact order. */
function localDateKey(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(at);
}

/** The local wall-clock hour in the owner's time zone, 0-23. */
function localHour(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  return Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
}

/**
 * The UTC instant this Date's wall-clock reading in `timeZone` corresponds to. Used the other
 * direction from the usual `Intl` call: given "today, at the tenant's local send hour", find the
 * instant that IS 24 hours before it in UTC terms — the digest's `windowStart`.
 *
 * Standard fixed-point technique for "local wall clock -> instant", correct across a DST
 * transition: the FIRST guess treats the wall-clock fields as UTC, then corrects by the actual
 * offset at that guessed instant, then repeats once more so a DST boundary crossed by the
 * correction itself is still accounted for (two iterations converge for every real time zone —
 * no zone shifts its offset by more than ~2h in one jump, so a single correction pass can only
 * ever be off by the width of that jump, and the second pass closes it).
 */
function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - at.getTime();
}

/** `yyyy-mm-dd` + an hour, read as local time in `timeZone`, returned as the UTC instant. */
export function localHourToUtc(dateKey: string, hour: number, timeZone = 'Asia/Jerusalem'): Date {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number];
  let guess = Date.UTC(y, m - 1, d, hour, 0, 0);
  for (let i = 0; i < 2; i++) guess = Date.UTC(y, m - 1, d, hour, 0, 0) - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

export type DueDigest = { tenantId: string; dateKey: string; windowStart: Date; windowEnd: Date };

/** Every ACTIVE tenant whose local clock has reached its configured digest hour today. */
export async function findDueDigests(tx: Tx, now: Date): Promise<DueDigest[]> {
  const r = await tx.query<{ id: string; settings: Record<string, unknown> }>(
    `SELECT id, settings FROM tenants WHERE status = 'active'`);

  const due: DueDigest[] = [];
  for (const row of r.rows) {
    const fields = parseTenantSettings(row.settings);
    if (!fields.digestEnabled) continue;
    if (localHour(now, fields.timezone) < fields.digestHourLocal) continue;
    const dateKey = localDateKey(now, fields.timezone);
    const windowEnd = localHourToUtc(dateKey, fields.digestHourLocal, fields.timezone);
    const windowStart = new Date(windowEnd.getTime() - 24 * 3_600_000);
    due.push({ tenantId: row.id, dateKey, windowStart, windowEnd });
  }
  return due;
}

/**
 * Enqueue `send_owner_digest` for every tenant `findDueDigests` names, on the SYSTEM connection —
 * this runs from the worker tick, with no tenant context and no triggering write to be
 * transactional with (the same reasoning `schedulePurges`'s own `enqueueStandalone` calls document).
 */
export async function scheduleOwnerDigests(db: Db, queue: Queue, now: Date): Promise<void> {
  const due = await db.withSystem((tx) => findDueDigests(tx, now));
  for (const d of due) {
    await queue.enqueueStandalone({
      kind: 'send_owner_digest',
      tenantId: d.tenantId,
      idempotencyKey: `digest-${d.tenantId}-${d.dateKey}`,
      payload: { windowStart: d.windowStart.toISOString(), windowEnd: d.windowEnd.toISOString() },
    });
  }
}
