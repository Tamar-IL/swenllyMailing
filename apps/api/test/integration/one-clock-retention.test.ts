/**
 * apps/api/test/integration/one-clock-retention.test.ts — fix round 5, item 0's audit:
 * "Audit purge.ts's other sweeps ... for the same mix while you are there; fix and test any you
 * find" (CLAUDE.md §3, "One clock").
 *
 * `purge_expired_jobs` was not the only sweep in `db/migrations/0009_retention.sql` /
 * `0040_job_lease_and_outbound_retention.sql` comparing an INJECTED-clock-stamped deadline
 * (`subscribers.pending_expires_at`, `inbound_messages.purge_after`, `outbound_sends.sent_at` —
 * all written from `deps.clock.now()`, never a bare `now()` default; see `subscribe.ts`,
 * `webhooks.inbound.ts`, `sendMail.ts`/`broadcast/send.ts`) against SQL `now()`. Migration
 * `0140_one_clock_retention_sweeps.sql` threads the same clock through all of them; these tests
 * prove it the same way `jobs-retention.test.ts` proves it for `purge_jobs`: a manual clock
 * started far behind the real wall clock, an "innocent" row well inside its own TTL on that
 * clock, and a sweep run through the REAL scheduled path (`worker.tick()`), not the SQL function
 * called directly — the old bug reads SQL `now()` as "years ahead" and deletes the row on its
 * very first sweep regardless of the injected clock's own TTL arithmetic.
 *
 * `purge_expired_consent_records` got the identical mechanical fix (see the migration) but is not
 * independently regression-tested here: its own F4 guard (never purge a live ACTIVE subscriber's
 * evidence) already fails closed regardless of which clock is used, so the worst a clock
 * disagreement can do there is delete evidence for an already-unsubscribed address SLIGHTLY
 * earlier or later than intended — a real but much narrower residual than the other four sweeps,
 * whose old-bug failure mode was "purge nearly everything, nearly immediately". Left as a
 * documented scope decision, not an oversight.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const DAY_MS = 86_400_000;

describe('purge_pending_subscribers / purge_raw_inbound: One clock (fix round 5)', () => {
  let t: TestApp; let shop: TestTenant; let clock: ManualClock;
  const PURGE_INTERVAL_MS = 1000;
  const PENDING_TTL_DAYS = 1;
  const EMAIL = 'reader@shop.co.il';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // Deliberately far behind the real wall clock SQL now() reads — see jobs-retention.test.ts's
    // identical reasoning. Any real date this suite runs on is guaranteed to be well past both
    // TTLs measured from 2020-01-01.
    clock = manualClock('2020-01-01T00:00:00.000Z');
    t = await createTestApp({
      label: 'oneclockpending', clock,
      env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS), PENDING_SUBSCRIBER_TTL_DAYS: String(PENDING_TTL_DAYS) },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a PENDING subscriber and a fresh raw inbound row both survive the FIRST sweep, ' +
     'even though SQL now() reads years ahead of pending_expires_at/purge_after', async () => {
    // `deliverInbound` itself drains the queue, and this is the app's first-ever tick — the
    // scheduler's throttle starts at -Infinity, so all five purge kinds run inline, in the SAME
    // call, against a subscriber and an inbound_messages row this very request just created.
    // Under the old bug this deleted both before this call even returned.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: EMAIL, body: 'הצטרפות', messageId: '<sub-1@shop.co.il>',
    });

    const rows = await subscribers(t.db, shop.id);
    const row = rows.find((r) => r.email === EMAIL);
    assert.ok(row, 'expected the pending subscriber to survive the very first purge sweep');
    assert.equal(row.status, 'PENDING');

    const inbound = await t.db.withSystem((tx) => tx.query<{ text_body: string | null }>(
      `SELECT text_body FROM inbound_messages WHERE provider_message_id = '<sub-1@shop.co.il>'`));
    assert.equal(inbound.rows.length, 1);
    assert.notEqual(inbound.rows[0]?.text_body, null,
      'a 1-day-fresh raw inbound row must survive a 14-day TTL purge, not be nulled on sight');
  });

  it('the SAME subscriber purges once the injected clock actually crosses their TTL', async () => {
    // A day-scale jump crosses thousands of 1s purge windows, so the scheduler's idempotency key
    // is fresh and the sweep runs again (mirrors `jobs-retention.test.ts`'s window-crossing step).
    await clock.advance((PENDING_TTL_DAYS + 1) * DAY_MS);
    await t.app.worker.tick();
    await t.app.worker.drain();

    const rows = await subscribers(t.db, shop.id);
    assert.ok(!rows.some((r) => r.email === EMAIL),
      'expected the now-expired pending subscriber to be purged once the injected clock says so');
  });

  it('the SAME raw inbound row purges once the injected clock crosses the 14-day RAW_INBOUND_TTL', async () => {
    // Already 1 + PENDING_TTL_DAYS(1) = 2 days old on the injected clock from the previous step;
    // push well past the default 14-day RAW_INBOUND_TTL_DAYS.
    await clock.advance(20 * DAY_MS);
    await t.app.worker.tick();
    await t.app.worker.drain();

    const inbound = await t.db.withSystem((tx) => tx.query<{ text_body: string | null }>(
      `SELECT text_body FROM inbound_messages WHERE provider_message_id = '<sub-1@shop.co.il>'`));
    assert.equal(inbound.rows[0]?.text_body, null,
      'expected the raw body to be purged once the injected clock crosses the 14-day TTL');
  });
});

describe('purge_outbound_sends: One clock (fix round 5)', () => {
  let t: TestApp; let shop: TestTenant; let clock: ManualClock;
  const PURGE_INTERVAL_MS = 1000;
  const TTL_DAYS = 400; // OUTBOUND_SENDS_TTL_DAYS default

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2020-01-01T00:00:00.000Z');
    t = await createTestApp({ label: 'oneclockoutbound', clock, env: { PURGE_INTERVAL_MS: String(PURGE_INTERVAL_MS) } });
    shop = await createTenant(t.db, 'shop');
    // No consent record for this address at all — the simplest eligible-once-past-TTL case
    // (mirrors `outbound-sends-retention.test.ts`'s own `NO_CONSENT` fixture), inserted with
    // `sent_at` bound to the SAME injected clock the scheduled sweep will read.
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, template_id, email, sent_at)
       VALUES ($1,'fake-outbound','one-clock-msg','system','welcome','stranger@elsewhere.example'::citext,$2)`,
      [shop.id, clock.now()]));
  });
  after(async () => { await t?.drop(); });

  it('a send row 1 day old on the injected clock survives the FIRST sweep, ' +
     'even though SQL now() is years ahead of sent_at', async () => {
    await clock.advance(DAY_MS);
    await t.app.worker.tick();
    await t.app.worker.drain();

    const rows = await t.db.withTenant(shop.id, (tx) => tx.query(
      `SELECT 1 FROM outbound_sends WHERE provider_message_id = 'one-clock-msg'`));
    assert.equal(rows.rowCount, 1, 'a 1-day-old send must survive a 400-day TTL sweep');
  });

  it('the SAME row purges once the injected clock actually crosses the 400-day TTL', async () => {
    await clock.advance((TTL_DAYS + 2) * DAY_MS);
    await t.app.worker.tick();
    await t.app.worker.drain();

    const rows = await t.db.withTenant(shop.id, (tx) => tx.query(
      `SELECT 1 FROM outbound_sends WHERE provider_message_id = 'one-clock-msg'`));
    assert.equal(rows.rowCount, 0, 'expected the now-expired send row to be purged');
  });
});
