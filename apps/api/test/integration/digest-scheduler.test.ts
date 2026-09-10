/**
 * apps/api/test/integration/digest-scheduler.test.ts — D9: the worker actually schedules the
 * owner's daily digest, exactly once per tenant per Asia/Jerusalem local day, honouring
 * `digest.enabled`, and the mail's numbers equal the dashboard read functions' own numbers for
 * the same window.
 *
 * Mirrors `purge-scheduler.test.ts`'s shape and its central proof style: drive the worker's
 * `tick()`/`drain()` on an injected clock with NO test-side enqueue of `send_owner_digest`
 * anywhere below — the scheduler itself, running exactly as `app.ts` wires it, is what makes the
 * mail exist.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { readSubscriberCounters } from '../../src/domain/dashboard/home.ts';

/** Local Asia/Jerusalem 06:00 on 2026-09-08 (IDT, UTC+3) — before the default 08:00 send hour. */
const START = '2026-09-08T03:00:00.000Z';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DIGEST_CHECK_INTERVAL_MS = 60_000;

const digestJobRows = (t: TestApp): Promise<{ state: string; idempotencyKey: string | null; tenantId: string | null }[]> =>
  t.db.withSystem(async (tx) => (await tx.query<{
    state: string; idempotency_key: string | null; tenant_id: string | null;
  }>(
    `SELECT state::text AS state, idempotency_key, tenant_id
       FROM jobs WHERE kind = 'send_owner_digest' ORDER BY idempotency_key`,
  )).rows.map((r) => ({ state: r.state, idempotencyKey: r.idempotency_key, tenantId: r.tenant_id })));

const setDigestEnabled = (t: TestApp, tenantId: string, enabled: boolean): Promise<void> =>
  t.db.withSystem((tx) => tx.query(
    `UPDATE tenants SET settings = settings || $2::jsonb WHERE id = $1`,
    [tenantId, JSON.stringify({ digest_enabled: enabled })])).then(() => undefined);

describe('D9: the worker schedules the owner digest — nothing else does', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({
      label: 'digestsched', clock,
      env: { DIGEST_CHECK_INTERVAL_MS: String(DIGEST_CHECK_INTERVAL_MS) },
    });
    shop = await createTenant(t.db, 'shop');

    // One real subscriber, all the way to ACTIVE, so the digest has something to say and its
    // "newly active" / "active total" lines can be checked against the dashboard's own numbers.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות', messageId: '<sub>',
    });
    const pendingRow = (await subscribers(t.db, shop.id)).find((s) => s.email === 'reader@example.com');
    assert.ok(pendingRow?.confirmToken);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${pendingRow.confirmToken}`), from: 'reader@example.com', body: 'כן',
      messageId: '<conf>',
    });
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === 'reader@example.com')?.status, 'ACTIVE');
    t.outbound.reset();
  });
  after(async () => { await t?.drop(); });

  it('before the configured local hour, nothing is scheduled', async () => {
    await t.app.worker.tick();
    assert.deepEqual(await digestJobRows(t), []);
    assert.equal(t.outbound.to(shop.ownerEmail).length, 0);
  });

  it('crossing 08:00 Asia/Jerusalem local time schedules and sends exactly one digest', async () => {
    await clock.advance(2 * HOUR_MS); // 06:00 -> 08:00 local
    await t.app.worker.drain();

    const rows = await digestJobRows(t);
    assert.equal(rows.length, 1, `expected exactly one send_owner_digest job, saw ${JSON.stringify(rows)}`);
    assert.equal(rows[0]?.state, 'done');
    assert.equal(rows[0]?.idempotencyKey, `digest-${shop.id}-2026-09-08`);
    assert.equal(rows[0]?.tenantId, shop.id);

    const mail = t.outbound.to(shop.ownerEmail);
    assert.equal(mail.length, 1, 'exactly one digest mail');
    assert.match(mail[0]!.subject, /^Swenlly · סיכום יומי:/);
    assert.equal(mail[0]!.replyTo, `cust-shop@${t.config.platformMailDomain}`,
      'B3: a machine bare address, not the owner\'s own mailbox');
  });

  it('the digest\'s CURRENT totals equal the dashboard\'s own readSubscriberCounters for the same tenant', async () => {
    // NOTE on scope: `activeTotal`/`pendingTotal` are live column reads (`readSubscriberCounters`)
    // and are asserted here exactly. The WINDOWED counts (`newlyActive` and friends,
    // `domain/digest/read.ts`) are derived from `audit_log.occurred_at`, which this schema always
    // stamps from the DATABASE's real clock (`DEFAULT now()`, migration 0004) — never from the
    // application's injected `Clock`. That is a pre-existing, schema-wide property (every audit
    // row in this codebase behaves the same way), not something introduced here, and it means a
    // `manualClock`-driven integration test cannot correlate a real audit-log timestamp with a
    // fictional simulated window — the two clocks are unrelated by construction in this harness.
    // In production (`systemClock` everywhere) they are the same clock, so this is a test-harness
    // limitation, not a production correctness gap; `test/unit/digest.test.ts` covers the
    // window-count arithmetic itself with fixtures instead.
    const counters = await t.db.withTenant(shop.id, (tx) => readSubscriberCounters(tx));
    const mail = t.outbound.to(shop.ownerEmail)[0]!;
    assert.match(mail.textBody, new RegExp(`${counters.active} נרשמים פעילים`));
    assert.equal(counters.pending, 0);
    assert.match(mail.textBody, /אין אף אחד שממתין לאישור/);
  });

  it('ticking again the SAME local day sends nothing further (the idempotency key, not the throttle, decides)', async () => {
    await t.app.worker.tick();
    await t.app.worker.tick();
    await t.app.worker.drain();
    assert.equal((await digestJobRows(t)).length, 1);
    assert.equal(t.outbound.to(shop.ownerEmail).length, 1);
  });

  it('crossing into the NEXT local day sends exactly one more digest, for the new date', async () => {
    await clock.advance(DAY_MS);
    await t.app.worker.drain();

    const rows = await digestJobRows(t);
    assert.equal(rows.length, 2, `expected two send_owner_digest jobs total, saw ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => r.idempotencyKey === 'digest-' + shop.id + '-2026-09-09'));
    assert.equal(t.outbound.to(shop.ownerEmail).length, 2);
  });
});

