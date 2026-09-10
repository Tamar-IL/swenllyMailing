/**
 * RT3-07 (AI Red Team, pass 3) — **an attacker can blank the owner's daily digest of everything
 * that actually happened, using the one write path RT2-07 deliberately made unbounded.**
 *
 * D9's digest is the F5 hedge: the surface an owner who cannot open the dashboard relies on.
 * `domain/digest/read.ts` builds its window by paging `readFeed` newest-first with a hard cap
 * (`MAX_FEED_PAGES` 50 × `FEED_PAGE_SIZE` 200 = 10,000 events) and names the limit honestly:
 *
 *   > A tenant whose 24h window produces more than 10,000 audit-log rows would undercount
 *   > `newlyActive`/`newlyUnsubscribed`/`quarantined`/`rateLimited` in this digest. At this
 *   > product's scale (a single owner's mailing list) that ceiling is not expected to bind.
 *
 * The disclosure reasons about ORGANIC scale. The volume is not organic: `inbound.quarantined`
 * writes an `audit_log` row per refused message, and RT2-07's fix removed the ceiling that used
 * to gate that write ("forensic writes are no longer gated by the ceiling at all — every
 * quarantine decision is recorded, whatever the volume"). That was the right call for AC-I2, and
 * it means the number of feed rows a tenant's 24h window contains is chosen by whoever is
 * sending them mail. ~7 messages a minute for a day is 10,000 rows.
 *
 * Because the pager is NEWEST-FIRST and stops the moment a page falls entirely before the window
 * start, the attacker's rows are the ones that fit and every genuine event OLDER than them is
 * dropped. The digest then reports 0 new subscribers, 0 unsubscribes, 0 file requests — and
 * still prints its unconditional heartbeat line, `המערכת פעלה כרגיל לאורך כל היום`
 * ("the system operated normally all day"), because `RAN_NORMALLY_LINE` is not conditional on
 * anything.
 *
 * SEVERITY: MEDIUM. No data is altered and the dashboard itself is unaffected — but the F5 hedge
 * exists precisely for the owner who has no dashboard, and this makes it report a quiet day on
 * the day it mattered.
 *
 * SHORTCUT, NAMED: the flood rows are bulk-INSERTed on the system pool rather than produced by
 * 10,000 HTTP round trips. They are the rows `pipeline.ts` stage ② writes verbatim (same action,
 * same decision, same tenant, same shape) — RT3-04 case 1 already proves the per-message write
 * itself is unmetered and free. The shortcut is wall-clock, not semantic.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { readDigestInput } from '../../src/domain/digest/read.ts';
import { composeDigest } from '../../src/domain/digest/compose.ts';

const FLOOD = 10_400; // just past MAX_FEED_PAGES × FEED_PAGE_SIZE

describe('RT3-07: a quarantine flood erases every real event from the owner\'s digest', () => {
  let t: TestApp; let shop: TestTenant;
  let windowStart: Date; let windowEnd: Date;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt3-07-digest-masking' });
    shop = await createTenant(t.db, 'shop');

    // 1. A real, ordinary day: one genuine reader joins and confirms.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'chaya@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-07-join@gmail.com>',
    });
    const token = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ confirm_token: string }>(
      `SELECT confirm_token FROM subscribers WHERE email = 'chaya@gmail.com'`)).rows[0]!.confirm_token);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${token}`), from: 'chaya@gmail.com', body: 'כן',
      messageId: '<rt3-07-confirm@gmail.com>',
    });

    windowStart = new Date(Date.now() - 23 * 3_600_000);
    windowEnd = new Date(Date.now() + 3_600_000);
  });
  after(async () => { await t?.drop(); });

  it('before the flood, the digest reports the genuine subscriber', async () => {
    const input = await t.db.withTenant(shop.id, (tx) =>
      readDigestInput(tx, { start: windowStart, end: windowEnd }, 'app.swenlly.test/home'));
    assert.equal(input.newlyActive, 1, 'the honest baseline');
    assert.equal(input.quarantined, 0);
  });

  it('after the flood, the digest reports a quiet day with zero new subscribers', async () => {
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_email, occurred_at)
       SELECT $1, 'inbound.quarantined', 'quarantined', 'inbound',
              ('spoof-' || g || '@throwaway.example')::citext, now()
         FROM generate_series(1, $2::int) AS g`, [shop.id, FLOOD]));

    const input = await t.db.withTenant(shop.id, (tx) =>
      readDigestInput(tx, { start: windowStart, end: windowEnd }, 'app.swenlly.test/home'));

    assert.equal(input.newlyActive, 0,
      'VULNERABLE: the genuine subscriber who joined today is gone from the digest — the pager '
      + 'never reaches back past the attacker\'s rows');
    assert.ok(input.quarantined <= 10_000,
      'and the flood itself is silently truncated at the cap, so even the number shown is wrong');

    const content = composeDigest(input);
    const body = content.lines.join('\n');
    assert.ok(!body.includes('הצטרף נרשם חדש אחד'),
      'the "one new subscriber joined" sentence is absent');
    assert.ok(body.includes('המערכת פעלה כרגיל לאורך כל היום'),
      'FIX CONTRACT: and the digest still asserts, unconditionally, that the system ran normally '
      + 'all day — `RAN_NORMALLY_LINE` is not gated on anything');
  });
});
