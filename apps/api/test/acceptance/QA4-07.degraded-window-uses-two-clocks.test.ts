/**
 * QA4-07 (QA follow-up gate, **Low**, CLAUDE.md §3 "One clock") — *`degradedDeliveries7d` compares
 * `audit_log.occurred_at` (a column DEFAULT `now()` — the database clock) with a cutoff computed
 * from the injected application clock.*
 *
 * With an injected clock the 7-day window is unobservable: rows written "today" by the database
 * clock sit in the future of every injected `now`, so the count never ages out (observed: after
 * advancing the injected clock 8 days the count stays 1), and the boundary at exactly 7 days
 * cannot be tested at all (mutation `>=` -> `>` survives the whole suite). In production the two
 * clocks agree to within skew, which is why this is Low; the rule exists because the same mix
 * "passed review three times and failed in tests three times".
 *
 * CORRECT BEHAVIOUR: the timestamp the count reads comes from the same clock as its cutoff (write
 * `occurred_at` from the injected clock, or compute the cutoff in SQL) — a delivery older than 7
 * injected-clock days is not counted.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const OWNER = 'qa4-07-owner';
async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

describe('QA4-07: the degraded-deliveries window is measured on one clock', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4seven', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa4sevenshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
  });
  after(async () => { await t?.drop(); });

  it('a fallback delivery older than seven injected days no longer counts', async () => {
    t.server.nextAccount(OWNER, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);
    t.server.setScenario({ storageQuotaExceeded: [OWNER] });
    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '', messageId: '<qa4-07>',
    });
    for (let i = 0; i < 6; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    await t.app.worker.drain();

    const fresh = await api<{ degradedDeliveries7d: number }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(fresh.body.degradedDeliveries7d, 1, 'setup check: one fallback delivery just happened');

    // AMENDED 2026-11-28 (R16-11): the boundary is asserted from BOTH sides on the injected clock,
    // against the audit row's own `occurred_at` (stamped from that same clock now): exactly seven
    // days later the delivery still counts (the query is `>= cutoff`), one millisecond later it does not.
    const stamped = (await t.db.withTenant(shop.id, (tx) => tx.query<{ at: Date }>(
      `SELECT occurred_at AS at FROM audit_log WHERE tenant_id=$1 AND action='file_share.granted'
          AND detail->>'degradedFrom'='customer_drive'`, [shop.id]))).rows[0]!.at;
    assert.ok(Math.abs(stamped.getTime() - clock.now().getTime()) < 60 * 60_000,
      'the audit row is stamped on the injected clock, not the database clock');
    clock.set(new Date(stamped.getTime() + 7 * 24 * 60 * 60_000));
    const atBoundary = await api<{ degradedDeliveries7d: number }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(atBoundary.body.degradedDeliveries7d, 1, 'exactly seven days old still counts (>=)');
    await clock.advance(1);
    const justPast = await api<{ degradedDeliveries7d: number }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(justPast.body.degradedDeliveries7d, 0, 'one millisecond past seven days no longer counts');

    await clock.advance(8 * 24 * 60 * 60_000);
    const aged = await api<{ degradedDeliveries7d: number }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(aged.body.degradedDeliveries7d, 0,
      'eight days later the same delivery is still counted: audit_log.occurred_at is the database '
      + 'clock (DEFAULT now()), the cutoff is the injected clock — two clocks, one comparison');
  });
});