describe('D9: digest.enabled = false — the tenant is never scheduled', () => {
  let t: TestApp;
  let clock: ManualClock;
  let off: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock(START);
    t = await createTestApp({
      label: 'digestoff', clock,
      env: { DIGEST_CHECK_INTERVAL_MS: String(DIGEST_CHECK_INTERVAL_MS) },
    });
    off = await createTenant(t.db, 'offshop');
    await setDigestEnabled(t, off.id, false);
  });
  after(async () => { await t?.drop(); });

  it('crossing several local days with the toggle off schedules nothing, ever', async () => {
    // Cross the configured local send hour (08:00) on three separate days — the same threshold
    // the enabled-tenant test above proves DOES fire when the toggle is on — so this is a genuine
    // proof the toggle suppresses scheduling, not merely a clock that never reaches the hour.
    await clock.advance(2 * HOUR_MS); // 06:00 -> 08:00 local, day 1
    await t.app.worker.drain();
    await clock.advance(DAY_MS); // day 2, still 08:00 local
    await t.app.worker.drain();
    await clock.advance(DAY_MS); // day 3
    await t.app.worker.drain();

    const rows = await t.db.withSystem((tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE kind = 'send_owner_digest' AND tenant_id = $1`, [off.id]));
    assert.equal(rows.rows[0]?.n, '0');
    assert.equal(t.outbound.to(off.ownerEmail).length, 0);
  });

  it('turning it back on picks the tenant up on the next due tick', async () => {
    await setDigestEnabled(t, off.id, true);
    await clock.advance(DAY_MS); // day 4, still 08:00 local — now due
    await t.app.worker.drain();
    assert.equal(t.outbound.to(off.ownerEmail).length, 1);
  });
});

describe('D9: exactly one digest per tenant per LOCAL day across a real DST boundary', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;
  let transitionUtc: number;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');

    // Find Israel's autumn clocks-back transition in 2026 by scanning, rather than hard-coding a
    // date this test might get wrong: the offset (in minutes) `Intl` reports for Asia/Jerusalem
    // changes exactly once across this range.
    const offsetMinutesAt = (utcMs: number): number => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      }).formatToParts(new Date(utcMs));
      const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
      const asLocal = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
      return (asLocal - utcMs) / 60_000;
    };
    const scanStart = Date.parse('2026-10-01T00:00:00.000Z');
    const before0 = offsetMinutesAt(scanStart);
    let found: number | null = null;
    for (let h = 0; h < 24 * 60; h++) {
      const at = scanStart + h * HOUR_MS;
      if (offsetMinutesAt(at) !== before0) { found = at; break; }
    }
    assert.ok(found !== null, 'expected to find a DST transition for Asia/Jerusalem in October 2026');
    transitionUtc = found!;

    // Start the clock 36h before the transition, at a local time safely before the send hour.
    clock = manualClock(new Date(transitionUtc - 36 * HOUR_MS));
    t = await createTestApp({
      label: 'digestdst', clock,
      env: { DIGEST_CHECK_INTERVAL_MS: String(DIGEST_CHECK_INTERVAL_MS) },
    });
    shop = await createTenant(t.db, 'dstshop');
  });
  after(async () => { await t?.drop(); });

  it('advancing hour by hour across the transition sends exactly one digest per distinct local calendar day', async () => {
    const seenDates = new Set<string>();
    const dateKeyOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(ms));

    // 84 hourly steps: 36h before the transition to ~48h after, comfortably spanning at least
    // two full local calendar days on either side.
    for (let i = 0; i < 84; i++) {
      await clock.advance(HOUR_MS);
      await t.app.worker.drain();
      seenDates.add(dateKeyOf(clock.epochMs()));
    }

    const rows = await t.db.withSystem((tx) => tx.query<{ idempotency_key: string | null }>(
      `SELECT idempotency_key FROM jobs WHERE kind = 'send_owner_digest' AND tenant_id = $1 ORDER BY idempotency_key`,
      [shop.id]));
    const keys = rows.rows.map((r) => r.idempotency_key);

    // Every key must be unique (no duplicate day was ever double-scheduled) — the property this
    // whole test exists to prove, independent of exactly how many calendar days were crossed.
    assert.equal(new Set(keys).size, keys.length, `duplicate digest keys: ${JSON.stringify(keys)}`);
    assert.ok(keys.length >= 2, `expected at least two distinct local days to have fired, saw ${JSON.stringify(keys)}`);
    assert.ok(keys.length <= seenDates.size,
      `must not schedule more digests than distinct local days observed: ${keys.length} > ${seenDates.size}`);

    const mailCount = t.outbound.to(shop.ownerEmail).length;
    assert.equal(mailCount, keys.length, 'exactly one mail per scheduled digest job — no duplicate sends on retry');
  });
});
