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
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';

const DOMAINS = 25;

describe('RT4-07: unauthenticated pre-auth traffic must not grow a table forever', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The purge scheduler is on, at the tightest interval the harness allows, so "nothing ever
    // deletes these" is a claim about the PRODUCT's schedule, not about a disabled worker.
    t = await createTestApp({ label: 'rt4-07', env: { PURGE_INTERVAL_MS: '1000' } });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a claimed domain the attacker invents leaves no permanent row behind', async () => {
    for (let i = 0; i < DOMAINS; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `x@throwaway-${i}.example`, body: 'הצטרפות',
        messageId: `<rt4-07-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
    // Run the product's own purge schedule to completion — whatever it schedules, it schedules.
    await t.app.worker.drain();

    const preauth = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM rate_counters WHERE scope_key LIKE 'preauth:domain:%'`))
      .rows[0]!.n);

    assert.ok(Number(preauth) < DOMAINS,
      `${preauth} pre-auth counter rows survive ${DOMAINS} forged messages naming ${DOMAINS} `
      + 'invented domains, and `purge_old_rate_counters` is in no `purgeKinds` list — so the '
      + 'row count is a monotonic function of how much unsigned mail a stranger chooses to send');
  });

  it('the sweep the schema already ships is actually wired into the worker', async () => {
    // `implemented is not wired` (CLAUDE.md §3) — grep for the call site, in the product.
    const { readFile } = await import('node:fs/promises');
    const appSource = await readFile(
      new URL('../../../../../apps/api/src/app.ts', import.meta.url), 'utf8');
    assert.match(appSource, /purge_rate_counters|purge_old_rate_counters/,
      'migration 0009 defines `purge_old_rate_counters` and migration 0140 already recorded that '
      + 'nothing calls it; a retention function no scheduler enqueues does not exist');
  });
});
