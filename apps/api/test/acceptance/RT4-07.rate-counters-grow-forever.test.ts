/**
 * RT4-07 (AI Red Team, pass 4 — **Medium**) — *stage ①.5 writes one permanent `rate_counters`
 * row per attacker-chosen claimed domain, and the sweep that would remove them is scheduled by
 * nothing.*
 *
 * Two facts, each correct on its own, that were never checked against each other:
 *
 *   1. RT3-04 (fix round 6A) removed pre-auth DROPPING — the right call, and the reason it is
 *      safe is stated in `rateGate.ts`'s Amendment 3: *"RT-04's original forensic-growth concern
 *      is closed by controls that do not require dropping mail: RT2-07's quarantine ceiling
 *      already bounds the DASHBOARD anomaly ... and `purge_after` bounds how long any of it is
 *      retained."* `purge_after` bounds `inbound_messages`. It does not touch `rate_counters`.
 *   2. `purge_old_rate_counters` exists (migration `0009`) and migration `0140`'s own header
 *      already recorded that *"nothing in the product schedules it — the same 'implemented is not
 *      wired' state `purge_jobs` itself was in before migration 0122"*. `app.ts`'s `purgeKinds`
 *      lists five kinds; this is not one of them. The note was filed; the wire was never run.
 *
 * So `checkPreAuthRate` — which runs before the auth gate, on every message, for unauthenticated
 * traffic, keyed on `preauth:domain:<hash of the CLAIMED domain>|tenant:<id>` in a fixed HOURLY
 * window — inserts a row the attacker names, that nothing ever deletes. The claimed domain is
 * free to vary (it is unverified by construction at this stage; that is the whole point of the
 * stage) and the window rolls hourly, so the growth is `distinct domains x tenants x hours`,
 * unbounded, from traffic that carries no valid signature and costs the sender nothing.
 *
 * This is RT-04's original finding — *"an attacker with no valid signature and no relationship
 * to the tenant sent the cheapest, and only unmetered, traffic on the platform, writing an
 * unbounded number of rows"* — reopened, in the one table the meter itself writes to, by the
 * removal of the drop that used to bound it.
 *
 * THE INVARIANT (red at HEAD): every table the pre-auth path writes to is on a retention sweep
 * that actually runs.
 *
 * AMENDED IN-FILE, fix round 7B (disclosed, `docs/review/regressions/rt4/README.md`'s own
 * "moves unchanged" convention does not apply where the ORIGINAL red-at-HEAD assertion would
 * still be green for the WRONG reason once the fix lands): the original body ran the whole
 * scenario on `systemClock` with no time advance at all, then asserted the row count had
 * dropped. That only holds if the sweep's TTL is near-ZERO relative to real elapsed test time —
 * which would also purge a counter still inside its OWN live window, resetting an
 * attacker's (or, worse, an innocent tenant's) count mid-window. `checkPreAuthRate`'s window is a
 * fixed HOUR (`rateGate.ts`); the fix's TTL (`RATE_COUNTERS_TTL_HOURS`, default 2h) is
 * deliberately longer than that, so THIS test's clock is now the injected `manualClock` (the
 * SAME one `RT-08.webhook-triple-body-binding.test.ts` uses for its own "advance past a real
 * retention window" case) — advanced explicitly past the TTL before asserting deletion, and a
 * SECOND case (the task brief's own "innocent case") proves a counter still inside its window
 * survives the identical sweep, which the original single-assertion shape could never have
 * caught (it had no way to represent "too soon to purge" at all).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const DOMAINS = 25;
const TTL_HOURS = 2; // RATE_COUNTERS_TTL_HOURS default — pinned explicitly, not left implicit.

async function countPreauthRows(t: TestApp): Promise<number> {
  const r = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM rate_counters WHERE scope_key LIKE 'preauth:domain:%'`))
    .rows[0]!.n);
  return Number(r);
}

describe('RT4-07: unauthenticated pre-auth traffic must not grow a table forever', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The purge scheduler is on, at the tightest interval the harness allows, so "nothing ever
    // deletes these" is a claim about the PRODUCT's schedule, not about a disabled worker.
    // manualClock (RT4-07 amendment, fix round 7B): the pre-auth window and the purge TTL are
    // both HOURS long — a real-time test cannot represent "old enough to purge" without either
    // sleeping for hours or racing the wall clock's own minute, so this test drives time itself,
    // exactly like RT-08's own retention test does for the nonce sweep.
    t = await createTestApp({
      label: 'rt4-07', clock: manualClock('2026-09-08T09:00:00.000Z'),
      env: { PURGE_INTERVAL_MS: '1000', RATE_COUNTERS_TTL_HOURS: String(TTL_HOURS) },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a claimed domain the attacker invents leaves no permanent row behind once the window is old', async () => {
    for (let i = 0; i < DOMAINS; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `x@throwaway-${i}.example`, body: 'הצטרפות',
        messageId: `<rt4-07-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
    assert.equal(await countPreauthRows(t), DOMAINS,
      'setup check: 25 distinct claimed domains really do write 25 distinct rows');

    // Past the TTL (comfortable margin, not an exact multiple — real margin, matching RT-08's own
    // reasoning) — the SAME injected clock rateGate.ts#bump wrote window_start from.
    await (t.clock as ManualClock).advance((TTL_HOURS + 1) * 3600 * 1000);
    // Run the product's own purge schedule to completion — whatever it schedules, it schedules.
    await t.app.worker.drain();

    const preauth = await countPreauthRows(t);
    assert.equal(preauth, 0,
      `${preauth} pre-auth counter rows survive ${DOMAINS} forged messages naming ${DOMAINS} `
      + `invented domains, ${TTL_HOURS + 1}h past the TTL — \`purge_old_rate_counters\` must be `
      + 'in `purgeKinds` and must actually run, or the row count is a monotonic function of how '
      + 'much unsigned mail a stranger chooses to send');
  });

  it('innocent case: a counter still inside its own window survives the identical sweep', async () => {
    // The clock is now TTL+1h past the first case's start — a FRESH message here opens a BRAND
    // NEW window bucket (checkPreAuthRate's window is the fixed hour containing "now"), zero
    // elapsed time old, deliberately the innocent case the fix must not collaterally purge.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'x@innocent-live.example', body: 'הצטרפות',
      messageId: '<rt4-07-innocent@innocent-live.example>', scenario: scenarios.dmarcFail(),
    });
    const beforeSweep = await countPreauthRows(t);
    assert.equal(beforeSweep, 1, 'setup check: the innocent message wrote its own counter row');

    // Advance by LESS than the TTL and run the sweep again — the row must still be there.
    await (t.clock as ManualClock).advance(30 * 60 * 1000); // 30 minutes, well under TTL_HOURS
    await t.app.worker.drain();

    assert.equal(await countPreauthRows(t), 1,
      'a counter inside its own live window must survive the sweep — purging it early would '
      + "reset an in-progress window's count, the exact correctness cost a too-short TTL would pay");
  });

  it('the sweep the schema already ships is actually wired into the worker', async () => {
    // `implemented is not wired` (CLAUDE.md §3) — grep for the call site, in the product.
    const { readFile } = await import('node:fs/promises');
    const appSource = await readFile(
      new URL('../../src/app.ts', import.meta.url), 'utf8');
    assert.match(appSource, /purge_rate_counters|purge_old_rate_counters/,
      'migration 0009 defines `purge_old_rate_counters` and migration 0140 already recorded that '
      + 'nothing calls it; a retention function no scheduler enqueues does not exist');
  });
});
